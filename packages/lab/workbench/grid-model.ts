import type { LibraryEntry, PatternInfo } from './protocol.ts';

export interface GridEntry extends LibraryEntry {
  changed: boolean;
}

export interface GridFilter {
  order?: 'standard' | 'created-asc' | 'created-desc' | 'updated-asc' | 'updated-desc';
  query: string;
  /** `all`, or the display name of a family. */
  family: string;
  kind: 'all' | 'static' | 'animated';
  changedOnly: boolean;
}

/** All registered patterns, and the changed ones that are not registered yet. Changed ones come first. */
export function gridEntries(library: readonly LibraryEntry[], changed: readonly PatternInfo[]): GridEntry[] {
  const known = new Map(library.map((entry) => [entry.slug, entry]));
  // A changed pattern's own file is newer than the generated data.
  const first = changed.map(({ slug, displayName, animatable, gpu, error }) => ({
    ...known.get(slug),
    slug,
    displayName: error ? (known.get(slug)?.displayName ?? displayName) : displayName,
    family: known.get(slug)?.family ?? '',
    animated: error ? (known.get(slug)?.animated ?? false) : Boolean(animatable) || gpu,
    changed: true,
  }));
  const changedSlugs = new Set(first.map(({ slug }) => slug));
  return [...first, ...library.filter(({ slug }) => !changedSlugs.has(slug)).map((entry) => ({ ...entry, changed: false }))];
}

export function filterGrid(entries: readonly GridEntry[], filter: GridFilter): GridEntry[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = entries.filter(({ slug, displayName, family, animated, changed }) => {
    const text = `${slug} ${displayName}`.toLowerCase();
    return (
      words.every((word) => text.includes(word)) &&
      (filter.family === 'all' || family === filter.family) &&
      (filter.kind === 'all' || (filter.kind === 'animated') === animated) &&
      (!filter.changedOnly || changed)
    );
  });
  const { order } = filter;
  if (!order || order === 'standard') return matches;
  const field = order.startsWith('created') ? 'createdDate' : 'updatedDate';
  const direction = order.endsWith('asc') ? 1 : -1;
  // Stable sort keeps the original order of ties, including changed patterns.
  return matches.sort((left, right) => {
    const a = left[field];
    const b = right[field];
    if (a == null || b == null) return Number(a == null) - Number(b == null);
    return direction * a.localeCompare(b);
  });
}

export interface GridLayout {
  columns: number;
  cellWidth: number;
  /** Distance from the top of one row to the top of the next. */
  rowStep: number;
  /** Space left of the first column. Only a very wide window has any. */
  left: number;
}

type Rows = Pick<GridLayout, 'columns' | 'rowStep'>;

export interface PictureSize {
  width: number;
  height: number;
}

export const GAP = 14;
const CAPTION_HEIGHT = 46;
/** The thumbnails are at least about this wide, so this decides how many fit in a row. */
const SMALLEST_WIDTH = 165;
/** Gives 3 in a row in a window of 1280 px and 4 in one of 1920 px. */
export const DEFAULT_WIDTH = 380;

/**
 * The sizes that thumbnails are drawn at. Patterns draw in absolute pixels, so
 * every size shows another crop. The largest is the default of the pattern page.
 */
export const DRAWING_SIZES: readonly PictureSize[] = [
  { width: 480, height: 252 },
  { width: 800, height: 420 },
  { width: 1200, height: 630 },
];
const LARGEST = DRAWING_SIZES[DRAWING_SIZES.length - 1];

/** The smallest drawing that is not blown up on this screen, or else the largest one. */
export function drawingSize(cellWidth: number, pixelRatio: number): PictureSize {
  return DRAWING_SIZES.find(({ width }) => width >= Math.round(cellWidth * pixelRatio)) ?? LARGEST;
}

export const mostColumns = (width: number): number => Math.max(1, Math.round(width / SMALLEST_WIDTH));

/** The wanted width that gives this many columns, and still does when the list gets somewhat wider. */
export const widthForColumns = (width: number, columns: number): number => Math.round(width / (columns - 0.4));

export function gridLayout(width: number, wantedWidth: number): GridLayout {
  const columns = Math.min(mostColumns(width), Math.max(1, Math.round(width / wantedWidth)));
  const cellWidth = Math.min(LARGEST.width, (width - GAP * (columns - 1)) / columns);
  const left = (width - columns * cellWidth - GAP * (columns - 1)) / 2;
  return { columns, cellWidth, rowStep: (cellWidth * LARGEST.height) / LARGEST.width + CAPTION_HEIGHT + GAP, left };
}

/** A place in the list that survives another layout. */
export interface Place {
  /** The first pattern of the row at the top of the screen. */
  index: number;
  /** How far that row is below the top edge, in rows. Negative when it is partly scrolled away. */
  below: number;
}

/** What is at `top`, measured from the grid's top. Null above the first row. */
export function placeAt({ columns, rowStep }: Rows, count: number, top: number): Place | null {
  if (top <= 0 || count === 0) return null;
  const row = Math.min(Math.ceil(count / columns) - 1, Math.round(top / rowStep));
  return { index: row * columns, below: row - top / rowStep };
}

/** The opposite of `placeAt`, for any layout. */
export function topOf({ columns, rowStep }: Rows, { index, below }: Place): number {
  return (Math.floor(index / columns) - below) * rowStep;
}

/** Indexes of the cells in the rows that `top` to `bottom` touches. Both are measured from the grid's top. */
export function cellsBetween({ columns, rowStep }: Rows, count: number, top: number, bottom: number): [from: number, to: number] {
  const from = Math.max(0, Math.floor(top / rowStep)) * columns;
  const to = Math.max(0, Math.ceil(bottom / rowStep)) * columns;
  return [Math.min(count, from), Math.min(count, to)];
}
