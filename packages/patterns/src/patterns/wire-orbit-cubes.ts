/**
 * wire-orbit-cubes.ts — small cubes orbiting a center in 3D (animated GLSL).
 *
 * Batch 34 wireframe projected solids.
 *
 * Several small cubes are evenly spaced on a tilted orbit circle around the
 * origin. The whole orbit (and each cube's own spin) advances with a host-
 * resolved orbit phase; every cube's 8 corners are perspective-projected
 * (p2d = p.xy/(camZ - p.z)) and its 12 edges drawn as glowing neon lines via a
 * point-to-segment SDF. The motif is tiled across the canvas (mod the coords).
 * Motion comes from the modulatable `orbitPhase` — the shader has NO time math.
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

const PATTERN_NAME = 'wire-orbit-cubes';

const TWO_PI = Math.PI * 2;

const BASE_TILE = 320;
const BASE_SOLID = 180;
// Edge half-width, camera-Z, orbit tilt/radius, cube size and cube count are now
// the `lineWidth` / `camZ` / `tilt` / `orbitRadius` / `cubeSize` / `cubeCount`
// structural sliders (defaults 2.2 / 4.0 / 0.6 / 1.0 / 0.28 / 4 reproduce the old
// hardcoded constants). MAX_CUBES caps the GLSL cube loop.
const MAX_CUBES = 8; // MUST match WOQ_MAX_CUBES in the frag.

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Orbit phase (radians) — advances the orbit and each cube's self-spin. Host
  // pre-resolves modulation; the shader has NO time math. Default MUST be 0.
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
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
  // Camera Z distance for the perspective divide. Default 4.0 ≡ old CAMZ.
  {
    type: 'slider',
    key: 'camZ',
    label: 'Camera Distance',
    min: 2,
    max: 9,
    step: 0.05,
    defaultValue: 4.0,
  },
  // Tilt of the orbit plane about the X axis (radians). Default 0.6 ≡ old TILT.
  {
    type: 'slider',
    key: 'tilt',
    label: 'Orbit Tilt',
    min: 0,
    max: 1.57,
    step: 0.01,
    defaultValue: 0.6,
  },
  // Orbit radius (unit space). Default 1.0 ≡ old ORBIT_R.
  {
    type: 'slider',
    key: 'orbitRadius',
    label: 'Orbit Radius',
    min: 0.3,
    max: 2.5,
    step: 0.01,
    defaultValue: 1.0,
  },
  // Half-extent of each small cube (unit space). Default 0.28 ≡ old CUBE.
  {
    type: 'slider',
    key: 'cubeSize',
    label: 'Cube Size',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Number of cubes on the orbit. Default 4 ≡ old NCUBES. Integer step so the
  // float32 uniform lands on an exact integer (loop-cap + spacing parity).
  {
    type: 'slider',
    key: 'cubeCount',
    label: 'Cube Count',
    min: 1,
    max: MAX_CUBES,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps orbitPhase over [-2π, +2π] (depth 2π) per 4s loop.
 * Integer rate + 2π-periodic orbit/spin ⇒ seamless loop (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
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

function proj(x: number, y: number, z: number, camZ: number): [number, number] {
  const d = camZ - z;
  return [x / d, y / d];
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

// scheme-mode: indexed — neon edges (palette[1]) on bg (palette[0]).
export const wireOrbitCubes: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wire Orbit Cubes',
  description: 'Small cubes orbiting a center, tiled into a neon wallpaper',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': 4 cubes × 12 segment distances per pixel, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 4.5, composite_4_p75_ms: 8.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./wire-orbit-cubes.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const camZ = getParam(options, paramDefs, 'camZ');
      const tilt = getParam(options, paramDefs, 'tilt');
      const orbitRadius = getParam(options, paramDefs, 'orbitRadius');
      const cubeSize = getParam(options, paramDefs, 'cubeSize');
      const cubeCount = getParam(options, paramDefs, 'cubeCount');
      return {
        u_tile: BASE_TILE / granularity,
        u_solid: BASE_SOLID * granularity,
        u_lineWidth: lineWidth,
        u_camZ: camZ,
        u_tilt: tilt,
        u_orbitRadius: orbitRadius,
        u_cubeSize: cubeSize,
        u_cubeCount: cubeCount,
        u_orbitPhase: orbitPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = BASE_TILE / granularity;
    const solid = BASE_SOLID * granularity;

    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const camZ = getParam(options, paramDefs, 'camZ');
    const tilt = getParam(options, paramDefs, 'tilt');
    const orbitRadius = getParam(options, paramDefs, 'orbitRadius');
    const cubeSize = getParam(options, paramDefs, 'cubeSize');
    const cubeCount = getParam(options, paramDefs, 'cubeCount');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const edge = hexToRgb(paletteAt(colorScheme, 1));

    // Pre-project every cube's 8 corners once (same for every tile). Mirrors
    // the per-cube math in the frag term-for-term.
    const cubes: [number, number][][] = [];
    for (let c = 0; c < cubeCount; c++) {
      const oa = (TWO_PI * c) / cubeCount + orbitPhase;
      let cx = orbitRadius * Math.cos(oa);
      let cy = 0;
      let cz = orbitRadius * Math.sin(oa);
      [cy, cz] = rot2(cy, cz, tilt);

      const pts: [number, number][] = [];
      for (const v of CUBE_VERTS) {
        let px = v[0] * cubeSize;
        const py = v[1] * cubeSize;
        let pz = v[2] * cubeSize;
        [px, pz] = rot2(px, pz, orbitPhase);
        const p = proj(px + cx, py + cy, pz + cz, camZ);
        pts.push([p[0] * solid, p[1] * solid]);
      }
      cubes.push(pts);
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cellY = (y - tile * Math.floor(y / tile)) - 0.5 * tile;
      for (let x = 0; x < width; x++) {
        const cellX = (x - tile * Math.floor(x / tile)) - 0.5 * tile;

        let d = 1e9;
        for (let c = 0; c < cubeCount; c++) {
          const pts = cubes[c];
          for (const [a, b] of CUBE_EDGES) {
            const dd = segDist(cellX, cellY, pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
            if (dd < d) d = dd;
          }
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
