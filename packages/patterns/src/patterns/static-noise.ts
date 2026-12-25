import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'cellSize', label: 'Cell Size', type: 'slider', min: 1, max: 8, step: 1, defaultValue: 2 },
  { key: 'colorChance', label: 'Color Chance', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ label: 'Cell Granularity' }),
];

/**
 * Static Noise — TV-static random pixel/cell noise.
 *
 * Fills a grid of square cells, each independently assigned a random
 * foreground color (or left as background) — the classic untuned-TV snow
 * look. Cell size and granularity control the coarseness of the static.
 */
// scheme-mode: semantic — bg + random static cell colors from fg pool
export const staticNoise: PatternGenerator = {
  name: 'static-noise',
  displayName: 'Static Noise',
  description: 'TV-static random pixel/cell noise from the palette',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const colorChance = getParam(options, paramDefs, 'colorChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Larger granularity → larger cells (coarser static).
    const cell = Math.max(1, Math.round(cellSize * granularity));

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        // Consume rand() unconditionally for PRNG stability.
        const pick = rand();
        const colorRoll = rand();
        let r: number, g: number, b: number;
        if (pick < colorChance) {
          const fi = Math.floor(colorRoll * parsedFg.length) % parsedFg.length;
          [r, g, b] = parsedFg[fi];
        } else {
          [r, g, b] = parsedBg;
        }
        for (let dy = 0; dy < cell && y + dy < height; dy++) {
          for (let dx = 0; dx < cell && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
