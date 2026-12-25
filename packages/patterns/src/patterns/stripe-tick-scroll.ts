/**
 * stripe-tick-scroll.ts — stripes scrolling in discrete ticks (animated GLSL pattern)
 *
 * Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934).
 *
 * Horizontal stripe bands scrolled by a host-resolved phase param (`scrollPhase`)
 * that is QUANTIZED to discrete steps before it offsets the band coordinate, so
 * the stripes advance in a stepwise "ticking" motion rather than smoothly. The
 * shader contains NO time math — `scrollPhase` is host-resolved per frame
 * (default 0 ⇒ static output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'stripe-tick-scroll';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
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
    min: 8,
    max: 120,
    step: 1,
    defaultValue: 32,
  },
  // Ticks per band — how many discrete steps the scroll snaps to per stripe.
  {
    type: 'slider',
    key: 'ticks',
    label: 'Ticks Per Band',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps scrollPhase across one full palette cycle per 4s loop
 * (depth = PALETTE_SIZE bands); the quantizer turns the smooth ramp into evenly
 * spaced ticks. Wraps seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — stripes cycle through palette[0..7]
export const stripeTickScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Stripe Tick Scroll',
  description: 'Stripes scrolling in discrete clock-like ticks — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two floor()s + a couple mul/div per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./stripe-tick-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const ticks = getParam(options, paramDefs, 'ticks');

      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_ticks: ticks,
        u_scrollPhase: scrollPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const ticks = getParam(options, paramDefs, 'ticks');
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');

    const stripeScale = Math.fround(stripeWidth / granularity);
    // Quantize the scroll offset into discrete ticks. floor(0)=0 ⇒ neutral.
    const tickOffset = Math.floor(scrollPhase * ticks) / ticks;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const band = y / stripeScale + tickOffset;
      const bucketRaw = Math.floor(band);
      const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      const [cr, cg, cb] = colors[bucket];
      for (let x = 0; x < width; x++) {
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
