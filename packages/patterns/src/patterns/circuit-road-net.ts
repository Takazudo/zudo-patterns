import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'districtCount',
    label: 'District Count',
    min: 8,
    max: 120,
    step: 1,
    defaultValue: 36,
  },
  {
    type: 'slider',
    key: 'roadWidth',
    label: 'Road Width',
    min: 0.5,
    max: 6,
    step: 0.5,
    defaultValue: 2,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Circuit Road Net — a Voronoi-derived road network: cell *borders* are painted
 * as roads (each cell interior its own color), reading like a city street map /
 * circuit-board zone layout. Per-pixel scan bounded by width×height.
 */
// scheme-mode: semantic — bg + district/road colors from fg pool
export const circuitRoadNet: PatternGenerator = {
  name: 'circuit-road-net',
  displayName: 'Circuit Road Net',
  description: 'Voronoi districts with painted border roads like a street map',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const districtCount = getParam(options, paramDefs, 'districtCount');
    const roadWidth = getParam(options, paramDefs, 'roadWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const numSeeds = Math.max(8, Math.floor(districtCount * granularity * granularity));

    const seeds: { x: number; y: number; color: string }[] = [];
    for (let i = 0; i < numSeeds; i++) {
      seeds.push({
        x: rand() * width,
        y: rand() * height,
        color: fgColors[i % fgColors.length],
      });
    }

    const roadThreshold = roadWidth / granularity;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    const [roadR, roadG, roadB] = hexToRgb(fgColors[0]);
    const [bgR, bgG, bgB] = hexToRgb(bg);
    const seedRgb = seeds.map((s) => hexToRgb(s.color));

    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = seeds[i].x;
      seedYs[i] = seeds[i].y;
    }
    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const idx = (y * width + x) * 4;
        const borderDist = Math.sqrt(nearest.dist2Sq) - Math.sqrt(nearest.dist1Sq);

        if (borderDist < roadThreshold) {
          // Road (cell border).
          data[idx] = roadR;
          data[idx + 1] = roadG;
          data[idx + 2] = roadB;
          data[idx + 3] = 255;
        } else {
          // District fill — tinted toward bg for a muted block look.
          const [r, g, b] = seedRgb[nearest.index];
          data[idx] = (r + bgR) >> 1;
          data[idx + 1] = (g + bgG) >> 1;
          data[idx + 2] = (b + bgB) >> 1;
          data[idx + 3] = 255;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
