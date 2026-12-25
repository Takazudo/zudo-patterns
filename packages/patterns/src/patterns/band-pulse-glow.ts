/**
 * band-pulse-glow.ts — vertical bands whose brightness pulses across them (animated GLSL pattern)
 *
 * Batch 276 — stripes-lines +5 (animated).
 *
 * Full-width vertical color bands (cycling palette[1..7]) modulated by a
 * per-band brightness wave. A host-resolved phase param (`pulsePhase`) shifts
 * WHICH bands glow brightest, producing a pulse that travels across the bands.
 * Dimmed bands fade toward the background. The shader contains NO time math —
 * `pulsePhase` is host-resolved per frame (default 0 ⇒ static output matching
 * the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'band-pulse-glow';

const PALETTE_SIZE = 8;
// Number of foreground band colors (palette[1..7]).
const FG_COUNT = PALETTE_SIZE - 1;
const TWO_PI = Math.fround(6.2831853);

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Brightness-wave offset (band units). Host runs resolveModulatedParams
  // BEFORE buildUniforms/generate(); this already holds the per-frame value.
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Band period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Band Width',
    min: 8,
    max: 100,
    step: 1,
    defaultValue: 36,
  },
  // Spatial frequency of the brightness wave across bands (cycles per band).
  {
    type: 'slider',
    key: 'pulseFreq',
    label: 'Pulse Frequency',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.2,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps pulsePhase across exactly one wave cycle per 4s loop
 * (depth = 1 band-phase unit), so the brightness pulse travels one full period
 * and wraps seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function quant(c: number): number {
  // Match GPU 8-bit quantization: clamp to [0,1] then round to nearest.
  const v = c < 0 ? 0 : c > 1 ? 1 : c;
  return Math.round(v * 255);
}

// scheme-mode: indexed — bands cycle palette[1..7], pulse-mixed toward palette[0]
export const bandPulseGlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Band Pulse Glow',
  description: 'Vertical bands with a brightness pulse travelling across them',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one floor() + one cos() + a mix per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./band-pulse-glow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const pulseFreq = getParam(options, paramDefs, 'pulseFreq');

      // Same fold order as generate(): period shrinks as granularity grows.
      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_pulseFreq: pulseFreq,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const pulseFreq = getParam(options, paramDefs, 'pulseFreq');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const stripeScale = fr(stripeWidth / granularity);

    const bg = hexToRgb(paletteAt(colorScheme, 0)).map((c) => fr(c / 255)) as [
      number,
      number,
      number,
    ];
    const bandColors: [number, number, number][] = [];
    for (let i = 1; i < PALETTE_SIZE; i++) {
      bandColors.push(
        hexToRgb(paletteAt(colorScheme, i)).map((c) => fr(c / 255)) as [
          number,
          number,
          number,
        ],
      );
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let x = 0; x < width; x++) {
      // Band coordinate along the stripe normal (vertical bands).
      const band = fr(x / stripeScale);
      const bucketF = Math.floor(band);
      const bucket = ((bucketF % FG_COUNT) + FG_COUNT) % FG_COUNT;

      // Per-band brightness wave: 0..1 cosine of band index + host phase.
      const wave = fr(
        fr(0.5) + fr(fr(0.5) * fr(Math.cos(fr(fr(fr(bucketF * pulseFreq) + pulsePhase) * TWO_PI)))),
      );

      const base = bandColors[bucket];
      // mix(bg, base, wave) per channel, fround in shader order.
      const rr = quant(fr(bg[0] + fr(fr(base[0] - bg[0]) * wave)));
      const gg = quant(fr(bg[1] + fr(fr(base[1] - bg[1]) * wave)));
      const bb = quant(fr(bg[2] + fr(fr(base[2] - bg[2]) * wave)));

      for (let y = 0; y < height; y++) {
        const idx = (y * width + x) * 4;
        data[idx] = rr;
        data[idx + 1] = gg;
        data[idx + 2] = bb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
