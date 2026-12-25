/**
 * check-swap-flash.ts — a checkerboard whose two check colors cross-fade and
 * swap on a pulse (animated GLSL pattern). checks-plaids batch (basic-145, pgen#2944).
 *
 * Each cell's parity selects color A or B. A triangle LFO drives `swap` 0→1→0
 * per 4s loop, cross-fading every even cell toward B and every odd cell toward A
 * — so the whole board flashes through a full color inversion and back,
 * seamlessly. NO time math in the shader — `swap` is host-resolved per frame.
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

const PATTERN_NAME = 'check-swap-flash';
const PALETTE_SIZE = 8;
const BASE_CELL = 44;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — swap phase 0..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'swap',
    label: 'Swap',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'colorA',
    label: 'Color A',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'colorB',
    label: 'Color B',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * Triangle LFO ramps `swap` 0→1→0 over one 4s loop — a full color inversion and
 * return — so the flash is seamless at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  swap: {
    paramKey: 'swap',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — two fg checks selected by colorA / colorB
export const checkSwapFlash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Check Swap Flash',
  description: 'A checkerboard whose two colors cross-fade and swap on a pulse, flashing through a full inversion and back',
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
    loadFragSource: () => import('./check-swap-flash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const swap = getParam(options, paramDefs, 'swap');
      const colorA = getParam(options, paramDefs, 'colorA');
      const colorB = getParam(options, paramDefs, 'colorB');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_swap: swap,
        u_colorA: colorA,
        u_colorB: colorB,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const colorA = Math.round(getParam(options, paramDefs, 'colorA'));
    const colorB = Math.round(getParam(options, paramDefs, 'colorB'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const ia = Math.min(colorA + 1, PALETTE_SIZE - 1);
    const ib = Math.min(colorB + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const celly = Math.floor(fr(wpy / cellScale));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const cellx = Math.floor(fr(wpx / cellScale));

        const parity = (((cellx + celly) % 2) + 2) % 2;
        const [r, g, b] = parity === 0 ? colors[ia] : colors[ib];
        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
