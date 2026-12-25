/**
 * cross-color-swap.ts — a grid of plus-crosses tinted in a two-color checker
 * whose colors swap on a phase flip. crosses-stars-icons batch (basic-150,
 * pgen#2934). The `swap` phase param (-1..1) flips which color each cell-parity
 * cross uses when it crosses zero. Anchored about the canvas center. NO time
 * math in the .frag — `swap` is host-resolved per frame; at swap>=0 the render
 * is byte-identical to the static branch.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'cross-color-swap';
const PALETTE_SIZE = 8;
const BASE_CELL = 44;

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
    key: 'armRatio',
    label: 'Arm Thickness',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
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
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  swap: {
    paramKey: 'swap',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'square', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bg + two cross colors that swap by cell parity
export const crossColorSwap: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cross Color Swap',
  description: 'A grid of plus-crosses tinted in a two-color checker that swaps on a flip',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cross-color-swap.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const swap = getParam(options, paramDefs, 'swap');
      const armRatio = getParam(options, paramDefs, 'armRatio');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      const fgIndex2 = getParam(options, paramDefs, 'fgIndex2');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_swap: swap,
        u_armRatio: armRatio,
        u_fgIndex: fgIndex,
        u_fgIndex2: fgIndex2,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const swap = getParam(options, paramDefs, 'swap');
    const armRatio = getParam(options, paramDefs, 'armRatio');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));
    const fgIndex2 = Math.round(getParam(options, paramDefs, 'fgIndex2'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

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
    const halfArm = fr(armRatio * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const fy = fr(wpy / cellScale);
      const cellFy = Math.floor(fy);
      const localY = fr(fr(fy - cellFy) - 0.5);
      const ay = fr(Math.abs(localY));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const fx = fr(wpx / cellScale);
        const cellFx = Math.floor(fx);
        const localX = fr(fr(fx - cellFx) - 0.5);
        const ax = fr(Math.abs(localX));

        const inCross = ax <= halfArm || ay <= halfArm;
        const parity = (((cellFx + cellFy) % 2) + 2) % 2;
        const useA = (parity ^ swapFlag) === 0;
        const idx = inCross ? (useA ? litIdx1 : litIdx2) : 0;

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
