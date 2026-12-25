/**
 * wire-rings-saturn.ts — tilted concentric orbiting rings (animated GLSL).
 *
 * Batch 34 wireframe projected solids.
 *
 * A set of concentric rings, sampled at fixed angles into 3D points, is tilted
 * about the X axis (a Saturn lean) and orbited about the Y axis by a host-
 * resolved orbit phase, then perspective-projected (p2d = p.xy/(camZ - p.z)).
 * Consecutive sample points on each ring form glowing neon edges drawn via a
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

const PATTERN_NAME = 'wire-rings-saturn';

const TWO_PI = Math.PI * 2;

const BASE_TILE = 300;
const BASE_SOLID = 150;
const SEG = 24; // samples per ring (GLSL loop bound — kept constant).
// Edge half-width, camera-Z, ring tilt and ring count are now the `lineWidth` /
// `camZ` / `tilt` / `ringCount` structural sliders (defaults 2.2 / 3.0 / 1.05 / 3
// reproduce the old hardcoded constants). MAX_RINGS caps the GLSL loop.
const MAX_RINGS = 8; // MUST match WRS_MAX_RINGS in the frag.

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Orbit phase (radians) — spins the whole ring set about the Y axis. Host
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
  // Tilt of the ring plane about the X axis (radians) — the Saturn lean.
  // Default 1.05 ≡ old TILT.
  {
    type: 'slider',
    key: 'tilt',
    label: 'Ring Tilt',
    min: 0,
    max: 1.57,
    step: 0.01,
    defaultValue: 1.05,
  },
  // Number of concentric rings. Default 3 ≡ old RINGS. Integer step so the
  // float32 uniform lands on an exact integer (loop-cap parity).
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 1,
    max: MAX_RINGS,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps orbitPhase over [-2π, +2π] (depth 2π) per 4s loop.
 * Integer rate + 2π-periodic Y-orbit ⇒ seamless loop (loopable: true).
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

// Sample a ring point at radius/angle, tilt about X, orbit about Y by ph,
// then project. Mirrors ringPoint() in the frag term-for-term.
function ringPoint(
  radius: number,
  ang: number,
  ph: number,
  tilt: number,
  camZ: number,
): [number, number] {
  let x = radius * Math.cos(ang);
  let y = 0;
  let z = radius * Math.sin(ang);
  [y, z] = rot2(y, z, tilt);
  [x, z] = rot2(x, z, ph);
  const d = camZ - z;
  return [x / d, y / d];
}

// scheme-mode: indexed — neon edges (palette[1]) on bg (palette[0]).
export const wireRingsSaturn: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wire Rings Saturn',
  description: 'Tilted concentric orbiting rings tiled into a neon wallpaper',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': 3 rings × 24 segment distances per pixel, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 4.2, composite_4_p75_ms: 7.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./wire-rings-saturn.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const camZ = getParam(options, paramDefs, 'camZ');
      const tilt = getParam(options, paramDefs, 'tilt');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      return {
        u_tile: BASE_TILE / granularity,
        u_solid: BASE_SOLID * granularity,
        u_lineWidth: lineWidth,
        u_camZ: camZ,
        u_tilt: tilt,
        u_ringCount: ringCount,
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
    const ringCount = getParam(options, paramDefs, 'ringCount');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const edge = hexToRgb(paletteAt(colorScheme, 1));

    // Pre-sample every ring's projected points once (same for every tile).
    const rings: [number, number][][] = [];
    for (let ri = 0; ri < ringCount; ri++) {
      const radius = 0.5 + 0.25 * ri;
      const pts: [number, number][] = [];
      for (let s = 0; s <= SEG; s++) {
        const ang = (TWO_PI * s) / SEG;
        const p = ringPoint(radius, ang, orbitPhase, tilt, camZ);
        pts.push([p[0] * solid, p[1] * solid]);
      }
      rings.push(pts);
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cellY = (y - tile * Math.floor(y / tile)) - 0.5 * tile;
      for (let x = 0; x < width; x++) {
        const cellX = (x - tile * Math.floor(x / tile)) - 0.5 * tile;

        let d = 1e9;
        for (let ri = 0; ri < ringCount; ri++) {
          const pts = rings[ri];
          for (let s = 0; s < SEG; s++) {
            const dd = segDist(cellX, cellY, pts[s][0], pts[s][1], pts[s + 1][0], pts[s + 1][1]);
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
