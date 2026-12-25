/**
 * chevron-scale-breathe.ts — a chevron grid whose cell size gently breathes in
 * and out about the center. The `breathe` phase param (-1..1) scales the
 * effective cell. zigzag-chevron batch (basic-147, pgen#2934).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'chevron-scale-breathe';
const PALETTE_SIZE = 8;
const BASE_CELL = 46;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'breathe',
    label: 'Breathe',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'breatheAmp',
    label: 'Breathe Amount',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.3,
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
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  breathe: {
    paramKey: 'breathe',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const chevronScaleBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chevron Scale Breathe',
  description: 'A chevron grid whose cell size gently breathes in and out about the center',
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
    loadFragSource: () => import('./chevron-scale-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathe = getParam(options, paramDefs, 'breathe');
      const breatheAmp = getParam(options, paramDefs, 'breatheAmp');
      const thickness = getParam(options, paramDefs, 'thickness');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_breathe: breathe,
        u_breatheAmp: breatheAmp,
        u_thickness: thickness,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathe = getParam(options, paramDefs, 'breathe');
    const breatheAmp = getParam(options, paramDefs, 'breatheAmp');
    const thickness = getParam(options, paramDefs, 'thickness');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);
    const eff = fr(cellScale * fr(1 + fr(breathe * breatheAmp)));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / eff);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const rowf = fr(wpy / eff);
      const fracY = fr(rowf - Math.floor(rowf));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const colf = fr(wpx / eff);
        const fracX = fr(colf - Math.floor(colf));
        const tri = fr(Math.abs(fr(fracX - 0.5)) * 2.0);
        const front = fr(Math.abs(fr(fracY - tri)));
        const idx = front < thickness * 0.5 ? litIdx : 0;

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
