/**
 * mandala.ts — animated blooming radial mandala (GLSL Animated Patterns pgen#2544)
 *
 * Concentric rings of repeated petal/motif shapes with N-fold radial symmetry.
 * The polar angle is wrapped into a single wedge (N-fold symmetry), the radius
 * is banded into concentric rings, and each ring carries a petal motif whose
 * size is driven by the modulatable `bloomPhase` param. `bloomPhase` also
 * slowly rotates the whole mandala.
 *
 * Contract (see docs/animated-glsl-pattern-authoring.md):
 *   - gpu + animatable + perfScore(medium) + paramDefs (B-type granularity).
 *   - modulatable phase slider `bloomPhase` (default 0) + defaultModulations LFO (~4s).
 *   - CPU generate() byte-matches the GPU u_modActive==0.0 static branch.
 *   - NO u_timeSec time math — motion comes from host-resolved u_bloomPhase.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'mandala';

const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // N-fold radial symmetry — number of repeated wedges around the centre.
  {
    type: 'slider',
    key: 'symmetry',
    label: 'Symmetry',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  // Number of concentric rings the radius is banded into.
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Bloom phase: scales the per-ring petal motifs (bloom in/out) and slowly
  // rotates the mandala. Host (use-gpu-canvas) pre-resolves modulation into this
  // value before buildUniforms / generate() runs — the shader contains NO time
  // math, it just reads u_bloomPhase. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'bloomPhase',
    label: 'Bloom Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // More granularity → finer / more ornate motif detail (more rings & wedges).
  // granularity:true marks the render-path oversample key and remains
  // seed-randomized like ordinary sliders; defaultValue 1 is the canonical
  // mandala scale.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps bloomPhase over one full cycle per 4s loop.
 * Depth 2π gives bloomPhase ∈ [-2π, 2π]; the bloom term reads sin(bloomPhase)
 * so the motifs pulse in and out, and the rotation term reads bloomPhase
 * directly for a slow turn. Integer rate=1 guarantees a seamless loop (the LFO
 * returns to its start value at the loop boundary), satisfying loopable:true.
 */
const defaultModulations: Record<string, ParamModulation> = {
  bloomPhase: {
    paramKey: 'bloomPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full cycle depth (radians)
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared CPU/GPU motif math — keep in lockstep with mandala.frag
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Wrap an angle into a single N-fold wedge, mirrored within the wedge so petals
 * are bilaterally symmetric. Returns a value in [0, wedge/2].
 */
function wrapWedge(angle: number, wedge: number): number {
  // Bring angle into [0, 2π).
  let a = angle % TWO_PI;
  if (a < 0) a += TWO_PI;
  // Position within the wedge, mirrored about its centre.
  const w = a % wedge;
  return Math.abs(w - wedge * 0.5);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — rings/petals cycle through palette[0..7]
export const mandala: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Mandala',
  description: 'Blooming radial mandala — concentric rings of N-fold petal motifs that pulse and rotate',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': polar transform + per-ring trig + smooth petal SDF per pixel,
  // moderate ALU but no fbm / no loops.
  perfScore: {
    reference: { isolated_p75_ms: 4.0, composite_4_p75_ms: 8.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./mandala.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0.
      // Granularity folds into ring/wedge counts — lint checks 'granularity'
      // appears in this body. Higher granularity → more ornate detail.
      const granularity = getParam(options, paramDefs, 'granularity');
      const symmetry = getParam(options, paramDefs, 'symmetry') * granularity;
      const rings = getParam(options, paramDefs, 'rings') * granularity;

      // Motion param — host already ran resolveModulatedParams. NO time math.
      const bloomPhase = getParam(options, paramDefs, 'bloomPhase');

      // Uniform list — same order as 'uniform float …' in mandala.frag.
      return {
        u_symmetry: symmetry,
        u_rings: rings,
        u_bloomPhase: bloomPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even with gpu present. At bloomPhase=0 the output must match the
  // GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for 'granularity'). Fold into counts.
    const granularity = getParam(options, paramDefs, 'granularity');
    const symmetry = getParam(options, paramDefs, 'symmetry') * granularity;
    const rings = getParam(options, paramDefs, 'rings') * granularity;

    // Motion param: default 0 → static frame. Host pre-resolves when modulating.
    const bloomPhase = getParam(options, paramDefs, 'bloomPhase');

    // Pre-parse palette colors.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cx = width * 0.5;
    const cy = height * 0.5;
    const minDim = Math.min(width, height);
    // Radius normalised so the mandala fits the shorter axis with a small margin.
    const maxR = minDim * 0.48;

    const wedge = TWO_PI / Math.max(1, symmetry);
    // Slow rotation: bloomPhase turns the whole mandala gently.
    const rot = bloomPhase * 0.15;
    // Bloom scale: motifs grow/shrink with sin(bloomPhase). At bloomPhase=0 → 1.
    const bloom = 1.0 + 0.35 * Math.sin(bloomPhase);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const radius = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx) + rot;

        // Radial band index → which ring this pixel belongs to.
        const rNorm = radius / maxR;
        let bucket: number;

        if (rNorm > 1.0) {
          // Outside the mandala disc — background.
          bucket = 0;
        } else {
          const ringF = rNorm * rings;
          const ringIdx = Math.floor(ringF);
          // Position within the current ring band [0,1).
          const ringFrac = ringF - ringIdx;

          // Wedge-wrapped, mirrored angle → bilateral petal coordinate.
          const wedgeCoord = wrapWedge(angle, wedge);
          // Normalise wedge coord to [0,1] across half the wedge.
          const aNorm = wedgeCoord / (wedge * 0.5 + 1e-6);

          // Petal motif: a lobe centred in the ring band whose angular width
          // breathes with the bloom scale. Within a petal → fg color keyed by
          // ring; outside → background.
          const petalRadial = 1.0 - Math.abs(ringFrac - 0.5) * 2.0; // 0 at edges, 1 mid
          const petalAngular = 1.0 - aNorm; // 1 at wedge centre, 0 at seam
          const motif = petalRadial * petalAngular * bloom;

          if (motif > 0.5) {
            // Foreground petal — color cycles per ring through palette[1..7].
            bucket = (ringIdx % (PALETTE_SIZE - 1)) + 1;
          } else {
            bucket = 0;
          }
        }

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
