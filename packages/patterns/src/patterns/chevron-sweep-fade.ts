/**
 * chevron-sweep-fade.ts — a chevron grid with a diagonal sweep band that fades
 * chevrons between two foreground colors as it passes. The `sweep` phase param
 * (-1..1) slides the band. zigzag-chevron batch (basic-147, pgen#2934).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'chevron-sweep-fade';
const PALETTE_SIZE = 8;
const BASE_CELL = 46;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sweep',
    label: 'Sweep',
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
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Chevron Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex2',
    label: 'Highlight Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweep: {
    paramKey: 'sweep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const chevronSweepFade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chevron Sweep Fade',
  description: 'A chevron grid with a diagonal sweep band fading chevrons between colors',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./chevron-sweep-fade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweep = getParam(options, paramDefs, 'sweep');
      const thickness = getParam(options, paramDefs, 'thickness');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      const fgIndex2 = getParam(options, paramDefs, 'fgIndex2');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_sweep: sweep,
        u_thickness: thickness,
        u_fgIndex: fgIndex,
        u_fgIndex2: fgIndex2,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweep = getParam(options, paramDefs, 'sweep');
    const thickness = getParam(options, paramDefs, 'thickness');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));
    const fgIndex2 = Math.round(getParam(options, paramDefs, 'fgIndex2'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const hiIdx = Math.min(fgIndex2 + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    // sweep position in normalized x (-1..1 maps to band center across screen)
    const sweepPos = fr(fr(sweep * 0.5) + 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    const wf = fr(width);

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const rowf = fr(wpy / cellScale);
      const fracY = fr(rowf - Math.floor(rowf));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const colf = fr(wpx / cellScale);
        const fracX = fr(colf - Math.floor(colf));
        const tri = fr(Math.abs(fr(fracX - 0.5)) * 2.0);
        const front = fr(Math.abs(fr(fracY - tri)));

        const nx = fr(x / wf);
        const inSweep = fr(Math.abs(fr(nx - sweepPos))) < 0.18 ? 1 : 0;
        let idx: number;
        if (front < thickness * 0.5) {
          idx = inSweep ? hiIdx : litIdx;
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
