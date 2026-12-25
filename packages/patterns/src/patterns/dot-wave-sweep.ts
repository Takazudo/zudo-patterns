/**
 * dot-wave-sweep — grid of dots with a travelling sinusoidal sweep along a fixed
 * direction that grows the dots it passes over, driven by a host-resolved phase
 * (animated GLSL pattern).
 *
 * Dots & Spots family, batch basic-143 (epic pgen#2934 Basics Wave 1).
 *
 * Each dot's radius follows cos(projection·freq - sweepPhase) where projection
 * is the dot center projected onto a fixed sweep direction. A band of enlarged
 * dots therefore marches diagonally across the grid as the host-resolved
 * `sweepPhase` advances. The shader contains NO time math.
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
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'dot-wave-sweep';

const PALETTE_SIZE = 8;
const BASE_CELL = 36;

// Sweep direction (fixed unit vector, ~30°) and spatial frequency.
const DIR_X = 0.8660254;
const DIR_Y = 0.5;
const SWEEP_FREQ = 0.025;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved sweep phase (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Maximum dot radius as a fraction of the half-cell. Default 0.85.
  {
    type: 'slider',
    key: 'dotMax',
    label: 'Max Dot Size',
    min: 0.3,
    max: 1,
    step: 0.01,
    defaultValue: 0.85,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps sweepPhase across one full 2π cycle per 4s loop,
 * so the band sweeps across and returns to its start at the seam (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — dots cycle through palette[1..7]; bg = palette[0]
export const dotWaveSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dot Wave Sweep',
  description: 'Dot grid with a travelling band that swells the dots it crosses',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a dot product + a cosine + a circle test, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./dot-wave-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const dotMax = getParam(options, paramDefs, 'dotMax');

      const cell = BASE_CELL / granularity;
      const { ox, oy } = centeredGridOrigin(options.width, options.height, cell);

      return {
        u_cell: cell,
        u_sweepFreq: SWEEP_FREQ,
        u_sweepDir: [DIR_X, DIR_Y],
        u_dotMax: dotMax,
        u_sweepPhase: sweepPhase,
        u_gridOrigin: [ox, oy],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const dotMax = getParam(options, paramDefs, 'dotMax');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = cell * 0.5;
    const maxR = half * dotMax;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const lx = x - ox;
        const ly = y - oy;

        const ci = Math.floor(lx / cell);
        const ri = Math.floor(ly / cell);

        const cx = ci * cell + half;
        const cy = ri * cell + half;

        // Project the dot center onto the sweep direction.
        const proj = (cx + ox) * DIR_X + (cy + oy) * DIR_Y;
        const waveRaw = 0.5 + 0.5 * Math.cos(proj * SWEEP_FREQ - sweepPhase);
        const level = Math.min(3, Math.floor(waveRaw * 4));
        const dotR = maxR * (0.25 + 0.25 * level);

        const dx = lx - cx;
        const dy = ly - cy;
        const inside = dx * dx + dy * dy <= dotR * dotR;

        const colorIdx = (((ci + ri * 4) % 7) + 7) % 7 + 1; // 1..7

        let r: number;
        let g: number;
        let b: number;
        if (inside) {
          const [cr, cg, cb] = colors[colorIdx];
          r = cr;
          g = cg;
          b = cb;
        } else {
          r = bg[0];
          g = bg[1];
          b = bg[2];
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
