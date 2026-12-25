import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paneCount', label: 'Pane Count', min: 5, max: 60, step: 1, defaultValue: 20 },
  { type: 'slider', key: 'borderWidth', label: 'Border Width', min: 1, max: 8, step: 0.5, defaultValue: 3 },
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

// scheme-mode: indexed
export const leadCameWindow: PatternGenerator = {
  name: 'lead-came-window',
  displayName: 'Lead Came Window',
  description: 'A leaded stained-glass window of irregular coloured panes bound by thick dark came, each shard glowing a different palette hue behind its heavy metal outline.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const paneCount = getParam(options, paramDefs, 'paneCount');
    const borderWidth = getParam(options, paramDefs, 'borderWidth');

    const numSeeds = Math.max(5, Math.round(paneCount * granularity * granularity));
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = rand() * width;
      seedYs[i] = rand() * height;
    }

    const borderThreshold = borderWidth / granularity;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const [borderR, borderG, borderB] = hexToRgb(darken(bg, 0.75));
    const fgRgb = fgColors.map(c => hexToRgb(c));

    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const pi = (y * width + x) * 4;
        if (d2 - d1 < borderThreshold) {
          data[pi] = borderR; data[pi + 1] = borderG; data[pi + 2] = borderB;
        } else {
          const c = fgRgb[nearest.index % fgRgb.length];
          data[pi] = c[0]; data[pi + 1] = c[1]; data[pi + 2] = c[2];
        }
        data[pi + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
