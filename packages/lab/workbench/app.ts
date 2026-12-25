import type { ParamDef } from '@takazudo/zudo-patterns-sdk';
import type { CheckResult } from '../src/checks.ts';
import { DARK, LIGHT, TWO_COLORS, TWO_COLORS_DARK } from '../src/palettes.ts';
import { $, copyText, download, h, messageOf, paint, showDialog, toast } from './dom.ts';
import { gridEntries } from './grid-model.ts';
import { PatternGrid } from './grid.ts';
import type { Catalog, PatternInfo, SourceText } from './protocol.ts';
import {
  MAX_COLORS,
  effectiveParams,
  fitRecipe,
  parseRecipe,
  pinnableValue,
  recipeKey,
  type Recipe,
} from './recipe.ts';
import type { FrameCheck } from './render-worker.ts';
import { VIEWS, filterPatterns, parseRoute, patternHref, type Route } from './routes.ts';
import { bindSidebar, revealSidebar } from './sidebar.ts';
import { SITE_LABEL } from './site.ts';
import { Workspace, type Fixture } from './store.ts';
import { RenderClient, isAbort } from './worker-client.ts';

const PALETTES = [LIGHT, DARK, TWO_COLORS, TWO_COLORS_DARK];
const NEW_COLOR = '#888888';
const SEED_SHEET_SIZE = 6;
const THUMBNAIL_WIDTH = 480;

type LabRun = { state: 'running' } | { state: 'done'; results: CheckResult[] } | { state: 'error'; message: string };

const previewClient = new RenderClient();
/** Seed sheet, reference A and picture checks. They must not replace the live preview's requests. */
const utilityClient = new RenderClient();
const gpuClient = new RenderClient();
const workspace = new Workspace(localStorage);
const infos = new Map<string, PatternInfo>();
const labRuns = new Map<string, LabRun>();
const grid = new PatternGrid((slug, look) => (openedFrom = { slug, look }));
let changedSlugs: string[] = [];
/** All patterns of the published site. A static host cannot say why it has no file. */
let publishedSlugs: ReadonlySet<string> | null = null;
let route: Route = { page: 'index' };
let info: PatternInfo;
let recipe: Recipe;
let frameCheck: { key: string; check?: FrameCheck; error?: string } | null = null;
/** One picture, a saved fixture beside it, or the GPU version beside it. */
let stage: 'single' | 'compare' | 'gpu' = 'single';
/** Seed and palette of the grid cell that was clicked, for the next page. */
let openedFrom: { slug: string; look: Pick<Recipe, 'seed' | 'palette'> } | null = null;
let playing = false;
let playFrame = 0;
/** Goes up whenever the page moves on, so late answers can be dropped. */
let visit = 0;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error((SITE_LABEL === undefined && (await response.text())) || `Loading ${url} failed (${response.status}).`);
  return (await response.json()) as T;
}

const STORAGE_FULL = 'This browser refused to store it. Delete fixtures, or save JSON files.';

function save(): void {
  clearTimeout(saveTimer);
  if (!workspace.save()) toast(STORAGE_FULL);
}

const defaultRecipe = (slug: string): Recipe => ({
  schemaVersion: 1,
  pattern: slug,
  seed: 'lab-one',
  width: 1200,
  height: 630,
  palette: [...LIGHT.colors],
  params: {},
  timeSec: 0,
});

const listed = (): PatternInfo[] =>
  [...new Set([...changedSlugs, ...workspace.opened, ...(route.page === 'pattern' ? [route.slug] : [])])].flatMap((slug) => infos.get(slug) ?? []);
const fixturesHere = (): Fixture[] => workspace.fixtures.filter((fixture) => fixture.recipe.pattern === info.slug);

// --- File list -------------------------------------------------------------

function labLabel(slug: string): { text: string; tone: string } {
  const run = labRuns.get(slug);
  if (!run) return { text: 'Not run', tone: '' };
  if (run.state === 'running') return { text: 'Running…', tone: '' };
  if (run.state === 'error') return { text: 'Did not finish', tone: 'fail' };
  const failed = run.results.filter(({ status }) => status === 'fail').length;
  const warned = run.results.filter(({ status }) => status === 'warn').length;
  if (failed > 0) return { text: `${failed} failed`, tone: 'fail' };
  return warned > 0 ? { text: `${warned} to look at`, tone: 'stale' } : { text: 'Passed', tone: 'pass' };
}

function renderTree(): void {
  const current = route.page === 'pattern' ? route.slug : null;
  const items = filterPatterns(listed(), { query: $<HTMLInputElement>('search').value });
  $('count').textContent = String(listed().length);
  $('pattern-list').replaceChildren(
    ...items.map(({ slug }) =>
      h(
        'a',
        {
          href: patternHref(slug),
          className: `pattern-item${slug === current ? ' active' : ''}`,
          aria: slug === current ? { current: 'page' } : {},
        },
        h('span', { className: 'file-icon', aria: { hidden: 'true' } }, 'TS'),
        h('span', { className: 'file-label' }, slug),
      ),
    ),
    ...(items.length === 0 ? [h('span', { className: 'no-files' }, 'No files')] : []),
  );
  $('index-link').classList.toggle('active', route.page === 'index');
  $('grid-link').classList.toggle('active', route.page === 'grid');
}

function renderInventory(): void {
  const all = listed();
  const items = filterPatterns(all, {
    query: $<HTMLInputElement>('search').value,
    kind: $<HTMLSelectElement>('kind-filter').value,
    state: $<HTMLSelectElement>('state-filter').value,
  });
  $('inventory-summary').replaceChildren(
    h('strong', {}, `${all.length} ${all.length === 1 ? 'pattern' : 'patterns'}`),
    ` · ${all.filter(({ registered }) => !registered).length} not registered yet`,
  );
  $('inventory').replaceChildren(
    ...items.map((item) => {
      const lab = labLabel(item.slug);
      return h(
        'tr',
        {},
        h(
          'td',
          {},
          h('a', { className: 'table-pattern', href: patternHref(item.slug) }, item.slug),
          h('code', { className: 'table-source' }, item.sourcePath),
        ),
        h('td', {}, h('span', { className: 'kind-label' }, item.animatable ? 'Animated' : 'Static')),
        h('td', {}, h('span', { className: 'param-total' }, String(item.paramDefs.length))),
        h(
          'td',
          {},
          item.error
            ? h('span', { className: 'check-state fail' }, 'Does not load')
            : h(
                'span',
                { className: `status-label${item.registered ? '' : ' draft'}` },
                item.registered ? 'Registered' : 'Not registered',
              ),
        ),
        h('td', { data: { labOnly: '' } }, h('a', { className: `check-state ${lab.tone}`, href: patternHref(item.slug, 'checks') }, lab.text)),
      );
    }),
  );
  $('empty-list').hidden = items.length > 0;
}

// --- Preview ---------------------------------------------------------------

function showResolvedInputs(): void {
  const resolved = { ...recipe, params: effectiveParams(info.paramDefs, recipe) };
  $('resolved-json').textContent = JSON.stringify(resolved, null, 2);
}

function showScale(): void {
  const canvas = $<HTMLCanvasElement>('preview');
  const shown = canvas.getBoundingClientRect().width;
  $('display-scale').textContent = shown ? `Shown at ${Math.round((shown / canvas.width) * 100)}%` : '';
}

function showDrawError(message: string): void {
  setPlaying(false);
  $('render-error').textContent = message;
  $('render-error').hidden = false;
  $('render-status').textContent = 'Drawing failed';
}

async function draw(): Promise<void> {
  // A file that does not load has no controls. Storing the inputs now would lose the pins.
  if (info.error) return showDrawError(info.error);
  workspace.setRecipe(recipe);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 200);
  showResolvedInputs();
  renderCheckBadge();
  if (route.page !== 'pattern' || route.view !== 'preview') return;
  if (stage === 'gpu') void drawGpu();
  const current = visit;
  const canvas = $<HTMLCanvasElement>('preview');
  $('render-status').textContent = 'Drawing…';
  try {
    const { bitmap, renderMs } = await previewClient.request(recipe);
    if (current !== visit) return bitmap.close();
    paint(canvas, bitmap);
    canvas.dataset.pictures = String(Number(canvas.dataset.pictures ?? 0) + 1);
    $('render-error').hidden = true;
    $('render-status').textContent = 'Drawn';
    $('dimensions').textContent = `${canvas.width} × ${canvas.height}`;
    $('timing').textContent = `${renderMs.toFixed(1)} ms in a Canvas 2D worker`;
    showScale();
  } catch (error) {
    if (isAbort(error) || current !== visit) return;
    showDrawError(messageOf(error));
  }
}

async function drawGpu(): Promise<void> {
  const current = visit;
  const failure = $('gpu-error');
  try {
    const { bitmap, renderMs } = await gpuClient.request(recipe, 'gpu');
    if (current !== visit) return bitmap.close();
    paint($<HTMLCanvasElement>('gpu-canvas'), bitmap);
    $('gpu-canvas').hidden = false;
    failure.hidden = true;
    $('gpu-timing').textContent = `${renderMs.toFixed(1)} ms`;
  } catch (error) {
    if (isAbort(error) || current !== visit) return;
    // An old picture next to an error would look like the result.
    $('gpu-canvas').hidden = true;
    $('gpu-timing').textContent = '';
    failure.textContent = messageOf(error);
    failure.hidden = false;
  }
}

function showTime(): void {
  $<HTMLInputElement>('time').value = String(recipe.timeSec);
  $('time-label').textContent = `${recipe.timeSec.toFixed(2)} s`;
}

function setPlaying(on: boolean): void {
  const { animatable } = info;
  playing = on && animatable !== undefined;
  cancelAnimationFrame(playFrame);
  $('play').textContent = playing ? 'Ⅱ Pause' : '▶ Play';
  if (!playing || !animatable) return;
  const duration = animatable.defaultDurationMs / 1000;
  const frameMs = 1000 / animatable.defaultFps;
  const startedAt = performance.now() - recipe.timeSec * 1000;
  let lastFrame = 0;
  const tick = (now: number) => {
    if (!playing) return;
    const elapsed = Math.max(0, (now - startedAt) / 1000);
    const ended = !animatable.loopable && elapsed >= duration;
    if (ended || (now - lastFrame >= frameMs && !previewClient.busy && !gpuClient.busy)) {
      lastFrame = now;
      recipe.timeSec = ended ? duration : elapsed % duration;
      showTime();
      void draw();
    }
    if (ended) setPlaying(false);
    else playFrame = requestAnimationFrame(tick);
  };
  playFrame = requestAnimationFrame(tick);
}

const GPU_KEY = 'pattern-lab-gpu';

/** The GPU version stays open when a saved shader file reloads the page. */
function gpuWasOpen(slug: string): boolean {
  try {
    return sessionStorage.getItem(GPU_KEY) === slug;
  } catch {
    return false;
  }
}

function setStage(next: typeof stage): void {
  stage = next;
  try {
    if (stage === 'gpu') sessionStorage.setItem(GPU_KEY, info.slug);
    else sessionStorage.removeItem(GPU_KEY);
  } catch {
    // Storage can be blocked. The GPU version then closes on a reload.
  }
  if (stage === 'gpu') void drawGpu();
  else gpuClient.dispose();
  void drawReference();
}

async function drawReference(): Promise<void> {
  const fixtures = fixturesHere();
  if (stage === 'compare' && fixtures.length === 0) stage = 'single';
  $('compare-pane').hidden = stage !== 'compare';
  $('gpu-pane').hidden = stage !== 'gpu';
  $('live-label').hidden = stage === 'single';
  $('live-label').replaceChildren(
    ...(stage === 'gpu' ? ['CPU ', h('span', {}, 'generate()')] : ['B ', h('span', {}, 'Current inputs')]),
  );
  $('stage').classList.toggle('compare', stage !== 'single');
  for (const mode of ['single', 'compare', 'gpu'] as const) {
    $(`${mode}-mode`).classList.toggle('active', stage === mode);
    $(`${mode}-mode`).setAttribute('aria-pressed', String(stage === mode));
  }
  showScale();
  if (stage !== 'compare') return;
  const select = $<HTMLSelectElement>('compare-fixture');
  const chosen = fixtures.find(({ id }) => id === select.value) ?? fixtures[0];
  select.replaceChildren(
    ...fixtures.map(({ id, recipe: saved }) => h('option', { value: id, selected: id === chosen.id }, saved.seed)),
  );
  const current = visit;
  try {
    const { bitmap } = await utilityClient.request(chosen.recipe);
    if (current === visit && select.value === chosen.id) paint($<HTMLCanvasElement>('compare-canvas'), bitmap);
    else bitmap.close();
  } catch (error) {
    if (!isAbort(error)) toast(messageOf(error));
  }
}

// --- Inputs ----------------------------------------------------------------

const formatValue = (def: ParamDef, value: number): string => {
  if (def.type === 'toggle') return value ? 'On' : 'Off';
  if (def.type === 'select') return def.options.find((option) => option.value === value)?.label ?? String(value);
  return String(Number(value.toFixed(3)));
};

function paramRow(def: ParamDef, value: number): HTMLElement {
  const id = `param-${def.key}`;
  const output = h('output', {}, formatValue(def, value));
  const pin = h('input', { type: 'checkbox', checked: Object.hasOwn(recipe.params, def.key) });
  pin.setAttribute('aria-label', `Keep ${def.label} when the seed changes`);
  const setValue = (next: number) => {
    recipe.params[def.key] = next;
    pin.checked = true;
    output.textContent = formatValue(def, next);
    void draw();
  };
  let control: HTMLInputElement | HTMLSelectElement;
  if (def.type === 'select') {
    control = h(
      'select',
      { id },
      ...def.options.map((option) =>
        h('option', { value: String(option.value), selected: option.value === value }, option.label),
      ),
    );
    control.onchange = () => setValue(Number(control.value));
  } else if (def.type === 'toggle') {
    const box = h('input', { id, type: 'checkbox', className: 'toggle', checked: value === 1 });
    box.onchange = () => setValue(box.checked ? 1 : 0);
    control = box;
  } else {
    // The limits must be set before the value, or the browser clamps the value to 0-100.
    const { min, max, step } = def;
    control = h('input', { id, type: 'range', min: String(min), max: String(max), step: String(step) });
    control.value = String(value);
    control.oninput = () => setValue(Number(control.value));
  }
  pin.onchange = () => {
    if (pin.checked) recipe.params[def.key] = pinnableValue(def, effectiveParams(info.paramDefs, recipe)[def.key]);
    else delete recipe.params[def.key];
    renderParams();
    void draw();
  };
  return h(
    'div',
    { className: 'param' },
    h(
      'div',
      { className: 'param-head' },
      h('label', { htmlFor: id }, def.label, h('code', { className: 'param-key' }, def.key)),
      h('div', { className: 'param-number' }, output, h('label', { className: 'pin' }, pin, 'FIX')),
    ),
    h('div', { className: 'param-bottom' }, control),
  );
}

function renderParams(): void {
  const values = effectiveParams(info.paramDefs, recipe);
  const rows = (advanced: boolean) =>
    info.paramDefs.filter((def) => Boolean(def.advanced) === advanced).map((def) => paramRow(def, values[def.key]));
  const advanced = rows(true);
  $('params').replaceChildren(...rows(false));
  $('advanced-params').replaceChildren(...advanced);
  $('advanced').hidden = advanced.length === 0;
}

function renderPalette(): void {
  const preset = PALETTES.find(({ colors }) => colors.join() === recipe.palette.join());
  $<HTMLSelectElement>('palette-preset').value = preset?.id ?? 'custom';
  $('swatches').replaceChildren(
    ...recipe.palette.map((color, i) => {
      const input = h('input', { type: 'color', value: color });
      const name = i === 0 ? 'Background' : `Colour ${i}`;
      input.setAttribute('aria-label', name);
      input.oninput = () => {
        recipe.palette[i] = input.value;
        $<HTMLSelectElement>('palette-preset').value = 'custom';
        void draw();
      };
      return h('label', { className: 'swatch', title: name }, input);
    }),
  );
  $('palette-count').textContent = `${recipe.palette.length} colours, background first`;
  $<HTMLButtonElement>('add-color').disabled = recipe.palette.length >= MAX_COLORS;
  $<HTMLButtonElement>('remove-color').disabled = recipe.palette.length <= 2;
}

function renderSize(custom = false): void {
  const select = $<HTMLSelectElement>('size');
  const preset = `${recipe.width},${recipe.height}`;
  const known = !custom && [...select.options].some(({ value }) => value === preset);
  select.value = known ? preset : 'custom';
  $('custom-size').hidden = known;
  $<HTMLInputElement>('width').value = String(recipe.width);
  $<HTMLInputElement>('height').value = String(recipe.height);
}

function renderInputs(): void {
  $<HTMLInputElement>('seed').value = recipe.seed;
  const { animatable } = info;
  $('animation').hidden = !animatable;
  if (animatable) {
    $<HTMLInputElement>('time').max = String(animatable.defaultDurationMs / 1000);
    $<HTMLInputElement>('time').step = String(1 / animatable.defaultFps);
    showTime();
  }
  renderSize();
  renderPalette();
  renderParams();
}

function changeInputs(change: Partial<Recipe>): void {
  Object.assign(recipe, change);
  renderInputs();
  void draw();
}

// --- Source ----------------------------------------------------------------

let sources: SourceText[] = [];

function showSourceFile(): void {
  const file = sources.find(({ path }) => path === $<HTMLSelectElement>('source-file').value);
  $('source-code').replaceChildren(
    ...(file?.content ?? '').split('\n').map((line) => h('span', { className: 'source-line' }, line || ' ')),
  );
}

async function renderSource(): Promise<void> {
  const current = visit;
  sources = [];
  $('source-file').replaceChildren();
  $('source-code').textContent = 'Loading…';
  try {
    const loaded = await getJson<SourceText[]>(`/api/sources/${info.slug}.json`);
    if (current !== visit) return;
    sources = loaded;
    $('source-file').replaceChildren(...sources.map(({ path }) => h('option', { value: path }, path)));
    showSourceFile();
  } catch (error) {
    if (current === visit) $('source-code').textContent = messageOf(error);
  }
}

// --- Checks ----------------------------------------------------------------

function renderCheckBadge(): void {
  $('checks-count').textContent = labRuns.has(info.slug) ? labLabel(info.slug).text : '—';
}

function checkRow(name: string, detail: string, status: string): HTMLElement {
  const tone = { pass: 'pass', fail: 'fail', warn: 'warn' }[status] ?? '';
  return h(
    'div',
    { className: 'check-row' },
    h('div', {}, h('strong', {}, name), h('p', {}, detail)),
    h('span', { className: `check-pill ${tone}` }, status.toUpperCase()),
  );
}

function renderChecks(): void {
  renderCheckBadge();
  const run = labRuns.get(info.slug);
  $<HTMLButtonElement>('run-lab').disabled = run?.state === 'running';
  const lab = $('lab-result');
  if (!run) lab.replaceChildren(h('p', { className: 'check-result-note' }, 'Not run yet.'));
  else if (run.state === 'running') lab.replaceChildren(h('p', { className: 'check-result-note' }, 'Running…'));
  else if (run.state === 'error') lab.replaceChildren(h('pre', { className: 'check-error' }, run.message));
  else
    lab.replaceChildren(
      h('div', { className: 'checks-grid' }, ...run.results.map(({ id, detail, status }) => checkRow(id, detail, status))),
    );

  $('check-context').textContent = `Seed ${recipe.seed}, ${recipe.width} × ${recipe.height}, with your current inputs.`;
  const frame = frameCheck?.key === recipeKey(recipe) ? frameCheck : null;
  if (frame?.error) return $('frame-result').replaceChildren(h('pre', { className: 'check-error' }, frame.error));
  const status = (passed?: boolean) => (passed === undefined ? 'not run' : passed ? 'pass' : 'fail');
  $('frame-result').replaceChildren(
    h(
      'div',
      { className: 'checks-grid' },
      checkRow('Same picture twice', 'Drawing it again gives identical pixels.', status(frame?.check?.deterministic)),
      checkRow('Opaque', 'No pixel is transparent.', status(frame?.check?.opaque)),
      checkRow('Visible', 'There is more than the background colour.', status(frame?.check?.visible)),
    ),
  );
}

async function runLabChecks(): Promise<void> {
  const { slug } = info;
  const show = () => {
    if (route.page === 'index') renderInventory();
    if (route.page === 'pattern' && info.slug === slug) renderChecks();
  };
  labRuns.set(slug, { state: 'running' });
  show();
  try {
    labRuns.set(slug, { state: 'done', results: await getJson<CheckResult[]>(`/api/checks/${slug}`) });
  } catch (error) {
    labRuns.set(slug, { state: 'error', message: messageOf(error) });
  }
  show();
}

async function runFrameCheck(): Promise<void> {
  const button = $<HTMLButtonElement>('run-frame');
  const current = visit;
  const key = recipeKey(recipe);
  button.disabled = true;
  try {
    const { bitmap, check } = await utilityClient.request(recipe, 'check');
    bitmap.close();
    if (current === visit) frameCheck = { key, check };
  } catch (error) {
    if (current === visit && !isAbort(error)) frameCheck = { key, error: messageOf(error) };
  } finally {
    button.disabled = false;
  }
  if (current === visit) renderChecks();
}

// --- Fixtures --------------------------------------------------------------

async function snapshot(client: RenderClient, source: Recipe, maxWidth = Infinity): Promise<HTMLCanvasElement> {
  const canvas = h('canvas');
  const { bitmap } = await client.request(source);
  paint(canvas, bitmap, Math.min(1, maxWidth / bitmap.width));
  return canvas;
}

/** For pictures that must be finished even when the page moves on. */
async function snapshotToKeep(source: Recipe, maxWidth?: number): Promise<HTMLCanvasElement> {
  const client = new RenderClient();
  try {
    return await snapshot(client, source, maxWidth);
  } finally {
    client.dispose();
  }
}

function restore(saved: Recipe): void {
  const fitted = fitRecipe(saved, info.paramDefs);
  if (fitted.dropped.length > 0) toast(`Restored without pins that no longer fit: ${fitted.dropped.join(', ')}`);
  recipe = fitted.recipe;
  workspace.setRecipe(recipe);
  save();
  if (route.page === 'pattern' && route.view === 'preview') changeInputs({});
  else location.hash = patternHref(saved.pattern);
}

const downloadRecipe = (source: Recipe): void =>
  download(
    new Blob([`${JSON.stringify(source, null, 2)}\n`], { type: 'application/json' }),
    `${source.pattern}-${source.seed.replace(/[^\w-]/g, '_')}.recipe.json`,
  );

async function saveFixture(): Promise<void> {
  const saved = structuredClone(recipe);
  try {
    const thumbnail = (await snapshotToKeep(saved, THUMBNAIL_WIDTH)).toDataURL('image/png');
    if (!workspace.addFixture({ id: crypto.randomUUID(), recipe: saved, thumbnail })) return toast(STORAGE_FULL);
    if (route.page === 'pattern' && info.slug === saved.pattern) renderFixtures();
    toast('Saved under Fixtures.');
  } catch (error) {
    toast(messageOf(error));
  }
}

function renderFixtures(): void {
  const fixtures = fixturesHere();
  $('fixture-count').textContent = String(fixtures.length);
  $<HTMLButtonElement>('compare-mode').disabled = fixtures.length === 0;
  $('compare-mode').title = fixtures.length === 0 ? 'Save a fixture first. It becomes picture A.' : '';
  if (fixtures.length === 0) {
    $('fixture-list').replaceChildren(
      h('div', { className: 'empty-state' }, h('h2', {}, 'No fixtures yet'), h('p', {}, 'Save inputs you want to see again or compare with.')),
    );
    return;
  }
  $('fixture-list').replaceChildren(
    ...fixtures.map(({ id, recipe: saved, thumbnail }) =>
      h(
        'div',
        { className: 'candidate' },
        h('img', { src: thumbnail, alt: '' }),
        h(
          'div',
          { className: 'candidate-info' },
          h('strong', {}, saved.seed),
          h('small', {}, `${saved.width} × ${saved.height} · ${saved.palette.length} colours · ${Object.keys(saved.params).length} pins`),
        ),
        h(
          'div',
          { className: 'candidate-actions' },
          h('button', { onclick: () => restore(saved) }, 'Restore'),
          h('button', { onclick: () => downloadRecipe(saved) }, 'JSON ↓'),
          h(
            'button',
            {
              ariaLabel: `Delete fixture ${saved.seed}`,
              onclick: () => {
                if (!workspace.removeFixture(id)) toast(STORAGE_FULL);
                renderFixtures();
              },
            },
            'Delete',
          ),
        ),
      ),
    ),
  );
}

async function renderSeedSheet(): Promise<void> {
  const current = visit;
  const button = $<HTMLButtonElement>('seed-grid');
  const sheet = $('seed-sheet');
  button.disabled = true;
  sheet.hidden = false;
  sheet.replaceChildren();
  try {
    for (let i = 1; i <= SEED_SHEET_SIZE; i++) {
      const variant = { ...structuredClone(recipe), seed: `${recipe.seed}-${i}` };
      const canvas = await snapshot(utilityClient, variant, THUMBNAIL_WIDTH);
      if (current !== visit) return;
      sheet.append(h('button', { onclick: () => restore(variant) }, canvas, h('span', {}, variant.seed)));
    }
  } catch (error) {
    if (!isAbort(error)) toast(messageOf(error));
  } finally {
    button.disabled = false;
  }
}

// --- Pages -----------------------------------------------------------------

function showPage(page: Route['page']): void {
  $('grid-page').hidden = page !== 'grid';
  $('index-page').hidden = page !== 'index';
  $('detail-page').hidden = page !== 'pattern';
  $('missing-page').hidden = page !== 'missing';
}

function showMissing(reason: string): void {
  $('missing-reason').textContent = reason;
  showPage('missing');
}

/** Opening a pattern by name puts it in the list. Looking around in the grid does not. */
async function findInfo(slug: string, remember = true): Promise<PatternInfo> {
  const known = infos.get(slug);
  if (known) return known;
  if (publishedSlugs && !publishedSlugs.has(slug)) throw new Error(`This site has no pattern named "${slug}".`);
  const found = await getJson<PatternInfo>(`/api/patterns/${slug}.json`);
  infos.set(slug, found);
  if (remember && !workspace.opened.includes(slug)) workspace.open(slug);
  return found;
}

async function renderRoute(): Promise<void> {
  if (info) setPlaying(false);
  const current = ++visit;
  previewClient.dispose();
  utilityClient.dispose();
  gpuClient.dispose();
  stage = 'single';
  const clicked = openedFrom;
  openedFrom = null;
  $('seed-sheet').hidden = true;
  const before = route;
  route = parseRoute(location.hash);
  if (route.page !== 'grid') grid.hide();
  if (route.page !== 'pattern') {
    renderTree();
    document.title = 'zudo-patterns';
    if (route.page === 'missing') return showMissing('This address does not belong to a pattern.');
    if (route.page === 'grid') {
      showPage('grid');
      return grid.show();
    }
    showPage('index');
    return renderInventory();
  }
  const { slug, view } = route;
  let found: PatternInfo;
  try {
    found = await findInfo(slug, clicked?.slug !== slug);
  } catch (error) {
    if (current === visit) showMissing(messageOf(error));
    return;
  }
  if (current !== visit) return;
  info = found;
  recipe = workspace.recipeFor(info) ?? defaultRecipe(slug);
  if (clicked?.slug === slug) recipe = { ...recipe, ...structuredClone(clicked.look) };
  if (info.gpu && gpuWasOpen(slug)) stage = 'gpu';
  renderTree();
  showPage('pattern');
  if (before.page === 'grid') scrollTo(0, 0);
  document.title = `${slug} · zudo-patterns`;
  $('title').textContent = info.displayName;
  $('detail-crumb').textContent = slug;
  $('description').textContent = info.description;
  $('source-path').textContent = info.sourcePath;
  $('kind').textContent = info.animatable ? `Animated${info.gpu ? ', with a GPU version' : ''}` : 'Static';
  $('registered').textContent = info.registered ? 'Registered' : 'Not registered';
  $('param-count').textContent = `${info.paramDefs.length} controls`;
  for (const name of VIEWS) {
    const tab = document.querySelector<HTMLAnchorElement>(`[data-view="${name}"]`);
    if (!tab) throw new Error(`index.html has no ${name} tab`);
    tab.href = patternHref(slug, name);
    tab.classList.toggle('active', name === view);
    if (name === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
    $(`${name}-panel`).hidden = name !== view;
  }
  $('gpu-mode').hidden = !info.gpu;
  $('render-error').hidden = true;
  renderInputs();
  renderFixtures();
  void drawReference();
  if (view === 'source') void renderSource();
  if (view === 'checks') renderChecks();
  void draw();
}

function openBySlug(slug: string): void {
  location.hash = patternHref(slug.trim());
}

function showCommands(): void {
  const block = (title: string, code: string, note: string) => [h('h3', {}, title), h('pre', {}, code), h('p', {}, note)];
  showDialog(
    'Commands',
    ...block('Start a pattern', 'pnpm new <slug>', 'Creates the source file. It appears here at once.'),
    ...block('Contact sheet', 'pnpm sheet <slug> --compare <other>', 'Writes one PNG with seeds, palettes, sizes and granularity steps.'),
    ...block('Checks', 'pnpm check <slug> --mono --wide --fuzz', 'Runs the lab checks and exits with an error when one fails. The three options add slower ones: foreign colours, banner speed, odd sizes.'),
  );
}

function showNewPattern(): void {
  const input = h('input', { type: 'text', value: 'my-pattern', spellcheck: false });
  const command = h('pre');
  const copy = h('button', { className: 'command-copy', onclick: () => void copyText(command.textContent ?? '') }, 'Copy command');
  input.oninput = () => {
    const valid = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(input.value);
    command.textContent = valid ? `pnpm new ${input.value}` : 'Use lowercase words joined by hyphens.';
    copy.disabled = !valid;
  };
  showDialog('New pattern', h('p', {}, 'Run this in the repository. The file then appears in the list.'), h('label', {}, 'Slug', input), command, copy);
  input.dispatchEvent(new Event('input'));
}

// --- Events ----------------------------------------------------------------

const onClick = (id: string, handler: () => unknown): void => {
  $(id).onclick = () => void handler();
};

function bindEvents(): void {
  const search = $<HTMLInputElement>('search');
  search.oninput = () => {
    renderTree();
    if (route.page === 'index') renderInventory();
  };
  $('kind-filter').onchange = $('state-filter').onchange = renderInventory;
  $<HTMLFormElement>('open-form').onsubmit = (event) => {
    event.preventDefault();
    openBySlug($<HTMLInputElement>('open-slug').value);
  };
  onClick('new-pattern', showNewPattern);
  onClick('help', showCommands);
  onClick('close-dialog', () => $<HTMLDialogElement>('dialog').close());
  onClick('skip-main', () => $('main').focus());
  onClick('copy-path', () => copyText(info.sourcePath));

  $('seed').oninput = () => {
    recipe.seed = $<HTMLInputElement>('seed').value;
    renderParams();
    void draw();
  };
  onClick('reroll', () => changeInputs({ seed: `lab-${Math.random().toString(36).slice(2, 8)}` }));
  onClick('unpin', () => changeInputs({ params: {} }));
  onClick('defaults', () =>
    changeInputs({ params: Object.fromEntries(info.paramDefs.map((def) => [def.key, def.defaultValue])) }),
  );
  onClick('reset-inputs', () => changeInputs(defaultRecipe(info.slug)));

  const preset = $<HTMLSelectElement>('palette-preset');
  preset.replaceChildren(
    ...PALETTES.map(({ id, label }) => h('option', { value: id }, label)),
    h('option', { value: 'custom', disabled: true }, 'Custom'),
  );
  preset.onchange = () => {
    const chosen = PALETTES.find(({ id }) => id === preset.value);
    if (chosen) changeInputs({ palette: [...chosen.colors] });
  };
  onClick('rotate-palette', () => {
    const [background, first, ...rest] = recipe.palette;
    changeInputs({ palette: [background, ...rest, first] });
  });
  onClick('add-color', () => changeInputs({ palette: [...recipe.palette, NEW_COLOR] }));
  onClick('remove-color', () => changeInputs({ palette: recipe.palette.slice(0, -1) }));

  $('size').onchange = () => {
    const { value } = $<HTMLSelectElement>('size');
    if (value === 'custom') return renderSize(true);
    const [width, height] = value.split(',').map(Number);
    changeInputs({ width, height });
  };
  onClick('apply-size', () => {
    const [width, height] = ['width', 'height'].map((id) => Number($<HTMLInputElement>(id).value));
    try {
      parseRecipe({ ...recipe, width, height });
      changeInputs({ width, height });
    } catch (error) {
      toast(messageOf(error));
    }
  });

  onClick('single-mode', () => setStage('single'));
  onClick('compare-mode', () => setStage('compare'));
  onClick('gpu-mode', () => setStage('gpu'));
  $('compare-fixture').onchange = () => void drawReference();
  onClick('save-fixture', saveFixture);
  onClick('save-fixture-panel', saveFixture);
  onClick('seed-grid', renderSeedSheet);
  onClick('export-png', async () => {
    const source = structuredClone(recipe);
    try {
      const canvas = await snapshotToKeep(source);
      canvas.toBlob((blob) => blob && download(blob, `${source.pattern}-${source.seed.replace(/[^\w-]/g, '_')}.png`));
    } catch (error) {
      toast(messageOf(error));
    }
  });

  onClick('play', () => setPlaying(!playing));
  const seek = (timeSec: number) => {
    setPlaying(false);
    recipe.timeSec = timeSec;
    showTime();
    void draw();
  };
  $('time').oninput = () => seek(Number($<HTMLInputElement>('time').value));
  onClick('reset-time', () => seek(0));

  onClick('save-recipe', () => downloadRecipe(recipe));
  const file = $<HTMLInputElement>('recipe-file');
  onClick('load-recipe', () => file.click());
  file.onchange = async () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (!chosen) return;
    try {
      const opened = parseRecipe(JSON.parse(await chosen.text()));
      const { slug, paramDefs } = await findInfo(opened.pattern);
      parseRecipe(opened, { slug, paramDefs });
      if (slug === info.slug) return restore(opened);
      workspace.setRecipe(opened);
      save();
      location.hash = patternHref(slug);
    } catch (error) {
      toast(messageOf(error));
    }
  };

  $('source-file').onchange = showSourceFile;
  onClick('copy-source', () => {
    const file = sources.find(({ path }) => path === $<HTMLSelectElement>('source-file').value);
    return file && copyText(file.content);
  });
  onClick('run-lab', runLabChecks);
  onClick('run-frame', runFrameCheck);

  addEventListener('hashchange', () => void renderRoute());
  addEventListener('resize', showScale);
  addEventListener('pagehide', save);
  addEventListener('keydown', (event) => {
    const typing = (event.target as HTMLElement).closest?.('input, textarea, select');
    if (event.key !== '/' || typing || event.metaKey || event.ctrlKey || event.altKey) return;
    if ($<HTMLDialogElement>('dialog').open) return;
    event.preventDefault();
    if (route.page === 'grid') return $('grid-query').focus();
    revealSidebar();
    search.focus();
  });
}

function followFileChanges(): void {
  const status = $('environment');
  const events = new EventSource('/api/events');
  let lost = false;
  events.onopen = () => {
    // Files may have changed while the server was away.
    if (lost) location.reload();
    status.textContent = 'Watching files';
    status.dataset.mode = 'watch';
  };
  events.onerror = () => {
    lost = true;
    status.textContent = 'Lab server stopped';
    status.dataset.mode = 'stopped';
  };
  events.onmessage = () => {
    save();
    location.reload();
  };
}

async function start(): Promise<void> {
  bindSidebar();
  bindEvents();
  if (SITE_LABEL === undefined) followFileChanges();
  else $('environment').textContent = SITE_LABEL;
  const catalog = await getJson<Catalog>('/api/catalog.json');
  changedSlugs = catalog.patterns.map(({ slug }) => slug);
  for (const pattern of catalog.patterns) infos.set(pattern.slug, pattern);
  if (SITE_LABEL !== undefined) publishedSlugs = new Set([...catalog.library, ...catalog.patterns].map(({ slug }) => slug));
  $('all-slugs').replaceChildren(...catalog.library.map(({ slug }) => h('option', { value: slug })));
  $('library-count').textContent = String(catalog.library.length);
  for (const id of ['list-error', 'grid-list-error']) {
    $(id).hidden = !catalog.listError;
    $(id).textContent = catalog.listError ? `Not everything could be listed: ${catalog.listError}` : '';
  }
  grid.setEntries(gridEntries(catalog.library, catalog.patterns), catalog.families);
  await renderRoute();
  const reopened = workspace.opened.filter((slug) => !infos.has(slug));
  await Promise.all(
    reopened.map((slug) =>
      findInfo(slug).catch(() => {
        workspace.forget(slug);
      }),
    ),
  );
  renderTree();
  if (route.page === 'index') renderInventory();
}

start().catch((error: unknown) => {
  showPage('index');
  $('list-error').hidden = false;
  $('list-error').textContent = messageOf(error);
});
