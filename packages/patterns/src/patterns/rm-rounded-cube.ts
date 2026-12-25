/**
 * rm-rounded-cube.ts — raymarched rounded box rotating on 2 axes (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase).
 *
 * TRUE single-pass sphere tracing: a per-pixel camera ray marches the SDF of a
 * rounded box (sdRoundBox) that spins on 2 axes by the host-resolved spinPhase.
 * Surface normal by 6-tap gradient; shading = Lambert + specular + rim, tinted
 * by the palette. Background = palette[0]. The shader contains NO time math —
 * spinPhase is host-resolved per frame. The CPU generate() replicates the SAME
 * march (same step count, same SDF, same shading) so the GPU u_modActive==0.0
 * static branch matches the CPU output.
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

const PATTERN_NAME = 'rm-rounded-cube';

const TWO_PI = Math.PI * 2;

// Base half-extent of the box. Folded by granularity (granularity = scene scale).
const BASE_SCALE = 1.0;

// March budget — kept low (≤48) so the CPU generate() (pixels × steps) stays
// within the test budget; the GPU shader uses the same const RM_STEPS.
const RM_STEPS = 48;
const RM_MAXDIST = 16.0;
const RM_SURF = 0.001;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Spin phase (radians) driving the 2-axis rotation of the box. Host pre-
  // resolves modulation into this value before buildUniforms / generate(). The
  // shader contains NO time math — it just reads u_spinPhase.
  // Default MUST be 0 (neutral = static output, Convention 2).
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
  // Promoted hardcoded SDF constants. All seedRandomize:false (0 PRNG draws,
  // not varied per seed) and NOT modulatable (structural geometry, no motion
  // case). These twins do not call randomizeDefaults so the draw count is
  // naturally zero; seedRandomize:false also keeps getEffectiveParams() neutral.
  //
  // Box half-extent (× scale). Default 0.55 ≡ old sdRoundBox b factor.
  {
    type: 'slider',
    key: 'boxExtent',
    label: 'Box Extent',
    min: 0.2,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.55,
  },
  // Corner rounding radius (× scale). Default 0.12 ≡ old sdRoundBox r factor.
  {
    type: 'slider',
    key: 'cornerRadius',
    label: 'Corner Radius',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.12,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern scene-scale knob. granularity:true marks the render-path
  // oversample key and remains seed-randomized like ordinary sliders.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps spinPhase over [-2π, +2π] (depth 2π, bipolar)
 * across the 4s loop. Because the rotation is 2π-periodic and rate=1 is an
 * integer, spinPhase returns to its start value at the loop boundary, so
 * `loopable: true` is satisfied (seamless seam).
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full 2π rotation cycle per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared raymarch math (must match rm-rounded-cube.frag term-for-term)
// ─────────────────────────────────────────────────────────────────────────────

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

function sdRoundBox(
  px: number,
  py: number,
  pz: number,
  b: number,
  r: number,
): number {
  const qx = Math.abs(px) - b;
  const qy = Math.abs(py) - b;
  const qz = Math.abs(pz) - b;
  const mx = Math.max(qx, 0);
  const my = Math.max(qy, 0);
  const mz = Math.max(qz, 0);
  const outside = Math.sqrt(mx * mx + my * my + mz * mz);
  const inside = Math.min(Math.max(qx, Math.max(qy, qz)), 0);
  return outside + inside - r;
}

function sceneSDF(
  px: number,
  py: number,
  pz: number,
  scale: number,
  phase: number,
  boxExtent: number,
  cornerRadius: number,
): number {
  const [rx, ry, rz] = rotXY(px, py, pz, phase, phase * 0.7);
  return sdRoundBox(rx, ry, rz, boxExtent * scale, cornerRadius * scale);
}

function calcNormal(
  px: number,
  py: number,
  pz: number,
  scale: number,
  phase: number,
  boxExtent: number,
  cornerRadius: number,
): [number, number, number] {
  const e = 0.0008;
  const nx =
    sceneSDF(px + e, py, pz, scale, phase, boxExtent, cornerRadius) -
    sceneSDF(px - e, py, pz, scale, phase, boxExtent, cornerRadius);
  const ny =
    sceneSDF(px, py + e, pz, scale, phase, boxExtent, cornerRadius) -
    sceneSDF(px, py - e, pz, scale, phase, boxExtent, cornerRadius);
  const nz =
    sceneSDF(px, py, pz + e, scale, phase, boxExtent, cornerRadius) -
    sceneSDF(px, py, pz - e, scale, phase, boxExtent, cornerRadius);
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — palette[0]=bg, palette[1/3/5] tint the shaded surface
export const rmRoundedCube: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'RM Rounded Cube',
  description: 'Raymarched rounded box tumbling on two axes — Lambert + rim shading',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'high': per-pixel sphere-trace loop (≤48 steps) + 6-tap normal gradient.
  perfScore: {
    reference: { isolated_p75_ms: 14, composite_4_p75_ms: 28 },
    tier: 'high',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./rm-rounded-cube.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0.
      // Granularity = scene scale (lint checks the key is referenced here).
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const boxExtent = getParam(options, paramDefs, 'boxExtent');
      const cornerRadius = getParam(options, paramDefs, 'cornerRadius');

      // Uniform list — keep in same order as 'uniform float …' in the .frag.
      return {
        u_scale: BASE_SCALE * granularity, // granularity folded here
        u_spinPhase: spinPhase, // already-resolved phase
        u_boxExtent: boxExtent,
        u_cornerRadius: cornerRadius,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. Replicates the SAME march so the static
  // output (spinPhase=0) matches the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity = scene scale (lint scans this body for the key).
    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = BASE_SCALE * granularity;

    // Motion param: default 0 ⇒ static frame. Host pre-resolves when modulated.
    const spinPhase = getParam(options, paramDefs, 'spinPhase');

    // Structural sliders — same values the GPU buildUniforms threads.
    const boxExtent = getParam(options, paramDefs, 'boxExtent');
    const cornerRadius = getParam(options, paramDefs, 'cornerRadius');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const baseCol = hexToRgb(paletteAt(colorScheme, 1));
    const specCol = hexToRgb(paletteAt(colorScheme, 3));
    const rimCol = hexToRgb(paletteAt(colorScheme, 5));

    const shortEdge = Math.min(width, height);
    const lx = 0.6;
    const ly = 0.8;
    const lz = 0.5;
    const llen = Math.hypot(lx, ly, lz);
    const ldx = lx / llen;
    const ldy = ly / llen;
    const ldz = lz / llen;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Camera fixed, looking down -Z.
    const rox = 0;
    const roy = 0;
    const roz = 3.0;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge;

        // Ray direction (mirrors normalize(vec3(uv, -1.5))).
        let rdx = ux;
        let rdy = uy;
        let rdz = -1.5;
        const rdlen = Math.hypot(rdx, rdy, rdz) || 1;
        rdx /= rdlen;
        rdy /= rdlen;
        rdz /= rdlen;

        // Capped sphere-trace.
        let t = 0;
        let hit = false;
        for (let i = 0; i < RM_STEPS; i++) {
          const px = rox + rdx * t;
          const py = roy + rdy * t;
          const pz = roz + rdz * t;
          const d = sceneSDF(px, py, pz, scale, spinPhase, boxExtent, cornerRadius);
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
          const [nx, ny, nz] = calcNormal(px, py, pz, scale, spinPhase, boxExtent, cornerRadius);
          const diff = Math.max(nx * ldx + ny * ldy + nz * ldz, 0);
          // viewDir = normalize(ro - p)
          let vdx = rox - px;
          let vdy = roy - py;
          let vdz = roz - pz;
          const vlen = Math.hypot(vdx, vdy, vdz) || 1;
          vdx /= vlen;
          vdy /= vlen;
          vdz /= vlen;
          // halfV = normalize(lightDir + viewDir)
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
