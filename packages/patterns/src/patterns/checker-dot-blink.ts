/**
 * checker-dot-blink.ts — animated GLSL pattern: blinking checker dots
 *
 * Dots & Spots family, animated. Dots on a regular lattice are split by
 * checkerboard parity into two interleaved sets; the two sets blink (radius
 * grows/shrinks) exactly π out of phase, so the pattern alternates between the
 * two checker fields. Motion is host-resolved via `blinkPhase` (NO time math in
 * the shader).
 *
 * CPU/GPU parity is structural-exact: a regular lattice (no hash), same blink
 * math, so the static frame (blinkPhase=0) matches the GPU u_modActive==0.0
 * branch.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'checker-dot-blink';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 10;

const paramDefs: ParamDef[] = [
  // Mean dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'baseRadius',
    label: 'Base Radius',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.32,
  },
  // Blink amplitude as a fraction of the base radius (0 = no blink).
  {
    type: 'slider',
    key: 'blinkAmount',
    label: 'Blink Amount',
    min: 0,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.7,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global blink phase (radians). Host pre-resolves; NO time math. Default 0.
  {
    type: 'slider',
    key: 'blinkPhase',
    label: 'Blink Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps blinkPhase one full cycle per 4s loop, so
 * the two checker fields trade prominence and return exactly to their start at
 * the loop boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  blinkPhase: {
    paramKey: 'blinkPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — bg + two-color checker dot fields blinking out of phase
export const checkerDotBlink: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Checker Dot Blink',
  description: 'Checkerboard dots whose two fields blink out of phase',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel single nearest-lattice-dot lookup + one cosine.
  perfScore: {
    reference: { isolated_p75_ms: 1.3, composite_4_p75_ms: 3.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./checker-dot-blink.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const baseRadius = getParam(options, paramDefs, 'baseRadius');
      const blinkAmount = getParam(options, paramDefs, 'blinkAmount');
      const blinkPhase = getParam(options, paramDefs, 'blinkPhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_baseRadius: baseRadius,
        u_blinkAmount: blinkAmount,
        u_blinkPhase: blinkPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const baseRadius = getParam(options, paramDefs, 'baseRadius');
    const blinkAmount = getParam(options, paramDefs, 'blinkAmount');
    const blinkPhase = getParam(options, paramDefs, 'blinkPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const col = Math.floor(x / cell);
        const row = Math.floor(y / cell);
        const dotX = (col + 0.5) * cell;
        const dotY = (row + 0.5) * cell;
        const dx = x - dotX;
        const dy = y - dotY;
        const distNorm = Math.sqrt(dx * dx + dy * dy) / cell;

        const parity = ((col + row) % 2 + 2) % 2;
        const parityPhase = parity * Math.PI;
        const wave = Math.cos(blinkPhase + parityPhase);
        const radius = baseRadius * (1 + blinkAmount * wave);

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (distNorm < radius) {
          const t = distNorm / Math.max(radius, 1e-4);
          const ci = parity + 1;
          const [fr, fg2, fb] = colors[ci];
          const disc = 1 - t * t;
          r = bgR + (fr - bgR) * disc;
          g = bgG + (fg2 - bgG) * disc;
          b = bgB + (fb - bgB) * disc;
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
