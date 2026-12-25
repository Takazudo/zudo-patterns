/**
 * interference-dots — moiré dot-grid interference (GLSL Animated Patterns pgen#2522,
 * Wave 5 / sub pgen#2545).
 *
 * Two overlapping square dot grids at slightly different scales and rotations
 * are MULTIPLIED together. Where both grids place a dot the product is bright;
 * the small scale/rotation mismatch makes those coincidences drift across the
 * canvas as moiré rosettes and beats. This is the DOT-grid cousin of the
 * existing `moire` pattern (which interferes LINE grids).
 *
 * Motion: the modulatable `offsetPhase` param (default 0) advances grid B's
 * rotation and translational offset so the moiré beats travel. A sine LFO
 * (rate=1, ~4s seamless loop) drives it via defaultModulations.
 *
 * CPU/GPU byte-match: at offsetPhase=0 the CPU generate() and the GPU
 * u_modActive==0.0 branch use the same interference→floor()→palette bucketing.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'interference-dots';
const PALETTE_SIZE = 8;

/** Base cell size in pixels at granularity=1 (folded by granularity). */
const BASE_CELL_SIZE = 48;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Relative scale of grid B vs grid A. A small offset from 1.0 is what makes
  // the two grids beat against each other — too close to 1.0 = coarse beats,
  // further away = tighter rosettes.
  {
    type: 'slider',
    key: 'scaleRatio',
    label: 'Scale Ratio',
    min: 1.02,
    max: 1.4,
    step: 0.01,
    defaultValue: 1.08,
  },
  // Base rotation of grid B relative to grid A, in degrees.
  {
    type: 'slider',
    key: 'angleB',
    label: 'Grid Angle',
    min: 0,
    max: 45,
    step: 1,
    defaultValue: 7,
  },
  // Dot radius as a fraction of the cell (0..0.5). Fatter dots → broader,
  // softer rosettes.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.42,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Drives grid B's extra rotation + offset. Host pre-resolves modulation into
  // this value before buildUniforms / generate(). The shader contains NO time
  // math — it just reads u_offsetPhase. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'offsetPhase',
    label: 'Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 is neutral.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps offsetPhase smoothly over one full 2π cycle per
 * 4s loop. Integer rate guarantees the LFO returns to its start value at the
 * loop boundary, so `loopable: true` holds. As offsetPhase oscillates, grid B
 * slowly spins and slides, sweeping the moiré rosettes/beats across the canvas.
 */
const defaultModulations: Record<string, ParamModulation> = {
  offsetPhase: {
    paramKey: 'offsetPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full cycle
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared dot-field math (mirrored in interference-dots.frag)
// ─────────────────────────────────────────────────────────────────────────────

/** GLSL fract(): x - floor(x), always in [0,1). */
function fract(x: number): number {
  return x - Math.floor(x);
}

/** GLSL smoothstep(edge0, edge1, x). */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Smooth radial dot field for a point in grid-local space (one cell spans
 * [0,1]). ~1 at a cell centre, ~0 between cells. Identical math to the GLSL
 * dotField().
 */
function dotField(gx: number, gy: number, dotRadius: number): number {
  const cx = fract(gx) - 0.5;
  const cy = fract(gy) - 0.5;
  const d = Math.sqrt(cx * cx + cy * cy);
  return 1 - smoothstep(0, dotRadius, d);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — interference strength maps across palette[0..7]
export const interferenceDots: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Interference Dots',
  description:
    'Two overlapping dot grids multiply into hypnotic moiré rosettes that drift across the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': two grid lookups + a couple of trig calls per pixel, no loops,
  // no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  // ── GPU module ───────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./interference-dots.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Read every param with getParam().

      // Granularity folded here (lint checks 'granularity' appears in this body).
      // Higher granularity → smaller cells (more dots).
      const granularity = getParam(options, paramDefs, 'granularity');
      const scaleRatio = getParam(options, paramDefs, 'scaleRatio');
      const angleBDeg = getParam(options, paramDefs, 'angleB');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');

      // Motion param — host already ran resolveModulatedParams, so offsetPhase
      // holds the per-frame value. Shader contains no time math.
      const offsetPhase = getParam(options, paramDefs, 'offsetPhase');

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cellSize: BASE_CELL_SIZE / granularity,
        u_scaleRatio: scaleRatio,
        u_angleB: (angleBDeg * Math.PI) / 180,
        u_dotRadius: dotRadius,
        u_offsetPhase: offsetPhase,
      };
    },
  },

  // ── CPU generate() ───────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (offsetPhase=0) must
  // match the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity — the lint rule scans this body for 'granularity'. Fold it the
    // same way as buildUniforms: higher granularity → smaller cells.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = BASE_CELL_SIZE / granularity;

    const scaleRatio = getParam(options, paramDefs, 'scaleRatio');
    const cellB = cellSize * scaleRatio;
    const dotRadius = getParam(options, paramDefs, 'dotRadius');

    const angleBDeg = getParam(options, paramDefs, 'angleB');
    // Motion param: default 0 → static output. When a modulation is active the
    // host pre-pass has already resolved this to the per-frame value.
    const offsetPhase = getParam(options, paramDefs, 'offsetPhase');
    const angleB = (angleBDeg * Math.PI) / 180 + offsetPhase * 0.15;
    const cosB = Math.cos(angleB);
    const sinB = Math.sin(angleB);
    const offB = offsetPhase * 0.2;

    // Pre-parse palette colors.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cx0 = width * 0.5;
    const cy0 = height * 0.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Work relative to the canvas centre (shared rotation origin).
        const px = x - cx0;
        const py = y - cy0;

        // Grid A: axis-aligned, base cell size.
        const a = dotField(px / cellSize, py / cellSize, dotRadius);

        // Grid B: rotate (rot2(angleB) * p), scale, drifting offset.
        // rot2(a) from helpers2 is the column-major mat2(c,-s,s,c); evaluated
        // as rot2(a)*p in GLSL that is (c*px + s*py, -s*px + c*py). Mirror that
        // exact form here so the GPU u_modActive==0.0 branch byte-matches.
        const rx = cosB * px + sinB * py;
        const ry = -sinB * px + cosB * py;
        const b = dotField(rx / cellB + offB, ry / cellB, dotRadius);

        // Interference: multiply the two dot fields → moiré rosettes/beats.
        const interference = a * b;

        // Map across the palette with floor() bucketing (matches GPU static).
        const f = interference * PALETTE_SIZE;
        let bucket = Math.floor(f);
        if (bucket < 0) bucket = 0;
        if (bucket > PALETTE_SIZE - 1) bucket = PALETTE_SIZE - 1;

        const [r, g, bl] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = bl;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
