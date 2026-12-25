import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import type { CoreRuntime } from '../src/load-pattern.ts';
import { pickPattern } from '../src/pick-pattern.ts';
import { isBlank, isOpaque, pixelsEqual } from '../src/pixels.ts';
import type { Recipe } from './recipe.ts';

export interface FrameCheck {
  deterministic: boolean;
  opaque: boolean;
  visible: boolean;
}
export interface RenderRequest {
  id: number;
  recipe: Recipe;
  check: boolean;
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
  const { patternModule, ...core } = (await import(`/modules/${slug}`)) as PatternModule;
  const loaded = { pattern: pickPattern(patternModule, slug), core };
  modules.set(slug, loaded);
  return loaded;
}

function render(ctx: OffscreenCanvasRenderingContext2D, { pattern, core }: Awaited<ReturnType<typeof load>>, recipe: Recipe) {
  const { width, height, palette, timeSec } = recipe;
  // Setting the size also clears the clip, the transform and all other context state.
  ctx.canvas.width = width;
  ctx.canvas.height = height;
  const seed = core.hashString(recipe.seed);
  const paramDefs = pattern.paramDefs ?? [];
  const seeded = core.getEffectiveParams(seed, paramDefs, core.createRandom, core.getStaticParamKeys(paramDefs));
  const started = performance.now();
  pattern.generate(ctx as unknown as CanvasRenderingContext2D, {
    width,
    height,
    rand: core.createRandom(seed),
    colorScheme: { id: 'lab:palette', name: 'Pattern Lab', palette: [...palette] },
    params: { ...seeded, ...recipe.params },
    ...(pattern.animatable && { timeSec, frameIndex: Math.floor(timeSec * pattern.animatable.defaultFps + 1e-9) }),
  });
  const pixels = () => ctx.getImageData(0, 0, width, height).data;
  return { renderMs: performance.now() - started, pixels };
}

/** Only Chromium puts the message at the start of the stack. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { message, stack = '' } = error;
  return stack.includes(message) ? stack : `${message}\n${stack}`;
}

scope.onmessage = async ({ data: { id, recipe, check } }) => {
  try {
    const loaded = await load(recipe.pattern);
    const canvas = new OffscreenCanvas(recipe.width, recipe.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser has no 2D canvas in workers.');
    const { renderMs, pixels } = render(ctx, loaded, recipe);
    let result: FrameCheck | undefined;
    if (check) {
      const first = pixels();
      const second = render(ctx, loaded, recipe).pixels();
      result = {
        deterministic: pixelsEqual(first, second),
        opaque: isOpaque(first),
        visible: !isBlank(first, recipe.palette[0]),
      };
    }
    const bitmap = canvas.transferToImageBitmap();
    scope.postMessage({ id, bitmap, renderMs, check: result }, [bitmap]);
  } catch (error) {
    scope.postMessage({ id, error: describeError(error) });
  }
};
