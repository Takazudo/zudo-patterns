/**
 * gradient-stripe-pan.ts — gradient-filled stripes panning sideways (animated GLSL pattern)
 *
 * Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934).
 *
 * Horizontal stripe bands, each filled with an intra-band brightness ramp
 * (gradient look), whose band coordinate is offset by a host-resolved phase
 * param (`panPhase`) so the gradient bands pan vertically. The shader contains
 * NO time math — `panPhase` is host-resolved per frame (default 0 ⇒ static
 * output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'gradient-stripe-pan';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'panPhase',
    label: 'Pan Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Stripe band period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 12,
    max: 160,
    step: 1,
    defaultValue: 54,
  },
  // Intra-band gradient depth — how much the brightness ramps across a stripe.
  {
    type: 'slider',
    key: 'gradientDepth',
    label: 'Gradient Depth',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps panPhase across one full palette cycle per 4s loop
 * (depth = PALETTE_SIZE bands) → bands pan one color period and wrap seamlessly
 * (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  panPhase: {
    paramKey: 'panPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — gradient bands cycle through palette[0..7]
export const gradientStripePan: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Gradient Stripe Pan',
  description: 'Gradient-filled stripe bands panning sideways — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one floor() + a fract + mul/add per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./gradient-stripe-pan.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const panPhase = getParam(options, paramDefs, 'panPhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const gradientDepth = getParam(options, paramDefs, 'gradientDepth');

      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_gradientDepth: gradientDepth,
        u_panPhase: panPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const gradientDepth = getParam(options, paramDefs, 'gradientDepth');
    const panPhase = getParam(options, paramDefs, 'panPhase');

    const stripeScale = Math.fround(stripeWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const band = y / stripeScale + panPhase;
      const bucketRaw = Math.floor(band);
      const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      // Intra-band ramp 0→1, mapped to a brightness multiplier (gradient look).
      const frac = band - Math.floor(band);
      const bright = 1 - gradientDepth * (1 - frac);
      const [cr, cg, cb] = colors[bucket];
      const r = cr * bright;
      const g = cg * bright;
      const b = cb * bright;
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
