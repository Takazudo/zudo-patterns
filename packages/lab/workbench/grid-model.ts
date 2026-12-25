import type { LibraryEntry, PatternInfo } from './protocol.ts';

export interface GridEntry extends LibraryEntry {
  changed: boolean;
}

export interface GridFilter {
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
  return entries.filter(({ slug, displayName, family, animated, changed }) => {
    const text = `${slug} ${displayName}`.toLowerCase();
    return (
      words.every((word) => text.includes(word)) &&
      (filter.family === 'all' || family === filter.family) &&
      (filter.kind === 'all' || (filter.kind === 'animated') === animated) &&
      (!filter.changedOnly || changed)
    );
  });
}

export interface GridLayout {
  columns: number;
  cellWidth: number;
  /** Distance from the top of one row to the top of the next. */
  rowStep: number;
}

export const GAP = 14;
const MIN_CELL_WIDTH = 220;
const CAPTION_HEIGHT = 46;
/** The shape of a thumbnail. */
export const THUMBNAIL = { width: 480, height: 252 } as const;

export function gridLayout(width: number): GridLayout {
  const columns = Math.max(1, Math.floor((width + GAP) / (MIN_CELL_WIDTH + GAP)));
  const cellWidth = (width - GAP * (columns - 1)) / columns;
  return { columns, cellWidth, rowStep: (cellWidth * THUMBNAIL.height) / THUMBNAIL.width + CAPTION_HEIGHT + GAP };
}

/** Indexes of the cells in the rows that `top` to `bottom` touches. Both are measured from the grid's top. */
export function cellsBetween({ columns, rowStep }: GridLayout, count: number, top: number, bottom: number): [from: number, to: number] {
  const from = Math.max(0, Math.floor(top / rowStep)) * columns;
  const to = Math.max(0, Math.ceil(bottom / rowStep)) * columns;
  return [Math.min(count, from), Math.min(count, to)];
}
