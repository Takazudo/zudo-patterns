import { execFile } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Catalog, LibraryEntry, PatternInfo, SourceText } from '../workbench/protocol.ts';
import type { CheckResult } from './checks.ts';
import { PatternDescriber } from './describe.ts';
import {
  UnknownPatternError,
  bundlePatternFile,
  bundleSdk,
  bundleSeriesData,
  changedPatternSlugs,
  findPatternFile,
  rawImportPlugin,
  registeredFiles,
} from './load-pattern.ts';
import { REPO_ROOT, SERIES, SOURCE_CONDITION } from './series.ts';

const WORKBENCH = fileURLToPath(new URL('../workbench/', import.meta.url));
const CHECK_CLI = fileURLToPath(new URL('./cli/check.ts', import.meta.url));
const CHECK_TIMEOUT_MS = 120_000;
const WATCHED = [SERIES.src, 'packages/sdk/src', 'packages/lab/workbench'];
const HOST = '127.0.0.1';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface LabServerOptions {
  port: number;
  /** Patterns to list. Default: those changed against `main`. */
  listSlugs?: () => string[];
  watchFiles?: boolean;
}

async function readSources(slug: string): Promise<SourceText[]> {
  const file = findPatternFile(slug);
  const files = await bundlePatternFile(file).then(
    (bundle) => bundle.files,
    () => [path.relative(REPO_ROOT, file)],
  );
  return Promise.all(
    files.map(async (name) => ({ path: name, content: await readFile(path.join(REPO_ROOT, name), 'utf8') })),
  );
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

async function bundleWorkbench(entry: 'app' | 'render-worker' | 'theme'): Promise<string> {
  const result = await build({
    entryPoints: [path.join(WORKBENCH, `${entry}.ts`)],
    bundle: true,
    conditions: [SOURCE_CONDITION],
    format: entry === 'theme' ? 'iife' : 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
    plugins: [rawImportPlugin],
  });
  return result.outputFiles[0].text;
}

/** The workbench server. Read-only, and reachable from this computer only. */
export function createLabServer({ port, listSlugs = changedPatternSlugs, watchFiles = true }: LabServerOptions): {
  server: Server;
  listen: () => Promise<string>;
  close: () => Promise<void>;
} {
  const listeners = new Set<ServerResponse>();
  const cache = new Map<string, Promise<unknown>>();
  const runningChecks = new Map<string, Promise<CheckResult[]>>();
  const describer = new PatternDescriber();

  function cached<T>(key: string, create: () => Promise<T>): Promise<T> {
    const known = cache.get(key) as Promise<T> | undefined;
    if (known) return known;
    const created = create();
    cache.set(key, created);
    created.catch(() => {
      if (cache.get(key) === created) cache.delete(key);
    });
    return created;
  }

  const browserModule = (slug: string) =>
    cached(`module:${slug}`, async () => (await bundlePatternFile(findPatternFile(slug), { sharedSdk: true })).code);

  /** Every registered pattern, with what the series' generated data files say about it. */
  const library = () =>
    cached('library', async (): Promise<Pick<Catalog, 'library' | 'families'>> => {
      const data = await bundleSeriesData();
      const { families, entries } = data ? await describer.readLibrary(data) : { families: [], entries: [] };
      const known = new Map(entries.map((entry) => [entry.slug, entry]));
      const unknown = (slug: string): LibraryEntry => ({ slug, displayName: slug, family: '', animated: false });
      const slugs = [...registeredFiles().keys()].sort();
      return { families, library: slugs.map((slug) => known.get(slug) ?? unknown(slug)) };
    });

  const info = (slug: string) =>
    cached(`info:${slug}`, async (): Promise<PatternInfo> => {
      const sourcePath = path.relative(REPO_ROOT, findPatternFile(slug));
      const base = { slug, sourcePath, registered: registeredFiles().has(slug) };
      try {
        const { code } = await bundlePatternFile(findPatternFile(slug));
        return { ...base, ...(await describer.describe(slug, code)) };
      } catch (error) {
        return { ...base, displayName: slug, description: '', paramDefs: [], gpu: false, error: messageOf(error) };
      }
    });

  /** Two requests for the same pattern share one run. */
  function labChecks(slug: string): Promise<CheckResult[]> {
    const running = runningChecks.get(slug);
    if (running) return running;
    const started = info(slug)
      .then(({ paramDefs }) => runLabChecks(slug, paramDefs.some(({ key }) => key === 'quietArea')))
      .finally(() => runningChecks.delete(slug));
    runningChecks.set(slug, started);
    return started;
  }

  async function catalog(): Promise<Catalog> {
    const errors: string[] = [];
    const orNone = <T>(none: T) => (error: unknown): T => {
      errors.push(messageOf(error));
      return none;
    };
    const known = await library().catch(orNone<Awaited<ReturnType<typeof library>>>({ families: [], library: [] }));
    const slugs = await Promise.resolve().then(listSlugs).catch(orNone<string[]>([]));
    const patterns = await Promise.all(slugs.map((slug) => info(slug).catch(orNone(null))));
    return {
      ...known,
      patterns: patterns.filter((pattern) => pattern !== null),
      ...(errors.length > 0 && { listError: errors.join('\n') }),
    };
  }

  function send(response: ServerResponse, status: number, type: string, body: string): void {
    response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
    response.end(body);
  }

  async function route(url: string, response: ServerResponse): Promise<void> {
    const [pathname] = url.split(/[?#]/);
    const json = (value: unknown) => send(response, 200, 'application/json', JSON.stringify(value));
    const script = (code: string) => send(response, 200, 'text/javascript', code);
    if (pathname === '/') return send(response, 200, 'text/html', await readFile(path.join(WORKBENCH, 'index.html'), 'utf8'));
    if (pathname === '/tokens.css' || pathname === '/styles.css')
      return send(response, 200, 'text/css', await readFile(path.join(WORKBENCH, pathname.slice(1)), 'utf8'));
    if (pathname === '/app.js' || pathname === '/render-worker.js' || pathname === '/theme.js') {
      const entry = pathname.slice(1, -3) as 'app' | 'render-worker' | 'theme';
      return script(await cached(pathname, () => bundleWorkbench(entry)));
    }
    if (pathname === '/api/catalog') return json(await catalog());
    if (pathname === '/api/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      response.write(': connected\n\n');
      listeners.add(response);
      response.on('close', () => listeners.delete(response));
      return;
    }
    const sdkFile = /^\/sdk\/([\w-]+\.js)$/.exec(pathname)?.[1];
    if (sdkFile) {
      const code = (await cached('sdk', bundleSdk)).get(sdkFile);
      return code === undefined ? send(response, 404, 'text/plain', 'Not found') : script(code);
    }
    const [, kind, slug] = /^\/(api\/patterns|api\/sources|api\/checks|modules)\/([a-z0-9-]+)$/.exec(pathname) ?? [];
    switch (kind) {
      case 'api/patterns':
        return json(await info(slug));
      case 'api/sources':
        return json(await readSources(slug));
      case 'api/checks':
        return json(await labChecks(slug));
      case 'modules':
        return script(await browserModule(slug));
      default:
        return send(response, 404, 'text/plain', 'Not found');
    }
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
            cache.clear();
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
      await describer.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
