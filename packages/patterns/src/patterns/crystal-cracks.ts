/**
 * crystal-cracks — crystalline faceted facets with glowing edges
 *
 * Sharp crystal facets derived from the Voronoi F2−F1 edge field: thin glowing
 * facet borders over flat faceted cell fills, like cracked crystal / stained
 * glass. Distinct from `glass` (blurred fractal shards) — here the look is
 * clean polygonal faceting with luminous edges.
 *
 * Motion: a modulatable phase param `edgePhase` (default 0) driven by a
 * `defaultModulations` sine LFO (~4s seamless loop). It drifts the Voronoi
 * feature seeds (so facets slowly shimmer/re-shape) and pulses the edge
 * sharpness (so the cracks breathe). The fragment shader contains NO time
 * math — it reads the host-resolved `u_edgePhase`.
 *
 * Contract: GLSL Animated Patterns epic pgen#2522, Wave 3 / pgen#2532.
 * See docs/animated-glsl-pattern-authoring.md.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21, hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'crystal-cracks';

const PALETTE_SIZE = 8;

// Base Voronoi lattice frequency in cells per pixel (before granularity).
// ~14 cells across a 1280px-wide canvas at granularity=1 — coarse, readable
// facets at both 1280×600 and 400×400.
const BASE_CELL_FREQ = 0.011;

// CPU mirror of the GLSL hash / voronoiF1F2 (lib/hash.glsl + lib/helpers2.glsl).
// hash21/hash22 come from the shared, audited _gpu-parity-hash module; the
// voronoiF1F2 below reproduces the shader's 3×3 Worley scan on the CPU so the
// static (edgePhase=0) generate() output byte-matches the GPU u_modActive==0.0
// branch.

/**
 * Worley F1/F2 — mirrors voronoiF1F2 in lib/helpers2.glsl.
 * Returns [f1, f2, cellHash]: nearest distance, 2nd-nearest distance, and a
 * [0,1) hash of the F1 cell.
 */
function voronoiF1F2(px: number, py: number): [number, number, number] {
  const baseX = Math.floor(px);
  const baseY = Math.floor(py);
  const fx = px - baseX;
  const fy = py - baseY;

  let f1 = 8.0;
  let f2 = 8.0;
  let f1cx = baseX;
  let f1cy = baseY;

  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cellX = baseX + i;
      const cellY = baseY + j;
      const [hx, hy] = hash22(cellX, cellY);
      const dx = i + hx - fx;
      const dy = j + hy - fy;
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

  return [f1, f2, hash21(f1cx, f1cy)];
}

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Edge glow thickness — larger = thinner, sharper crystal cracks.
  {
    type: 'slider',
    key: 'edgeWidth',
    label: 'Edge Width',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.08,
  },
  // Edge brightness — how strongly the glowing borders blend toward white.
  {
    type: 'slider',
    key: 'edgeGlow',
    label: 'Edge Glow',
    min: 0.3,
    max: 2.0,
    step: 0.1,
    defaultValue: 1.2,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Animation phase (radians). Drifts the Voronoi seeds + pulses edge sharpness.
  // Host pre-resolves modulation into this value before buildUniforms/generate.
  // The shader contains NO time math. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'edgePhase',
    label: 'Edge Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ───────────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 is neutral.
  // Higher granularity → more (smaller) facets.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps edgePhase over one full 2π cycle per 4s loop.
 * The shader's drift (rot2 + sin/cos offset) and edge pulse (cos) are all 2π-
 * periodic, so rate=1 / depth=2π returns to the start value at the loop
 * boundary — the seam is invisible (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  edgePhase: {
    paramKey: 'edgePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full cycle
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — facets tinted by cell-hash across fg palette[1..7]
export const crystalCracks: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Crystal Cracks',
  description:
    'Crystalline faceted cells with thin glowing borders — sharp polygonal stained-glass faceting',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': single-pass Voronoi (3×3 neighbourhood scan) per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  // ── GPU module ───────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./crystal-cracks.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Read granularity and fold it: higher granularity → higher cell freq
      // (more, smaller facets). Lint checks 'granularity' appears here.
      const granularity = getParam(options, paramDefs, 'granularity');
      const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
      const edgeGlow = getParam(options, paramDefs, 'edgeGlow');
      // Already-resolved phase (resolveModulatedParams ran host-side).
      const edgePhase = getParam(options, paramDefs, 'edgePhase');

      // Uniform list — same order as the 'uniform float …' in the .frag.
      // u_baseCellFreq is the PRE-granularity frequency; the shader needs it to
      // anchor the granularity zoom about the canvas center.
      return {
        u_cellFreq: BASE_CELL_FREQ * granularity, // granularity folded here
        u_baseCellFreq: BASE_CELL_FREQ,            // pre-granularity freq, for center anchor
        u_edgeWidth: edgeWidth,
        u_edgeGlow: edgeGlow,
        u_edgePhase: edgePhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (edgePhase=0) mirrors
  // the GPU u_modActive==0.0 branch: flat cell-hash facet fill + glowing F2−F1
  // borders, using the same hash/voronoi math as helpers2.glsl.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ────────────────────────────────────────────────────────────
    // Lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellFreq = BASE_CELL_FREQ * granularity;

    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const edgeGlow = getParam(options, paramDefs, 'edgeGlow');

    // Motion param: default 0 → static. When modulation is active the host
    // pre-pass has already resolved this to the per-frame value.
    const edgePhase = getParam(options, paramDefs, 'edgePhase');
    const modActive = edgePhase !== 0;

    // Lattice drift mirrors the shader: rotate the sample point by a small
    // angle and translate it. At edgePhase=0 this is the identity.
    const driftAngle = edgePhase * 0.05;
    const cosD = Math.cos(driftAngle);
    const sinD = Math.sin(driftAngle);
    const offX = Math.sin(edgePhase) * 0.25;
    const offY = Math.cos(edgePhase) * 0.25;

    // Edge sharpness pulse — only when modulation is active (keeps static
    // output stable). cos() is seamless over the loop (edgePhase=0 → pulse=1).
    const pulse = modActive ? 0.65 + 0.35 * Math.cos(edgePhase) : 1.0;

    // Seed offset decorrelates the lattice per pattern slug.
    //
    // INTENTIONAL CPU/GPU DELTA (mirrors glass.frag DELTA #1/#6): the GPU
    // shader uses the host-resolved `u_seed` float directly, but `generate()`
    // only receives randomness via `options.rand()` — `PatternOptions` exposes
    // no raw seed. So the CPU draws one PRNG value here as the lattice offset
    // seed. The facet *layout* therefore differs between the CPU and GPU paths
    // for a given slug; the byte-match contract that matters (#6 of the
    // authoring guide) is the per-path static gate — at edgePhase=0 the CPU
    // output is the still frame and the GPU `u_modActive==0.0` branch is its
    // own still frame, each stable for replays at the same seed. Exact
    // pixel-equality across the two backends is out of scope (no shared seed).
    const seed = options.rand();
    const seedOffX = seed * 137.13;
    const seedOffY = seed * 911.7;

    // Pre-parse foreground palette colors (indices 1..7) + bright crack color.
    const fgColors: [number, number, number][] = [];
    for (let i = 1; i < PALETTE_SIZE; i++) {
      fgColors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Canvas-center in pixel space — used to anchor the lattice zoom so
    // granularity scales symmetrically from the center (identity-at-1: at
    // cellFreq==BASE_CELL_FREQ the offset vanishes).
    const canvasCX = width * 0.5;
    const canvasCY = height * 0.5;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Sample point in lattice space, anchored about the canvas center so
        // granularity scales the Voronoi lattice symmetrically. The recenter
        // formula: px = (x - cx)*cellFreq + cx*BASE_CELL_FREQ + seedOffX.
        // At granularity=1 cellFreq==BASE_CELL_FREQ and this reduces to
        // x*cellFreq+seedOffX exactly (identity-at-1).
        let px = (x - canvasCX) * cellFreq + canvasCX * BASE_CELL_FREQ + seedOffX;
        let py = (y - canvasCY) * cellFreq + canvasCY * BASE_CELL_FREQ + seedOffY;
        const rx = cosD * px + sinD * py + offX;
        const ry = -sinD * px + cosD * py + offY;
        px = rx;
        py = ry;

        const [f1, f2, cellId] = voronoiF1F2(px, py);
        const edgeField = f2 - f1;

        // Facet fill: hard floor() bucket of cell hash → fg palette index.
        let idx = Math.floor(cellId * (PALETTE_SIZE - 1));
        if (idx < 0) idx = 0;
        if (idx > PALETTE_SIZE - 2) idx = PALETTE_SIZE - 2;
        const facet = fgColors[idx];

        // Glowing border: smoothstep(0, edgeWidth, edgeField) inverted.
        const t = Math.min(1, Math.max(0, edgeField / edgeWidth));
        const ss = t * t * (3 - 2 * t); // smoothstep
        const edge = 1 - ss;
        const blend = Math.min(1, Math.max(0, edge * edgeGlow * pulse));

        // edgeColor = mix(facet, white, 0.85)
        const ecR = facet[0] + (255 - facet[0]) * 0.85;
        const ecG = facet[1] + (255 - facet[1]) * 0.85;
        const ecB = facet[2] + (255 - facet[2]) * 0.85;

        const r = facet[0] + (ecR - facet[0]) * blend;
        const g = facet[1] + (ecG - facet[1]) * blend;
        const b = facet[2] + (ecB - facet[2]) * blend;

        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
