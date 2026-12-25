/**
 * voronoi-cells — breathing Worley/Voronoi cells (animated GLSL pattern).
 *
 * GLSL Animated Patterns epic pgen#2522, sub pgen#2531.
 *
 * Flat palette-colored Voronoi cells (color chosen by the F1 cell's hash) with
 * crisp anti-aliased borders derived from the F2−F1 edge. Each cell's feature
 * point orbits by the modulatable `jitterPhase` param so cell shapes breathe.
 *
 * Contract (docs/animated-glsl-pattern-authoring.md):
 *   - gpu module (programName === pattern.name, buildUniforms) + animatable
 *     + perfScore (medium) + CPU generate().
 *   - B-type granularity slider (granularityParam()) referenced in BOTH
 *     generate() and buildUniforms().
 *   - modulatable phase slider `jitterPhase` (default 0) + defaultModulations
 *     LFO on it (~4s seamless loop, integer rate).
 *   - Single-pass; NO in-shader time math (the shader reads host-resolved
 *     u_jitterPhase). At u_modActive==0.0 the GPU hard-buckets to byte-match
 *     generate(); at 1.0 it may smooth the border with mix().
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21, hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'voronoi-cells';

// Base number of cells across the canvas' shorter axis at granularity=1.
const BASE_CELL_DENSITY = 6;
// Per-cell orbit radius (fraction of one cell). Small so cells breathe, not swap.
const ORBIT_RADIUS = 0.35;

// CPU mirror of the GPU hash (lib/hash.glsl) — shared, audited module. The
// hash21/hash22 used below let generate() reproduce the GPU voronoiF1F2 so the
// static (jitterPhase=0) CPU frame byte-matches the GPU u_modActive==0.0 branch.

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Border sharpness — width of the anti-aliased F2−F1 cell border (in cell
  // units). Smaller = crisper borders. Domain-specific, not modulated.
  {
    type: 'slider',
    key: 'borderWidth',
    label: 'Border Width',
    min: 0.01,
    max: 0.2,
    step: 0.005,
    defaultValue: 0.04,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global orbit phase (radians) for the per-cell feature-point jitter. Each
  // cell adds a hash-derived phase offset, so cells breathe out of sync. The
  // host (use-gpu-canvas) pre-resolves modulation into this value before
  // buildUniforms / generate() run — the shader contains NO time math.
  // Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'jitterPhase',
    label: 'Jitter Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern zoom knob. Higher granularity → more, smaller cells. Excluded
  // from seed-randomization (granularity:true ⇒ zero rand() draws). Referenced
  // in both generate() and buildUniforms() (lint: zoom-must-be-honoured).
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps jitterPhase over one full 2π cycle per 4s loop.
 * Integer rate guarantees the LFO returns to its start value at the loop
 * boundary (loopable:true). depth=2π drives each cell's feature point through
 * a complete orbit, so borders shift smoothly and seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  jitterPhase: {
    paramKey: 'jitterPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full orbit per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — each cell picks a palette color by its cell hash.
export const voronoiCells: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Voronoi Cells',
  description: 'A mosaic of irregular flat-colored cells with crisp borders, like cracked stone or stained glass, gently shifting as it animates',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': single-pass Voronoi (3×3 neighbourhood scan per pixel).
  perfScore: {
    reference: { isolated_p75_ms: 4.0, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  // ── GPU module ───────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./voronoi-cells.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      const granularity = getParam(options, paramDefs, 'granularity');
      const borderWidth = getParam(options, paramDefs, 'borderWidth');
      // Already-modulated jitter phase (resolveModulatedParams ran host-side).
      const jitterPhase = getParam(options, paramDefs, 'jitterPhase');

      // Higher granularity → more cells. Folded here exactly as in generate().
      const cellDensity = BASE_CELL_DENSITY * granularity;

      // Uniform list — keep in same order as 'uniform float …' in the .frag.
      // u_baseCellScale is the PRE-granularity density; the shader needs it to
      // anchor the granularity zoom about the canvas center (see the .frag's
      // "Granularity Root Point" block).
      return {
        u_cellDensity: cellDensity,
        u_baseCellScale: BASE_CELL_DENSITY, // pre-granularity scale, for center anchor
        u_borderWidth: borderWidth,
        u_orbitRadius: ORBIT_RADIUS,
        u_jitterPhase: jitterPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (jitterPhase=0) is the
  // reference the GPU u_modActive==0.0 branch matches.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity (lint: zoom-must-be-honoured scans this body) ──────────────
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellDensity = BASE_CELL_DENSITY * granularity;

    const borderWidth = getParam(options, paramDefs, 'borderWidth');

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    const jitterPhase = getParam(options, paramDefs, 'jitterPhase');

    // Pre-parse palette colors (palette[0] = bg, [1..7] = fg).
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    // Cells span the shorter axis; aspect-correct so cells stay square-ish.
    const shortSide = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const TWO_PI = Math.PI * 2;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Pixel position in cell-space, anchored about the canvas center so
        // granularity scales the Voronoi lattice symmetrically (centeredCoord
        // folds the (g−1)-shaped recenter in the same float32 order as the .frag).
        // At granularity=1 this reduces to (x/shortSide)*BASE_CELL_DENSITY exactly.
        const { wx: px, wy: py } = centeredCoord(
          x,
          y,
          width,
          height,
          shortSide,
          BASE_CELL_DENSITY,
          granularity,
        );

        const baseCellX = Math.floor(px);
        const baseCellY = Math.floor(py);
        const fx = px - baseCellX;
        const fy = py - baseCellY;

        let f1 = 8.0;
        let f2 = 8.0;
        let f1cx = baseCellX;
        let f1cy = baseCellY;

        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const cellX = baseCellX + i;
            const cellY = baseCellY + j;
            const [hx, hy] = hash22(cellX, cellY);
            // Orbit the feature point: hash gives a per-cell phase + the base
            // jittered position. At jitterPhase=0 this is the static layout.
            const cellPhase = (hx + hy) * TWO_PI;
            const ang = jitterPhase + cellPhase;
            const featX = i + hx + Math.cos(ang) * ORBIT_RADIUS * (hx - 0.5);
            const featY = j + hy + Math.sin(ang) * ORBIT_RADIUS * (hy - 0.5);
            const dx = featX - fx;
            const dy = featY - fy;
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d < f1) {
              f2 = f1;
              f1 = d;
              f1cx = cellX;
              f1cy = cellY;
            } else if (d < f2) {
              f2 = d;
            }
          }
        }

        // Cell color by F1 cell hash → palette fg bucket [1..7].
        const cellHash = hash21(f1cx, f1cy);
        const bucket = 1 + Math.min(6, Math.floor(cellHash * 7));
        const cell = colors[bucket];

        // Border = F2−F1 edge. Hard floor for byte-stability (mirrors the GPU
        // u_modActive==0.0 branch): inside cell → cell color, on edge → bg.
        const edge = f2 - f1;
        // step(borderWidth, edge): edge < borderWidth → border (bg), else cell.
        const isBorder = edge < borderWidth ? 1 : 0;
        const r = isBorder ? bg[0] : cell[0];
        const g = isBorder ? bg[1] : cell[1];
        const b = isBorder ? bg[2] : cell[2];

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
