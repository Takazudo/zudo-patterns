/**
 * wave-scroll-drift.ts — horizontal sine-wave bands that drift sideways.
 * The `drift` phase param (-1..1) shifts the wave horizontally so the crests
 * scroll across the canvas. waves-scallops batch (basic-148, pgen#2934).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'wave-scroll-drift';
const PALETTE_SIZE = 8;
const BASE_CELL = 48;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — horizontal drift offset -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'drift',
    label: 'Drift',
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
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  drift: {
    paramKey: 'drift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg wave color, crests scroll sideways
export const waveScrollDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wave Scroll Drift',
  description: 'Horizontal sine-wave bands whose crests drift sideways',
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
    loadFragSource: () => import('./wave-scroll-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const drift = getParam(options, paramDefs, 'drift');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      const thickness = getParam(options, paramDefs, 'thickness');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_drift: drift,
        u_amplitude: amplitude,
        u_thickness: thickness,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const drift = getParam(options, paramDefs, 'drift');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const thickness = getParam(options, paramDefs, 'thickness');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const driftOffset = fr(drift * cellScale);
    const TWO_PI = fr(6.2831855);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(fr(x - cx) + fr(cx * recenter)) - driftOffset);
        const phase = fr(fr(wpx / cellScale) * TWO_PI);
        const wave = fr(Math.sin(phase) * amplitude);
        // Shift the row coordinate by the wave, then take fractional distance
        // from the band center (0.5).
        const shifted = fr(fr(wpy / cellScale) - wave);
        const frac = fr(shifted - Math.floor(shifted));
        const dist = fr(Math.abs(fr(frac - 0.5)));
        const idx = dist < thickness * 0.5 ? litIdx : 0;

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
