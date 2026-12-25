import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'seedCount', label: 'Seed Count', type: 'slider', min: 5, max: 120, step: 1, defaultValue: 36 },
  { key: 'borderWidth', label: 'Border Width', type: 'slider', min: 0, max: 8, step: 0.5, defaultValue: 2 },
  granularityParam(),
  { type: 'slider', key: 'borderDarkness', label: 'Border Darkness', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Voronoi cells under the Manhattan (L1, taxicab) metric — produces diamond /
 * rectilinear cell boundaries instead of the straight bisectors of the L2 metric.
 * Bounded per-pixel distance field (seed-count bounded, like voronoi.ts).
 */
// scheme-mode: semantic — bg + Manhattan-Voronoi cell colors from fg pool
export const voronoiManhattanCells: PatternGenerator = {
  name: 'voronoi-manhattan-cells',
  displayName: 'Voronoi Manhattan Cells',
  description: 'Voronoi diagram under the Manhattan (L1) metric — rectilinear diamond cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const seedCount = getParam(options, paramDefs, 'seedCount');
    const numSeeds = Math.max(8, Math.floor(seedCount * granularity * granularity));

    const borderWidth = getParam(options, paramDefs, 'borderWidth');
    const borderThreshold = borderWidth / granularity;
    const borderDarkness = getParam(options, paramDefs, 'borderDarkness');

    const sx = new Float64Array(numSeeds);
    const sy = new Float64Array(numSeeds);
    const seedRgb: [number, number, number][] = [];
    for (let i = 0; i < numSeeds; i++) {
      sx[i] = rand() * width;
      sy[i] = rand() * height;
      seedRgb.push(hexToRgb(fgColors[i % fgColors.length]));
    }

    const [bR, bG, bB] = hexToRgb(darken(bg, borderDarkness));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let d1 = Infinity;
        let d2 = Infinity;
        let idxBest = 0;
        for (let i = 0; i < numSeeds; i++) {
          const d = Math.abs(x - sx[i]) + Math.abs(y - sy[i]);
          if (d < d1) {
            d2 = d1;
            d1 = d;
            idxBest = i;
          } else if (d < d2) {
            d2 = d;
          }
        }
        const p = (y * width + x) * 4;
        if (d2 - d1 < borderThreshold) {
          data[p] = bR;
          data[p + 1] = bG;
          data[p + 2] = bB;
        } else {
          const c = seedRgb[idxBest];
          data[p] = c[0];
          data[p + 1] = c[1];
          data[p + 2] = c[2];
        }
        data[p + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
