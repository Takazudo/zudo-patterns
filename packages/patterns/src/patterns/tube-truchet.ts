/**
 * tube-truchet.ts — animated 3D-tube truchet weave (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 36 sub pgen#2645.
 *
 * Each grid cell carries two quarter-arc tube segments (random per-cell
 * orientation, truchet-style). The distance from each pixel to the nearer arc
 * centerline drives a round cylinder cross-section shade
 * (sqrt(1-(d/r)^2)) for a 3D-pipe look. Where two arcs in a cell would cross,
 * a deterministic per-cell ordering picks which tube is "over". A host-resolved
 * `flowPhase` flows a highlight band along the tube arc-length so the pipes
 * appear to pump. The shader contains NO time math — flowPhase is host-resolved.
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

const PATTERN_NAME = 'tube-truchet';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Tube radius as a fraction of cell size.
const TUBE_RADIUS_FRAC = 0.18;
// Arc-length spatial period of the flowing highlight, in radians of arc angle.
const FLOW_PERIOD = TWO_PI;

const paramDefs: ParamDef[] = [
  // Tube radius scale — fattens / thins the pipes (visual role distinct from
  // granularity, which is cell density).
  {
    type: 'slider',
    key: 'tubeRadius',
    label: 'Tube Radius',
    min: 0.5,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // ── Structural slider ─────────────────────────────────────────────────────
  // Base truchet cell count across the short edge (before granularity). Default
  // 6 ≡ old BASE_CELLS. seedRandomize:false → 0 PRNG draws (these twins do not
  // call randomizeDefaults; value not varied per seed). Not modulatable
  // (structural; granularity is the motion-free zoom carrier). Folded with
  // granularity into u_cells exactly as the old constant was.
  {
    type: 'slider',
    key: 'cells',
    label: 'Cell Count',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase (radians) added to the arc-length highlight position. Host resolves
  // modulation into this before buildUniforms / generate(). Shader has NO time
  // math. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Default modulation preset driving the highlight flow.
 *
 * A sawtooth LFO at rate=1 sweeps flowPhase over one full arc-length period per
 * 4s loop, so the highlight band scrolls smoothly along every tube. The
 * highlight position is read mod FLOW_PERIOD, so a depth of one full period and
 * integer rate=1 returns to the start value at the loop boundary — seamless.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FLOW_PERIOD],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared math (must mirror tube-truchet.frag)
// ─────────────────────────────────────────────────────────────────────────────

// ── Exact mirror of the GLSL lib hash (hash.glsl) ───────────────────────────
// The GPU u_modActive==0.0 branch calls the lib hash21(vec2); the CPU
// generate() must bucket identically, so iqint1/hash21 are reproduced here with
// uint32 semantics (>>> 0) and floatBitsToUint via a Float32 reinterpret.
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
function floatBitsToUint(x: number): number {
  f32[0] = x;
  return u32[0];
}
function iqint1(n: number): number {
  n = n >>> 0;
  n = ((n << 13) ^ n) >>> 0;
  // n * (n*n*15731 + 789221) + 1376312589, all mod 2^32. Use Math.imul for the
  // 32-bit multiplies.
  const inner = (Math.imul(Math.imul(n, n), 15731) + 789221) >>> 0;
  n = (Math.imul(n, inner) + 1376312589) >>> 0;
  return n >>> 0;
}
function uintToUnitFloat(n: number): number {
  return (n >>> 0) / 4294967296.0;
}
function hash21(x: number, y: number): number {
  const a = iqint1(floatBitsToUint(x));
  const b = iqint1((floatBitsToUint(y) + a) >>> 0);
  return uintToUnitFloat(b);
}

/**
 * Resolve the tube shade for a cell-local coordinate (cx, cy) in [0,1]^2.
 * Returns { shade, along } where shade ∈ [0,1] (0 = no tube here) and `along`
 * is the arc-length angle [0, 2π) used for the flowing highlight.
 */
function cellTube(
  cx: number,
  cy: number,
  cellX: number,
  cellY: number,
  radius: number,
): { shade: number; along: number; over: number } {
  const orient = hash21(cellX, cellY) < 0.5;
  // Two quarter arcs. orient=true: centers at (0,0) and (1,1).
  // orient=false: centers at (1,0) and (0,1). Radius 0.5 in cell units.
  let c0x: number, c0y: number, c1x: number, c1y: number;
  if (orient) {
    c0x = 0; c0y = 0; c1x = 1; c1y = 1;
  } else {
    c0x = 1; c0y = 0; c1x = 0; c1y = 1;
  }
  const d0 = Math.abs(Math.hypot(cx - c0x, cy - c0y) - 0.5);
  const d1 = Math.abs(Math.hypot(cx - c1x, cy - c1y) - 0.5);

  // Deterministic over/under: arc 1 is "over" half the time per cell.
  const over = hash21(cellX + 7.3, cellY + 1.1) < 0.5 ? 1 : 0;

  let d: number, ang: number;
  if (d0 < d1) {
    d = d0;
    ang = Math.atan2(cy - c0y, cx - c0x);
  } else {
    d = d1;
    ang = Math.atan2(cy - c1y, cx - c1x);
  }
  const along = (ang + TWO_PI) % TWO_PI;
  const t = d / radius;
  const shade = t < 1 ? Math.sqrt(1 - t * t) : 0;
  return { shade, along, over: d0 < d1 ? 1 - over : over };
}

// scheme-mode: semantic — bg fills the field, fg pool shades the tubes
export const tubeTruchet: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tube Truchet',
  description:
    '3D round pipes laid as truchet quarter-arcs, interlacing over/under with a flowing highlight',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel hash + two hypot/atan2 + sqrt shading.
  perfScore: {
    reference: { isolated_p75_ms: 6.0, composite_4_p75_ms: 12.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./tube-truchet.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cells = getParam(options, paramDefs, 'cells');
      const tubeRadius = getParam(options, paramDefs, 'tubeRadius');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      // Uniform order must match the .frag declarations.
      return {
        u_cells: cells * granularity, // cells + granularity folded here
        u_tubeRadius: TUBE_RADIUS_FRAC * tubeRadius,
        u_flowPhase: flowPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = getParam(options, paramDefs, 'cells') * granularity;
    const radius = TUBE_RADIUS_FRAC * getParam(options, paramDefs, 'tubeRadius');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const shortEdge = Math.min(width, height);
    const cellPx = shortEdge / cells;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const gx = x / cellPx;
        const gy = y / cellPx;
        const cellX = Math.floor(gx);
        const cellY = Math.floor(gy);
        const cx = gx - cellX;
        const cy = gy - cellY;

        const { shade, along, over } = cellTube(cx, cy, cellX, cellY, radius);

        let r = bg[0];
        let g = bg[1];
        let b = bg[2];
        if (shade > 0) {
          // Strand color from cell + over/under ordering for depth contrast.
          const ci = 1 + (((cellX * 3 + cellY * 5 + over * 2) % 7) + 7) % 7;
          const base = colors[ci];
          // Round shade + flowing highlight (static: phase 0).
          const hi =
            0.5 +
            0.5 * Math.cos(along * 3 - flowPhase); // highlight band along arc
          const lit = shade * (0.55 + 0.45 * hi);
          r = Math.round(base[0] * lit);
          g = Math.round(base[1] * lit);
          b = Math.round(base[2] * lit);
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
