/**
 * jitter-scatter-dots.ts — animated GLSL pattern: jitter drift
 *
 * Dots & Spots family, animated. A scattered dot field where every dot jitters
 * around its home position on a small looping Lissajous path (different x/y
 * frequencies per dot), giving a restless, shivering scatter. Motion is
 * host-resolved via `jitterPhase` (NO time math in the shader).
 *
 * CPU/GPU parity is STRUCTURAL: CPU sine hash, GPU highp hash22() + u_seed; the
 * jitter motion + appearance match, exact dot coords do not.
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

const PATTERN_NAME = 'jitter-scatter-dots';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 11;

const paramDefs: ParamDef[] = [
  // Dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  // Jitter amplitude as a fraction of the cell (how far dots shiver).
  {
    type: 'slider',
    key: 'jitterAmount',
    label: 'Jitter Amount',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  // Maximum per-dot frequency multiplier for the jitter Lissajous path.
  {
    type: 'slider',
    key: 'freqSpread',
    label: 'Freq Spread',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global jitter phase (radians). Host pre-resolves; NO time math. Default 0.
  {
    type: 'slider',
    key: 'jitterPhase',
    label: 'Jitter Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps jitterPhase one full cycle per 4s loop.
 * Because each dot's Lissajous frequencies are INTEGER multiples of the phase,
 * the field returns exactly to its start at the loop boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  jitterPhase: {
    paramKey: 'jitterPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Deterministic [0,1) hash — CPU sine hash (structural parity). */
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: semantic — bg + fg scattered dots shivering on Lissajous paths
export const jitterScatterDots: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Jitter Scatter Dots',
  description: 'A scattered dot field shivering around home positions',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel 3x3 lattice scan with jittered dot positions.
  perfScore: {
    reference: { isolated_p75_ms: 3.0, composite_4_p75_ms: 7.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./jitter-scatter-dots.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const jitterAmount = getParam(options, paramDefs, 'jitterAmount');
      const freqSpread = getParam(options, paramDefs, 'freqSpread');
      const jitterPhase = getParam(options, paramDefs, 'jitterPhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_jitterAmount: jitterAmount,
        u_freqSpread: freqSpread,
        u_jitterPhase: jitterPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const jitterAmount = getParam(options, paramDefs, 'jitterAmount');
    const freqSpread = getParam(options, paramDefs, 'freqSpread');
    const jitterPhase = getParam(options, paramDefs, 'jitterPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;
    const dotPx = dotRadius * cell;
    const jitterPx = jitterAmount * cell;
    const invDot = 1 / dotPx;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const baseCol = Math.floor(x / cell);
        const baseRow = Math.floor(y / cell);

        let accR = bgR;
        let accG = bgG;
        let accB = bgB;
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const col = baseCol + i;
            const row = baseRow + j;
            const hx = hash21(col + 0.5, row + 1.3);
            const hy = hash21(col + 2.1, row + 0.7);
            const ho = hash21(col + 3.7, row + 5.2);
            const hc = hash21(col + 7.3, row + 2.9);
            // Integer Lissajous frequencies keep the loop seamless.
            const fx = 1 + Math.floor(hash21(col + 4.4, row + 9.9) * freqSpread);
            const fy = 1 + Math.floor(hash21(col + 8.8, row + 3.3) * freqSpread);
            const homeX = (col + hx) * cell;
            const homeY = (row + hy) * cell;
            const jx = Math.cos(jitterPhase * fx + ho * TWO_PI) * jitterPx;
            const jy = Math.sin(jitterPhase * fy + ho * TWO_PI) * jitterPx;
            const dotX = homeX + jx;
            const dotY = homeY + jy;
            const dx = x - dotX;
            const dy = y - dotY;
            const dist = Math.sqrt(dx * dx + dy * dy) * invDot;
            if (dist < 1) {
              const ci = 1 + Math.floor(hc * (PALETTE_SIZE - 1));
              const [fr, fg2, fb] = colors[ci];
              const disc = 1 - dist * dist;
              accR = bgR + (fr - bgR) * disc;
              accG = bgG + (fg2 - bgG) * disc;
              accB = bgB + (fb - bgB) * disc;
            }
          }
        }

        const idx = (y * width + x) * 4;
        data[idx] = accR;
        data[idx + 1] = accG;
        data[idx + 2] = accB;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
