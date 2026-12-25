/**
 * balloon-popin-stagger — outlined balloons popping in/out on a staggered cycle.
 *
 * Fukidashi family, animated pop/bounce batch #7 / pgen#3233 (epic pgen#3226).
 *
 * A regular grid of rounded-rect balloons with OPEN interiors — only the
 * outline ring is painted, so photos / text sit behind the bg. Each cell pops
 * in and out on a staggered cycle: its scale follows a per-cell-phase-offset
 * cosine of `popPhase`, so a diagonal wave of balloons swells and shrinks.
 *
 * Motion comes entirely from the host-resolved `popPhase` param — the shader
 * and generate() contain NO time math. At popPhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch.
 *
 * The CPU generate() mirrors the GLSL hash21 (lib/hash.glsl, via the shared
 * _gpu-parity-hash module) and runs every intermediate through Math.fround in
 * the same order the shader evaluates, so the static fallback byte-matches the
 * GPU static branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'balloon-popin-stagger';
const TWO_PI = 6.28318530717958647692;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Base balloon cell size in pixels (before granularity fold).
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Balloon Size',
    min: 60,
    max: 260,
    step: 10,
    defaultValue: 140,
  },
  // Outline ring half-thickness as a fraction of the cell half-size.
  {
    type: 'slider',
    key: 'outline',
    label: 'Outline Width',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.18,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Pop phase in radians. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). The shader contains NO time math — it
  // just reads u_popPhase. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'popPhase',
    label: 'Pop Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sine LFO at rate=1 sweeps popPhase over one full 2π cycle per 4s loop. The
 * integer rate guarantees the LFO returns to its start value at the loop
 * boundary, so loopable:true holds. Depth 2π = one complete pop in/out cycle
 * for every cell over the loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  popPhase: {
    paramKey: 'popPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — palette[0] is the open background, palette[1..7] ink.
export const balloonPopinStagger: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Balloon Pop-in Stagger',
  description:
    'A grid of outlined speech balloons that pop in and out in a staggered diagonal wave — empty interiors leave room for a photo or caption behind each one.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel arithmetic, one hash call, no loops / fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./balloon-popin-stagger.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Higher granularity → smaller cells (more balloons).
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const outline = getParam(options, paramDefs, 'outline');
      const popPhase = getParam(options, paramDefs, 'popPhase');

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cellSize / granularity, // granularity folded here
        u_outline: outline,
        u_popPhase: popPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (popPhase=0) mirrors
  // the GPU u_modActive==0.0 branch: same cell math, same pop scale, same hard
  // ring threshold, same palette bucketing.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    // Granularity — lint scans this body for 'granularity'. Higher granularity →
    // smaller cells (more balloons), matching buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = fr(getParam(options, paramDefs, 'cellSize') / granularity);
    const outline = fr(getParam(options, paramDefs, 'outline'));

    // Motion param: read straight from params (default 0). At popPhase=0 this is
    // the static frame matching the GPU u_modActive==0.0 branch.
    const popPhase = fr(getParam(options, paramDefs, 'popPhase'));

    // Pre-parse palette colors (index 0 = open bg, 1..7 = ink).
    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const inner = fr(1.0 - outline);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Cell index + local position in [-1, 1]. fract() = a - floor(a).
        const gx = fr(x / cell);
        const gy = fr(y / cell);
        const cellIdX = Math.floor(gx);
        const cellIdY = Math.floor(gy);
        const localX = fr(fr(fr(gx - Math.floor(gx)) * 2.0) - 1.0);
        const localY = fr(fr(fr(gy - Math.floor(gy)) * 2.0) - 1.0);

        // Staggered pop envelope (same formula as the shader).
        const stagger = fr(fr(cellIdX * 0.7) + fr(cellIdY * 0.5));
        const popArg = fr(popPhase + stagger);
        const env = fr(0.5 + fr(0.5 * fr(Math.cos(popArg))));
        const scale = fr(0.25 + fr(0.75 * env));

        // Rounded-rect SDF, scaled by the pop envelope.
        const qx = fr(Math.abs(localX) / scale);
        const qy = fr(Math.abs(localY) / scale);
        const mx = Math.max(qx, qy);
        const mn = Math.min(qx, qy);
        const radial = fr(fr(mx * 0.85) + fr(mn * 0.15));

        // Outline color per cell (palette[1..7]).
        const cellHash = hash21(cellIdX, cellIdY);
        let colIdx = Math.floor(fr(cellHash * 7)) + 1;
        if (colIdx < 1) colIdx = 1;
        if (colIdx > paletteSize - 1) colIdx = paletteSize - 1;
        const [ir, ig, ib] = colors[colIdx];

        // Hard ring threshold — must match GPU static branch exactly.
        const onRing = radial <= 1.0 && radial >= inner;

        const idx = (y * width + x) * 4;
        if (onRing) {
          data[idx] = ir;
          data[idx + 1] = ig;
          data[idx + 2] = ib;
        } else {
          data[idx] = br0;
          data[idx + 1] = bg0;
          data[idx + 2] = bb0;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
