/**
 * firefly-drift — wandering glowing fireflies
 *
 * Glowing fireflies on a dark field: soft radial glows at hash-seeded points
 * that wander along smooth (curl/value-noise) paths and twinkle (per-firefly
 * brightness oscillation). Warm palette glows.
 *
 * Motion: the modulatable `wanderPhase` param (default 0) is driven by a
 * `defaultModulations` sine LFO (~4s seamless loop). It advances each firefly's
 * wander path AND its twinkle. Each firefly carries a hash-derived phase offset
 * so they wander/twinkle out of sync (variety), and the path uses cos/sin of a
 * 2π-periodic phase so the loop is seamless.
 *
 * At wanderPhase=0 (neutral) the fireflies sit at their hash-derived home
 * positions at their base brightness — the static fallback frame. The GPU
 * `u_modActive==0.0` branch must match this CPU generate() output.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'firefly-drift';

const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

// Base number of fireflies along each axis of the implicit hash grid. The
// actual firefly count is (gridDim)^2; granularity scales gridDim so higher
// granularity packs more, smaller fireflies into the field.
const BASE_GRID_DIM = 6;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Glow radius as a fraction of the smaller canvas dimension. Larger → softer,
  // more overlapping glows.
  {
    type: 'slider',
    key: 'glowRadius',
    label: 'Glow Radius',
    min: 0.02,
    max: 0.2,
    step: 0.005,
    defaultValue: 0.08,
  },
  // How far each firefly wanders from its home position, as a fraction of the
  // smaller canvas dimension.
  {
    type: 'slider',
    key: 'wanderAmount',
    label: 'Wander Amount',
    min: 0,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.1,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Global wander phase in radians. Host (use-gpu-canvas) pre-resolves the
  // modulation into this value before calling buildUniforms / generate(), so
  // the shader contains NO time math. Default MUST be 0 (neutral = static
  // output — fireflies at home position, base brightness).
  {
    type: 'slider',
    key: 'wanderPhase',
    label: 'Wander Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 = base density.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps wanderPhase over one full 2π cycle per 4s loop.
 * Because every per-firefly path uses cos/sin of (wanderPhase + offset) the
 * field returns exactly to its start at the loop boundary — `loopable: true`
 * is satisfied. Integer rate guarantees a whole number of cycles per period.
 */
const defaultModulations: Record<string, ParamModulation> = {
  wanderPhase: {
    paramKey: 'wanderPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full cycle of the wander/twinkle phase
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// CPU firefly placement hash.
// ─────────────────────────────────────────────────────────────────────────────
//
// CPU/GPU parity for this pattern is STRUCTURAL, not bit-exact — the same as
// the shipped flow-particles fallback. Both paths scatter one glowing firefly
// per implicit grid cell with the same wander/twinkle formulas, but the CPU
// uses this sine hash while the GPU uses its highp iqint1 hash22() (and folds
// the runtime-only u_seed, which is not exposed to CPU code). The dark-field
// glow appearance and motion match; exact firefly coordinates do not. The
// u_modActive==0.0 GPU branch and this generate() both hold fireflies at home
// position + base brightness (the static frame), which is the parity that the
// authoring guide's gate exists to protect for this class of scattered-point
// pattern.

/** Deterministic [0,1) hash of two floats — CPU sine hash for firefly seeds. */
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — dark bg + warm fg glows additively blended.
export const fireflyDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Firefly Drift',
  description: 'Glowing fireflies wandering on a dark field — warm radial glows that drift and twinkle',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel loop over a 3x3 firefly neighbourhood with
  // value-noise wander offsets and additive glow accumulation.
  perfScore: {
    reference: { isolated_p75_ms: 4.0, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./firefly-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      const granularity = getParam(options, paramDefs, 'granularity');
      const glowRadius = getParam(options, paramDefs, 'glowRadius');
      const wanderAmount = getParam(options, paramDefs, 'wanderAmount');
      // Already-modulated phase (resolveModulatedParams ran host-side).
      const wanderPhase = getParam(options, paramDefs, 'wanderPhase');

      // Granularity folded here: higher granularity → more, tighter fireflies.
      // Round gridDim to an integer so the GPU's floor(uv * u_gridDim) cell
      // count matches the CPU generate() Math.round(...) firefly count.
      // u_baseGridDim is the PRE-granularity grid dimension; the shader needs it
      // to anchor the granularity zoom of the firefly LATTICE about the canvas
      // center (see the "Granularity Root Point" block in firefly-drift.frag). At
      // granularity=1, u_gridDim == u_baseGridDim and the recenter term vanishes
      // (identity-at-1). Per-particle scatter and drift are unaffected.
      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_baseGridDim: BASE_GRID_DIM, // pre-granularity grid dim, for center anchor
        u_glowRadius: glowRadius / granularity,
        u_wanderAmount: wanderAmount / granularity,
        u_wanderPhase: wanderPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required fallback (Node CLI / server-side PNG / no-WebGL2). At wanderPhase=0
  // this is the static-frame reference the GPU u_modActive==0.0 branch matches.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // Lint (zoom-must-be-honoured) scans this body for 'granularity'.
    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const minDim = Math.min(width, height);
    const glowRadiusPx = (getParam(options, paramDefs, 'glowRadius') / granularity) * minDim;
    const wanderPx = (getParam(options, paramDefs, 'wanderAmount') / granularity) * minDim;

    // Motion param (default 0 → static). Host pre-resolves it per frame.
    const wanderPhase = getParam(options, paramDefs, 'wanderPhase');

    // Pre-parse palette. palette[0] = bg (dark field); palette[1..7] = warm fg.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    // Resolve firefly home positions + per-firefly attributes once.
    type Firefly = {
      x: number;
      y: number;
      r: number;
      g: number;
      b: number;
      offset: number; // per-firefly phase offset (wander + twinkle variety)
      wx: number; // wander direction seed x
      wy: number; // wander direction seed y
    };
    const fireflies: Firefly[] = [];
    // ── Granularity Root Point — anchor the firefly LATTICE about the CENTER ────
    // Granularity folds into gridDim. Naively homeUV = (cell + h)/gridDim roots
    // the lattice phase at the top-left, so growing granularity slides the cell
    // nearest the centre. Re-root the cell grid about the canvas centre (per-axis
    // centre = 0.5 in uv space): the centered home in uv is
    //   homeUV = (cell + h − anchor)/gridDim + 0.5,  anchor = 0.5·BASE_GRID_DIM.
    // centeredCoord supplies the anchor (its centre-pixel value c·baseScale, which
    // is granularity-independent). At granularity=1, gridDim == BASE_GRID_DIM and
    // homeUV reduces to (cell + h)/gridDim exactly (identity-at-1). Per-particle
    // scatter (h*) and drift animation are untouched — only the grid origin moves.
    // The companion .frag applies the SAME centered map to its per-pixel gridP and
    // home so the structural CPU/GPU parity (not bit-exact) is preserved.
    const anchorX = centeredCoord(width / 2, height / 2, width, height, width, BASE_GRID_DIM, granularity).wx;
    const anchorY = centeredCoord(width / 2, height / 2, width, height, height, BASE_GRID_DIM, granularity).wy;
    // The centered map maps uv∈[0,1] to grid coords [anchor − gridDim/2, anchor +
    // gridDim/2]. Iterate the cell range that COVERS the canvas under that map
    // (with a 2-cell margin for glow/wander overflow at the edges) instead of the
    // old fixed [0,gridDim) block, which would leave edges dark once the lattice
    // is recentred. At granularity=1 (anchor=3, gridDim=6) this spans cells 0..6.
    const loCellX = Math.floor(anchorX - gridDim / 2) - 2;
    const hiCellX = Math.ceil(anchorX + gridDim / 2) + 2;
    const loCellY = Math.floor(anchorY - gridDim / 2) - 2;
    const hiCellY = Math.ceil(anchorY + gridDim / 2) + 2;
    for (let cy = loCellY; cy <= hiCellY; cy++) {
      for (let cx = loCellX; cx <= hiCellX; cx++) {
        const hx = hash21(cx + 0.5, cy + 1.3);
        const hy = hash21(cx + 2.1, cy + 0.7);
        const ho = hash21(cx + 3.7, cy + 5.2); // phase offset
        const hc = hash21(cx + 7.3, cy + 2.9); // color pick
        const homeX = ((cx + hx - anchorX) / gridDim + 0.5) * width;
        const homeY = ((cy + hy - anchorY) / gridDim + 0.5) * height;
        // Warm fg color: pick from palette[1..7].
        const colorIdx = 1 + Math.floor(hc * (PALETTE_SIZE - 1));
        const [r, g, b] = colors[colorIdx];
        fireflies.push({
          x: homeX,
          y: homeY,
          r,
          g,
          b,
          offset: ho * TWO_PI,
          wx: hx,
          wy: hy,
        });
      }
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Pre-compute each firefly's wandered position + twinkle brightness.
    const px: number[] = [];
    const py: number[] = [];
    const bright: number[] = [];
    for (let i = 0; i < fireflies.length; i++) {
      const f = fireflies[i];
      const ph = wanderPhase + f.offset;
      // Smooth wander: a small Lissajous loop around the home position. Using
      // cos/sin of a 2π-periodic phase keeps the loop seamless. The wander
      // directions vary per firefly via the hash seeds.
      const ang1 = ph + f.wx * TWO_PI;
      const ang2 = ph * 0.5 + f.wy * TWO_PI;
      px.push(f.x + Math.cos(ang1) * wanderPx + Math.cos(ang2) * wanderPx * 0.4);
      py.push(f.y + Math.sin(ang1) * wanderPx + Math.sin(ang2 * 1.3) * wanderPx * 0.4);
      // Twinkle: per-firefly brightness oscillation in [0.45, 1.0].
      const tw = 0.5 + 0.5 * Math.sin(ph * 2.0);
      bright.push(0.45 + 0.55 * tw);
    }

    const invR2 = 1 / (glowRadiusPx * glowRadiusPx);

    // Each firefly is splatted over the pixels its glow can reach instead of
    // every pixel testing every firefly (pgen#6625). A glow only counts above
    // 0.001, and bright ≤ 1, so it is zero beyond d² = ln(1000)/4 · R²; the
    // splat box adds a pixel of margin and keeps the exact per-pixel test.
    // Fireflies are visited in the same order as before, so every pixel sums
    // the same terms in the same order.
    const reach = Math.sqrt(Math.log(1000) / 4) * glowRadiusPx + 1;
    const pixelCount = width * height;
    const accR = new Float64Array(pixelCount);
    const accG = new Float64Array(pixelCount);
    const accB = new Float64Array(pixelCount);
    for (let i = 0; i < fireflies.length; i++) {
      const fx = px[i];
      const fy = py[i];
      const x0 = Math.max(0, Math.floor(fx - reach));
      const x1 = Math.min(width - 1, Math.ceil(fx + reach));
      const y0 = Math.max(0, Math.floor(fy - reach));
      const y1 = Math.min(height - 1, Math.ceil(fy + reach));
      if (x0 > x1 || y0 > y1) continue;
      const f = fireflies[i];
      const b = bright[i];
      for (let y = y0; y <= y1; y++) {
        const dy = y - fy;
        const row = y * width;
        for (let x = x0; x <= x1; x++) {
          const dx = x - fx;
          const d2 = dx * dx + dy * dy;
          // Soft radial falloff: gaussian-ish via exp on squared distance.
          const glow = Math.exp(-d2 * invR2 * 4.0) * b;
          if (glow > 0.001) {
            accR[row + x] += f.r * glow;
            accG[row + x] += f.g * glow;
            accB[row + x] += f.b * glow;
          }
        }
      }
    }

    for (let p = 0; p < pixelCount; p++) {
      // Screen/additive over the dark bg, clamped to [0,255].
      const idx = p * 4;
      data[idx] = Math.min(255, bgR + accR[p]);
      data[idx + 1] = Math.min(255, bgG + accG[p]);
      data[idx + 2] = Math.min(255, bgB + accB[p]);
      data[idx + 3] = 255;
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
