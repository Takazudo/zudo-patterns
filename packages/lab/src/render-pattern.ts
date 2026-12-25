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
}

export function defaultParams(paramDefs: readonly ParamDef[] = []): Record<string, number> {
  return Object.fromEntries(paramDefs.map((def) => [def.key, def.defaultValue]));
}

/** Render as the app's direct render path does: stamp the seed's params, then `generate()`. */
export function renderPattern({ pattern, core }: LoadedPattern, input: RenderInput): Canvas {
  const { width, height, palette } = input;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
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
