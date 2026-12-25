/**
 * kaleidoscope — mirrored radial N-fold symmetry over an fbm/voronoi field.
 *
 * GLSL Animated Patterns epic pgen#2522, Wave 5 / sub pgen#2543.
 *
 * Folds the plane into N angular mirror sectors (the polar angle is wrapped into
 * one wedge of width 2π/N and reflected within it) and samples a voronoi/fbm
 * field THROUGH the fold → kaleidoscopic N-fold symmetry with rich palette
 * coloring. The modulatable `rotPhase` param rotates the source field beneath
 * the symmetry fold, so the kaleidoscope appears to slowly turn while its mirror
 * structure stays put.
 *
 * Contract (animated-glsl-pattern-authoring.md):
 *  - gpu module (programName === name, buildUniforms)
 *  - animatable + perfScore (medium — voronoi + fbm warp)
 *  - paramDefs: B-type granularity + modulatable phase `rotPhase` (default 0)
 *  - defaultModulations: sine LFO on rotPhase, integer rate, ~4s seamless loop
 *  - CPU generate() fallback; field is SEED-INDEPENDENT and uses the same fold +
 *    same hard floor() bucketing as the GPU static branch (u_modActive==0.0).
 *    Pixel-exact CPU↔GPU equality is not guaranteed for fbm/voronoi (the GPU
 *    noise/hash twins use a different gradient table than core — see
 *    lib/noise2d.glsl), but the fold, warp structure, and bucketing all match.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, createNoise2D, fbm, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'kaleidoscope';

const TWO_PI = Math.PI * 2;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of angular mirror sectors → N-fold symmetry. Integer-stepped.
  {
    type: 'slider',
    key: 'sectors',
    label: 'Sectors',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Rotation of the source field beneath the symmetry fold, in radians. Host
  // pre-resolves modulation into this value before buildUniforms / generate().
  // The shader contains NO time math — it just reads u_rotPhase.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'rotPhase',
    label: 'Rotation Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  // Per-pattern zoom knob (Pattern Granularity Refactor). granularity:true
  // marks the render-path oversample key and remains seed-randomized like
  // ordinary sliders. Default 1 → baseScale alone.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sine LFO at rate=1 sweeps rotPhase smoothly over [-2π, +2π] across the 4s
 * loop. `rate: 1` (integer) guarantees the LFO returns to its start value at the
 * loop boundary, so `loopable: true` holds. The depth 2π means the source field
 * rotates one full turn over the cycle, oscillating back and forth beneath the
 * fixed mirror fold for a gentle breathing-kaleidoscope motion.
 */
const defaultModulations: Record<string, ParamModulation> = {
  rotPhase: {
    paramKey: 'rotPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full turn of the source field per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// CPU field — mirror of kaleidoscope.frag's kaleidoField()
// ─────────────────────────────────────────────────────────────────────────────

// Base field frequency before granularity fold. Mirrors u_fieldScale = base * g.
const BASE_FIELD_SCALE = 3.0;

/** Deterministic [0,1)^2 hash for the CPU voronoi (twin of helpers2 hash22). */
function hash22(ix: number, iy: number): [number, number] {
  // Simple, internally-consistent decorrelated hash. Cross-backend voronoi
  // pixel-equality is not guaranteed by the lib (different gradient tables),
  // so this only needs to be self-consistent + banding-free on the CPU side.
  const s = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453;
  const t = Math.sin(ix * 269.5 + iy * 183.3) * 21982.1234;
  return [s - Math.floor(s), t - Math.floor(t)];
}

/** voronoi F1/F2 over a 3×3 neighbourhood — twin of helpers2 voronoiF1F2. */
function voronoiF1F2(px: number, py: number): { f1: number; f2: number } {
  const bx = Math.floor(px);
  const by = Math.floor(py);
  const fx = px - bx;
  const fy = py - by;
  let f1 = 8.0;
  let f2 = 8.0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const [hx, hy] = hash22(bx + i, by + j);
      const dx = i + hx - fx;
      const dy = j + hy - fy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return { f1, f2 };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — folded field cycles through palette[0..7]
export const kaleidoscope: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kaleidoscope',
  description:
    'A kaleidoscope view where mirrored wedges repeat around a center, with the underlying texture slowly rotating to keep the symmetry shifting',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': single-pass voronoi (3×3 scan) + an fbm warp per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./kaleidoscope.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const sectors = getParam(options, paramDefs, 'sectors');
      // Motion param — host resolved per-frame; shader does no time math.
      const rotPhase = getParam(options, paramDefs, 'rotPhase');

      // Uniform list — same order as the 'uniform float …' decls in the .frag.
      return {
        u_sectors: Math.max(1, Math.round(sectors)),
        u_fieldScale: BASE_FIELD_SCALE * granularity, // granularity folded here
        u_rotPhase: rotPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even with gpu present. The static output (rotPhase=0) is the
  // reference the GPU u_modActive==0.0 branch mirrors: same seed-independent
  // fold, same warp-argument structure, same hard floor() bucketing. (Exact
  // pixel equality is not guaranteed for fbm/voronoi across backends.)
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity (lint scans this body for 'granularity') ─────────────────
    const granularity = getParam(options, paramDefs, 'granularity');
    const fieldScale = BASE_FIELD_SCALE * granularity;

    const sectors = Math.max(1, Math.round(getParam(options, paramDefs, 'sectors')));
    const wedge = TWO_PI / sectors;

    // Motion param: read straight from params (default 0). At rotPhase=0 this
    // produces the static-fallback frame matching the GPU static branch.
    const rotPhase = getParam(options, paramDefs, 'rotPhase');

    // Seed-INDEPENDENT noise: fixed seed so the field matches the GPU shader
    // (which does not feed u_seed into the field domain) and is stable.
    const noise = createNoise2D(() => 0.5);

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const aspect = width / height;
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Center to [-0.5, 0.5] and aspect-correct (mirror of the .frag).
        const cx = (x + 0.5) / width - 0.5;
        const cy = (y + 0.5) / height - 0.5;
        const px = cx * aspect;
        const py = cy;

        // Cartesian → polar (angle in (-π, π], matching helpers2 toPolar).
        const radius = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Fold the angle into one mirror wedge then reflect within it.
        let a = angle % wedge;
        if (a < 0) a += wedge;          // mod() → [0, wedge)
        a = Math.abs(a - 0.5 * wedge);  // reflect → mirror symmetry

        // Rotate the source field beneath the fold.
        const sampleAngle = a + rotPhase;

        // Folded cartesian sample point in field space.
        const fxp = Math.cos(sampleAngle) * radius * fieldScale;
        const fyp = Math.sin(sampleAngle) * radius * fieldScale;

        // Voronoi cell edges + fbm warp + radial banding (mirror of .frag).
        const { f1, f2 } = voronoiF1F2(fxp, fyp);
        const warp = fbm(noise, fxp * 0.5 + radius * fieldScale, fyp * 0.5, 4);
        const edges = f2 - f1;
        const field = edges * 0.6 + warp * 0.5 + radius * fieldScale * 0.15;

        // Hard floor bucket — cyclic wrap through the palette (matches GPU).
        const f = field * paletteSize;
        const bucketRaw = Math.floor(f);
        const bucket = ((bucketRaw % paletteSize) + paletteSize) % paletteSize;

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
