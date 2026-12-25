/**
 * truchet-flow — flowing Truchet arcs (GLSL Animated Patterns epic pgen#2522)
 *
 * A Truchet tiling of quarter-circle arcs. Each tile picks one of two
 * orientations from a per-tile hash; the quarter circles connect across tile
 * edges into long meandering curves with a crisp line-art look. The modulatable
 * `rotPhase` param sweeps a diagonal wave of tile flips across the grid so the
 * curves continuously re-route (~4s seamless loop via the default modulation).
 *
 * CPU/GPU byte-match: the static branch (u_modActive==0.0 / rotPhase=0) renders
 * a FIXED hashed orientation per tile, drawn with a HARD edge. generate() below
 * mirrors that exactly — same iqint1/hash21 orientation hash, same hard-edge
 * per-pixel arc test. The animated GPU branch adds the phase-driven flip wave
 * and softens the arc edge for anti-aliased motion.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'truchet-flow';

// Base tile size in pixels (before granularity fold). Higher granularity → more,
// smaller tiles. Chosen so both 1280×600 and 400×400 show many full tiles.
const BASE_TILE = 90;

// GPU hash mirror: hash21 comes from the shared, audited _gpu-parity-hash
// module (bit-exact mirror of lib/hash.glsl) so generate() picks the SAME
// per-tile orientation as the GPU static branch.

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Arc line thickness as a fraction of the tile size.
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Rotation phase driving the diagonal flip wave. Host pre-resolves modulation
  // into this value before buildUniforms / generate(). The shader contains NO
  // time math — it just reads u_rotPhase. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'rotPhase',
    label: 'Rotation Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob (Pattern Granularity Refactor). granularity:true marks
  // the render-path oversample key and remains seed-randomized like ordinary
  // sliders. Default 1 is neutral for the tile size.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps rotPhase over one full 2π cycle per 4s loop.
 * Because the flip wave reads cos(... + rotPhase), a full 2π sweep returns the
 * wave to its start at the loop boundary — `rate: 1` (integer) guarantees the
 * seam is invisible, satisfying `loopable: true`.
 */
const defaultModulations: Record<string, ParamModulation> = {
  rotPhase: {
    paramKey: 'rotPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full cycle of the flip wave per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Arc distance helper (mirrors arcDistance() in the .frag)
// ─────────────────────────────────────────────────────────────────────────────

function arcDistance(lx: number, ly: number, orient: number): number {
  let ax: number, ay: number, bx: number, by: number;
  if (orient === 0) {
    ax = 0; ay = 0; bx = 1; by = 1;
  } else {
    ax = 1; ay = 0; bx = 0; by = 1;
  }
  const dA = Math.abs(Math.hypot(lx - ax, ly - ay) - 0.5);
  const dB = Math.abs(Math.hypot(lx - bx, ly - by) - 0.5);
  return Math.min(dA, dB);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — arcs tinted from palette[1..7] per tile hash; bg = palette[0]
export const truchetFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Truchet Flow',
  description: 'Crisp curved arcs tiled across a grid that link up into flowing, maze-like paths',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel grid math + a couple of length() calls, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  // ── GPU module ───────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./truchet-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Higher granularity → smaller tiles (more of them).
      const granularity = getParam(options, paramDefs, 'granularity');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      // Host already ran resolveModulatedParams, so rotPhase is the per-frame value.
      const rotPhase = getParam(options, paramDefs, 'rotPhase');

      // Uniform list — same order as the 'uniform float …' decls in the .frag.
      // The grid-phase centering offset in the .frag uses only u_tileSize; no
      // separate base-scale uniform is needed for grid-loop centering.
      return {
        u_tileSize: BASE_TILE / granularity, // granularity folded here
        u_lineWidth: lineWidth,
        u_rotPhase: rotPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (rotPhase=0) must match
  // the GPU u_modActive==0.0 branch pixel-for-pixel: same orientation hash, same
  // hard-edge arc test, same per-tile colour pick.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity: higher → smaller tiles. Lint scans this body for 'granularity'.
    // Granularity zoom is anchored about the canvas CENTER via centeredGridOrigin
    // — see pattern-spec §"Granularity Root Point". At granularity=1 the offset
    // vanishes (identity-at-1).
    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = BASE_TILE / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    // The per-tile orientation hash is seed-INDEPENDENT (derived purely from the
    // integer tile coordinates), exactly like the GPU shader's static branch.
    // u_seed is forced nonzero for real slugs, so mixing it into the hash would
    // make the CPU and GPU pick different orientations and break the
    // u_modActive==0.0 byte-match. The seed still varies the color scheme.
    // The static path does not use rotPhase (the flip wave is animated-only).

    // Pre-parse palette colors (palette[0] = bg, [1..7] = fg).
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Tile lattice — mirror of the shader. ox/oy shift the grid so the
        // nearest grid line to the canvas center lands on it (center-root fix).
        const gx = (x + ox) / tileSize;
        const gy = (y + oy) / tileSize;
        const cellX = Math.floor(gx);
        const cellY = Math.floor(gy);
        const localX = gx - cellX;
        const localY = gy - cellY;

        // Per-tile orientation from the mirrored iqint1/hash21 hash (seed-free).
        const h = hash21(cellX, cellY);
        const orient = h < 0.5 ? 0 : 1;

        const d = arcDistance(localX, localY, orient);

        // Hard edge: inside the half-width band → arc colour, else bg.
        let r: number, g: number, b: number;
        if (d < lineWidth) {
          let colorIdx = Math.floor(h * 7) + 1;
          if (colorIdx < 1) colorIdx = 1;
          if (colorIdx > paletteSize - 1) colorIdx = paletteSize - 1;
          [r, g, b] = colors[colorIdx];
        } else {
          [r, g, b] = bg;
        }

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
