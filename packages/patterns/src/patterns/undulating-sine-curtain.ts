/**
 * undulating-sine-curtain.ts — sine-displaced horizontal bands undulating (animated GLSL pattern)
 *
 * Batch 280 — waves-scallops +5 (animated).
 *
 * Horizontal color bands whose vertical position is displaced by a travelling
 * sine wave. A host-resolved phase param (`wavePhase`) advances the sine, so the
 * whole curtain undulates up and down. The shader contains NO time math —
 * `wavePhase` is host-resolved per frame (default 0 ⇒ static output matching the
 * CPU u_modActive==0.0 branch). Sinusoidal motion ⇒ sine LFO.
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

const PATTERN_NAME = 'undulating-sine-curtain';

const PALETTE_SIZE = 8;

// Base band height in pixels at granularity 1. Folded with granularity into
// u_band (thinner bands when granularity grows).
const BASE_BAND = 36;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Wave phase in radians added inside sin(). Host runs resolveModulatedParams
  // BEFORE buildUniforms/generate(); this already holds the per-frame value.
  // Default MUST be 0 (Convention 2).
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -6.2831853,
    max: 6.2831853,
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
    defaultValue: 180,
  },
  // Sine displacement amplitude, in pixels.
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Amplitude',
    min: 4,
    max: 80,
    step: 1,
    defaultValue: 28,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sine LFO sweeps wavePhase across a full 2π per 4s loop (depth = 2π), so the
 * curtain completes one full undulation and wraps seamlessly (`loopable: true`).
 * Integer rate = whole cycle over the loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — bands cycle through palette[0..7]
export const undulatingSineCurtain: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Undulating Sine Curtain',
  description: 'Horizontal color bands undulating on a travelling sine wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin() + floor()/mod per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./undulating-sine-curtain.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');
      const wavelength = getParam(options, paramDefs, 'wavelength');
      const amplitude = getParam(options, paramDefs, 'amplitude');

      const band = Math.fround(BASE_BAND / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_band: band,
        u_wavelen: wavelength,
        u_amp: amplitude,
        u_wavePhase: wavePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavelength = getParam(options, paramDefs, 'wavelength');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');

    const band = Math.fround(BASE_BAND / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let x = 0; x < width; x++) {
      const wave =
        Math.sin((x / wavelength) * 2 * Math.PI + wavePhase) * amplitude;
      for (let y = 0; y < height; y++) {
        const yDisp = y + wave;
        const bandRaw = Math.floor(yDisp / band);
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
