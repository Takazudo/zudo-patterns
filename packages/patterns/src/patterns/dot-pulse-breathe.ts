/**
 * dot-pulse-breathe.ts — animated GLSL pattern: dot-size pulse
 *
 * Dots & Spots family, animated. A regular grid of dots whose RADIUS pulses up
 * and down. A diagonal phase gradient across the grid makes the size-pulse roll
 * across the canvas as a wave. Motion is host-resolved via `pulsePhase` (NO time
 * math in the shader).
 *
 * CPU/GPU parity is structural-exact: a regular lattice (no hash), same pulse
 * math, so the static frame matches the GPU u_modActive==0.0 branch.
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

const PATTERN_NAME = 'dot-pulse-breathe';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 11;

const paramDefs: ParamDef[] = [
  // Mean dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'baseRadius',
    label: 'Base Radius',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Pulse amplitude as a fraction of the base radius (0 = no breathing).
  {
    type: 'slider',
    key: 'pulseAmount',
    label: 'Pulse Amount',
    min: 0,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  // Number of diagonal wavelengths of the size-pulse across the grid.
  {
    type: 'slider',
    key: 'waveCount',
    label: 'Wave Count',
    min: 0.5,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global pulse phase (radians). Host pre-resolves; NO time math. Default 0.
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps pulsePhase one full cycle per 4s loop, so
 * the rolling size-pulse returns exactly to its start at the loop boundary
 * (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — bg + fg grid dots whose radius breathes in a wave
export const dotPulseBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dot Pulse Breathe',
  description: 'A grid of dots whose radius pulses in a rolling diagonal wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel single nearest-lattice-dot lookup + cosine pulse.
  perfScore: {
    reference: { isolated_p75_ms: 1.5, composite_4_p75_ms: 4.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./dot-pulse-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const baseRadius = getParam(options, paramDefs, 'baseRadius');
      const pulseAmount = getParam(options, paramDefs, 'pulseAmount');
      const waveCount = getParam(options, paramDefs, 'waveCount');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_baseRadius: baseRadius,
        u_pulseAmount: pulseAmount,
        u_waveCount: waveCount,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const baseRadius = getParam(options, paramDefs, 'baseRadius');
    const pulseAmount = getParam(options, paramDefs, 'pulseAmount');
    const waveCount = getParam(options, paramDefs, 'waveCount');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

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

        // Diagonal phase gradient → rolling wave of dot size.
        const diag = (col + row) / gridDim;
        const wave = Math.cos(pulsePhase + diag * waveCount * TWO_PI);
        const radius = baseRadius * (1 + pulseAmount * wave);

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (distNorm < radius) {
          const t = distNorm / Math.max(radius, 1e-4);
          const ci = 1 + (((col * 5 + row * 11) % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1);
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
