/**
 * ripple-grid.ts — animated GLSL pattern (GLSL Animated Patterns epic pgen#2522)
 *
 * Pattern: ripple-grid
 *   A regular GRID of emitter points, each radiating expanding concentric
 *   ripples (`sin(dist*freq - ripplePhase)`). The summed contributions
 *   interfere into a shimmering interference field, palette-mapped by the
 *   summed amplitude. `ripplePhase` advances every emitter's ripple phase so
 *   the waves radiate outward continuously.
 *
 *   Unlike wave-interference (which scatters its sources at random positions),
 *   ripple-grid places emitters on a deterministic NxN lattice, so the
 *   interference field is structured and lattice-symmetric.
 *
 * Implements the full animated-GLSL contract (see
 * docs/animated-glsl-pattern-authoring.md):
 *   - gpu module (programName 'ripple-grid') + single-pass .frag, no time math
 *   - animatable + perfScore (medium)
 *   - paramDefs: modulatable phase carrier `ripplePhase` (default 0) +
 *     B-type granularity slider
 *   - defaultModulations: ~4s seamless sine LFO on `ripplePhase`
 *   - CPU generate() byte-matching the GPU u_modActive==0.0 static branch
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'ripple-grid';

// Number of emitters per axis. The total emitter count is GRID_DIM^2, so this
// stays small to keep the per-pixel loop bounded (perf). Kept as a fixed
// constant (not a slider) so the emitter lattice is stable and the GLSL loop
// bound is compile-time constant.
//
// MUST stay <= MAX_GRID_DIM in ripple-grid.frag — the shader caps its emitter
// loop at MAX_GRID_DIM, so a larger GRID_DIM here would silently break CPU/GPU
// parity (CPU loops the full count, GPU caps at MAX_GRID_DIM). The assertion
// below guards that invariant at module init.
const GRID_DIM = 4; // 4x4 = 16 emitters — bounded for perf
const FRAG_MAX_GRID_DIM = 4; // mirror of MAX_GRID_DIM in ripple-grid.frag
if (GRID_DIM > FRAG_MAX_GRID_DIM) {
  throw new Error(
    `ripple-grid: GRID_DIM (${GRID_DIM}) exceeds the shader's MAX_GRID_DIM (${FRAG_MAX_GRID_DIM}); raise MAX_GRID_DIM in ripple-grid.frag to keep CPU/GPU parity.`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Ripple frequency — spatial wavelength of the concentric rings. This is the
  // domain-specific "ring density" control.
  {
    type: 'slider',
    key: 'rippleFreq',
    label: 'Ripple Frequency',
    min: 0.01,
    max: 0.12,
    step: 0.005,
    defaultValue: 0.04,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Global phase advanced into every emitter's ripple term. The host
  // (use-gpu-canvas) pre-resolves modulation into this value before calling
  // buildUniforms / generate(); the shader contains NO time math — it just
  // reads u_ripplePhase. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -6.5,
    max: 6.5,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  // Scales the ripple frequency: higher granularity → tighter rings (finer
  // detail). granularity:true keeps this slider out of the rand() stream so
  // adding it never perturbs per-seed byte-identity.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps `ripplePhase` smoothly over one full 2π cycle per
 * 4s loop, so every emitter's concentric rings expand outward continuously and
 * seamlessly. Integer rate guarantees the LFO returns to its start value at the
 * loop boundary, satisfying `loopable: true`. Depth 2π covers one complete
 * period of sin().
 */
const RIPPLE_PHASE_DEPTH = 2 * Math.PI;
const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [RIPPLE_PHASE_DEPTH],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — interference amplitude mapped across palette[0..7]
export const rippleGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ripple Grid',
  description:
    'A lattice of emitters radiating concentric ripples that interfere into a shimmering field',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': a 16-emitter inner loop with a sqrt + sin per emitter per
  // pixel — moderate ALU, heavier than a single sine wave but no fbm/voronoi.
  perfScore: {
    reference: { isolated_p75_ms: 3.5, composite_4_p75_ms: 7.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./ripple-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() here — the dispatcher passes
      // rand:()=>0, which would land every slider at its min. Use getParam().

      // Granularity (lint checks 'granularity' appears in this body): higher
      // granularity → higher effective ripple frequency (tighter rings).
      const granularity = getParam(options, paramDefs, 'granularity');
      const rippleFreq = getParam(options, paramDefs, 'rippleFreq');

      // Motion param — host already ran resolveModulatedParams, so ripplePhase
      // holds the per-frame value. Shader contains no time math.
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_gridDim: GRID_DIM,
        u_rippleFreq: rippleFreq * granularity, // granularity folded here
        u_ripplePhase: ripplePhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present (Node CLI / server PNG export / no-WebGL2).
  // The static output (ripplePhase=0) must match the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (zoom-must-be-honoured lint scans this body): fold the same
    // way as buildUniforms — higher granularity → higher effective frequency.
    const granularity = getParam(options, paramDefs, 'granularity');
    const rippleFreq = getParam(options, paramDefs, 'rippleFreq') * granularity;

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    // At ripplePhase=0: static output.
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');

    // Pre-parse palette colors (8: bg + 7 fg).
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // Build the emitter lattice — a regular GRID_DIM x GRID_DIM grid of points
    // inset half a cell from each edge so emitters sit at cell centres. This is
    // deterministic (no rand()) so the lattice is stable across frames and
    // matches the GPU emitter placement exactly.
    const emitters: { x: number; y: number }[] = [];
    for (let gy = 0; gy < GRID_DIM; gy++) {
      for (let gx = 0; gx < GRID_DIM; gx++) {
        emitters.push({
          x: ((gx + 0.5) / GRID_DIM) * width,
          y: ((gy + 0.5) / GRID_DIM) * height,
        });
      }
    }
    const emitterCount = emitters.length;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Adaptive step: larger canvases use bigger blocks for performance (matches
    // the wave-interference house convention). At the contract sizes (1280×600,
    // 400×400) and OGP (1200×630) step=1, so the GPU u_modActive==0.0 branch is
    // byte-identical; above ~1800px the CPU block-fill diverges from the exact
    // per-pixel GPU output, same as the existing siblings.
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Sum each emitter's expanding concentric ripple. ripplePhase advances
        // every emitter's phase so the rings radiate outward continuously.
        let sum = 0;
        for (const e of emitters) {
          const dx = x - e.x;
          const dy = y - e.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          sum += Math.sin(dist * rippleFreq - ripplePhase);
        }

        // Normalize the summed amplitude to [0, 1] (range is [-count, count]).
        const normalized = (sum / emitterCount + 1) / 2;

        // Hard-bucket: floor() ensures CPU and GPU static outputs match.
        // GPU u_modActive==0.0 branch uses the same floor() bucketing.
        const f = normalized * (paletteSize - 1);
        const bucket = Math.max(0, Math.min(paletteSize - 1, Math.floor(f)));

        const [r, g, b] = colors[bucket];

        // Fill the step x step block.
        for (let by = 0; by < step && y + by < height; by++) {
          for (let bx = 0; bx < step && x + bx < width; bx++) {
            const idx = ((y + by) * width + (x + bx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
