import { describe, expect, it, vi } from 'vitest';
import type { ParamDef } from '@takazudo/zudo-patterns-sdk';
import type { PatternInfo } from '../../workbench/protocol.ts';
import { effectiveParams, fitRecipe, parseRecipe, pinnableValue, recipeKey, type Recipe } from '../../workbench/recipe.ts';
import { filterPatterns, parseRoute, patternHref } from '../../workbench/routes.ts';
import { Workspace } from '../../workbench/store.ts';
import { RenderClient, isAbort } from '../../workbench/worker-client.ts';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'count', label: 'Count', min: 1, max: 9, step: 1, defaultValue: 5 },
  { type: 'toggle', key: 'grain', label: 'Grain', defaultValue: 0 },
];
const info: PatternInfo = {
  slug: 'demo',
  displayName: 'Demo',
  description: '',
  sourcePath: 'packages/patterns/src/patterns/demo.ts',
  registered: false,
  paramDefs,
  gpu: false,
};
const recipe: Recipe = {
  schemaVersion: 1,
  pattern: 'demo',
  seed: 'one',
  width: 600,
  height: 400,
  palette: ['#ffffff', '#000000'],
  params: { count: 3 },
  timeSec: 0,
};

describe('addresses', () => {
  it('reads back every address it writes', () => {
    expect(parseRoute(patternHref('demo'))).toEqual({ page: 'pattern', slug: 'demo', view: 'preview' });
    expect(parseRoute(patternHref('demo', 'checks'))).toEqual({ page: 'pattern', slug: 'demo', view: 'checks' });
    expect(parseRoute('')).toEqual({ page: 'grid' });
    expect(parseRoute('#/files')).toEqual({ page: 'index' });
  });
  it.each(['#/patterns/demo/unknown', '#/patterns/../secret', '#/other'])('refuses %s', (hash) => {
    expect(parseRoute(hash)).toEqual({ page: 'missing' });
  });
  it('filters by every word, kind and state', () => {
    const animated = {
      ...info,
      slug: 'moving-demo',
      registered: true,
      animatable: { defaultDurationMs: 1000, defaultFps: 30, loopable: true },
    };
    const slugs = (filter: Parameters<typeof filterPatterns>[1]) =>
      filterPatterns([info, animated], filter).map(({ slug }) => slug);
    expect(slugs({ query: 'demo moving' })).toEqual(['moving-demo']);
    expect(slugs({ kind: 'static' })).toEqual(['demo']);
    expect(slugs({ state: 'registered' })).toEqual(['moving-demo']);
  });
});

describe('recipes', () => {
  it('survives a round trip through JSON', () => {
    expect(parseRecipe(JSON.parse(JSON.stringify(recipe)), info)).toEqual(recipe);
  });
  it.each([
    ['another pattern', { pattern: 'other' }],
    ['an unknown control', { params: { nope: 1 } }],
    ['a value out of range', { params: { count: 10 } }],
    ['one colour', { palette: ['#ffffff'] }],
    ['a huge canvas', { width: 90000 }],
  ])('refuses %s', (_name, change) => {
    expect(() => parseRecipe({ ...recipe, ...change }, info)).toThrow();
  });
  it('keeps pins when the seed changes and lets the seed decide the rest', () => {
    const counts = ['a', 'b', 'c', 'd', 'e'].map((seed) => effectiveParams(paramDefs, { ...recipe, seed, params: {} }).count);
    expect(new Set(counts).size).toBeGreaterThan(1);
    expect(effectiveParams(paramDefs, { ...recipe, seed: 'z' }).count).toBe(3);
  });
  it('drops only the pins a changed pattern refuses', () => {
    const saved = { ...recipe, params: { count: 3, renamed: 1, grain: 7 } };
    expect(fitRecipe(saved, paramDefs)).toEqual({ recipe, dropped: ['renamed', 'grain'] });
  });
  it('pins a value that rounding pushed past the end of its slider', () => {
    const def: ParamDef = { type: 'slider', key: 'ink', label: 'Ink', min: 0, max: 0.3, step: 0.1, defaultValue: 0 };
    const pinned = { ...recipe, params: { ink: pinnableValue(def, 3 * 0.1) } };
    expect(parseRecipe(pinned, { ...info, paramDefs: [def] })).toEqual(pinned);
  });
  it('has one key whatever the order of the pins', () => {
    const key = (params: Record<string, number>) => recipeKey({ ...recipe, params });
    expect(key({ count: 3, grain: 1 })).toBe(key({ grain: 1, count: 3 }));
    expect(key({ count: 3 })).not.toBe(key({ count: 4 }));
  });
});

describe('workspace', () => {
  const memory = (initial?: string) => {
    let value = initial ?? null;
    return { getItem: () => value, setItem: (_key: string, next: string) => void (value = next) };
  };
  const fixture = (id: string) => ({ id, recipe, thumbnail: 'data:image/png;base64,AAAA' });

  it('remembers inputs, fixtures and opened patterns', () => {
    const storage = memory();
    const first = new Workspace(storage);
    first.setRecipe(recipe);
    expect(first.addFixture(fixture('1'))).toBe(true);
    first.open('chevron');
    const second = new Workspace(storage);
    expect(second.recipeFor(info)).toEqual(recipe);
    expect(second.recipeFor({ ...info, paramDefs: [] })).toEqual({ ...recipe, params: {} });
    expect(second).toMatchObject({ fixtures: [{ id: '1' }], opened: ['chevron'] });
  });
  it('keeps what another tab saved in the meantime', () => {
    const storage = memory();
    const [a, b] = [new Workspace(storage), new Workspace(storage)];
    a.addFixture(fixture('from-a'));
    b.setRecipe(recipe);
    b.save();
    expect(new Workspace(storage)).toMatchObject({ fixtures: [{ id: 'from-a' }] });
    expect(new Workspace(storage).recipeFor(info)).toEqual(recipe);
  });
  it('says when the browser refuses, and does not pretend it was stored', () => {
    const full = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    const workspace = new Workspace(full);
    expect(workspace.addFixture(fixture('1'))).toBe(false);
    expect(workspace.fixtures).toEqual([]);
  });
  it('starts empty from damaged storage', () => {
    const damaged = new Workspace(memory('{"opened":[1],"fixtures":[{"id":3},null],"recipes":7}'));
    expect(damaged).toMatchObject({ opened: [], fixtures: [] });
    expect(new Workspace(memory('not json')).fixtures).toEqual([]);
    expect(new Workspace(memory('null')).fixtures).toEqual([]);
  });
});

describe('render client', () => {
  function setup() {
    const workers: { postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn>; onmessage: ((event: MessageEvent) => void) | null; onerror: null }[] = [];
    const client = new RenderClient(1000, () => {
      const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null, onerror: null };
      workers.push(worker);
      return worker;
    });
    const answer = (data: unknown) => workers.at(-1)?.onmessage?.({ data } as MessageEvent);
    return { client, workers, answer };
  }
  const seeded = (seed: string) => ({ ...recipe, seed });

  it('draws one picture at a time and keeps only the newest waiting one', async () => {
    const { client, workers, answer } = setup();
    const first = client.request(seeded('1'));
    const second = client.request(seeded('2'));
    const third = client.request(seeded('3'));
    await expect(second).rejects.toSatisfy(isAbort);
    answer({ id: 1, renderMs: 1 });
    await expect(first).resolves.toMatchObject({ id: 1 });
    expect(workers[0].postMessage.mock.calls.map(([request]) => request.recipe.seed)).toEqual(['1', '3']);
    answer({ id: 3, error: 'broken' });
    await expect(third).rejects.toThrow('broken');
    expect(client.busy).toBe(false);
  });

  it('still draws the waiting picture when the one before it never finishes', async () => {
    vi.useFakeTimers();
    try {
      const { client, workers, answer } = setup();
      const stuck = expect(client.request(seeded('slow'))).rejects.toThrow(/longer than/);
      const waiting = client.request(seeded('fast'));
      vi.advanceTimersByTime(1000);
      await stuck;
      expect(workers).toHaveLength(2);
      answer({ id: 2, renderMs: 1 });
      await expect(waiting).resolves.toMatchObject({ id: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects everything when it is closed', async () => {
    const { client, workers } = setup();
    const requests = [client.request(recipe), client.request(recipe)];
    client.dispose();
    for (const request of requests) await expect(request).rejects.toSatisfy(isAbort);
    expect(workers).toHaveLength(1);
  });

  it('stops a picture that never finishes, then works again', async () => {
    vi.useFakeTimers();
    try {
      const { client, workers, answer } = setup();
      const stuck = expect(client.request(recipe)).rejects.toThrow(/longer than 1 seconds/);
      vi.advanceTimersByTime(1000);
      await stuck;
      expect(workers[0].terminate).toHaveBeenCalled();
      const next = client.request(recipe);
      answer({ id: 2, renderMs: 1 });
      await expect(next).resolves.toMatchObject({ id: 2 });
      expect(workers).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
