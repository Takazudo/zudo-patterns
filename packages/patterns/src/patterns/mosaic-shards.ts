import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shardCount', label: 'Shard Count', min: 6, max: 80, step: 1, defaultValue: 30 },
  { type: 'slider', key: 'groutWidth', label: 'Grout Width', min: 1, max: 6, step: 0.5, defaultValue: 2 },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: indexed
export const mosaicShards: PatternGenerator = {
  name: 'mosaic-shards',
  displayName: 'Mosaic Glass Shards',
  description:
    'A mosaic of angular glass shards set in dark grout, sharp irregular splinters of coloured tesserae packed flat with the glinting facets of a smashed-glass artwork.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const shardCount = getParam(options, paramDefs, 'shardCount');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');

    const numSeeds = Math.max(6, Math.round(shardCount * granularity * granularity));
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = rand() * width;
      seedYs[i] = rand() * height;
    }

    const groutThreshold = groutWidth / granularity;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Dark grout color
    const [groutR, groutG, groutB] = hexToRgb(darken(bg, 0.8));
    const fgRgb = fgColors.map((c) => hexToRgb(c));

    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const pi = (y * width + x) * 4;

        if (d2 - d1 < groutThreshold) {
          data[pi] = groutR;
          data[pi + 1] = groutG;
          data[pi + 2] = groutB;
        } else {
          const c = fgRgb[nearest.index % fgRgb.length];
          data[pi] = c[0];
          data[pi + 1] = c[1];
          data[pi + 2] = c[2];
        }
        data[pi + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
