/**
 * plasma.ts — classic sine-sum plasma (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2522, sub pgen#2526.
 *
 * Sum of several sine waves of x, y, x+y and radial distance at differing
 * frequencies accumulates into a smooth scalar field, mapped through the 8-color
 * palette as flowing organic color blobs — soft, full-bleed, retro demoscene
 * plasma. Motion comes from a modulatable phase param (`colorPhase`) that cycles
 * the sine/palette offset so the colors march and the plasma flows. The shader
 * contains NO time math — `colorPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'plasma';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Base spatial frequency of the plasma field, in cycles across the canvas
// short-edge reference. Folded by granularity (higher granularity = finer,
// busier plasma). The sine-sum below combines harmonics of this base.
const BASE_FREQ = 4.0;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Ripple scale — multiplies ONLY the radial ripple term's frequency, tightening
  // or loosening the concentric rings independently of the overall field zoom
  // (which is the granularity knob below). Distinct visual role, not a duplicate
  // of granularity. Default 1 ⇒ rings at the same frequency as the other waves.
  {
    type: 'slider',
    key: 'ripple',
    label: 'Ripple Scale',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Global phase offset (radians) added to every sine term and the final
  // palette-cycle. The host (use-gpu-canvas) runs resolveModulatedParams BEFORE
  // calling buildUniforms / generate(), so this already holds the per-frame
  // value. The shader contains NO time math — it just reads u_colorPhase.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'colorPhase',
    label: 'Color Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern zoom knob (Pattern Granularity Refactor pgen#2095). granularity:true
  // marks the render-path oversample key and remains seed-randomized like
  // ordinary sliders. Default 1 is neutral. Folded into the spatial frequency.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Default modulation preset driving the plasma flow.
 *
 * A sine LFO at rate=1 sweeps colorPhase over [-2π, +2π] (depth 2π, bipolar)
 * across the 4s loop period. Because every sine term in the field is 2π-periodic
 * and `rate: 1` is an integer, colorPhase returns to its start value at the loop
 * boundary — so `loopable: true` is satisfied (seamless seam). The continuous
 * phase sweep makes both the sine field and the palette-cycle march smoothly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  colorPhase: {
    paramKey: 'colorPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full 2π cycle per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared plasma field math (must match plasma.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Accumulate the sine-sum plasma scalar at normalized coords (nx, ny) in
 * roughly [-aspect/2, aspect/2] × [-0.5, 0.5] space.
 *
 * Mirrors the GLSL `plasmaField()` in plasma.frag term-for-term so the CPU
 * generate() output and the GPU u_modActive==0.0 branch agree. Returns a value
 * that is then normalized to [0,1] before palette bucketing.
 */
function plasmaField(
  nx: number,
  ny: number,
  freq: number,
  ripple: number,
  phase: number,
): number {
  let v = 0;
  // Horizontal travelling wave.
  v += Math.sin(nx * freq + phase);
  // Vertical travelling wave at a different harmonic.
  v += Math.sin(ny * freq * 1.3 + phase * 0.9);
  // Diagonal wave (x+y) — gives the classic interlocking blobs.
  v += Math.sin((nx + ny) * freq * 0.7 + phase * 1.1);
  // Radial wave — concentric ripples emanating from center. The `ripple` knob
  // scales only this term's frequency, independent of the overall field zoom.
  const r = Math.sqrt(nx * nx + ny * ny);
  v += Math.sin(r * freq * 1.7 * ripple - phase * 1.3);
  // v ∈ [-4, 4]; normalize to [0, 1].
  return (v + 4) / 8;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — the plasma field cycles through palette[0..7]
export const plasma: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Plasma',
  description: 'Classic sine-sum demoscene plasma — flowing organic color blobs',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a handful of sin() calls + one sqrt per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./plasma.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // IMPORTANT: do NOT call randomizeDefaults() here — the dispatcher passes
      // rand:()=>0, which would land every slider at its min. Use getParam().

      // Granularity folds into the spatial frequency (lint checks the key is
      // referenced here). Higher granularity → finer plasma.
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripple = getParam(options, paramDefs, 'ripple');

      // Motion param: host already ran resolveModulatedParams, so colorPhase
      // holds the per-frame value. Shader contains no time math.
      const colorPhase = getParam(options, paramDefs, 'colorPhase');

      // Uniform list — keep in same order as 'uniform float …' in plasma.frag.
      return {
        u_freq: BASE_FREQ * granularity, // granularity folded here
        u_ripple: ripple, // radial-only frequency multiplier
        u_colorPhase: colorPhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. At colorPhase=0 (neutral) the static
  // output must match the GPU u_modActive==0.0 branch pixel-for-pixel.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for the key). Same fold as buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const ripple = getParam(options, paramDefs, 'ripple');
    const freq = BASE_FREQ * granularity;

    // Motion param: default 0 ⇒ static frame. Host pre-resolves when modulated.
    const colorPhase = getParam(options, paramDefs, 'colorPhase');

    // Pre-parse palette colors.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // Normalize coords so the field is aspect-correct and full-bleed: short edge
    // maps to 1 unit, centered at origin. Mirrors plasma.frag normalization.
    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Accumulate the plasma field (mirrors GLSL plasmaField()).
        const field = plasmaField(nx, ny, freq, ripple, colorPhase);

        // Cycle the palette with the phase so colors march, then hard-bucket.
        // Hard floor() bucketing keeps CPU and GPU static outputs identical.
        const cycled = field + colorPhase / TWO_PI;
        const bucketRaw = Math.floor(cycled * PALETTE_SIZE);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
