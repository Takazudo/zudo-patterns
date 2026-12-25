/**
 * stripe-wave-warp.ts — vertical stripes warped by a traveling sine (animated GLSL pattern)
 *
 * Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934).
 *
 * Vertical stripes whose x band coordinate is displaced by a sine of y; a
 * host-resolved phase param (`warpPhase`) is added inside the sine so the wave
 * crests travel down the stripes, making them ripple. The shader contains NO
 * time math — `warpPhase` is host-resolved per frame (default 0 ⇒ static output
 * matching the CPU u_modActive==0.0 branch; the wave shape persists at phase 0).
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

const PATTERN_NAME = 'stripe-wave-warp';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'warpPhase',
    label: 'Warp Phase',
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
    defaultValue: 30,
  },
  // Warp amplitude in pixels — how far stripes sway sideways.
  {
    type: 'slider',
    key: 'warpAmp',
    label: 'Warp Amplitude',
    min: 0,
    max: 60,
    step: 1,
    defaultValue: 22,
  },
  // Warp frequency — vertical wave count over the canvas height.
  {
    type: 'slider',
    key: 'warpFreq',
    label: 'Warp Frequency',
    min: 0.005,
    max: 0.08,
    step: 0.001,
    defaultValue: 0.025,
  },
  granularityParam(),
];

/**
 * Sine LFO drives warpPhase across one full 2π cycle per 4s loop (depth = 2π),
 * so the traveling wave returns exactly to its start (`loopable: true`).
 */
const TWO_PI = Math.PI * 2;
const defaultModulations: Record<string, ParamModulation> = {
  warpPhase: {
    paramKey: 'warpPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — stripes cycle through palette[0..7]
export const stripeWaveWarp: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Stripe Wave Warp',
  description: 'Vertical stripes rippling under a traveling sine wave — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin + one floor() + a couple mul/add per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./stripe-wave-warp.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const warpPhase = getParam(options, paramDefs, 'warpPhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const warpAmp = getParam(options, paramDefs, 'warpAmp');
      const warpFreq = getParam(options, paramDefs, 'warpFreq');

      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_warpAmp: warpAmp,
        u_warpFreq: warpFreq,
        u_warpPhase: warpPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const warpAmp = getParam(options, paramDefs, 'warpAmp');
    const warpFreq = getParam(options, paramDefs, 'warpFreq');
    const warpPhase = getParam(options, paramDefs, 'warpPhase');

    const stripeScale = Math.fround(stripeWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Sideways displacement travels down the stripes as warpPhase advances.
      const warp = warpAmp * Math.sin(y * warpFreq + warpPhase);
      for (let x = 0; x < width; x++) {
        const band = (x + warp) / stripeScale;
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
