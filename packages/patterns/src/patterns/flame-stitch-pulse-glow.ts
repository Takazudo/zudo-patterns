/**
 * flame-stitch-pulse-glow.ts — bargello flame-stitch with a pulsing glow (animated GLSL pattern)
 *
 * Batch 279 — zigzag-chevron +5 (animated).
 *
 * A bargello / flame-stitch zigzag field (triangle-lifted palette bands); a
 * host-resolved phase param (`pulsePhase`) sweeps a breathing brightness glow
 * across the bands. The shader contains NO time math — `pulsePhase` is
 * host-resolved per frame (default 0 ⇒ static output: the glow term is gated to
 * the animated branch so the static frame is byte-identical to the CPU
 * u_modActive==0.0 branch).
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

const PATTERN_NAME = 'flame-stitch-pulse-glow';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Glow pulse offset (radians). Host runs resolveModulatedParams BEFORE
  // buildUniforms/generate(); this already holds the per-frame value.
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -12.57,
    max: 12.57,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Flame-stitch band height in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 10,
    max: 96,
    step: 1,
    defaultValue: 28,
  },
  // Flame-stitch column wavelength in pixels (zigzag period along x).
  {
    type: 'slider',
    key: 'columnWidth',
    label: 'Column Width',
    min: 20,
    max: 200,
    step: 1,
    defaultValue: 64,
  },
  // Flame peak height as a fraction of a band (zigzag amplitude in bands).
  {
    type: 'slider',
    key: 'peak',
    label: 'Peak',
    min: 0.5,
    max: 4,
    step: 0.05,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Sine LFO sweeps pulsePhase across one full glow cycle per 4s loop
 * (depth = 2π), so the glow breathes once and wraps seamlessly
 * (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — bands cycle through palette[0..7], brightness pulses
export const flameStitchPulseGlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Flame Stitch Pulse Glow',
  description: 'Bargello flame-stitch zigzag with a breathing brightness glow',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': abs/fract + one floor() + one cos() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./flame-stitch-pulse-glow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bandWidth = getParam(options, paramDefs, 'bandWidth');
      const columnWidth = getParam(options, paramDefs, 'columnWidth');
      const peak = getParam(options, paramDefs, 'peak');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

      // Same fold order as generate(): both scales shrink as granularity grows.
      const bandScale = Math.fround(bandWidth / granularity);
      const columnScale = Math.fround(columnWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_bandScale: bandScale,
        u_columnScale: columnScale,
        u_peak: peak,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const columnWidth = getParam(options, paramDefs, 'columnWidth');
    const peak = getParam(options, paramDefs, 'peak');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const bandScale = Math.fround(bandWidth / granularity);
    const columnScale = Math.fround(columnWidth / granularity);

    // Glow only applies when the pulse is active (matches GPU u_modActive==0.0
    // gate: at default pulsePhase=0 the output is the hard static bucket).
    const glowActive = pulsePhase !== 0;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const fracX = x / columnScale - Math.floor(x / columnScale);
        const tri = Math.abs(fracX - 0.5) * 2;
        const band = y / bandScale + tri * peak;
        const bucketF = Math.floor(band);
        const bucket = ((bucketF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        let [cr, cg, cb] = colors[bucket];
        if (glowActive) {
          const glow = 0.5 + 0.5 * Math.cos(bucketF - pulsePhase);
          const k = 0.55 + 0.45 * glow;
          cr = Math.round(cr * k);
          cg = Math.round(cg * k);
          cb = Math.round(cb * k);
        }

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
