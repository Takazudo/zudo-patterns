/**
 * chevron-flip-flash.ts — a chevron grid that flashes: alternating chevron cells
 * swap between two foreground colors as the `flip` phase crosses zero. zigzag-
 * chevron batch (basic-147, pgen#2934).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'chevron-flip-flash';
const PALETTE_SIZE = 8;
const BASE_CELL = 48;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flip',
    label: 'Flip',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'thickness',
    label: 'Band Thickness',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Chevron Color',
    min: 0,
    max: 5,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flip: {
    paramKey: 'flip',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'square', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const chevronFlipFlash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chevron Flip Flash',
  description: 'A chevron grid whose cells flash and swap colors as the phase flips',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./chevron-flip-flash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flip = getParam(options, paramDefs, 'flip');
      const thickness = getParam(options, paramDefs, 'thickness');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_flip: flip,
        u_thickness: thickness,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flip = getParam(options, paramDefs, 'flip');
    const thickness = getParam(options, paramDefs, 'thickness');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const idxA = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const idxB = Math.min(fgIndex + 2, PALETTE_SIZE - 1);
    // flip >= 0 -> normal mapping; flip < 0 -> swapped
    const flipped = flip < 0 ? 1 : 0;

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const rowf = fr(wpy / cellScale);
      const row = Math.floor(rowf);
      const fracY = fr(rowf - row);
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(fr(x - cx) + fr(cx * recenter)) / cellScale);
        const col = Math.floor(wpx);
        const fracX = fr(wpx - col);
        const tri = fr(Math.abs(fr(fracX - 0.5)) * 2.0);
        const front = fr(Math.abs(fr(fracY - tri)));
        let idx: number;
        if (front < thickness * 0.5) {
          const parity = (((col + row) % 2) + 2) % 2;
          const useA = (parity ^ flipped) === 0;
          idx = useA ? idxA : idxB;
        } else {
          idx = 0;
        }

        const [r, g, b] = colors[idx];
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
