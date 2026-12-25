import { createCanvas, type Canvas } from 'canvas';
import type { ParamDef } from '@takazudo/zudo-patterns-sdk';
import type { LoadedPattern } from './load-pattern.ts';

export interface RenderInput {
  width: number;
  height: number;
  seed: string;
  palette: readonly string[];
  /** Pinned values. Every other control takes the value the seed gives it, as in the app. */
  params?: Record<string, number>;
  /** Called once per random number the pattern draws. */
  onDraw?: () => void;
  /** Called with every colour the pattern gives the canvas. */
  onColor?: (color: unknown) => void;
}

export function defaultParams(paramDefs: readonly ParamDef[] = []): Record<string, number> {
  return Object.fromEntries(paramDefs.map((def) => [def.key, def.defaultValue]));
}

function watchColors(ctx: CanvasRenderingContext2D, onColor: (color: unknown) => void): void {
  for (const property of ['fillStyle', 'strokeStyle', 'shadowColor']) {
    const { get, set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ctx), property)!;
    Object.defineProperty(ctx, property, {
      get,
      set(value: unknown) {
        if (typeof value !== 'object' || value === null) onColor(value);
        set!.call(ctx, value);
      },
    });
  }
  for (const method of ['createLinearGradient', 'createRadialGradient'] as const) {
    const create: (...points: number[]) => CanvasGradient = ctx[method];
    ctx[method] = (...points: number[]) => {
      const gradient = create.apply(ctx, points);
      const { addColorStop } = gradient;
      gradient.addColorStop = (offset, color) => {
        onColor(color);
        addColorStop.call(gradient, offset, color);
      };
      return gradient;
    };
  }
}

/** Render as the app's direct render path does: stamp the seed's params, then `generate()`. */
export function renderPattern({ pattern, core }: LoadedPattern, input: RenderInput): Canvas {
  const { width, height, palette } = input;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  if (input.onColor) watchColors(ctx, input.onColor);
  const seed = core.hashString(input.seed);
  const paramDefs = pattern.paramDefs ?? [];
  const seeded = core.getEffectiveParams(
    seed,
    paramDefs,
    core.createRandom,
    core.getStaticParamKeys(paramDefs),
  );
  const random = core.createRandom(seed);
  pattern.generate(ctx, {
    width,
    height,
    rand: () => {
      input.onDraw?.();
      return random();
    },
    colorScheme: { id: 'lab:palette', name: 'Pattern Lab', palette: [...palette] },
    params: { ...seeded, ...input.params },
  });
  return canvas;
}

export function readPixels(canvas: Canvas): Uint8ClampedArray {
  return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
}
