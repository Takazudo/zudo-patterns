/**
 * check-diagonal-crawl.ts — a checkerboard crossed by a diagonal band of
 * inverted checks that crawls steadily across the field (animated GLSL pattern).
 * checks-plaids batch (basic-145, pgen#2944).
 *
 * Cells are bucketed by their diagonal index (cellX + cellY). A repeating band
 * of that diagonal coordinate has its check parity inverted; a sawtooth LFO
 * advances the band by one full period (2·bandWidth cells) per 4s loop, so the
 * inverted stripe marches diagonally and wraps seamlessly. NO time math in the
 * shader — `march` is host-resolved per frame.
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

const PATTERN_NAME = 'check-diagonal-crawl';
const PALETTE_SIZE = 8;
const BASE_CELL = 38;
const BAND_WIDTH = 3; // cells — kept fixed so the LFO depth (2·BAND_WIDTH) is integer

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — band offset in cells. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'march',
    label: 'March',
    min: -12,
    max: 12,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Check Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO advances `march` by one full band period (2·BAND_WIDTH = 6 cells)
 * per 4s loop — an integer cell count — so the crawl wraps without a seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  march: {
    paramKey: 'march',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BAND_WIDTH * 2],
  },
};

// scheme-mode: minimal-2 — bg + one fg check color, inverted band crawls diagonally
export const checkDiagonalCrawl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Check Diagonal Crawl',
  description: 'A checkerboard crossed by a diagonal band of inverted checks that crawls steadily across',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./check-diagonal-crawl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const march = getParam(options, paramDefs, 'march');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_march: march,
        u_bandWidth: BAND_WIDTH,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const march = getParam(options, paramDefs, 'march');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);
    const bandWidth = fr(BAND_WIDTH);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const period = fr(bandWidth * 2);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const celly = Math.floor(fr(wpy / cellScale));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const cellx = Math.floor(fr(wpx / cellScale));

        let parity = (((cellx + celly) % 2) + 2) % 2;

        const diag = fr(fr(cellx + celly) - march);
        let bandPos = diag % period;
        if (bandPos < 0) bandPos += period;
        if (bandPos < bandWidth) parity = 1 - parity;

        const idx = parity === 0 ? 0 : litIdx;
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
