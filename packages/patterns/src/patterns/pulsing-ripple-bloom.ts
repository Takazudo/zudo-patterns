/**
 * pulsing-ripple-bloom.ts — concentric ripples blooming outward from center (animated GLSL pattern)
 *
 * Batch 280 — waves-scallops +5 (animated).
 *
 * Concentric rings centered on the canvas. A host-resolved phase param
 * (`pulsePhase`) offsets the radial ring coordinate, so the rings appear to
 * bloom outward from the center like a dropped-stone ripple. The shader contains
 * NO time math — `pulsePhase` is host-resolved per frame (default 0 ⇒ static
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

const PATTERN_NAME = 'pulsing-ripple-bloom';

const PALETTE_SIZE = 8;

// Base ring spacing in pixels at granularity 1. Folded with granularity into
// u_ring (tighter rings when granularity grows).
const BASE_RING = 40;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Radial offset (in ring-widths) subtracted from the ring coordinate. Host
  // runs resolveModulatedParams BEFORE buildUniforms/generate(); this already
  // holds the per-frame value. Default MUST be 0 (Convention 2).
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps pulsePhase across exactly one palette cycle per 4s loop
 * (depth = PALETTE_SIZE rings), so the rings bloom outward through one full
 * color period and wrap seamlessly (`loopable: true`). Integer rate = whole
 * cycle over the loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — rings cycle through palette[0..7]
export const pulsingRippleBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pulsing Ripple Bloom',
  description: 'Concentric ripples blooming outward from the canvas center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length() + floor()/mod per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./pulsing-ripple-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

      const ring = Math.fround(BASE_RING / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_ring: ring,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const ring = Math.fround(BASE_RING / granularity);
    const cx = width * 0.5;
    const cy = height * 0.5;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = y - cy;
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dist = Math.sqrt(dx * dx + dy * dy);

        const ringRaw = Math.floor(dist / ring - pulsePhase);
        const bucket = ((ringRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
