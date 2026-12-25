/**
 * depth-tunnel-round.ts — pseudo-3D circular tunnel (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch-30 sub pgen#2638.
 *
 * Maps each pixel to polar coords about the canvas center, derives a depth
 * coordinate as k / radiusMetric (here radiusMetric = length(p), a circular
 * cross-section), scrolls it longitudinally with a modulatable phase param
 * (`depthScroll`), and texes the tunnel walls with palette bands of (depth)
 * and (angle). Walls darken toward large radius so the pattern reads as
 * rushing into the screen. The shader contains NO time math — `depthScroll`
 * is host-resolved per frame.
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

const PATTERN_NAME = 'depth-tunnel-round';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Depth scale, angular-segment count and wall-darkening rate are now the
// `depthFactor` / `angularSegments` / `wallDarken` structural sliders (defaults
// 0.35 / 8 / 2.2 reproduce the old hardcoded constants). The depth scale is
// still folded by granularity (higher granularity = busier).
// Small radius floor so the center (radius→0, depth→∞) stays finite. Technical
// epsilon — not a meaningful visual tweak, kept hardcoded.
const RADIUS_FLOOR = 0.0025;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Longitudinal scroll offset added to the depth coordinate. The host
  // (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms /
  // generate(), so this already holds the per-frame value. NO time math in the
  // shader. Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'depthScroll',
    label: 'Depth Scroll',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. All seedRandomize:false (0 PRNG draws,
  // value not varied per seed) and NOT modulatable (structural, no motion case).
  // These twins do not call randomizeDefaults, so the draw count is naturally
  // zero — seedRandomize:false also keeps getEffectiveParams() neutral.
  //
  // Angular wall-segment count around the tunnel. Default 8 ≡ old ANGULAR_SEGMENTS.
  {
    type: 'slider',
    key: 'angularSegments',
    label: 'Angular Segments',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Depth band density. Default 0.35 ≡ old BASE_K. Folded with granularity into
  // the depth scale (u_depthK = depthFactor * granularity).
  {
    type: 'slider',
    key: 'depthFactor',
    label: 'Depth Factor',
    min: 0.1,
    max: 1.5,
    step: 0.01,
    defaultValue: 0.35,
  },
  // Wall-darkening rate toward large radius. Default 2.2 ≡ old hardcoded factor.
  {
    type: 'slider',
    key: 'wallDarken',
    label: 'Wall Darken',
    min: 0,
    max: 6,
    step: 0.1,
    defaultValue: 2.2,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern zoom knob (Pattern Granularity Refactor pgen#2095). granularity:true
  // marks the render-path oversample key and remains seed-randomized like
  // ordinary sliders. Default 1 is neutral. Folded into the depth scale.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps depthScroll linearly across one full band
 * period per 4s loop, producing a continuous forward rush into the tunnel.
 * Depth = 1 band = one palette cycle of the longitudinal coordinate; the
 * sawtooth wraps exactly at the band boundary so `loopable: true` holds.
 * Integer rate guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  depthScroll: {
    paramKey: 'depthScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full longitudinal band per loop → seamless forward rush
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared tunnel math (must match depth-tunnel-round.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** Circular cross-section radius metric. */
function radiusMetric(px: number, py: number): number {
  return Math.sqrt(px * px + py * py);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — tunnel walls cycle through palette[0..7]
export const depthTunnelRound: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Depth Tunnel (Round)',
  description: 'Pseudo-3D circular tunnel rushing into the screen — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one sqrt + atan + a couple of trig/arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./depth-tunnel-round.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      // Granularity folds into the depth scale (lint checks the key is here).
      const granularity = getParam(options, paramDefs, 'granularity');
      // Motion param: host already ran resolveModulatedParams. NO time math in shader.
      const depthScroll = getParam(options, paramDefs, 'depthScroll');
      // Structural sliders — folded/threaded identically to generate().
      const depthFactor = getParam(options, paramDefs, 'depthFactor');
      const angularSegments = getParam(options, paramDefs, 'angularSegments');
      const wallDarken = getParam(options, paramDefs, 'wallDarken');

      // Uniform list — same order as 'uniform float …' in depth-tunnel-round.frag.
      return {
        u_depthK: depthFactor * granularity, // depthFactor + granularity folded here
        u_depthScroll: depthScroll, // already-resolved phase
        u_angularSegments: angularSegments,
        u_wallDarken: wallDarken,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. At depthScroll=0 (neutral) the static
  // output must match the GPU u_modActive==0.0 branch pixel-for-pixel.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for the key). Same fold as buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const depthFactor = getParam(options, paramDefs, 'depthFactor');
    const depthK = depthFactor * granularity;

    // Motion param: default 0 ⇒ static frame. Host pre-resolves when modulated.
    const depthScroll = getParam(options, paramDefs, 'depthScroll');

    // Structural sliders — same values the GPU buildUniforms threads.
    const angularSegments = getParam(options, paramDefs, 'angularSegments');
    const wallDarken = getParam(options, paramDefs, 'wallDarken');

    // Pre-parse palette colors.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // Normalize coords centered, short edge → 1 unit. Mirrors the .frag.
    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const rm = Math.max(radiusMetric(px, py), RADIUS_FLOOR);
        const angle = Math.atan2(py, px);

        // Depth coordinate: rushes to +inf at the center, scrolls longitudinally.
        const depth = depthK / rm + depthScroll;
        // Angular band [0,1).
        const ang01 = angle / TWO_PI + 0.5;

        // Combine depth band + angular segment into a single band coordinate.
        const band = depth + Math.floor(ang01 * angularSegments);

        // Hard floor() bucket — matches GPU u_modActive==0.0 branch.
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Darken toward large radius so near walls recede into the screen.
        const dark = 1 / (1 + rm * wallDarken);

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * dark;
        data[idx + 1] = cg * dark;
        data[idx + 2] = cb * dark;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
