/**
 * orb-gel-beads.ts — gel beads that analytically merge (smin) into shaded blobs
 *
 * GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647.
 *
 * A grid of gel beads that merge with their neighbors. Each cell holds one
 * bead; the normalized distance to the bead in a 3x3 neighborhood is combined
 * with a polynomial smooth-min (smin) into a merged distance field. Inside the
 * blob (d < 1) z = sqrt(1 - d^2) reconstructs a rounded surface (no raymarch);
 * the normal is the analytic field gradient lifted to (gx, gy, z) → Lambert +
 * specular. The modulatable `mergePhase` breathes the bead radius so neighbors
 * merge and separate. Shader has NO time math.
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

const PATTERN_NAME = 'orb-gel-beads';

const TWO_PI = Math.PI * 2;

const BASE_CELL = 110;

const LIGHT: [number, number, number] = [
  0.5773502691896258,
  0.5773502691896258,
  0.5773502691896258,
];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'radius',
    label: 'Bead Radius',
    min: 0.4,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Merge phase (radians) breathing the bead radius. Default MUST be 0.
  {
    type: 'slider',
    key: 'mergePhase',
    label: 'Merge Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. seedRandomize:false ⇒ 0 PRNG draws, not
  // varied per seed; NOT modulatable (structural — the merge motion is carried by
  // mergePhase).
  //
  // smin blend width — how aggressively neighboring beads fuse. Default 0.6 ≡ old
  // constant.
  {
    type: 'slider',
    key: 'mergeK',
    label: 'Merge Softness',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Specular highlight tightness (pow exponent). Default 24 ≡ old constant.
  {
    type: 'slider',
    key: 'specPower',
    label: 'Specular Tightness',
    min: 4,
    max: 96,
    step: 1,
    defaultValue: 24,
  },
  // ── B-type granularity = bead density ─────────────────────────────────────
  granularityParam(),
];

/**
 * A sine LFO at rate=1 sweeps mergePhase over one full 2π cycle per 4s loop, so
 * beads pulse from merged to separate and back. Integer rate ⇒ seamless seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  mergePhase: {
    paramKey: 'mergePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared smin + field math (must match orb-gel-beads.frag / helpers2.glsl exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** IQ quadratic smooth-min — mirrors helpers2.glsl smin() with the k<=0 guard. */
function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k));
  // mix(b, a, h) = b*(1-h) + a*h
  return b * (1 - h) + a * h - k * h * (1 - h);
}

function beadDist(
  px: number,
  py: number,
  ci: number,
  cj: number,
  cell: number,
  beadR: number,
): number {
  const cx = (ci + 0.5) * cell;
  const cy = (cj + 0.5) * cell;
  const dx = px - cx;
  const dy = py - cy;
  return Math.sqrt(dx * dx + dy * dy) / beadR;
}

/** Merged 3x3-neighborhood distance field at (px, py). */
function mergedField(
  px: number,
  py: number,
  baseI: number,
  baseJ: number,
  cell: number,
  beadR: number,
  k: number,
): number {
  let d = 1e9;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const di = beadDist(px, py, baseI + i, baseJ + j, cell, beadR);
      d = smin(d, di, k);
    }
  }
  return d;
}

// scheme-mode: indexed — merged-blob brightness maps across palette[1..7]
export const orbGelBeads: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orb Gel Beads',
  description: 'Gel beads that smoothly merge into shaded 3D blobs',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': 9-tap smin field + 4 extra field taps for the gradient normal.
  perfScore: {
    reference: { isolated_p75_ms: 9.0, composite_4_p75_ms: 18.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./orb-gel-beads.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const radius = getParam(options, paramDefs, 'radius');
      const mergePhase = getParam(options, paramDefs, 'mergePhase');
      const mergeK = getParam(options, paramDefs, 'mergeK');
      const specPower = getParam(options, paramDefs, 'specPower');
      return {
        u_cell: BASE_CELL / granularity, // granularity folded here
        u_radius: radius,
        u_mergePhase: mergePhase,
        u_mergeK: mergeK,
        u_specPower: specPower,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const radiusParam = getParam(options, paramDefs, 'radius');
    const mergePhase = getParam(options, paramDefs, 'mergePhase');
    const mergeK = getParam(options, paramDefs, 'mergeK');
    const specPower = getParam(options, paramDefs, 'specPower');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const beadR = radiusParam * cell * 0.5 * (0.8 + 0.2 * Math.sin(mergePhase));
    const k = mergeK;
    const eps = 1.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const baseI = Math.floor(x / cell);
        const baseJ = Math.floor(y / cell);

        const d = mergedField(x, y, baseI, baseJ, cell, beadR, k);

        let r: number;
        let g: number;
        let b: number;
        if (d > 1) {
          [r, g, b] = colors[0];
        } else {
          const z = Math.sqrt(Math.max(0, 1 - d * d));
          const dxp = mergedField(x + eps, y, baseI, baseJ, cell, beadR, k);
          const dxm = mergedField(x - eps, y, baseI, baseJ, cell, beadR, k);
          const dyp = mergedField(x, y + eps, baseI, baseJ, cell, beadR, k);
          const dym = mergedField(x, y - eps, baseI, baseJ, cell, beadR, k);
          let nx = dxp - dxm;
          let ny = dyp - dym;
          let nz = Math.max(0.001, z);
          const nlen = Math.sqrt(nx * nx + ny * ny + nz * nz);
          nx /= nlen;
          ny /= nlen;
          nz /= nlen;
          const diff = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
          let hx = LIGHT[0];
          let hy = LIGHT[1];
          let hz = LIGHT[2] + 1;
          const hlen = Math.sqrt(hx * hx + hy * hy + hz * hz);
          hx /= hlen;
          hy /= hlen;
          hz /= hlen;
          const ndoth = Math.max(0, nx * hx + ny * hy + nz * hz);
          const spec = Math.pow(ndoth, specPower);
          const v = Math.max(0, Math.min(1, 0.18 + 0.7 * diff + 0.5 * spec));
          const bucketF = Math.floor(v * 7);
          const bucket = 1 + Math.max(0, Math.min(6, bucketF));
          [r, g, b] = colors[bucket];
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
