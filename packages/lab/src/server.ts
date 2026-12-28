import { execFile } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LabAnswers, contentType, messageOf, type LabAnswersOptions } from './answers.ts';
import type { CheckResult } from './checks.ts';
import { UnknownPatternError } from './load-pattern.ts';
import { REPO_ROOT, SERIES } from './series.ts';

const CHECK_CLI = fileURLToPath(new URL('./cli/check.ts', import.meta.url));
const CHECK_TIMEOUT_MS = 120_000;
const WATCHED = [SERIES.src, 'packages/sdk/src', 'packages/lab/workbench'];
const HOST = '127.0.0.1';

export interface LabServerOptions extends Pick<LabAnswersOptions, 'listSlugs'> {
  port: number;
  watchFiles?: boolean;
}

/** Runs in its own process, so a pattern that never returns cannot stop the server. */
function runLabChecks(slug: string, calm: boolean): Promise<CheckResult[]> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [CHECK_CLI, slug, '--json', ...(calm ? ['--calm'] : [])],
      { cwd: REPO_ROOT, timeout: CHECK_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 4_000_000 },
      (error, stdout, stderr) => {
        if (error?.killed) return reject(new Error(`The checks did not finish in ${CHECK_TIMEOUT_MS / 1000} s`));
        try {
          resolve((JSON.parse(stdout) as { results: CheckResult[] }[])[0].results);
        } catch {
          reject(new Error(stderr || messageOf(error)));
        }
      },
    );
  });
}

/** The workbench server. Read-only, and reachable from this computer only. */
export function createLabServer({ port, listSlugs, watchFiles = true }: LabServerOptions): {
  server: Server;
  listen: () => Promise<string>;
  close: () => Promise<void>;
} {
  const listeners = new Set<ServerResponse>();
  const runningChecks = new Map<string, Promise<CheckResult[]>>();
  const answers = new LabAnswers({ listSlugs });

  /** Two requests for the same pattern share one run. */
  function labChecks(slug: string): Promise<CheckResult[]> {
    const running = runningChecks.get(slug);
    if (running) return running;
    const started = answers
      .info(slug)
      .then(({ paramDefs }) => runLabChecks(slug, paramDefs.some(({ key }) => key === 'quietArea')))
      .finally(() => runningChecks.delete(slug));
    runningChecks.set(slug, started);
    return started;
  }

  function send(response: ServerResponse, status: number, type: string, body: string | Buffer): void {
    response.writeHead(status, { 'content-type': typeof body === 'string' ? `${type}; charset=utf-8` : type, 'cache-control': 'no-store' });
    response.end(body);
  }

  async function route(url: string, response: ServerResponse): Promise<void> {
    const [pathname] = url.split(/[?#]/);
    if (pathname === '/api/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      response.write(': connected\n\n');
      listeners.add(response);
      response.on('close', () => listeners.delete(response));
      return;
    }
    const checked = /^\/api\/checks\/([a-z0-9-]+)$/.exec(pathname)?.[1];
    if (checked) return send(response, 200, 'application/json', JSON.stringify(await labChecks(checked)));
    const body = await answers.answer(pathname);
    if (body === null) return send(response, 404, 'text/plain', 'Not found');
    send(response, 200, pathname === '/' ? 'text/html' : contentType(pathname), body);
  }

  const server = createServer((request, response) => {
    // Refuse other host names, so a web page cannot reach the lab by pointing its own domain at this computer.
    const hostName = (request.headers.host ?? '').replace(/:\d+$/, '');
    if (hostName !== 'localhost' && hostName !== HOST) return send(response, 403, 'text/plain', 'Open the lab on localhost');
    // Other pages can send requests here even though they cannot read the answers. Browsers mark those.
    const site = request.headers['sec-fetch-site'] ?? 'none';
    if (site !== 'same-origin' && site !== 'none') return send(response, 403, 'text/plain', 'Open the lab directly');
    if (request.method !== 'GET') return send(response, 405, 'text/plain', 'The lab is read-only');
    route(request.url ?? '/', response).catch((error: unknown) =>
      send(response, error instanceof UnknownPatternError ? 404 : 500, 'text/plain', messageOf(error)),
    );
  });

  let timer: NodeJS.Timeout | undefined;
  const watchers = watchFiles
    ? WATCHED.filter((dir) => existsSync(path.join(REPO_ROOT, dir))).map((dir) =>
        watch(path.join(REPO_ROOT, dir), { recursive: true }, (_event, name) => {
          if (name && !/\.(ts|css|html|frag|vert|glsl)$/.test(name)) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            answers.clear();
            for (const listener of listeners) listener.write('data: reload\n\n');
          }, 150);
        }),
      )
    : [];

  return {
    server,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, HOST, () => {
          const address = server.address();
          resolve(`http://localhost:${typeof address === 'object' && address ? address.port : port}`);
        });
      }),
    close: async () => {
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      for (const listener of listeners) listener.end();
      server.closeAllConnections();
      await answers.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
