/**
 * ripple-dot-grid — grid of dots whose radii are modulated by a concentric
 * ripple radiating from the canvas center, animated outward by a host-resolved
 * phase (animated GLSL pattern).
 *
 * Dots & Spots family, batch basic-143 (epic pgen#2934 Basics Wave 1).
 *
 * Each grid dot's radius is driven by cos(distanceFromCenter * freq - ripplePhase),
 * so concentric rings of large/small dots expand outward as the phase advances —
 * like a stone dropped in a dotted pond. The shader contains NO time math.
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

const PATTERN_NAME = 'ripple-dot-grid';

const PALETTE_SIZE = 8;
const BASE_CELL = 38;

// Ripple spatial frequency: radians of ripple phase per pixel of radius.
const RIPPLE_FREQ = 0.04;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved ripple phase (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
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
 * Sine LFO at rate=1 sweeps ripplePhase over a full cycle per 4s loop. Integer
 * rate + 2π depth → the ripple returns to its start at the seam (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — dots cycle through palette[1..7]; bg = palette[0]
export const rippleDotGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ripple Dot Grid',
  description: 'Dot grid sized by concentric ripples radiating from the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a length + a cosine + a circle test, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ripple-dot-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      const dotMax = getParam(options, paramDefs, 'dotMax');

      const cell = BASE_CELL / granularity;
      const { ox, oy } = centeredGridOrigin(options.width, options.height, cell);

      return {
        u_cell: cell,
        u_rippleFreq: RIPPLE_FREQ,
        u_dotMax: dotMax,
        u_ripplePhase: ripplePhase,
        u_gridOrigin: [ox, oy],
        u_center: [options.width * 0.5, options.height * 0.5],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
    const dotMax = getParam(options, paramDefs, 'dotMax');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const ccx = width * 0.5;
    const ccy = height * 0.5;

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

        // Dot-center distance from the canvas center drives the ripple.
        const wx = cx + ox - ccx;
        const wy = cy + oy - ccy;
        const dist = Math.sqrt(wx * wx + wy * wy);
        const waveRaw = 0.5 + 0.5 * Math.cos(dist * RIPPLE_FREQ - ripplePhase);
        const level = Math.min(3, Math.floor(waveRaw * 4));
        const dotR = maxR * (0.25 + 0.25 * level);

        const dx = lx - cx;
        const dy = ly - cy;
        const inside = dx * dx + dy * dy <= dotR * dotR;

        const colorIdx = (((ci + ri) % 7) + 7) % 7 + 1; // 1..7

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
