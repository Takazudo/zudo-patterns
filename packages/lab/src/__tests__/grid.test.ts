import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WIDTH,
  cellsBetween,
  drawingSize,
  filterGrid,
  gridEntries,
  gridLayout,
  mostColumns,
  placeAt,
  topOf,
  widthForColumns,
  type GridFilter,
} from '../../workbench/grid-model.ts';
import { KeptPictures } from '../../workbench/kept-pictures.ts';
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
  it('orders filtered rows independently, keeping ties stable and unknowns last', () => {
    const rows = gridEntries([
      { ...library[0], createdDate: '2026-01-01', updatedDate: '2026-03-01' },
      { ...library[1], createdDate: '2026-02-01', updatedDate: '2026-02-01' },
      { ...library[2], createdDate: '2026-01-01', updatedDate: null },
    ], [info('unknown'), info('night-sky', { gpu: true })]);
    const sorted = (order: GridFilter['order'], query = '') =>
      filterGrid(rows, { order, query, family: 'all', kind: 'all', changedOnly: false }).map(({ slug }) => slug);
    expect(sorted('created-asc')).toEqual(['night-sky', 'sky-dots', 'plain-dots', 'unknown']);
    expect(sorted('created-desc')).toEqual(['plain-dots', 'night-sky', 'sky-dots', 'unknown']);
    expect(sorted('updated-asc')).toEqual(['plain-dots', 'night-sky', 'unknown', 'sky-dots']);
    expect(sorted('updated-desc')).toEqual(['night-sky', 'plain-dots', 'unknown', 'sky-dots']);
    expect(sorted('updated-asc', 'sky')).toEqual(['night-sky', 'sky-dots']);
    expect(sorted('standard')).toEqual(rows.map(({ slug }) => slug));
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
  /** Width of the list in windows of 1280, 1280 without the sidebar, 1920 and 390 px. */
  const [OPEN, HIDDEN, WIDE, PHONE] = [987, 1205, 1627, 360];

  it('shows larger pictures than before when nobody chose a size', () => {
    const columns = [OPEN, HIDDEN, WIDE, PHONE].map((width) => gridLayout(width, DEFAULT_WIDTH).columns);
    expect(columns).toEqual([3, 3, 4, 1]);
  });
  it.each([OPEN, HIDDEN, WIDE, PHONE])('fills a list of %i px with every number of columns', (width) => {
    for (let columns = 1; columns <= mostColumns(width); columns++) {
      const layout = gridLayout(width, widthForColumns(width, columns));
      expect(layout.columns).toBe(columns);
      expect(layout.left * 2 + layout.cellWidth * columns + 14 * (columns - 1)).toBeCloseTo(width);
      expect(layout.rowStep).toBeCloseTo((layout.cellWidth * 630) / 1200 + 60);
    }
    expect(gridLayout(width, 1).columns).toBe(mostColumns(width));
  });
  it('goes from six in a row to one over the full width', () => {
    expect(mostColumns(OPEN)).toBe(6);
    expect(gridLayout(OPEN, widthForColumns(OPEN, 1))).toMatchObject({ columns: 1, cellWidth: OPEN, left: 0 });
  });
  it('never blows a picture up in a very wide window', () => {
    expect(gridLayout(1600, widthForColumns(1600, 1))).toMatchObject({ columns: 1, cellWidth: 1200, left: 200 });
  });
  it('draws at the smallest size that is sharp on the screen', () => {
    expect(drawingSize(320, 1).width).toBe(480);
    expect(drawingSize(320, 2).width).toBe(800);
    expect(drawingSize(487, 1).width).toBe(800);
    expect(drawingSize(487, 2)).toEqual({ width: 1200, height: 630 });
    expect(drawingSize(987, 2)).toEqual({ width: 1200, height: 630 });
  });
  it('keeps the pattern at the top through any other size', () => {
    const start = gridLayout(OPEN, widthForColumns(OPEN, 3));
    const place = placeAt(start, 3000, 100.3 * start.rowStep);
    expect(place).toMatchObject({ index: 300 });
    if (!place) return;
    expect(topOf(start, place)).toBeCloseTo(100.3 * start.rowStep);
    for (let columns = 1; columns <= 6; columns++) {
      const layout = gridLayout(OPEN, widthForColumns(OPEN, columns));
      const row = Math.floor(300 / columns);
      expect(topOf(layout, place)).toBeCloseTo((row + 0.3) * layout.rowStep);
    }
  });
  it('has no place to keep above the first row, and none past the last', () => {
    expect(placeAt({ columns: 3, rowStep: 100 }, 3000, 0)).toBeNull();
    expect(placeAt({ columns: 3, rowStep: 100 }, 0, 50)).toBeNull();
    expect(placeAt({ columns: 3, rowStep: 100 }, 7, 290)?.index).toBe(6);
  });
  it('gives the cells of every row that shows, and no others', () => {
    const layout = { columns: 4, rowStep: 100 };
    expect(cellsBetween(layout, 3000, 0, 200)).toEqual([0, 8]);
    expect(cellsBetween(layout, 3000, 250, 450)).toEqual([8, 20]);
    expect(cellsBetween(layout, 3000, -300, -50)).toEqual([0, 0]);
    expect(cellsBetween(layout, 10, 200, 900)).toEqual([8, 10]);
    expect(cellsBetween(layout, 10, 5000, 5900)).toEqual([10, 10]);
  });
});

describe('kept pictures', () => {
  const picture = (width: number, height: number) => ({ bitmap: { width, height, close: vi.fn() } as unknown as ImageBitmap });
  const nowhere = () => false;

  it('stay below the memory limit at every drawing size', () => {
    for (const [width, height, most] of [[480, 252, 310], [1200, 630, 49]]) {
      const kept = new KeptPictures();
      const pictures = Array.from({ length: 400 }, () => picture(width, height));
      pictures.forEach((entry, i) => kept.add(`p${i}`, entry, nowhere));
      expect(kept.bytes).toBeLessThanOrEqual(150_000_000);
      expect(pictures.filter(({ bitmap }) => vi.mocked(bitmap.close).mock.calls.length === 0)).toHaveLength(most);
      expect(kept.has('p399')).toBe(true);
    }
  });
  it('lose the longest unused one first, and none that is on the page', () => {
    const kept = new KeptPictures(12);
    for (const slug of ['a', 'b', 'c']) kept.add(slug, picture(1, 1), nowhere);
    kept.get('a');
    kept.add('d', picture(1, 1), (slug) => slug === 'b');
    expect(['a', 'b', 'c', 'd'].filter((slug) => kept.has(slug))).toEqual(['a', 'b', 'd']);
  });
  it('are closed when they are replaced or forgotten', () => {
    const kept = new KeptPictures();
    const [first, second] = [picture(10, 10), picture(10, 10)];
    kept.add('a', first, nowhere);
    kept.add('a', second, nowhere);
    kept.add('b', { error: 'broken' }, nowhere);
    expect(first.bitmap.close).toHaveBeenCalledOnce();
    expect(kept.bytes).toBe(400);
    kept.clear();
    expect(second.bitmap.close).toHaveBeenCalledOnce();
    expect(kept).toMatchObject({ bytes: 0 });
    expect(kept.has('b')).toBe(false);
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
