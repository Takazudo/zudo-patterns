/**
 * scatter-dot-twinkle-wave.ts — animated GLSL pattern: twinkling dot wave
 *
 * Dots & Spots family, animated. A regular grid of dots whose BRIGHTNESS
 * (bg↔fg blend) twinkles, with a diagonal phase gradient so the twinkle rolls
 * across the canvas as a traveling wave. Motion is host-resolved via
 * `twinklePhase` (NO time math in the shader).
 *
 * CPU/GPU parity is structural-exact: a regular lattice (no hash), same twinkle
 * math, so the static frame (twinklePhase=0) matches the GPU u_modActive==0.0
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

const PATTERN_NAME = 'scatter-dot-twinkle-wave';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 14;

const paramDefs: ParamDef[] = [
  // Dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
  // Brightness twinkle depth (0 = no twinkle, 1 = dots dip fully to bg).
  {
    type: 'slider',
    key: 'twinkleDepth',
    label: 'Twinkle Depth',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  // Number of diagonal wavelengths of the twinkle across the grid.
  {
    type: 'slider',
    key: 'waveCount',
    label: 'Wave Count',
    min: 0.5,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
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
 * Sine LFO at rate=1, depth=2π sweeps twinklePhase one full cycle per 4s loop,
 * so the rolling twinkle wave returns exactly to its start at the loop boundary
 * (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  twinklePhase: {
    paramKey: 'twinklePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — bg + fg grid dots whose brightness twinkles in a wave
export const scatterDotTwinkleWave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Scatter Dot Twinkle Wave',
  description: 'A grid of dots whose brightness twinkles in a rolling diagonal wave',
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
    reference: { isolated_p75_ms: 1.4, composite_4_p75_ms: 3.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./scatter-dot-twinkle-wave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const twinkleDepth = getParam(options, paramDefs, 'twinkleDepth');
      const waveCount = getParam(options, paramDefs, 'waveCount');
      const twinklePhase = getParam(options, paramDefs, 'twinklePhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_twinkleDepth: twinkleDepth,
        u_waveCount: waveCount,
        u_twinklePhase: twinklePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const twinkleDepth = getParam(options, paramDefs, 'twinkleDepth');
    const waveCount = getParam(options, paramDefs, 'waveCount');
    const twinklePhase = getParam(options, paramDefs, 'twinklePhase');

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

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (distNorm < dotRadius) {
          const diag = (col + row) / gridDim;
          const wave = Math.cos(twinklePhase + diag * waveCount * TWO_PI);
          const bright = 1 - twinkleDepth * (0.5 - 0.5 * wave);
          const ci =
            1 +
            ((((col * 7 + row * 3) % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) %
              (PALETTE_SIZE - 1));
          const [fr, fg2, fb] = colors[ci];
          r = bgR + (fr - bgR) * bright;
          g = bgG + (fg2 - bgG) * bright;
          b = bgB + (fb - bgB) * bright;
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
