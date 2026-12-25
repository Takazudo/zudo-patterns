/**
 * wave-sweep-fade.ts — horizontal wave bands crossed by a vertical sweep band
 * that fades the wave color to a highlight. waves-scallops batch
 * (basic-148, pgen#2934). The `sweep` phase param (-1..1) slides the highlight band
 * across the canvas horizontally.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'wave-sweep-fade';
const PALETTE_SIZE = 8;
const BASE_CELL = 46;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — sweep phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'sweep',
    label: 'Sweep',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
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
    key: 'thickness',
    label: 'Band Thickness',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.5,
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
  {
    type: 'slider',
    key: 'fgIndex2',
    label: 'Sweep Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweep: {
    paramKey: 'sweep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bg + wave color + sweep highlight color
export const waveSweepFade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wave Sweep Fade',
  description: 'Wave bands crossed by a vertical sweep that fades them to a highlight',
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
    loadFragSource: () => import('./wave-sweep-fade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweep = getParam(options, paramDefs, 'sweep');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      const thickness = getParam(options, paramDefs, 'thickness');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      const fgIndex2 = getParam(options, paramDefs, 'fgIndex2');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_sweep: sweep,
        u_amplitude: amplitude,
        u_thickness: thickness,
        u_fgIndex: fgIndex,
        u_fgIndex2: fgIndex2,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweep = getParam(options, paramDefs, 'sweep');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const thickness = getParam(options, paramDefs, 'thickness');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));
    const fgIndex2 = Math.round(getParam(options, paramDefs, 'fgIndex2'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const hiIdx = Math.min(fgIndex2 + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const sweepPos = fr(fr(sweep * 0.5) + 0.5);
    const TWO_PI = fr(6.2831855);
    const wf = fr(width);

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
        const dist = fr(Math.abs(fr(frac - 0.5)));
        let idx: number;
        if (dist < thickness * 0.5) {
          const nx = fr(x / wf);
          const inSweep = fr(Math.abs(fr(nx - sweepPos))) < 0.18 ? 1 : 0;
          idx = inSweep ? hiIdx : litIdx;
        } else {
          idx = 0;
        }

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
