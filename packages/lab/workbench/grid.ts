import { DARK, LIGHT, TWO_COLORS, TWO_COLORS_DARK } from '../src/palettes.ts';
import { $, h } from './dom.ts';
import {
  GAP,
  THUMBNAIL,
  cellsBetween,
  filterGrid,
  gridLayout,
  type GridEntry,
  type GridFilter,
  type GridLayout,
} from './grid-model.ts';
import type { Recipe } from './recipe.ts';
import { patternHref } from './routes.ts';
import { SITE_LABEL } from './site.ts';
import { ThumbnailQueue, type Thumbnail } from './thumbnail-queue.ts';
import { RenderClient } from './worker-client.ts';

const PALETTES = [LIGHT, DARK, TWO_COLORS, TWO_COLORS_DARK];
const STATE_KEY = 'pattern-lab-grid';
/** Finished pictures to keep, so scrolling back does not draw them again. About half a megabyte each. */
const MAX_KEPT = 300;
const WORKERS = Math.max(1, Math.min(4, navigator.hardwareConcurrency - 1));

interface GridState extends GridFilter {
  seed: string;
  palette: string;
  scrollY: number;
}
const INITIAL: GridState = {
  query: '',
  family: 'all',
  kind: 'all',
  changedOnly: false,
  seed: 'lab-one',
  palette: LIGHT.id,
  scrollY: 0,
};

/** What the page showed before it reloaded itself. */
function restored(): GridState {
  try {
    return { ...INITIAL, ...(JSON.parse(sessionStorage.getItem(STATE_KEY) ?? '{}') as Partial<GridState>) };
  } catch {
    return { ...INITIAL };
  }
}

/** The start page: every pattern, drawn live. Only the cells on the screen exist and are drawn. */
export class PatternGrid {
  private readonly state = restored();
  private entries: readonly GridEntry[] = [];
  private shown: readonly GridEntry[] = [];
  private layout: GridLayout = gridLayout(1);
  private visible = false;
  private readonly cells = new Map<string, HTMLAnchorElement>();
  /** By slug, the longest unused one first. All belong to the current seed and palette. */
  private readonly finished = new Map<string, Thumbnail>();
  /** Goes up with every new seed or palette, so late pictures of the old one can be dropped. */
  private look = 0;
  private readonly queue = new ThumbnailQueue(
    Array.from({ length: WORKERS }, () => new RenderClient()),
    (key, thumbnail) => this.receive(key, thumbnail),
  );
  private readonly onOpen: (slug: string, look: Pick<Recipe, 'seed' | 'palette'>) => void;
  private frame = 0;

  constructor(onOpen: (slug: string, look: Pick<Recipe, 'seed' | 'palette'>) => void) {
    this.onOpen = onOpen;
    this.bindInputs();
    addEventListener('scroll', () => this.schedule(), { passive: true });
    addEventListener('pagehide', () => this.remember());
    new ResizeObserver(() => this.visible && this.arrange()).observe($('grid'));
  }

  setEntries(entries: readonly GridEntry[], families: readonly string[]): void {
    this.entries = entries;
    const noChanges = SITE_LABEL !== undefined && !entries.some(({ changed }) => changed);
    $('grid-changed-filter').hidden = noChanges;
    // The filter can be left on from an earlier state of the same preview.
    if (noChanges) $<HTMLInputElement>('grid-changed').checked = this.state.changedOnly = false;
    const unnamed = entries.some(({ family }) => family === '');
    $('grid-family').replaceChildren(
      h('option', { value: 'all' }, 'All families'),
      ...families.map((family) => h('option', { value: family }, family)),
      ...(unnamed ? [h('option', { value: '' }, 'No family yet')] : []),
    );
    if (!families.includes(this.state.family) && !(unnamed && this.state.family === '')) this.state.family = 'all';
    $<HTMLSelectElement>('grid-family').value = this.state.family;
    if (this.visible) this.applyFilter();
  }

  show(): void {
    this.visible = true;
    const { scrollY } = this.state;
    this.applyFilter();
    scrollTo(0, scrollY);
  }

  hide(): void {
    if (!this.visible) return;
    this.remember();
    this.visible = false;
    this.queue.want(new Map());
  }

  private remember(): void {
    if (!this.visible) return;
    this.state.scrollY = scrollY;
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify(this.state));
    } catch {
      // Storage can be blocked. The page then starts at the top after a reload.
    }
  }

  private bindInputs(): void {
    const { state } = this;
    const refilter = () => {
      scrollTo(0, 0);
      this.applyFilter();
    };
    const query = $<HTMLInputElement>('grid-query');
    query.value = state.query;
    query.oninput = () => {
      state.query = query.value;
      refilter();
    };
    const family = $<HTMLSelectElement>('grid-family');
    family.onchange = () => {
      state.family = family.value;
      refilter();
    };
    const kind = $<HTMLSelectElement>('grid-kind');
    kind.value = state.kind;
    kind.onchange = () => {
      state.kind = kind.value as GridState['kind'];
      refilter();
    };
    const changed = $<HTMLInputElement>('grid-changed');
    changed.checked = state.changedOnly;
    changed.onchange = () => {
      state.changedOnly = changed.checked;
      refilter();
    };
    const seed = $<HTMLInputElement>('grid-seed');
    seed.value = state.seed;
    let typing: ReturnType<typeof setTimeout> | undefined;
    seed.oninput = () => {
      // Right away, so that a cell clicked before the redraw opens with this seed.
      state.seed = seed.value;
      clearTimeout(typing);
      typing = setTimeout(() => this.redraw(), 250);
    };
    $('grid-reroll').onclick = () => {
      clearTimeout(typing);
      seed.value = state.seed = `lab-${Math.random().toString(36).slice(2, 8)}`;
      this.redraw();
    };
    const palette = $<HTMLSelectElement>('grid-palette');
    palette.replaceChildren(...PALETTES.map(({ id, label }) => h('option', { value: id }, label)));
    palette.value = state.palette;
    palette.onchange = () => {
      state.palette = palette.value;
      this.redraw();
    };
  }

  private colors(): string[] {
    return [...(PALETTES.find(({ id }) => id === this.state.palette) ?? LIGHT).colors];
  }

  private recipe(slug: string): Recipe {
    return { schemaVersion: 1, pattern: slug, seed: this.state.seed, ...THUMBNAIL, palette: this.colors(), params: {}, timeSec: 0 };
  }

  /** New seed or palette. The old pictures stay on the screen until the new ones arrive. */
  private redraw(): void {
    this.look++;
    for (const thumbnail of this.finished.values()) if ('bitmap' in thumbnail) thumbnail.bitmap.close();
    this.finished.clear();
    for (const cell of this.cells.values()) cell.dataset.state = 'waiting';
    this.update();
  }

  private applyFilter(): void {
    this.shown = filterGrid(this.entries, this.state);
    $('grid-empty').hidden = this.shown.length > 0;
    this.arrange();
  }

  private arrange(): void {
    const grid = $('grid');
    this.layout = gridLayout(grid.clientWidth);
    const rows = Math.ceil(this.shown.length / this.layout.columns);
    grid.style.height = `${Math.max(0, rows * this.layout.rowStep - GAP)}px`;
    this.update();
  }

  private schedule(): void {
    if (!this.visible || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.visible) this.update();
    });
  }

  /** Bring the cells and the queue in line with the scroll position. */
  private update(): void {
    const { layout, shown } = this;
    const top = -$('grid').getBoundingClientRect().top;
    const bottom = top + innerHeight;
    const [from, to] = cellsBetween(layout, shown.length, top - layout.rowStep, bottom + layout.rowStep);
    const present = shown.slice(from, to);
    const slugs = new Set(present.map(({ slug }) => slug));
    for (const [slug, cell] of this.cells) {
      // Removing the focused cell would throw keyboard users back to the top.
      if (slugs.has(slug) || cell === document.activeElement) continue;
      cell.remove();
      this.cells.delete(slug);
    }
    present.forEach((entry, i) => this.place(entry, from + i));
    const [first, last] = cellsBetween(layout, shown.length, top, bottom);
    const onScreen = shown.slice(first, last);
    const nearby = present.filter((entry) => !onScreen.includes(entry));
    this.queue.want(
      new Map(
        [...onScreen, ...nearby]
          .filter(({ slug }) => !this.finished.has(slug))
          .map(({ slug }) => [`${this.look}/${slug}`, this.recipe(slug)]),
      ),
    );
    this.showCount();
  }

  private place(entry: GridEntry, index: number): void {
    const { columns, cellWidth, rowStep } = this.layout;
    let cell = this.cells.get(entry.slug);
    if (!cell) {
      cell = this.createCell(entry);
      this.cells.set(entry.slug, cell);
      $('grid').append(cell);
      const known = this.finished.get(entry.slug);
      if (known) this.fill(cell, known);
    }
    cell.style.width = `${cellWidth}px`;
    cell.style.transform = `translate(${(index % columns) * (cellWidth + GAP)}px, ${Math.floor(index / columns) * rowStep}px)`;
  }

  private createCell({ slug, displayName, family, animated, changed }: GridEntry): HTMLAnchorElement {
    const cell = h(
      'a',
      { className: 'grid-cell', href: patternHref(slug), title: `${displayName} · ${family || 'No family yet'}`, data: { slug, state: 'waiting' } },
      h('span', { className: 'grid-picture' }, h('canvas', { ...THUMBNAIL }), h('span', { className: 'grid-error' })),
      h('span', { className: 'grid-name' }, slug),
      h(
        'span',
        { className: 'grid-meta' },
        h('span', { className: 'grid-family' }, family || 'No family yet'),
        ...(animated ? [h('span', { className: 'grid-tag' }, 'Animated')] : []),
        ...(changed ? [h('span', { className: 'grid-tag changed' }, 'Changed')] : []),
      ),
    );
    cell.onclick = (event) => {
      if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey)
        this.onOpen(slug, { seed: this.state.seed, palette: this.colors() });
    };
    return cell;
  }

  private receive(key: string, thumbnail: Thumbnail): void {
    const [look, slug] = key.split('/');
    if (Number(look) !== this.look) {
      if ('bitmap' in thumbnail) thumbnail.bitmap.close();
      return;
    }
    this.finished.set(slug, thumbnail);
    const cell = this.cells.get(slug);
    if (cell) this.fill(cell, thumbnail);
    for (const [old, picture] of this.finished) {
      if (this.finished.size <= MAX_KEPT) break;
      if (this.cells.has(old)) continue;
      if ('bitmap' in picture) picture.bitmap.close();
      this.finished.delete(old);
    }
    this.showCount();
  }

  private fill(cell: HTMLAnchorElement, thumbnail: Thumbnail): void {
    const [canvas] = cell.getElementsByTagName('canvas');
    if ('error' in thumbnail) {
      cell.dataset.state = 'error';
      cell.querySelector('.grid-error')?.replaceChildren(thumbnail.error.split('\n')[0]);
      return;
    }
    canvas.getContext('2d')?.drawImage(thumbnail.bitmap, 0, 0);
    cell.dataset.state = 'drawn';
  }

  private showCount(): void {
    const { entries, shown, queue } = this;
    const count = shown.length === entries.length ? `${entries.length} patterns` : `${shown.length} of ${entries.length} patterns`;
    $('grid-count').textContent = count;
    $('grid').setAttribute('aria-busy', String(queue.pending > 0));
  }
}
