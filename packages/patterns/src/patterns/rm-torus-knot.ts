/**
 * rm-torus-knot.ts — raymarched torus tumbling with a p,q twist (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase).
 *
 * TRUE single-pass sphere tracing: a per-pixel ray marches the SDF of a torus
 * whose tube thickness lobes around the ring (a cheap p=2,q=3 knot silhouette),
 * tumbling on 2 axes by the host-resolved spinPhase. 6-tap normal; shading =
 * Lambert + specular + rim, palette-tinted. Background = palette[0]. The shader
 * contains NO time math; the CPU generate() replicates the SAME march for
 * byte-parity at the static (spinPhase=0) frame.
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

const PATTERN_NAME = 'rm-torus-knot';

const TWO_PI = Math.PI * 2;

// Base scale folded by granularity (granularity = scene scale).
const BASE_SCALE = 1.0;

const RM_STEPS = 48;
const RM_MAXDIST = 16.0;
const RM_SURF = 0.001;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Spin phase (radians) driving the 2-axis tumble. Default MUST be 0.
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
  // Promoted hardcoded SDF constants. seedRandomize:false (0 PRNG draws, not
  // varied per seed), not modulatable (structural geometry). These twins do not
  // call randomizeDefaults so the draw count is naturally zero.
  //
  // Torus major (ring) radius (× scale). Default 0.6 ≡ old t.x factor.
  {
    type: 'slider',
    key: 'majorRadius',
    label: 'Major Radius',
    min: 0.2,
    max: 1.0,
    step: 0.01,
    defaultValue: 0.6,
  },
  // Torus base minor (tube) radius (× scale). Default 0.22 ≡ old t.y factor.
  {
    type: 'slider',
    key: 'minorRadius',
    label: 'Minor Radius',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Knot lobe winding numbers — the tube thickness lobes as
  // sin(lobeP·ang)·cos(lobeQ·ang). Defaults 3 / 2 ≡ old hardcoded (p=2,q=3)
  // silhouette. Integer step keeps the float32 uniform on exact integers.
  {
    type: 'slider',
    key: 'lobeP',
    label: 'Lobe P',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'lobeQ',
    label: 'Lobe Q',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 2,
  },
  // ── B-type granularity (scene scale) ────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full 2π tumble per loop (integer rate → seamless)
  },
};

// ─── Shared raymarch math (must match rm-torus-knot.frag term-for-term) ───────

function rotXY(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
): [number, number, number] {
  const cx = Math.cos(ax);
  const sx = Math.sin(ax);
  let y = cx * py - sx * pz;
  let z = sx * py + cx * pz;
  let x = px;
  const cy = Math.cos(ay);
  const sy = Math.sin(ay);
  const nx = cy * x + sy * z;
  const nz = -sy * x + cy * z;
  x = nx;
  z = nz;
  return [x, y, z];
}

function sdTorusKnot(
  px: number,
  py: number,
  pz: number,
  major: number,
  minor: number,
  lobeP: number,
  lobeQ: number,
): number {
  const ang = Math.atan2(pz, px);
  const lobe = 0.5 + 0.5 * Math.sin(lobeP * ang) * Math.cos(lobeQ * ang);
  const minorR = minor * (0.6 + 0.5 * lobe);
  const qx = Math.hypot(px, pz) - major;
  const qy = py;
  return Math.hypot(qx, qy) - minorR;
}

function sceneSDF(
  px: number,
  py: number,
  pz: number,
  scale: number,
  phase: number,
  major: number,
  minor: number,
  lobeP: number,
  lobeQ: number,
): number {
  const [rx, ry, rz] = rotXY(px, py, pz, phase * 0.8, phase);
  return sdTorusKnot(rx, ry, rz, major * scale, minor * scale, lobeP, lobeQ);
}

function calcNormal(
  px: number,
  py: number,
  pz: number,
  scale: number,
  phase: number,
  major: number,
  minor: number,
  lobeP: number,
  lobeQ: number,
): [number, number, number] {
  const e = 0.0008;
  const nx =
    sceneSDF(px + e, py, pz, scale, phase, major, minor, lobeP, lobeQ) -
    sceneSDF(px - e, py, pz, scale, phase, major, minor, lobeP, lobeQ);
  const ny =
    sceneSDF(px, py + e, pz, scale, phase, major, minor, lobeP, lobeQ) -
    sceneSDF(px, py - e, pz, scale, phase, major, minor, lobeP, lobeQ);
  const nz =
    sceneSDF(px, py, pz + e, scale, phase, major, minor, lobeP, lobeQ) -
    sceneSDF(px, py, pz - e, scale, phase, major, minor, lobeP, lobeQ);
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

// scheme-mode: indexed — palette[0]=bg, palette[2/4/6] tint the surface
export const rmTorusKnot: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'RM Torus Knot',
  description: 'Raymarched lobed torus knot tumbling on two axes — Lambert + rim shading',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'high': per-pixel sphere-trace loop (≤48 steps) + 6-tap normal + atan.
  perfScore: {
    reference: { isolated_p75_ms: 15, composite_4_p75_ms: 30 },
    tier: 'high',
  },

  gpu: {
    loadFragSource: () => import('./rm-torus-knot.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Granularity = scene scale (lint checks the key is referenced here).
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const majorRadius = getParam(options, paramDefs, 'majorRadius');
      const minorRadius = getParam(options, paramDefs, 'minorRadius');
      const lobeP = getParam(options, paramDefs, 'lobeP');
      const lobeQ = getParam(options, paramDefs, 'lobeQ');
      return {
        u_scale: BASE_SCALE * granularity, // granularity folded here
        u_spinPhase: spinPhase,
        u_majorRadius: majorRadius,
        u_minorRadius: minorRadius,
        u_lobeP: lobeP,
        u_lobeQ: lobeQ,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity = scene scale (lint scans this body for the key).
    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = BASE_SCALE * granularity;
    const spinPhase = getParam(options, paramDefs, 'spinPhase');

    // Structural sliders — same values the GPU buildUniforms threads.
    const majorRadius = getParam(options, paramDefs, 'majorRadius');
    const minorRadius = getParam(options, paramDefs, 'minorRadius');
    const lobeP = getParam(options, paramDefs, 'lobeP');
    const lobeQ = getParam(options, paramDefs, 'lobeQ');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const baseCol = hexToRgb(paletteAt(colorScheme, 2));
    const specCol = hexToRgb(paletteAt(colorScheme, 4));
    const rimCol = hexToRgb(paletteAt(colorScheme, 6));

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
          const d = sceneSDF(px, py, pz, scale, spinPhase, majorRadius, minorRadius, lobeP, lobeQ);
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
          const [nx, ny, nz] = calcNormal(px, py, pz, scale, spinPhase, majorRadius, minorRadius, lobeP, lobeQ);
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
