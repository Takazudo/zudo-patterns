/**
 * triangle-color-swap.ts — triangle grid where color assignment swaps/cycles.
 * triangles-diamonds batch (basic-146, pgen#2934).
 *
 * A standard equilateral triangle grid is rendered with two alternating fg
 * colors. The `swap` phase param (-1..1) controls which color goes to up vs
 * down triangles. At swap>=0, color A goes to up-pointing triangles; at
 * swap<0 the assignment reverses. A triangle LFO oscillates the swap param
 * so the two colors exchange smoothly.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'triangle-color-swap';
const PALETTE_SIZE = 8;
const BASE_CELL = 48;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — swap phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'swap',
    label: 'Swap',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Color A',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex2',
    label: 'Color B',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  swap: {
    paramKey: 'swap',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const triangleColorSwap: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Triangle Color Swap',
  description: 'Triangle grid where the color assignment oscillates between two fg colors on up vs down triangles',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./triangle-color-swap.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const swap = getParam(options, paramDefs, 'swap');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      const fgIndex2 = getParam(options, paramDefs, 'fgIndex2');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_swap: swap,
        u_fgIndex: fgIndex,
        u_fgIndex2: fgIndex2,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const swap = getParam(options, paramDefs, 'swap');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));
    const fgIndex2 = Math.round(getParam(options, paramDefs, 'fgIndex2'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);
    const triW = cellScale;
    const triH = fr(triW * fr(0.8660254));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx1 = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const litIdx2 = Math.min(fgIndex2 + 1, PALETTE_SIZE - 1);
    const swapFlag = swap >= 0 ? 0 : 1;

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const row = Math.floor(fr(wpy / triH));
      const localY = fr(wpy - fr(row * triH));

      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const col = Math.floor(fr(wpx / triW));
        const localX = fr(wpx - fr(col * triW));

        const threshold = fr(fr(1.0 - fr(localX / triW)) * triH);
        const isUp = (localY < threshold) ? 1 : 0;
        const parity = (((col + row) % 2) + 2) % 2;
        const swapped = (isUp ^ swapFlag);
        const idx = parity === 0 ? 0 : (swapped ? litIdx1 : litIdx2);

        const [r, g, b] = colors[idx];
        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
