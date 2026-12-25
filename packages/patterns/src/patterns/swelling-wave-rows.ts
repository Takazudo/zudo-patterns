/**
 * swelling-wave-rows.ts — rows of sine crests that swell and subside (animated GLSL pattern)
 *
 * Batch 280 — waves-scallops +5 (animated).
 *
 * Stacked rows, each carrying a sine crest line; contour bands fan out from each
 * crest. A host-resolved phase param (`swellPhase`) scales the crest amplitude
 * (amp = base·(1 + swellPhase)), so the waves swell and subside like an ocean
 * heave. The shader contains NO time math — `swellPhase` is host-resolved per
 * frame (default 0 ⇒ base amplitude, static output matching the CPU
 * u_modActive==0.0 branch). Swell is sinusoidal ⇒ sine LFO.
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

const PATTERN_NAME = 'swelling-wave-rows';

const PALETTE_SIZE = 8;

// Base row height in pixels at granularity 1. Folded with granularity into
// u_row (shorter rows when granularity grows).
const BASE_ROW = 90;
// Contour band height within a row (also folded by granularity).
const BASE_CONTOUR = 14;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Amplitude swell factor (final amp = base·(1 + swellPhase)). Host runs
  // resolveModulatedParams BEFORE buildUniforms/generate(); this already holds
  // the per-frame value. Default MUST be 0 (Convention 2 — base amplitude).
  {
    type: 'slider',
    key: 'swellPhase',
    label: 'Swell Phase',
    min: -0.9,
    max: 0.9,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ─────────────────────────────────────────────────────
  // Sine wavelength along x, in pixels.
  {
    type: 'slider',
    key: 'wavelength',
    label: 'Wavelength',
    min: 60,
    max: 400,
    step: 1,
    defaultValue: 160,
  },
  // Base crest amplitude, in pixels.
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Amplitude',
    min: 6,
    max: 60,
    step: 1,
    defaultValue: 24,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sine LFO sweeps swellPhase ±0.6 per 4s loop, so each row's crest amplitude
 * breathes (swells then subsides) and wraps seamlessly (`loopable: true`).
 * Integer rate = whole cycle over the loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  swellPhase: {
    paramKey: 'swellPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [0.6],
  },
};

// scheme-mode: indexed — contour bands cycle through palette[0..7]
export const swellingWaveRows: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Swelling Wave Rows',
  description: 'Rows of sine crests that swell and subside like an ocean heave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin() + a couple floor()/mod per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./swelling-wave-rows.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const swellPhase = getParam(options, paramDefs, 'swellPhase');
      const wavelength = getParam(options, paramDefs, 'wavelength');
      const amplitude = getParam(options, paramDefs, 'amplitude');

      const row = Math.fround(BASE_ROW / granularity);
      const contour = Math.fround(BASE_CONTOUR / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_row: row,
        u_wavelen: wavelength,
        u_amp: amplitude,
        u_contour: contour,
        u_swellPhase: swellPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavelength = getParam(options, paramDefs, 'wavelength');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const swellPhase = getParam(options, paramDefs, 'swellPhase');

    const row = Math.fround(BASE_ROW / granularity);
    const contour = Math.fround(BASE_CONTOUR / granularity);
    const amp = amplitude * (1 + swellPhase);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let x = 0; x < width; x++) {
      const wave = Math.sin((x / wavelength) * 2 * Math.PI);
      for (let y = 0; y < height; y++) {
        const rowIdx = Math.floor(y / row);
        const rowCenter = (rowIdx + 0.5) * row;
        const crest = rowCenter + amp * wave;

        const contourRaw = Math.floor((y - crest) / contour);
        const bucket = ((contourRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
