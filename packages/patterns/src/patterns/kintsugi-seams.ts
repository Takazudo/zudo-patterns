import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, lighten } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shardCount', label: 'Shard Count', min: 4, max: 40, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'seamWidth', label: 'Seam Width', min: 1, max: 6, step: 0.5, defaultValue: 2.5 },
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

// scheme-mode: semantic
export const kintsugiSeams: PatternGenerator = {
  name: 'kintsugi-seams',
  displayName: 'Kintsugi Gold Seams',
  description: 'Broken pottery mended in the kintsugi way, irregular ceramic shards rejoined by bright gold-lacquer seams that trace and celebrate every former fracture.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const shardCount = getParam(options, paramDefs, 'shardCount');
    const seamWidth = getParam(options, paramDefs, 'seamWidth');

    const numSeeds = Math.max(4, Math.round(shardCount * granularity * granularity));
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = rand() * width;
      seedYs[i] = rand() * height;
    }

    const seamThreshold = seamWidth / granularity;

    // Gold color — bright warm metallic seam
    // Use a lightened version of a warm fg color as gold-like seam
    const goldBase = lighten(fgColors[fgColors.length > 1 ? 1 : 0], 0.4);
    const [goldR, goldG, goldB] = hexToRgb(goldBase);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const fgRgb = fgColors.map(c => hexToRgb(c));

    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const pi = (y * width + x) * 4;
        const borderDist = d2 - d1;

        if (borderDist < seamThreshold) {
          // Gold seam — brighter at center, fading out
          const t = 1 - borderDist / seamThreshold;
          const bright = Math.min(1, t * 1.5);
          data[pi] = Math.round(goldR + (255 - goldR) * bright * 0.3);
          data[pi + 1] = Math.round(goldG + (255 - goldG) * bright * 0.2);
          data[pi + 2] = Math.round(goldB * (1 - bright * 0.3));
          data[pi + 3] = 255;
        } else {
          // Shard interior — muted ceramic color
          const c = fgRgb[nearest.index % fgRgb.length];
          data[pi] = c[0]; data[pi + 1] = c[1]; data[pi + 2] = c[2];
          data[pi + 3] = 255;
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
