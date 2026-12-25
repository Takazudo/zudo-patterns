/**
 * wave-gleam-shimmer.ts — horizontal wave bands crossed by a diagonal gleam
 * band that shimmers across. waves-scallops batch (basic-148, pgen#2934). The
 * `gleam` phase param (-1..1) slides the highlight diagonally over the waves.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'wave-gleam-shimmer';
const PALETTE_SIZE = 8;
const BASE_CELL = 46;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — diagonal gleam position -1..1. Default 0 (neutral = static).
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
    key: 'gleamWidth',
    label: 'Gleam Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Amplitude',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Wave Color',
    min: 0,
    max: 6,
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

// scheme-mode: indexed — bg + wave color + gleam highlight color
export const waveGleamShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wave Gleam Shimmer',
  description: 'Wave bands crossed by a diagonal gleam that shimmers across',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./wave-gleam-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gleam = getParam(options, paramDefs, 'gleam');
      const gleamWidth = getParam(options, paramDefs, 'gleamWidth');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_gleam: gleam,
        u_gleamWidth: gleamWidth,
        u_amplitude: amplitude,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gleam = getParam(options, paramDefs, 'gleam');
    const gleamWidth = getParam(options, paramDefs, 'gleamWidth');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const gleamIdx = Math.min(fgIndex + 2, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const diag = fr(Math.max(width, height));
    const gleamPos = fr(fr(gleam * 0.5) + 0.5);
    const TWO_PI = fr(6.2831855);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const phase = fr(fr(wpx / cellScale) * TWO_PI);
        const wave = fr(Math.sin(phase) * amplitude);
        const shifted = fr(fr(wpy / cellScale) - wave);
        const frac = fr(shifted - Math.floor(shifted));
        let idx = frac < 0.5 ? litIdx : 0;
        // Diagonal gleam band over lit cells.
        const dpos = fr(fr(fr(x + y) / diag) - gleamPos);
        if (idx !== 0 && Math.abs(dpos) < gleamWidth) idx = gleamIdx;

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
