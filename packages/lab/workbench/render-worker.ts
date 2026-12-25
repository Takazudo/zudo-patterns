import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import type { CoreRuntime } from '../src/load-pattern.ts';
import { pickPattern } from '../src/pick-pattern.ts';
import { isBlank, isOpaque, pixelsEqual } from '../src/pixels.ts';
import { ShaderError, colorSchemeOf } from './gpu-inputs.ts';
import { GpuRenderer } from './gpu-renderer.ts';
import type { Recipe } from './recipe.ts';

export interface FrameCheck {
  deterministic: boolean;
  opaque: boolean;
  visible: boolean;
}
/** `check` draws on the CPU twice and compares. */
export type RenderMode = 'cpu' | 'check' | 'gpu';
export interface RenderRequest {
  id: number;
  recipe: Recipe;
  mode: RenderMode;
}
export type RenderResponse =
  | { id: number; bitmap: ImageBitmap; renderMs: number; check?: FrameCheck }
  | { id: number; error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<RenderRequest>) => void) | null;
  postMessage(message: RenderResponse, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

type PatternModule = CoreRuntime & { patternModule: Record<string, unknown> };
const modules = new Map<string, { pattern: PatternGenerator; core: CoreRuntime }>();

async function load(slug: string) {
  const known = modules.get(slug);
  if (known) return known;
  const { patternModule, ...core } = (await import(`/modules/${slug}.js`)) as PatternModule;
  const loaded = { pattern: pickPattern(patternModule, slug), core };
  modules.set(slug, loaded);
  return loaded;
}

type Loaded = Awaited<ReturnType<typeof load>>;

/** The value of every control: pins first, then what the seed gives. */
function paramsFor({ pattern, core }: Loaded, recipe: Recipe): Record<string, number> {
  const paramDefs = pattern.paramDefs ?? [];
  const seed = core.hashString(recipe.seed);
  const seeded = core.getEffectiveParams(seed, paramDefs, core.createRandom, core.getStaticParamKeys(paramDefs));
  return { ...seeded, ...recipe.params };
}

function render(ctx: OffscreenCanvasRenderingContext2D, loaded: Loaded, recipe: Recipe) {
  const { pattern, core } = loaded;
  const { width, height, timeSec } = recipe;
  // Setting the size also clears the clip, the transform and all other context state.
  ctx.canvas.width = width;
  ctx.canvas.height = height;
  const params = paramsFor(loaded, recipe);
  const started = performance.now();
  pattern.generate(ctx as unknown as CanvasRenderingContext2D, {
    width,
    height,
    rand: core.createRandom(core.hashString(recipe.seed)),
    colorScheme: colorSchemeOf(recipe),
    params,
    ...(pattern.animatable && { timeSec, frameIndex: Math.floor(timeSec * pattern.animatable.defaultFps + 1e-9) }),
  });
  const pixels = () => ctx.getImageData(0, 0, width, height).data;
  return { renderMs: performance.now() - started, pixels };
}

/** Only Chromium puts the message at the start of the stack. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error instanceof ShaderError) return error.message;
  const { message, stack = '' } = error;
  return stack.includes(message) ? stack : `${message}\n${stack}`;
}

let gpu: GpuRenderer | undefined;

scope.onmessage = async ({ data: { id, recipe, mode } }) => {
  try {
    const loaded = await load(recipe.pattern);
    if (mode === 'gpu') {
      gpu ??= new GpuRenderer();
      const { bitmap, renderMs } = await gpu.render(loaded.pattern, recipe, paramsFor(loaded, recipe));
      return scope.postMessage({ id, bitmap, renderMs }, [bitmap]);
    }
    const canvas = new OffscreenCanvas(recipe.width, recipe.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser has no 2D canvas in workers.');
    const { renderMs, pixels } = render(ctx, loaded, recipe);
    let result: FrameCheck | undefined;
    if (mode === 'check') {
      const first = pixels();
      const second = render(ctx, loaded, recipe).pixels();
      result = {
        deterministic: pixelsEqual(first, second),
        opaque: isOpaque(first),
        visible: !isBlank(first, recipe.palette[0]),
      };
    }
    const bitmap = canvas.transferToImageBitmap();
    // The canvas gets new pixels in exchange, and the worker would hold them until it collects garbage.
    canvas.width = canvas.height = 0;
    scope.postMessage({ id, bitmap, renderMs, check: result }, [bitmap]);
  } catch (error) {
    scope.postMessage({ id, error: describeError(error) });
  }
};
