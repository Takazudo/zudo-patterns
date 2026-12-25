/**
 * chevron-glide-march.ts — rows of chevron bands that glide/march sideways.
 * The `march` phase param (-1..1) drives the horizontal offset of the chevron
 * teeth, so the V-fronts crawl across the canvas. zigzag-chevron batch
 * (basic-147, pgen#2934).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'chevron-glide-march';
const PALETTE_SIZE = 8;
const BASE_CELL = 46;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — horizontal march offset -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'march',
    label: 'March',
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
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  march: {
    paramKey: 'march',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const chevronGlideMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chevron Glide March',
  description: 'Rows of chevron bands that march sideways driven by a phase offset',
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
    loadFragSource: () => import('./chevron-glide-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const march = getParam(options, paramDefs, 'march');
      const thickness = getParam(options, paramDefs, 'thickness');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_march: march,
        u_thickness: thickness,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const march = getParam(options, paramDefs, 'march');
    const thickness = getParam(options, paramDefs, 'thickness');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const marchOffset = fr(march * cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const rowf = fr(wpy / cellScale);
      const row = Math.floor(rowf);
      const fracY = fr(rowf - row);
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(fr(x - cx) + fr(cx * recenter)) - marchOffset);
        const colf = fr(wpx / cellScale);
        const fracX = fr(colf - Math.floor(colf));
        // chevron front: V-shaped — distance of fracY from the V apex line
        const tri = fr(Math.abs(fr(fracX - 0.5)) * 2.0); // 0 at center, 1 at edges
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
