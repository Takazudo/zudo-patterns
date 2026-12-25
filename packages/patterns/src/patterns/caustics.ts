/**
 * caustics — underwater light caustics (GLSL Animated Patterns epic pgen#2522).
 *
 * Bright web-like veins of light as on a pool floor: two octaves of
 * `1 - abs(noise)` ridges, sharpened with pow() and multiplied together so a
 * glowing vein appears only where both layers are near a zero-crossing. A cool
 * palette over a deep base. The modulatable `driftPhase` param drifts the two
 * noise layers (in opposite directions) so the caustics shimmer and flow.
 *
 * Single-pass GLSL ES 3.0. The shader contains NO time math — motion comes from
 * the host-resolved `u_driftPhase` uniform. At driftPhase=0 (neutral) the GPU
 * static branch and the CPU generate() share the same intensity→palette
 * bucketing (clamp-on-normalized, hard floor); see §6 of the authoring guide.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  paletteAt,
  hexToRgb,
  createNoise2D,
  fbm,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'caustics';

const PALETTE_SIZE = 8;

// Base spatial frequency of the caustic field at granularity=1. Granularity
// scales this — higher granularity → finer, denser veins.
const BASE_SCALE = 6;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Ridge sharpness — higher → thinner, brighter veins of light.
  {
    type: 'slider',
    key: 'sharpness',
    label: 'Vein Sharpness',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 5,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Drift phase applied to the noise sample coordinates. Host pre-resolves
  // modulation into this value before calling buildUniforms / generate(). The
  // shader contains NO time math — it just reads u_driftPhase.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob (Pattern Granularity Refactor). granularity:true
  // marks the render-path oversample key and remains seed-randomized like
  // ordinary sliders. Higher granularity → finer caustic veins.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps driftPhase smoothly over [-2π, 2π] across the 4s
 * loop. The integer rate guarantees driftPhase returns to its start value at the
 * loop boundary (loopable:true). A sine (not sawtooth) gives a gentle back-and-
 * forth shimmer rather than a hard directional scroll — the natural feel of
 * water caustics.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full sine cycle of drift per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared CPU caustic helper — mirrors causticIntensity() in caustics.frag.
// ─────────────────────────────────────────────────────────────────────────────

function causticIntensity(
  noise: (x: number, y: number) => number,
  px: number,
  py: number,
  phase: number,
  sharpness: number,
): number {
  // Two drifting noise layers moving in opposite directions.
  const r1 = 1 - Math.abs(fbm(noise, px + phase, py + phase * 0.6, 3));
  const r2 = 1 - Math.abs(fbm(noise, px * 1.9 + 7.3 - phase * 0.8, py * 1.9 + 7.3 + phase, 3));

  // Sharpen then combine across octaves (product → glowing intersections).
  const s1 = Math.pow(Math.min(Math.max(r1, 0), 1), sharpness);
  const s2 = Math.pow(Math.min(Math.max(r2, 0), 1), sharpness);

  return Math.min(Math.max(s1 * s2, 0), 1);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — intensity buckets through palette[0..7]
export const caustics: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Caustics',
  description: 'Underwater light caustics — shimmering web-like veins of light over a deep base',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': two fbm (3 octaves each) per pixel + pow sharpening.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ───────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./caustics.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // IMPORTANT: Do NOT call randomizeDefaults() here — the dispatcher passes
      // rand:()=>0 which would land every slider at its min. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const sharpness = getParam(options, paramDefs, 'sharpness');
      // Host (use-gpu-canvas) already ran resolveModulatedParams, so driftPhase
      // holds the per-frame value. Shader contains no time math.
      const driftPhase = getParam(options, paramDefs, 'driftPhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_scale: BASE_SCALE * granularity, // granularity folded here
        u_baseScale: BASE_SCALE, // pre-granularity scale, for center anchor
        u_sharpness: sharpness,
        u_driftPhase: driftPhase,
      };
    },
  },

  // ── CPU generate() ───────────────────────────────────────────────────────────
  // Required even when gpu is present: Node CLI / server-side PNG export /
  // no-WebGL2 fallback. The static output (driftPhase=0) shares the GPU
  // u_modActive==0.0 branch's intensity→palette bucketing strategy.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme, rand } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // The lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    // Higher granularity → finer veins (same fold as buildUniforms).
    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = BASE_SCALE * granularity;

    const sharpness = getParam(options, paramDefs, 'sharpness');

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    // Deterministic noise field seeded from the per-pattern PRNG.
    const noise = createNoise2D(rand);

    // Pre-parse palette colors (bucket 0 = deep base, higher = brighter veins).
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const minDim = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Aspect-independent noise domain — divide by shorter side, matching
        // the shader. Anchored about the canvas center so granularity scales the
        // caustic field symmetrically (centeredCoord folds the (g−1)-shaped
        // recenter in the SAME float32 order as the .frag GPU idiom). At
        // granularity=1 this reduces to (x/minDim)*scale exactly.
        const { wx: px, wy: py } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          BASE_SCALE,
          granularity,
        );

        const intensity = causticIntensity(noise, px, py, driftPhase, sharpness);

        // Map intensity [0,1] → palette bucket via hard floor + clamp; this
        // mirrors the GPU u_modActive==0.0 branch's bucketing strategy.
        let bucket = Math.floor(intensity * PALETTE_SIZE);
        if (bucket < 0) bucket = 0;
        if (bucket > PALETTE_SIZE - 1) bucket = PALETTE_SIZE - 1;

        const [r, g, b] = colors[bucket];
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
