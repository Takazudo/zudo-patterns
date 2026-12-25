/**
 * wire-octahedron.ts — spinning wireframe-projected octahedron (animated GLSL).
 *
 * Batch 34 wireframe projected solids.
 *
 * An octahedron's 6 vertices (±X, ±Y, ±Z) are held as constants, rotated in 3D
 * by a host-resolved spin phase (compose Y+X rotations), perspective-projected
 * (p2d = p.xy / (camZ - p.z)), and its 12 edges drawn as glowing neon lines via
 * a point-to-segment SDF. The motif is tiled across the canvas (mod the coords).
 * Motion comes from the modulatable `spinPhase` — the shader has NO time math.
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

const PATTERN_NAME = 'wire-octahedron';

const TWO_PI = Math.PI * 2;

const BASE_TILE = 240;
const BASE_SOLID = 150;
// Edge half-width and camera-Z distance are now the `lineWidth` / `camZ`
// structural sliders (defaults 2.2 / 3.0 reproduce the old hardcoded constants).

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ─ seedRandomize:false (0 PRNG draws), not modulatable.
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
  {
    type: 'slider',
    key: 'camZ',
    label: 'Camera Distance',
    min: 1.6,
    max: 8,
    step: 0.05,
    defaultValue: 3.0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps spinPhase over [-2π, +2π] (depth 2π) per 4s loop.
 * Integer rate + 2π-periodic rotations ⇒ seamless loop (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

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

const OCTA_VERTS: [number, number, number][] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

const OCTA_EDGES: [number, number][] = [
  [0, 2], [0, 3], [0, 4], [0, 5],
  [1, 2], [1, 3], [1, 4], [1, 5],
  [2, 4], [4, 3], [3, 5], [5, 2],
];

// scheme-mode: indexed — neon edges (palette[1]) on bg (palette[0]).
export const wireOctahedron: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wire Octahedron',
  description: 'Spinning wireframe octahedron tiled into a neon wallpaper',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': 6 vert transforms + 12 segment distances per pixel, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 2.3, composite_4_p75_ms: 4.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./wire-octahedron.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const camZ = getParam(options, paramDefs, 'camZ');
      return {
        u_tile: BASE_TILE / granularity,
        u_solid: BASE_SOLID * granularity,
        u_lineWidth: lineWidth,
        u_camZ: camZ,
        u_spinPhase: spinPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = BASE_TILE / granularity;
    const solid = BASE_SOLID * granularity;

    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const camZ = getParam(options, paramDefs, 'camZ');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const edge = hexToRgb(paletteAt(colorScheme, 1));

    const p2d: [number, number][] = OCTA_VERTS.map((v) =>
      proj(spin3(v, spinPhase), camZ).map((c) => c * solid) as [number, number],
    );

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cellY = (y - tile * Math.floor(y / tile)) - 0.5 * tile;
      for (let x = 0; x < width; x++) {
        const cellX = (x - tile * Math.floor(x / tile)) - 0.5 * tile;

        let d = 1e9;
        for (const [a, b] of OCTA_EDGES) {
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
