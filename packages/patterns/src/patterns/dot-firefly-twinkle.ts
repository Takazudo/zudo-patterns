/**
 * dot-firefly-twinkle.ts — animated GLSL pattern: dot twinkle
 *
 * Dots & Spots family, animated. A scattered field of dots, each twinkling
 * (brightening/dimming) on its own phase offset so the field shimmers like
 * fireflies. Brightness = raised cosine of (twinklePhase + perDotOffset). Motion
 * is host-resolved (NO time math in the shader).
 *
 * CPU/GPU parity is STRUCTURAL: CPU uses a sine hash, GPU uses highp hash22() +
 * folds u_seed; appearance + twinkle match, exact dot coords do not.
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

const PATTERN_NAME = 'dot-firefly-twinkle';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 10;

const paramDefs: ParamDef[] = [
  // Dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.08,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Minimum brightness floor so dimmed dots never fully vanish.
  {
    type: 'slider',
    key: 'dimFloor',
    label: 'Dim Floor',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.15,
  },
  // Twinkle contrast — how strongly each dot brightens at its peak.
  {
    type: 'slider',
    key: 'twinkleDepth',
    label: 'Twinkle Depth',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global twinkle phase (radians). Host pre-resolves; NO time math. Default 0.
  {
    type: 'slider',
    key: 'twinklePhase',
    label: 'Twinkle Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps twinklePhase one full cycle per 4s loop.
 * Each dot's brightness uses cos(twinklePhase + offset), returning exactly to
 * its start at the loop boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  twinklePhase: {
    paramKey: 'twinklePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Deterministic [0,1) hash of two floats — CPU sine hash (structural parity). */
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: semantic — dark bg + fg dots twinkling out of phase
export const dotFireflyTwinkle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dot Firefly Twinkle',
  description: 'A scattered dot field twinkling out of phase like fireflies',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel 3x3 lattice neighbourhood scan + cosine twinkle.
  perfScore: {
    reference: { isolated_p75_ms: 3.0, composite_4_p75_ms: 7.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./dot-firefly-twinkle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const dimFloor = getParam(options, paramDefs, 'dimFloor');
      const twinkleDepth = getParam(options, paramDefs, 'twinkleDepth');
      const twinklePhase = getParam(options, paramDefs, 'twinklePhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_dimFloor: dimFloor,
        u_twinkleDepth: twinkleDepth,
        u_twinklePhase: twinklePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const dimFloor = getParam(options, paramDefs, 'dimFloor');
    const twinkleDepth = getParam(options, paramDefs, 'twinkleDepth');
    const twinklePhase = getParam(options, paramDefs, 'twinklePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;
    const dotPx = dotRadius * cell;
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
            const dotX = (col + hx) * cell;
            const dotY = (row + hy) * cell;
            const dx = x - dotX;
            const dy = y - dotY;
            const dist = Math.sqrt(dx * dx + dy * dy) * invDot;
            if (dist < 1) {
              const offset = ho * TWO_PI;
              const wave = (Math.cos(twinklePhase + offset) + 1) * 0.5;
              const bright = dimFloor + (1 - dimFloor) * (1 - twinkleDepth + twinkleDepth * wave);
              const ci = 1 + Math.floor(hc * (PALETTE_SIZE - 1));
              const [fr, fg2, fb] = colors[ci];
              const disc = 1 - dist * dist;
              const lit = disc * bright;
              accR = bgR + (fr - bgR) * lit;
              accG = bgG + (fg2 - bgG) * lit;
              accB = bgB + (fb - bgB) * lit;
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
