/**
 * pinstripe-width-breathe.ts — vertical pinstripes that breathe in width (animated GLSL pattern)
 *
 * Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934).
 *
 * Vertical stripes whose effective period oscillates with a host-resolved phase
 * param (`breathePhase`): the stripe scale is multiplied by (1 + amp*cos(phase)),
 * so the stripes rhythmically widen and narrow ("breathe"). The shader contains
 * NO time math — `breathePhase` is host-resolved per frame (default 0 ⇒ static
 * output matching the CPU u_modActive==0.0 branch; cos(0)=1 ⇒ neutral width).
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

const PATTERN_NAME = 'pinstripe-width-breathe';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase fed to cos() that breathes the stripe width. Default MUST be 0
  // (cos(0)=1 ⇒ neutral width = static output, Convention 2).
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Base stripe period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 6,
    max: 100,
    step: 1,
    defaultValue: 22,
  },
  // Breathing amplitude — fractional width swing (0 = no breathing).
  {
    type: 'slider',
    key: 'breatheAmp',
    label: 'Breathe Amount',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.35,
  },
  granularityParam(),
];

/**
 * Sine LFO drives breathePhase across one full 2π cycle per 4s loop (depth =
 * 2π), so the width swing returns exactly to its start (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — pinstripes cycle through palette[0..7]
export const pinstripeWidthBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pinstripe Width Breathe',
  description: 'Vertical pinstripes rhythmically breathing in width — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one cos + a mul/add + floor() per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./pinstripe-width-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const breatheAmp = getParam(options, paramDefs, 'breatheAmp');

      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_breatheAmp: breatheAmp,
        u_breathePhase: breathePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const breatheAmp = getParam(options, paramDefs, 'breatheAmp');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');

    const stripeScale = Math.fround(stripeWidth / granularity);
    // cos(0)=1 at default phase → effWidth === stripeScale (neutral).
    const effWidth = stripeScale * (1 + breatheAmp * Math.cos(breathePhase));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const band = x / effWidth;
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
