/**
 * circle-swap-flash.ts — a grid of discs whose two alternating colors swap on a
 * phase flip. circles-rings batch (basic-149, pgen#2934). The `swap` phase param
 * (-1..1) flips which color each checker-parity disc uses when it crosses zero,
 * so the field flashes between two colorways. The grid coordinate scale is
 * anchored about the canvas center (root-point recenter via u_baseCellScale).
 * NO time math in the .frag — `swap` is host-resolved per frame; at swap>=0 the
 * render is byte-identical to the static branch.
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

const PATTERN_NAME = 'circle-swap-flash';
const PALETTE_SIZE = 8;
const BASE_CELL = 40;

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
    key: 'fillRatio',
    label: 'Disc Size',
    min: 0.5,
    max: 1,
    step: 0.01,
    defaultValue: 0.9,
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

// scheme-mode: indexed — bg + two alternating disc colors that swap
export const circleSwapFlash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Circle Swap Flash',
  description: 'A grid of discs whose two alternating colors swap on a phase flip',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./circle-swap-flash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const swap = getParam(options, paramDefs, 'swap');
      const fillRatio = getParam(options, paramDefs, 'fillRatio');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      const fgIndex2 = getParam(options, paramDefs, 'fgIndex2');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_swap: swap,
        u_fillRatio: fillRatio,
        u_fgIndex: fgIndex,
        u_fgIndex2: fgIndex2,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const swap = getParam(options, paramDefs, 'swap');
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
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
    const rad = fr(0.5 * fillRatio);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const uy = fr(wpy / cellScale);
      const celly = Math.floor(uy);
      const fy = fr(fr(uy - celly) - 0.5);
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const ux = fr(wpx / cellScale);
        const cellx = Math.floor(ux);
        const fx = fr(fr(ux - cellx) - 0.5);

        const d = fr(Math.sqrt(fr(fr(fx * fx) + fr(fy * fy))));
        const parity = (((cellx + celly) % 2) + 2) % 2;
        const useA = (parity ^ swapFlag) === 0;
        const lit = useA ? litIdx1 : litIdx2;
        const idx = d < rad ? lit : 0;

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
