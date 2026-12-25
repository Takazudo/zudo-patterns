/**
 * cross-gleam-shimmer.ts — a grid of plus-crosses crossed by a diagonal gleam
 * band that shimmers across the field. crosses-stars-icons batch (basic-150,
 * pgen#2934). The `gleam` phase param (-1..1) slides the diagonal highlight band so
 * crosses brighten as it passes. Anchored about the canvas center. NO time math
 * in the .frag — `gleam` is host-resolved per frame; at gleam=0 the render is
 * byte-identical to the static branch.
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

const PATTERN_NAME = 'cross-gleam-shimmer';
const PALETTE_SIZE = 8;
const BASE_CELL = 42;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — gleam phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'gleam',
    label: 'Gleam',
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
    key: 'bandWidth',
    label: 'Gleam Width',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.25,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Cross Color',
    min: 0,
    max: 5,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  gleam: {
    paramKey: 'gleam',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bg + cross color + brighter gleam color
export const crossGleamShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cross Gleam Shimmer',
  description: 'A grid of plus-crosses crossed by a diagonal gleam band that shimmers across',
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
    loadFragSource: () => import('./cross-gleam-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gleam = getParam(options, paramDefs, 'gleam');
      const armRatio = getParam(options, paramDefs, 'armRatio');
      const bandWidth = getParam(options, paramDefs, 'bandWidth');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_gleam: gleam,
        u_armRatio: armRatio,
        u_bandWidth: bandWidth,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gleam = getParam(options, paramDefs, 'gleam');
    const armRatio = getParam(options, paramDefs, 'armRatio');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);
    const minDim = fr(Math.min(width, height));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const gleamIdx = Math.min(fgIndex + 2, PALETTE_SIZE - 1);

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
      const ny = fr(y / minDim);
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const fx = fr(wpx / cellScale);
        const cellFx = Math.floor(fx);
        const localX = fr(fr(fx - cellFx) - 0.5);
        const ax = fr(Math.abs(localX));

        const inCross = ax <= halfArm || ay <= halfArm;
        // Diagonal gleam coordinate, slid by gleam phase (wrapped to 0..1).
        const nx = fr(x / minDim);
        const diag = fr(fr(fr(nx + ny) * 0.5) + gleam);
        let wrap = fr(diag - Math.floor(diag));
        wrap = fr(Math.abs(fr(wrap - 0.5)));
        const inBand = wrap < fr(bandWidth * 0.5);

        let idx = 0;
        if (inCross) idx = inBand ? gleamIdx : litIdx;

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
