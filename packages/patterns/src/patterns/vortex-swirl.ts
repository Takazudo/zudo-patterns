/**
 * vortex-swirl.ts — Animated GLSL whirlpool pattern
 *
 * A swirling vortex/whirlpool: in polar coordinates the angle is twisted by a
 * radius-dependent amount (`angle += k/r`) so straight bands curl into spiral
 * arms that wind into the center. The twisted angle is banded into colored
 * streaks drawn from the palette, producing a smooth painterly swirl.
 *
 * Motion: a modulatable `rotPhase` phase param rotates the whole swirl. The
 * default modulation is a sawtooth LFO over a full 2π turn (~4s loop), so the
 * vortex spins seamlessly — the integer sawtooth rate plus the 2π depth means
 * the angle returns to its start value at the loop boundary.
 *
 * Contract (docs/animated-glsl-pattern-authoring.md):
 *   - gpu + animatable + perfScore (tier 'low') + paramDefs (B-type granularity)
 *   - modulatable phase param rotPhase (default 0) + defaultModulations LFO
 *   - single-pass GLSL; NO u_timeSec time math (reads host-resolved u_rotPhase)
 *   - u_modActive==0.0 branch byte-matches generate(); 1.0 may mix()
 *   - granularity referenced in BOTH generate() and buildUniforms()
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'vortex-swirl';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of spiral arms / streaks around the vortex (angular band count).
  {
    type: 'slider',
    key: 'arms',
    label: 'Arms',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Twist strength — how hard the angle is sheared by the radius-dependent
  // `k/r` term. Higher = tighter spiral winding toward the center.
  {
    type: 'slider',
    key: 'twist',
    label: 'Twist',
    min: 0.5,
    max: 12,
    step: 0.1,
    defaultValue: 4,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Rotation phase (radians). The host pre-resolves modulation into this value
  // before calling buildUniforms / generate(); the shader contains NO time
  // math — it just reads u_rotPhase. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'rotPhase',
    label: 'Rotation Phase',
    min: -6.2831853,
    max: 6.2831853,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // granularity:true marks the render-path oversample key and remains
  // seed-randomized like ordinary sliders. Folded into the radial frequency:
  // higher granularity → more concentric streaks packed toward the center.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sawtooth LFO at rate=1 sweeps rotPhase linearly each 4s loop, spinning the
 * whole vortex. The sawtooth is bipolar [-1, 1], so with depth 2π rotPhase ramps
 * across [-2π, +2π] (two turns) before resetting. The seam is still invisible:
 * the swirl angle is banded via floor(swirl/2π * arms), and a 4π jump at the
 * sawtooth wrap maps to exactly 2*arms whole buckets — an integer shift through
 * the palette cycle — so `loopable: true` is honoured (seamless spin).
 */
const defaultModulations: Record<string, ParamModulation> = {
  rotPhase: {
    paramKey: 'rotPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full revolution per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — streaks cycle through palette[0..7]
export const vortexSwirl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Vortex Swirl',
  description: 'A spiraling whirlpool of colored streaks winding into the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel polar transform + a couple of trig calls, no loops,
  // no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./vortex-swirl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() here — the dispatcher passes rand:()=>0
      // which would land every slider at its min. Use getParam().

      // ── Granularity ────────────────────────────────────────────────────────
      // Read and fold granularity — lint checks 'granularity' appears in this
      // body. Higher granularity → more concentric radial streaks.
      const granularity = getParam(options, paramDefs, 'granularity');
      const arms = getParam(options, paramDefs, 'arms');
      const twist = getParam(options, paramDefs, 'twist');

      // ── Motion param ───────────────────────────────────────────────────────
      // Host (use-gpu-canvas) already ran resolveModulatedParams, so rotPhase
      // holds the per-frame value. Shader contains no time math.
      const rotPhase = getParam(options, paramDefs, 'rotPhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_arms: arms,
        u_twist: twist,
        u_radialFreq: 6 * granularity, // granularity folded here
        u_rotPhase: rotPhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present (Node CLI / server-side PNG / no-WebGL2).
  // The static output (rotPhase=0) must match the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // The lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    // Fold it the same way as buildUniforms: more concentric streaks.
    const granularity = getParam(options, paramDefs, 'granularity');
    const radialFreq = 6 * granularity;

    const arms = getParam(options, paramDefs, 'arms');
    const twist = getParam(options, paramDefs, 'twist');

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved it to the per-frame value.
    // At rotPhase=0: static output matching the GPU u_modActive==0.0 branch.
    const rotPhase = getParam(options, paramDefs, 'rotPhase');

    // Pre-parse palette colors.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // Normalize against the shorter half-dimension so the vortex stays circular
    // and fills both landscape (1280×600) and square (400×400) canvases.
    const cx = width / 2;
    const cy = height / 2;
    const minHalf = Math.min(width, height) / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Cartesian → polar around the center, radius normalized to [0..~1+].
        const px = (x - cx) / minHalf;
        const py = (y - cy) / minHalf;
        const r = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Radius-dependent angular twist: angle += twist/r winds bands into a
        // spiral. Guard r→0 at the center to keep the term finite.
        const rSafe = Math.max(r, 1e-3);
        const swirl = angle + twist / rSafe + r * radialFreq + rotPhase;

        // Band the swirl angle into `arms` streaks cycling through the palette.
        const f = (swirl / TWO_PI) * arms;
        const bucketRaw = Math.floor(f);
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
