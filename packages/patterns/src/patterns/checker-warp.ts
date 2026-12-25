/**
 * checker-warp.ts — animated GLSL warped-checkerboard pattern
 *
 * A checkerboard whose coordinate space is distorted by a travelling sine
 * domain warp, so the squares bulge, ripple and swirl like fabric in a breeze. Two
 * palette tones with crisp anti-aliased edges. Motion comes entirely from the
 * modulatable `warpPhase` param — the host resolves it per frame and the
 * shader contains NO time math.
 *
 * Implements the full animated-GLSL contract (see
 * docs/animated-glsl-pattern-authoring.md):
 *   - gpu module (programName='checker-warp') + CPU generate() byte-match
 *   - animatable + perfScore (low)
 *   - B-type granularity slider + modulatable warpPhase phase carrier
 *   - defaultModulations LFO on warpPhase (~4s seamless loop)
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'checker-warp';

// Base checker cell size in pixels (before granularity fold). The warp domain
// scale is derived from this so the ripples track the checker scale.
const BASE_CELL = 90;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Warp amplitude — how far the domain is pushed (in cell fractions).
  {
    type: 'slider',
    key: 'warpAmount',
    label: 'Warp Amount',
    min: 0,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.45,
  },
  // Warp frequency — spatial density of the sine ripples.
  {
    type: 'slider',
    key: 'warpFreq',
    label: 'Warp Frequency',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.6,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Phase of the domain warp. Host pre-resolves modulation into this value
  // before calling buildUniforms / generate(); the shader reads u_warpPhase
  // directly and contains NO time math. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'warpPhase',
    label: 'Warp Phase',
    min: -6.28318530718,
    max: 6.28318530718,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 is neutral.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sine LFO at rate=1 sweeps warpPhase through one full 2π cycle per 4s loop.
 * Because the warp formula feeds warpPhase into sin()/cos() (2π-periodic), an
 * integer rate guarantees the frame at t=duration matches t=0 — a seamless
 * loop. depth=2π covers exactly one period.
 */
const defaultModulations: Record<string, ParamModulation> = {
  warpPhase: {
    paramKey: 'warpPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full warp cycle per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared warp math — kept identical to the GLSL so CPU/GPU static output matches
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Domain warp applied to a normalized coordinate `p` (in cell units). Mirrors
 * the GLSL `warp()` in checker-warp.frag exactly so the CPU generate() static
 * output (warpPhase=0) matches the GPU u_modActive==0.0 branch.
 */
function warp(
  px: number,
  py: number,
  amount: number,
  freq: number,
  phase: number,
): [number, number] {
  // Two crossed sine waves (each axis displaced by the orthogonal axis) give
  // the bulging, woven ripple. The phase travels the distortion across the field.
  const wx = Math.sin(py * freq + phase) + 0.5 * Math.sin(py * freq * 2.0 - phase * 1.3);
  const wy = Math.sin(px * freq - phase) + 0.5 * Math.sin(px * freq * 2.0 + phase * 1.3);
  return [px + wx * amount, py + wy * amount];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: two-tone — checker alternates between palette[0] and palette[1]
export const checkerWarp: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Checker Warp',
  description:
    'A checkerboard warped by a travelling sine domain distortion — squares bulge and ripple like fabric',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a few sine evaluations + a checker test per pixel; no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./checker-warp.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — read params via getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const warpAmount = getParam(options, paramDefs, 'warpAmount');
      const warpFreq = getParam(options, paramDefs, 'warpFreq');
      // Host already ran resolveModulatedParams — warpPhase is per-frame value.
      const warpPhase = getParam(options, paramDefs, 'warpPhase');

      // Granularity folded into cell size: higher granularity → smaller cells.
      // The grid-phase centering offset in the .frag uses only u_cellSize.
      return {
        u_cellSize: BASE_CELL / granularity,   // granularity folded here
        u_warpAmount: warpAmount,
        u_warpFreq: warpFreq,
        u_warpPhase: warpPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even with gpu present. At warpPhase=0 this is the static-fallback
  // frame, byte-matching the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for the word 'granularity').
    // Granularity zoom anchored about the canvas CENTER via centeredGridOrigin
    // — see pattern-spec §"Granularity Root Point". At granularity=1 the offset
    // vanishes (identity-at-1).
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = BASE_CELL / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const warpAmount = getParam(options, paramDefs, 'warpAmount');
    const warpFreq = getParam(options, paramDefs, 'warpFreq');
    // Motion param: default 0 → static output. Host resolves per-frame value.
    const warpPhase = getParam(options, paramDefs, 'warpPhase');

    // Two tones: palette[0] (bg) and palette[1] (fg).
    const tone0 = hexToRgb(paletteAt(colorScheme, 0));
    const tone1 = hexToRgb(paletteAt(colorScheme, 1));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Coordinate in cell units. ox/oy shift the grid so the nearest grid
        // line to the canvas center lands on it (center-root fix).
        const px = (x + ox) / cellSize;
        const py = (y + oy) / cellSize;

        // Apply the same domain warp as the GLSL.
        const [wx, wy] = warp(px, py, warpAmount, warpFreq, warpPhase);

        // Checker test: parity of floor(wx) + floor(wy). Hard floor() keeps the
        // CPU output byte-stable and matched to the GPU static branch.
        const parity = (Math.floor(wx) + Math.floor(wy)) & 1;
        const [r, g, b] = parity === 0 ? tone0 : tone1;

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
