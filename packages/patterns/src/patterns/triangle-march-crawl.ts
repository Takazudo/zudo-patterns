/**
 * triangle-march-crawl.ts — triangle rows that crawl/march diagonally.
 * triangles-diamonds batch (basic-146, pgen#2934).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'triangle-march-crawl';
const PALETTE_SIZE = 8;
const BASE_CELL = 48;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'crawl',
    label: 'Crawl',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Triangle Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  crawl: {
    paramKey: 'crawl',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const triangleMarchCrawl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Triangle March Crawl',
  description: 'Triangle rows that crawl and march diagonally driven by a phase crawl',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./triangle-march-crawl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const crawl = getParam(options, paramDefs, 'crawl');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_crawl: crawl,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const crawl = getParam(options, paramDefs, 'crawl');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);
    const triW = cellScale;
    const triH = fr(triW * fr(0.8660254));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const crawlX = fr(crawl * fr(cellScale * fr(0.5)));
    const crawlY = fr(crawl * fr(cellScale * fr(0.8660254)));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(fr(y - cy) + fr(cy * recenter)) - crawlY);
      const row = Math.floor(fr(wpy / triH));
      const localY = fr(wpy - fr(row * triH));

      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(fr(x - cx) + fr(cx * recenter)) - crawlX);
        const col = Math.floor(fr(wpx / triW));
        const localX = fr(wpx - fr(col * triW));

        const threshold = fr(fr(1.0 - fr(localX / triW)) * triH);
        const isUp = localY < threshold ? 1 : 0;
        const parity = (((col + row) % 2) + 2) % 2;
        const idx = ((parity ^ isUp) === 0) ? 0 : litIdx;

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
