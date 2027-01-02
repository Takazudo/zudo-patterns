import './use-fixture-series.ts';
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Catalog, PatternInfo, SourceText } from '../../workbench/protocol.ts';
import type { CheckResult } from '../checks.ts';
import { PatternDescriber } from '../describe.ts';
import { createLabServer } from '../server.ts';

const lab = createLabServer({ port: 0, listSlugs: () => ['plain-squares', 'no-such-pattern'], watchFiles: false });
let port = 0;

beforeAll(async () => {
  port = Number(new URL(await lab.listen()).port);
});
afterAll(() => lab.close());

function call(path: string, { method = 'GET', headers = {} as Record<string, string> } = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, method, headers: { host: `localhost:${port}`, ...headers } }, (response) => {
      let body = '';
      response.setEncoding('utf8').on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    })
      .on('error', reject)
      .end();
  });
}
const getJson = async <T>(path: string) => JSON.parse((await call(path)).body) as T;

describe('workbench server', () => {
  it('serves the page and its scripts', async () => {
    expect((await call('/')).body).toContain('<title>zudo-patterns | Canvas pattern viewer</title>');
    for (const path of ['/app.js', '/render-worker.js', '/theme.js', '/tokens.css', '/styles.css'])
      expect(await call(path), path).toMatchObject({ status: 200 });
  });
  it('lists the patterns it can find and names the others', async () => {
    const { patterns, listError } = await getJson<Catalog>('/api/catalog.json');
    expect(patterns.map(({ slug }) => slug)).toEqual(['plain-squares']);
    expect(listError).toMatch(/no-such-pattern/);
  });
  it('lists every registered pattern, also one the data files do not know yet', async () => {
    const { library, families } = await getJson<Catalog>('/api/catalog.json');
    expect(families).toEqual(['Stripes', 'Shapes']);
    expect(library).toEqual([
      { slug: 'plain-squares', displayName: 'Plain Squares', family: 'Shapes', animated: false },
      { slug: 'sliding-bands', displayName: 'Sliding Bands', family: 'Stripes', animated: true },
      { slug: 'tall-bars', displayName: 'Tall Bars', family: 'Stripes', animated: false },
      { slug: 'wide-bars', displayName: 'wide-bars', family: '', animated: false },
    ]);
  });
  it('describes, bundles and shows a pattern that is not in the list', async () => {
    const info = await getJson<PatternInfo>('/api/patterns/sliding-bands.json');
    expect(info).toMatchObject({ registered: true, gpu: true });
    expect(info.paramDefs.length).toBeGreaterThan(0);
    expect((await getJson<SourceText[]>('/api/sources/sliding-bands.json'))[0].path).toBe(info.sourcePath);
    expect(await getJson<PatternInfo>('/api/patterns/broken-shader.json')).toMatchObject({ registered: false });
  });
  it('serves the SDK once, apart from the patterns', async () => {
    const { body } = await call('/modules/sliding-bands.js');
    expect(body).toContain('patternModule');
    const imported = [...body.matchAll(/from "(\/sdk\/[\w-]+\.js)"/g)].map(([, file]) => file);
    expect(imported).toEqual(expect.arrayContaining(['/sdk/index.js', '/sdk/setup.js']));
    for (const file of imported) expect(await call(file), file).toMatchObject({ status: 200 });
    expect(await call('/sdk/nothing.js')).toMatchObject({ status: 404 });
  });
  it('runs the lab checks', async () => {
    const results = await getJson<CheckResult[]>('/api/checks/plain-squares');
    expect(results.map(({ id }) => id)).toContain('deterministic');
    expect(results.filter(({ status }) => status === 'fail')).toEqual([]);
  }, 30_000);
  it('refuses unknown patterns, other sites and writes', async () => {
    expect(await call('/api/patterns/no-such-pattern.json')).toMatchObject({ status: 404 });
    expect(await call('/../package.json')).toMatchObject({ status: 404 });
    expect(await call('/', { headers: { host: 'evil.example' } })).toMatchObject({ status: 403 });
    expect(await call('/api/catalog.json', { method: 'POST' })).toMatchObject({ status: 405 });
    const otherSite = { headers: { 'sec-fetch-site': 'cross-site' } };
    expect(await call('/api/checks/plain-squares', otherSite)).toMatchObject({ status: 403 });
  });
  it('survives a malformed address', async () => {
    expect(await call('//')).toMatchObject({ status: 404 });
    expect(await call('/')).toMatchObject({ status: 200 });
  });
});

describe('reading a pattern', () => {
  const pattern = `export const patternModule = { demo: { name: 'demo', displayName: 'Demo', description: 'd', generate() {} } };`;
  it('gives up on a file that never finishes loading, then reads the next one', async () => {
    const describer = new PatternDescriber(1000);
    try {
      const stuck = expect(describer.describe('demo', 'while (true) {}')).rejects.toThrow(/did not finish loading/);
      const next = describer.describe('demo', pattern);
      await stuck;
      await expect(next).resolves.toMatchObject({ displayName: 'Demo', paramDefs: [], gpu: false });
      await expect(describer.describe('demo', pattern)).resolves.toMatchObject({ displayName: 'Demo' });
    } finally {
      await describer.close();
    }
  });
});
