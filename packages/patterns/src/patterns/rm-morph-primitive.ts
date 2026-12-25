/**
 * rm-morph-primitive.ts — raymarched sphere↔box↔octahedron morph (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase).
 *
 * TRUE single-pass sphere tracing: a per-pixel ray marches an SDF that morphs
 * through sphere → box → octahedron → sphere driven by the host-resolved
 * morphPhase. Adjacent primitives are blended with smin (IQ polynomial smooth-
 * min, mirrored from helpers2.glsl) for a soft transition. 6-tap normal;
 * shading = Lambert + specular + rim, palette-tinted. Background = palette[0].
 * The shader contains NO time math; the CPU generate() replicates the SAME
 * march for byte-parity at the static (morphPhase=0 → sphere) frame.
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

const PATTERN_NAME = 'rm-morph-primitive';

const TWO_PI = Math.PI * 2;

// Base scale folded by granularity (granularity = scene scale).
const BASE_SCALE = 1.0;

const RM_STEPS = 48;
const RM_MAXDIST = 16.0;
const RM_SURF = 0.001;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Morph phase (radians) cycling the sphere→box→octahedron blend. Default 0.
  {
    type: 'slider',
    key: 'morphPhase',
    label: 'Morph Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded SDF constants. seedRandomize:false (0 PRNG draws, not
  // varied per seed), not modulatable (structural geometry). These twins do not
  // call randomizeDefaults so the draw count is naturally zero.
  //
  // The three morph-target primitive sizes (× scale). Defaults 0.6 / 0.5 / 0.85
  // ≡ old sdSphere / sdBox / sdOctahedron size factors.
  {
    type: 'slider',
    key: 'sphereRadius',
    label: 'Sphere Radius',
    min: 0.2,
    max: 1.0,
    step: 0.01,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'boxRadius',
    label: 'Box Radius',
    min: 0.2,
    max: 1.0,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'octaRadius',
    label: 'Octahedron Radius',
    min: 0.3,
    max: 1.3,
    step: 0.01,
    defaultValue: 0.85,
  },
  // smin blend width (× scale) controlling how soft the morph interface is.
  // Default 0.25 ≡ old hardcoded smin k factor.
  {
    type: 'slider',
    key: 'morphBlend',
    label: 'Morph Blend',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.25,
  },
  // ── B-type granularity (scene scale) ────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  morphPhase: {
    paramKey: 'morphPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full morph cycle per loop (integer rate → seamless)
  },
};

// ─── Shared raymarch math (must match rm-morph-primitive.frag term-for-term) ──

const INV_TWO_PI = 1 / 6.28318530717958647692;

function sdSphere(px: number, py: number, pz: number, r: number): number {
  return Math.hypot(px, py, pz) - r;
}

function sdBox(px: number, py: number, pz: number, b: number): number {
  const qx = Math.abs(px) - b;
  const qy = Math.abs(py) - b;
  const qz = Math.abs(pz) - b;
  const mx = Math.max(qx, 0);
  const my = Math.max(qy, 0);
  const mz = Math.max(qz, 0);
  return Math.hypot(mx, my, mz) + Math.min(Math.max(qx, Math.max(qy, qz)), 0);
}

function sdOctahedron(px: number, py: number, pz: number, s: number): number {
  return (Math.abs(px) + Math.abs(py) + Math.abs(pz) - s) * 0.57735027;
}

// Mirrors helpers2.glsl smin() exactly (IQ quadratic smooth-min).
function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k));
  // mix(b, a, h) = b*(1-h) + a*h
  return b * (1 - h) + a * h - k * h * (1 - h);
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function sceneSDF(
  px: number,
  py: number,
  pz: number,
  scale: number,
  phase: number,
  sphereRadius: number,
  boxRadius: number,
  octaRadius: number,
  morphBlend: number,
): number {
  const m = fract(phase * INV_TWO_PI);
  const seg = m * 3;
  const ssph = sdSphere(px, py, pz, sphereRadius * scale);
  const sbox = sdBox(px, py, pz, boxRadius * scale);
  const soct = sdOctahedron(px, py, pz, octaRadius * scale);

  let a: number;
  let b: number;
  let w: number;
  if (seg < 1) {
    a = ssph;
    b = sbox;
    w = seg;
  } else if (seg < 2) {
    a = sbox;
    b = soct;
    w = seg - 1;
  } else {
    a = soct;
    b = ssph;
    w = seg - 2;
  }
  const lin = a * (1 - w) + b * w; // mix(a, b, w)
  const soft = smin(a, b, morphBlend * scale);
  const blendAmt = 4 * w * (1 - w);
  return lin * (1 - blendAmt) + soft * blendAmt; // mix(lin, soft, blendAmt)
}

function calcNormal(
  px: number,
  py: number,
  pz: number,
  scale: number,
  phase: number,
  sphereRadius: number,
  boxRadius: number,
  octaRadius: number,
  morphBlend: number,
): [number, number, number] {
  const e = 0.0008;
  const nx =
    sceneSDF(px + e, py, pz, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend) -
    sceneSDF(px - e, py, pz, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend);
  const ny =
    sceneSDF(px, py + e, pz, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend) -
    sceneSDF(px, py - e, pz, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend);
  const nz =
    sceneSDF(px, py, pz + e, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend) -
    sceneSDF(px, py, pz - e, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend);
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

// scheme-mode: indexed — palette[0]=bg, palette[1/5/7] tint the surface
export const rmMorphPrimitive: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'RM Morph Primitive',
  description: 'Raymarched primitive morphing sphere↔box↔octahedron via smin blend',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'high': per-pixel sphere-trace loop (≤48 steps), 3 SDFs + smin per tap.
  perfScore: {
    reference: { isolated_p75_ms: 16, composite_4_p75_ms: 32 },
    tier: 'high',
  },

  gpu: {
    loadFragSource: () => import('./rm-morph-primitive.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Granularity = scene scale (lint checks the key is referenced here).
      const granularity = getParam(options, paramDefs, 'granularity');
      const morphPhase = getParam(options, paramDefs, 'morphPhase');
      const sphereRadius = getParam(options, paramDefs, 'sphereRadius');
      const boxRadius = getParam(options, paramDefs, 'boxRadius');
      const octaRadius = getParam(options, paramDefs, 'octaRadius');
      const morphBlend = getParam(options, paramDefs, 'morphBlend');
      return {
        u_scale: BASE_SCALE * granularity, // granularity folded here
        u_morphPhase: morphPhase,
        u_sphereRadius: sphereRadius,
        u_boxRadius: boxRadius,
        u_octaRadius: octaRadius,
        u_morphBlend: morphBlend,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity = scene scale (lint scans this body for the key).
    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = BASE_SCALE * granularity;
    const morphPhase = getParam(options, paramDefs, 'morphPhase');

    // Structural sliders — same values the GPU buildUniforms threads.
    const sphereRadius = getParam(options, paramDefs, 'sphereRadius');
    const boxRadius = getParam(options, paramDefs, 'boxRadius');
    const octaRadius = getParam(options, paramDefs, 'octaRadius');
    const morphBlend = getParam(options, paramDefs, 'morphBlend');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const baseCol = hexToRgb(paletteAt(colorScheme, 1));
    const specCol = hexToRgb(paletteAt(colorScheme, 5));
    const rimCol = hexToRgb(paletteAt(colorScheme, 7));

    const shortEdge = Math.min(width, height);
    const llen = Math.hypot(0.6, 0.8, 0.5);
    const ldx = 0.6 / llen;
    const ldy = 0.8 / llen;
    const ldz = 0.5 / llen;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const rox = 0;
    const roy = 0;
    const roz = 3.0;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge;

        let rdx = ux;
        let rdy = uy;
        let rdz = -1.5;
        const rdlen = Math.hypot(rdx, rdy, rdz) || 1;
        rdx /= rdlen;
        rdy /= rdlen;
        rdz /= rdlen;

        let t = 0;
        let hit = false;
        for (let i = 0; i < RM_STEPS; i++) {
          const px = rox + rdx * t;
          const py = roy + rdy * t;
          const pz = roz + rdz * t;
          const d = sceneSDF(px, py, pz, scale, morphPhase, sphereRadius, boxRadius, octaRadius, morphBlend);
          if (d < RM_SURF) {
            hit = true;
            break;
          }
          t += d;
          if (t > RM_MAXDIST) break;
        }

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (hit) {
          const px = rox + rdx * t;
          const py = roy + rdy * t;
          const pz = roz + rdz * t;
          const [nx, ny, nz] = calcNormal(px, py, pz, scale, morphPhase, sphereRadius, boxRadius, octaRadius, morphBlend);
          const diff = Math.max(nx * ldx + ny * ldy + nz * ldz, 0);
          let vdx = rox - px;
          let vdy = roy - py;
          let vdz = roz - pz;
          const vlen = Math.hypot(vdx, vdy, vdz) || 1;
          vdx /= vlen;
          vdy /= vlen;
          vdz /= vlen;
          let hx = ldx + vdx;
          let hy = ldy + vdy;
          let hz = ldz + vdz;
          const hlen = Math.hypot(hx, hy, hz) || 1;
          hx /= hlen;
          hy /= hlen;
          hz /= hlen;
          const spec = Math.pow(Math.max(nx * hx + ny * hy + nz * hz, 0), 32);
          const rim = Math.pow(1 - Math.max(nx * vdx + ny * vdy + nz * vdz, 0), 3);

          const k = 0.18 + 0.82 * diff;
          r = baseCol[0] * k + specCol[0] * spec + rimCol[0] * rim * 0.6;
          g = baseCol[1] * k + specCol[1] * spec + rimCol[1] * rim * 0.6;
          b = baseCol[2] * k + specCol[2] * spec + rimCol[2] * rim * 0.6;
        }

        const idx = (y * width + x) * 4;
        data[idx] = Math.max(0, Math.min(255, r));
        data[idx + 1] = Math.max(0, Math.min(255, g));
        data[idx + 2] = Math.max(0, Math.min(255, b));
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
