/**
 * marching-stripe-band.ts — diagonal stripe band that marches sideways (animated GLSL pattern)
 *
 * Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934).
 *
 * Diagonal stripes whose band coordinate is offset by a host-resolved phase
 * param (`marchPhase`), so the whole striping marches in the stripe-normal
 * direction. The shader contains NO time math — `marchPhase` is host-resolved
 * per frame (default 0 ⇒ static output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'marching-stripe-band';

const PALETTE_SIZE = 8;

// Base stripe period in pixels at granularity 1. Folded with granularity into
// u_stripeScale (smaller stripes when granularity grows).
const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Band-coordinate offset added to the stripe coordinate. Host runs
  // resolveModulatedParams BEFORE buildUniforms/generate(); this already holds
  // the per-frame value. Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'marchPhase',
    label: 'March Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Stripe period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 6,
    max: 120,
    step: 1,
    defaultValue: 28,
  },
  // Stripe diagonal tilt (band-normal direction). 0 = vertical stripes.
  {
    type: 'slider',
    key: 'tilt',
    label: 'Tilt',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps marchPhase across exactly one palette cycle per 4s loop
 * (depth = PALETTE_SIZE bands), so the stripes march one full color period and
 * wrap seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — stripes cycle through palette[0..7]
export const marchingStripeBand: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Marching Stripe Band',
  description: 'Diagonal stripes that march sideways — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of mul/add + one floor() per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./marching-stripe-band.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const tilt = getParam(options, paramDefs, 'tilt');

      // Same fold order as generate(): period shrinks as granularity grows.
      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_tilt: tilt,
        u_marchPhase: marchPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const tilt = getParam(options, paramDefs, 'tilt');
    const marchPhase = getParam(options, paramDefs, 'marchPhase');

    const stripeScale = Math.fround(stripeWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Band coordinate along the stripe normal, plus host-resolved march.
        const band = (x + y * tilt) / stripeScale + marchPhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
