import { describe, expect, it, vi } from 'vitest';
import { cellsBetween, filterGrid, gridEntries, gridLayout, type GridFilter } from '../../workbench/grid-model.ts';
import type { LibraryEntry, PatternInfo } from '../../workbench/protocol.ts';
import type { Recipe } from '../../workbench/recipe.ts';
import { ThumbnailQueue, type Thumbnail } from '../../workbench/thumbnail-queue.ts';
import type { RenderClient, RenderResult } from '../../workbench/worker-client.ts';

const library: LibraryEntry[] = [
  { slug: 'night-sky', displayName: 'Night Sky', family: 'Glow', animated: true },
  { slug: 'plain-dots', displayName: 'Plain Dots', family: 'Dots', animated: false },
  { slug: 'sky-dots', displayName: 'Sky Dots', family: 'Dots', animated: true },
];
const info = (slug: string, extra: Partial<PatternInfo> = {}): PatternInfo => ({
  slug,
  displayName: slug,
  description: '',
  sourcePath: `${slug}.ts`,
  registered: true,
  paramDefs: [],
  gpu: false,
  ...extra,
});

describe('grid entries', () => {
  const entries = gridEntries(library, [info('new-one', { registered: false }), info('plain-dots', { displayName: 'Renamed', gpu: true })]);
  const slugs = (filter: Partial<GridFilter>) =>
    filterGrid(entries, { query: '', family: 'all', kind: 'all', changedOnly: false, ...filter }).map(({ slug }) => slug);

  it('puts the changed patterns first and trusts their own file', () => {
    expect(entries.map(({ slug }) => slug)).toEqual(['new-one', 'plain-dots', 'night-sky', 'sky-dots']);
    expect(entries[1]).toEqual({ slug: 'plain-dots', displayName: 'Renamed', family: 'Dots', animated: true, changed: true });
  });
  it('keeps what is known about a changed pattern that does not load', () => {
    const [broken] = gridEntries(library, [info('night-sky', { error: 'broken' })]);
    expect(broken).toMatchObject({ displayName: 'Night Sky', family: 'Glow', animated: true, changed: true });
  });
  it('filters by name, family, kind and change', () => {
    expect(slugs({ query: 'dots SKY' })).toEqual(['sky-dots']);
    expect(slugs({ query: 'renamed' })).toEqual(['plain-dots']);
    expect(slugs({ family: 'Dots' })).toEqual(['plain-dots', 'sky-dots']);
    expect(slugs({ family: '' })).toEqual(['new-one']);
    expect(slugs({ kind: 'static' })).toEqual(['new-one']);
    expect(slugs({ kind: 'animated', family: 'Glow' })).toEqual(['night-sky']);
    expect(slugs({ changedOnly: true })).toEqual(['new-one', 'plain-dots']);
  });
});

describe('grid layout', () => {
  it('fills the width with whole columns', () => {
    const { columns, cellWidth } = gridLayout(1162);
    expect(columns).toBe(5);
    expect(cellWidth * 5 + 14 * 4).toBeCloseTo(1162);
    expect(gridLayout(100)).toMatchObject({ columns: 1, cellWidth: 100 });
  });
  it('gives the cells of every row that shows, and no others', () => {
    const layout = { columns: 4, cellWidth: 220, rowStep: 100 };
    expect(cellsBetween(layout, 3000, 0, 200)).toEqual([0, 8]);
    expect(cellsBetween(layout, 3000, 250, 450)).toEqual([8, 20]);
    expect(cellsBetween(layout, 3000, -300, -50)).toEqual([0, 0]);
    expect(cellsBetween(layout, 10, 200, 900)).toEqual([8, 10]);
    expect(cellsBetween(layout, 10, 5000, 5900)).toEqual([10, 10]);
  });
});

describe('thumbnail queue', () => {
  const recipes = (...slugs: string[]) => new Map(slugs.map((slug) => [slug, { pattern: slug } as Recipe]));
  function setup(workers: number) {
    const started: string[] = [];
    const settle = new Map<string, { resolve: (result: RenderResult) => void; reject: (error: Error) => void }>();
    const clients = Array.from({ length: workers }, () => ({
      request: vi.fn(({ pattern }: Recipe) => {
        started.push(pattern);
        return new Promise<RenderResult>((resolve, reject) => settle.set(pattern, { resolve, reject }));
      }),
    }));
    const done: [string, Thumbnail][] = [];
    const queue = new ThumbnailQueue(clients as unknown as RenderClient[], (key, thumbnail) => done.push([key, thumbnail]));
    const finish = async (slug: string, error?: Error) => {
      if (error) settle.get(slug)?.reject(error);
      else settle.get(slug)?.resolve({ id: 1, renderMs: 1, bitmap: {} as ImageBitmap });
      await new Promise((resolve) => setTimeout(resolve));
    };
    return { queue, started, done, finish };
  }

  it('draws in order, one picture per worker', async () => {
    const { queue, started, done, finish } = setup(2);
    queue.want(recipes('a', 'b', 'c', 'd'));
    expect(started).toEqual(['a', 'b']);
    await finish('b');
    expect(started).toEqual(['a', 'b', 'c']);
    expect(done.map(([key]) => key)).toEqual(['b']);
    expect(queue.pending).toBe(3);
  });
  it('never starts a picture that scrolled away, nor one twice', async () => {
    const { queue, started, finish } = setup(1);
    queue.want(recipes('a', 'b'));
    queue.want(recipes('a', 'c'));
    await finish('a');
    await finish('c');
    expect(started).toEqual(['a', 'c']);
    expect(queue.pending).toBe(0);
  });
  it('reports a failure and goes on', async () => {
    const { queue, started, done, finish } = setup(1);
    queue.want(recipes('slow', 'next'));
    await finish('slow', new Error('took too long'));
    expect(done).toEqual([['slow', { error: 'took too long' }]]);
    expect(started).toEqual(['slow', 'next']);
  });
});
