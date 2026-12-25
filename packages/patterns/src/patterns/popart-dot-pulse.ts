/**
 * popart-dot-pulse — Pop-art Ben-Day halftone dot grid whose dot radius pulses
 * in a travelling wave (animated GLSL pattern).
 *
 * Art Movements & Retro family, batch basic-190 (epic pgen#2960).
 *
 * A regular grid of halftone dots (Lichtenstein / Ben-Day style). A
 * host-resolved `pulsePhase` drives a cosine wave across the grid that grows and
 * shrinks each dot, like a pop-art comic panel breathing. The shader contains
 * NO time math.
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

const PATTERN_NAME = 'popart-dot-pulse';

const PALETTE_SIZE = 8;
const BASE_CELL = 44;

// Wave spatial frequency: radians of pulse phase per pixel along the diagonal.
const WAVE_FREQ = 0.018;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved pulse phase (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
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
 * Sine LFO at rate=1 sweeps pulsePhase over a full cycle per 4s loop. Integer
 * rate + 2π depth → the pulse returns to its start at the seam (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — dots cycle through palette[1..7]; bg = palette[0]
export const popartDotPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pop-Art Dot Pulse',
  description: 'Ben-Day halftone dot grid whose dots pulse in a travelling wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a cosine + a circle test, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./popart-dot-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const dotMax = getParam(options, paramDefs, 'dotMax');

      const cell = BASE_CELL / granularity;
      const { ox, oy } = centeredGridOrigin(options.width, options.height, cell);

      return {
        u_cell: cell,
        u_waveFreq: WAVE_FREQ,
        u_dotMax: dotMax,
        u_pulsePhase: pulsePhase,
        u_gridOrigin: [ox, oy],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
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

        // Travelling pulse along the diagonal at the dot center. cos→[0,1].
        const proj = cx + cy;
        const waveRaw = 0.5 + 0.5 * Math.cos(proj * WAVE_FREQ - pulsePhase);
        // Hard 4-level quantize for byte-stability.
        const level = Math.min(3, Math.floor(waveRaw * 4));
        const dotR = maxR * (0.25 + 0.25 * level); // {0.25,0.5,0.75,1.0}*maxR

        const dx = lx - cx;
        const dy = ly - cy;
        const inside = dx * dx + dy * dy <= dotR * dotR;

        const colorIdx = (((((ci + ri * 2) % 7) + 7) % 7)) + 1; // 1..7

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
