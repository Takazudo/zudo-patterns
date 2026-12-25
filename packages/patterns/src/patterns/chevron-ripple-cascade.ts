/**
 * chevron-ripple-cascade.ts — nested chevron rings rippling outward (animated GLSL pattern)
 *
 * Batch 279 — zigzag-chevron +5 (animated).
 *
 * Nested chevron (V) contours measured from the canvas center; the ring
 * coordinate is offset by a host-resolved phase param (`ripplePhase`), so the
 * chevron rings cascade outward. The shader contains NO time math —
 * `ripplePhase` is host-resolved per frame (default 0 ⇒ static output matching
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

const PATTERN_NAME = 'chevron-ripple-cascade';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Ring-coordinate offset (outward cascade). Host runs resolveModulatedParams
  // BEFORE buildUniforms/generate(); this already holds the per-frame value.
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Chevron ring spacing in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 14,
    max: 140,
    step: 1,
    defaultValue: 44,
  },
  // Chevron steepness — how much horizontal distance folds into the V.
  {
    type: 'slider',
    key: 'slope',
    label: 'Slope',
    min: 0.1,
    max: 2,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps ripplePhase across exactly one palette cycle per 4s loop
 * (depth = PALETTE_SIZE rings), so rings cascade one full color period and wrap
 * seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — rings cycle through palette[0..7]
export const chevronRippleCascade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chevron Ripple Cascade',
  description: 'Nested chevron rings rippling outward from the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple abs/add + one floor() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./chevron-ripple-cascade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ringWidth = getParam(options, paramDefs, 'ringWidth');
      const slope = getParam(options, paramDefs, 'slope');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');

      // Same fold order as generate(): ring spacing shrinks as granularity grows.
      const ringScale = Math.fround(ringWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_ringScale: ringScale,
        u_slope: slope,
        u_ripplePhase: ripplePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const slope = getParam(options, paramDefs, 'slope');
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');

    const ringScale = Math.fround(ringWidth / granularity);
    const cx = width * 0.5;
    const cy = height * 0.5;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dy = y - cy;
        // Chevron distance: nested V contours pointing along +y.
        const chev = Math.abs(dy) + Math.abs(dx) * slope;
        const band = chev / ringScale - ripplePhase;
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
