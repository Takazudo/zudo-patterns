/**
 * weave-throb-lattice.ts — an over/under weave grid that pulses (throbs) in
 * brightness (animated GLSL pattern).
 *
 * Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956 / pgen#2968.
 *
 * Tiles the plane into a basket-weave lattice; each cell alternates over/under
 * by parity, and a brightness pulse sweeps the lattice diagonally via the
 * modulatable `weaveThrobPhase` param. NO time math in the shader — phase is
 * host-resolved per frame.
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
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'weave-throb-lattice';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 48;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'weaveThrobPhase',
    label: 'Throb Sweep',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'weaveBands',
    label: 'Weave Bands',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'throbGain',
    label: 'Throb Gain',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  weaveThrobPhase: {
    paramKey: 'weaveThrobPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1], // one full pulse cycle per loop → seamless throb
  },
};

// scheme-mode: indexed — weave bands cycle through palette[0..7]
export const weaveThrobLattice: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Weave Throb Lattice',
  description: 'An over/under weave grid pulsing in brightness — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./weave-throb-lattice.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const weaveThrobPhase = getParam(options, paramDefs, 'weaveThrobPhase');
      const weaveBands = getParam(options, paramDefs, 'weaveBands');
      const throbGain = getParam(options, paramDefs, 'throbGain');
      return {
        u_weaveThrobPhase: weaveThrobPhase,
        u_cellScale: BASE_CELL * granularity,
        u_weaveBands: weaveBands,
        u_throbGain: throbGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellScale = BASE_CELL * granularity;
    const weaveThrobPhase = getParam(options, paramDefs, 'weaveThrobPhase');
    const weaveBands = getParam(options, paramDefs, 'weaveBands');
    const throbGain = getParam(options, paramDefs, 'throbGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = y / cellScale;
      for (let x = 0; x < width; x++) {
        const ux = x / cellScale;

        // Basket weave: over/under by cell parity. The dominant axis flips per
        // checker cell, so warp and weft alternate visually.
        const cx = Math.floor(ux);
        const cy = Math.floor(uy);
        const over = (cx + cy) % 2 === 0;
        const warp = ux * weaveBands;
        const weft = uy * weaveBands;
        const band = over ? warp : weft;

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Throb pulse sweeps diagonally; brightness modulated by the phase.
        const pulse = 0.5 + 0.5 * Math.sin((ux + uy - weaveThrobPhase) * TWO_PI);
        const shade = (1 - throbGain * 0.5) + throbGain * 0.5 * pulse * 2;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = clamp255(cr * shade);
        data[idx + 1] = clamp255(cg * shade);
        data[idx + 2] = clamp255(cb * shade);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}
