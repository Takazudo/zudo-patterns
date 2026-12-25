/**
 * zigzag-scroll-crawl.ts — stacked zigzag bands that scroll/crawl vertically.
 * The `scroll` phase param (-1..1) drives the vertical offset so the chevron
 * bands creep upward/downward. zigzag-chevron batch (basic-147, pgen#2934).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'zigzag-scroll-crawl';
const PALETTE_SIZE = 8;
const BASE_CELL = 44;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scroll',
    label: 'Scroll',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'thickness',
    label: 'Line Thickness',
    min: 0.15,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.32,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Zigzag Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scroll: {
    paramKey: 'scroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const zigzagScrollCrawl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Zigzag Scroll Crawl',
  description: 'Stacked zigzag bands that scroll and crawl vertically',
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
    loadFragSource: () => import('./zigzag-scroll-crawl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scroll = getParam(options, paramDefs, 'scroll');
      const thickness = getParam(options, paramDefs, 'thickness');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_scroll: scroll,
        u_thickness: thickness,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const scroll = getParam(options, paramDefs, 'scroll');
    const thickness = getParam(options, paramDefs, 'thickness');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);
    const scrollOffset = fr(scroll * cellScale);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(fr(y - cy) + fr(cy * recenter)) - scrollOffset);
      const rowf = fr(wpy / cellScale);
      const fracY = fr(rowf - Math.floor(rowf));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(fr(x - cx) + fr(cx * recenter)) / cellScale);
        const fracX = fr(wpx - Math.floor(wpx));
        const tri = fr(Math.abs(fr(fracX - 0.5)) * 2.0);
        const dist = fr(Math.abs(fr(fracY - tri)));
        const idx = dist < thickness * 0.5 ? litIdx : 0;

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
