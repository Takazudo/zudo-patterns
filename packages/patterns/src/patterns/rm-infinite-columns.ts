/**
 * rm-infinite-columns.ts — raymarched domain-repeated pillar flythrough (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase).
 *
 * TRUE single-pass sphere tracing: a per-pixel ray marches an infinite grid of
 * vertical pillars built via domain repetition (mod into one period cell). The
 * camera flies forward along Z by the host-resolved flyPhase. 6-tap normal;
 * shading = Lambert + specular + rim + distance fog, palette-tinted. Background
 * = palette[0]. The shader contains NO time math; the CPU generate() replicates
 * the SAME march for byte-parity at the static (flyPhase=0) frame.
 *
 * granularity = repetition period (higher granularity → shorter period → more
 * columns).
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

const PATTERN_NAME = 'rm-infinite-columns';

const TWO_PI = Math.PI * 2;

// Base repetition period (world units). Folded by granularity: higher
// granularity → shorter period → more columns.
const BASE_PERIOD = 1.6;

const RM_STEPS = 48;
const RM_MAXDIST = 24.0;
const RM_SURF = 0.001;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Flythrough phase along Z (world units). Default MUST be 0.
  {
    type: 'slider',
    key: 'flyPhase',
    label: 'Fly Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded SDF constants. seedRandomize:false (0 PRNG draws, not
  // varied per seed), not modulatable (structural geometry). These twins do not
  // call randomizeDefaults so the draw count is naturally zero. Both are
  // fractions of the repetition period so columns scale with granularity.
  //
  // Pillar half-width as a fraction of the period. Default 0.18 ≡ old r factor.
  {
    type: 'slider',
    key: 'columnWidth',
    label: 'Column Width',
    min: 0.04,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Corner-rounding of each pillar as a fraction of the period. Default 0.06 ≡
  // old rounding subtraction.
  {
    type: 'slider',
    key: 'columnRound',
    label: 'Column Round',
    min: 0,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.06,
  },
  // ── B-type granularity (repetition period) ──────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flyPhase: {
    paramKey: 'flyPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    // Sine returns to its start value at the loop boundary (integer rate), so
    // the flythrough seam is invisible regardless of depth. Depth 2π gives a
    // pronounced forward-and-back drift through several cells.
    depths: [TWO_PI],
  },
};

// ─── Shared raymarch math (must match rm-infinite-columns.frag term-for-term) ─

function fract(x: number): number {
  return x - Math.floor(x);
}

// GLSL mod(x, m) = x - m * floor(x / m).
function glslMod(x: number, m: number): number {
  return x - m * Math.floor(x / m);
}

function sdColumn(
  px: number,
  pz: number,
  period: number,
  columnWidth: number,
  columnRound: number,
): number {
  // Repeat in X and Z; columns infinite in Y.
  const qx = glslMod(px + 0.5 * period, period) - 0.5 * period;
  const qz = glslMod(pz + 0.5 * period, period) - 0.5 * period;
  const r = columnWidth * period;
  const dx = Math.abs(qx) - r;
  const dz = Math.abs(qz) - r;
  const mx = Math.max(dx, 0);
  const mz = Math.max(dz, 0);
  return Math.hypot(mx, mz) + Math.min(Math.max(dx, dz), 0) - columnRound * period;
}

function sceneSDF(
  px: number,
  py: number,
  pz: number,
  period: number,
  phase: number,
  columnWidth: number,
  columnRound: number,
): number {
  // Fly forward: shift world along Z by phase. py is unused (infinite in Y).
  void py;
  return sdColumn(px, pz + phase, period, columnWidth, columnRound);
}

function calcNormal(
  px: number,
  py: number,
  pz: number,
  period: number,
  phase: number,
  columnWidth: number,
  columnRound: number,
): [number, number, number] {
  const e = 0.0008;
  const nx =
    sceneSDF(px + e, py, pz, period, phase, columnWidth, columnRound) -
    sceneSDF(px - e, py, pz, period, phase, columnWidth, columnRound);
  const ny =
    sceneSDF(px, py + e, pz, period, phase, columnWidth, columnRound) -
    sceneSDF(px, py - e, pz, period, phase, columnWidth, columnRound);
  const nz =
    sceneSDF(px, py, pz + e, period, phase, columnWidth, columnRound) -
    sceneSDF(px, py, pz - e, period, phase, columnWidth, columnRound);
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

// scheme-mode: indexed — palette[0]=bg, palette[2/4/1] tint the surface
export const rmInfiniteColumns: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'RM Infinite Columns',
  description: 'Raymarched flythrough of domain-repeated pillars — fogged corridor',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'high': per-pixel sphere-trace (≤48 steps) over a long-range corridor.
  perfScore: {
    reference: { isolated_p75_ms: 15, composite_4_p75_ms: 30 },
    tier: 'high',
  },

  gpu: {
    loadFragSource: () => import('./rm-infinite-columns.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Granularity = repetition period (lint checks the key is referenced).
      // Higher granularity → shorter period → more columns.
      const granularity = getParam(options, paramDefs, 'granularity');
      const flyPhase = getParam(options, paramDefs, 'flyPhase');
      const columnWidth = getParam(options, paramDefs, 'columnWidth');
      const columnRound = getParam(options, paramDefs, 'columnRound');
      return {
        u_period: BASE_PERIOD / granularity, // granularity folded here
        u_flyPhase: flyPhase,
        u_columnWidth: columnWidth,
        u_columnRound: columnRound,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity = repetition period (lint scans this body for the key).
    const granularity = getParam(options, paramDefs, 'granularity');
    const period = BASE_PERIOD / granularity;
    const flyPhase = getParam(options, paramDefs, 'flyPhase');

    // Structural sliders — same values the GPU buildUniforms threads.
    const columnWidth = getParam(options, paramDefs, 'columnWidth');
    const columnRound = getParam(options, paramDefs, 'columnRound');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const baseCol = hexToRgb(paletteAt(colorScheme, 2));
    const specCol = hexToRgb(paletteAt(colorScheme, 4));
    const rimCol = hexToRgb(paletteAt(colorScheme, 1));

    const shortEdge = Math.min(width, height);
    const llen = Math.hypot(0.6, 0.8, 0.5);
    const ldx = 0.6 / llen;
    const ldy = 0.8 / llen;
    const ldz = 0.5 / llen;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Camera off-center, looking down -Z (mirrors the .frag).
    const rox = 0.25 * period;
    const roy = 0.15 * period;
    const roz = 4.0;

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
          const d = sceneSDF(px, py, pz, period, flyPhase, columnWidth, columnRound);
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
          const [nx, ny, nz] = calcNormal(px, py, pz, period, flyPhase, columnWidth, columnRound);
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
          const fog = Math.max(0, Math.min(1, t / RM_MAXDIST));

          const k = 0.18 + 0.82 * diff;
          // mix(shaded, bg, fog): shaded*(1-fog) + bg*fog
          const sr = baseCol[0] * k + specCol[0] * spec + rimCol[0] * rim * 0.6;
          const sg = baseCol[1] * k + specCol[1] * spec + rimCol[1] * rim * 0.6;
          const sb = baseCol[2] * k + specCol[2] * spec + rimCol[2] * rim * 0.6;
          r = sr * (1 - fog) + bg[0] * fog;
          g = sg * (1 - fog) + bg[1] * fog;
          b = sb * (1 - fog) + bg[2] * fog;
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
