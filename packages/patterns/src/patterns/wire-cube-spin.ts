/**
 * wire-cube-spin.ts — spinning wireframe-projected cube (animated GLSL pattern)
 *
 * Batch 34 wireframe projected solids.
 *
 * A unit cube's 8 vertices are held as constants, rotated in 3D by a host-
 * resolved spin phase (compose Y+X axis rotations), perspective-projected to 2D
 * (p2d = p.xy / (camZ - p.z)), and its 12 edges drawn as glowing neon lines via
 * a point-to-segment distance SDF. The motif is tiled across the canvas (mod the
 * coords) for a repeating wireframe wallpaper on a dark background. Motion comes
 * from the modulatable `spinPhase` param — the shader contains NO time math.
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

const PATTERN_NAME = 'wire-cube-spin';

const TWO_PI = Math.PI * 2;

// Base tile size in pixels (canvas tiled into cells; one cube per cell). Folded
// by granularity (higher granularity = smaller, denser tiles).
const BASE_TILE = 260;
// Base projected solid size in pixels. Folded by granularity (higher = bigger).
const BASE_SOLID = 150;
// Edge half-width and camera-Z distance are now the `lineWidth` / `camZ`
// structural sliders (defaults 2.2 / 3.0 reproduce the old hardcoded constants).

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Spin phase (radians). Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(); the shader has NO time math. Default
  // MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. All seedRandomize:false (0 PRNG draws,
  // value not varied per seed) and NOT modulatable (structural, no motion case).
  // These twins do not call randomizeDefaults, so the draw count is naturally
  // zero — seedRandomize:false also keeps getEffectiveParams() neutral.
  //
  // Edge half-width (glow radius) in pixels. Default 2.2 ≡ old LINE_WIDTH.
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 8,
    step: 0.1,
    defaultValue: 2.2,
  },
  // Camera Z distance for the perspective divide. Default 3.0 ≡ old CAMZ.
  // Lower = stronger perspective foreshortening; higher = flatter projection.
  {
    type: 'slider',
    key: 'camZ',
    label: 'Camera Distance',
    min: 1.6,
    max: 8,
    step: 0.05,
    defaultValue: 3.0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern density/size knob. granularity:true marks the render-path
  // oversample key and remains seed-randomized like ordinary sliders. Folds into
  // tile size (smaller tiles) and solid size (bigger cube).
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sine LFO at rate=1 sweeps spinPhase over [-2π, +2π] (depth 2π) across the 4s
 * loop. The two composed axis rotations use spinPhase and spinPhase*0.7; both
 * cos/sin terms are 2π-periodic and rate=1 is an integer, so the phase returns
 * to its start at the loop boundary — seamless (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared 3D math (must match wire-cube-spin.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

// rot2(a) * v with mat2(c,-s,s,c): rotates (clockwise) — mirrors helpers2 rot2.
function rot2(x: number, y: number, a: number): [number, number] {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c * x - s * y, s * x + c * y];
}

function spin3(p: [number, number, number], ph: number): [number, number, number] {
  let [x, y, z] = p;
  [x, z] = rot2(x, z, ph);
  [y, z] = rot2(y, z, ph * 0.7);
  return [x, y, z];
}

function proj(p: [number, number, number], camZ: number): [number, number] {
  const d = camZ - p[2];
  return [p[0] / d, p[1] / d];
}

function segDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  let h = denom > 0 ? (pax * bax + pay * bay) / denom : 0;
  h = Math.max(0, Math.min(1, h));
  const dx = pax - bax * h;
  const dy = pay - bay * h;
  return Math.sqrt(dx * dx + dy * dy);
}

const CUBE_VERTS: [number, number, number][] = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
];

const CUBE_EDGES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — neon edges (palette[1]) on bg (palette[0]).
export const wireCubeSpin: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wire Cube Spin',
  description: 'Spinning wireframe cube tiled into a neon wallpaper',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': 8 vert transforms + 12 segment distances per pixel, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 2.5, composite_4_p75_ms: 5.0 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./wire-cube-spin.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. getParam.
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const camZ = getParam(options, paramDefs, 'camZ');

      // Uniform order matches 'uniform float …' in wire-cube-spin.frag.
      return {
        u_tile: BASE_TILE / granularity, // granularity folded (denser tiles)
        u_solid: BASE_SOLID * granularity, // granularity folded (bigger cube)
        u_lineWidth: lineWidth,
        u_camZ: camZ,
        u_spinPhase: spinPhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // At spinPhase=0 the static output matches the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body). Same fold as buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = BASE_TILE / granularity;
    const solid = BASE_SOLID * granularity;

    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const camZ = getParam(options, paramDefs, 'camZ');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const edge = hexToRgb(paletteAt(colorScheme, 1));

    // Rotate + project all 8 verts once (same for every tile).
    const p2d: [number, number][] = CUBE_VERTS.map((v) =>
      proj(spin3(v, spinPhase), camZ).map((c) => c * solid) as [number, number],
    );

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cellY = (y - tile * Math.floor(y / tile)) - 0.5 * tile;
      for (let x = 0; x < width; x++) {
        const cellX = (x - tile * Math.floor(x / tile)) - 0.5 * tile;

        let d = 1e9;
        for (const [a, b] of CUBE_EDGES) {
          const dd = segDist(cellX, cellY, p2d[a][0], p2d[a][1], p2d[b][0], p2d[b][1]);
          if (dd < d) d = dd;
        }

        const on = d <= lineWidth ? 1 : 0;
        const [r, g, bb] = on ? edge : bg;
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = bb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
