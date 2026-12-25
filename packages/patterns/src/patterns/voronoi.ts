import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — seedCount → structural ("count" needle + int step),
// borderWidth → smooth, granularity → granularity.
const paramDefs: ParamDef[] = [
  {
    key: 'seedCount',
    label: 'Seed Count',
    type: 'slider',
    min: 5,
    max: 200,
    step: 1,
    defaultValue: 40,
  },
  {
    key: 'borderWidth',
    label: 'Border Width',
    type: 'slider',
    min: 0.5,
    max: 8,
    step: 0.5,
    defaultValue: 2.5,
  },
  // Pattern Granularity Refactor (pgen#2095): B-lin — replaces global zoom (numSeeds ∝ granularity², borderThreshold ∝ 1/granularity).
  // Modulatable per pgen#2185 carve-out (profile 'granularity'): EXPENSIVE full-CPU regen per frame; use sparingly.
  granularityParam(),
  // borderDarkness: how dark the border color is relative to bg (formerly hardcoded darken(bg, 0.5)). (pgen#2462)
  { type: 'slider', key: 'borderDarkness', label: 'Border Darkness', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Voronoi diagram pattern — classic cell decomposition from random seed points.
 * Each pixel is colored by its nearest seed point, with visible cell borders.
 */
// scheme-mode: semantic — bg + Voronoi cell colors from fg pool
export const voronoi: PatternGenerator = {
  name: 'voronoi',
  displayName: 'Voronoi',
  description: 'Classic Voronoi diagram with colored cells and visible borders',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');

    // Number of seed points scales with area and granularity
    const seedCount = getParam(options, paramDefs, 'seedCount');
    const numSeeds = Math.max(10, Math.floor(seedCount * granularity * granularity));

    // Generate seed points
    const seeds: { x: number; y: number; color: string }[] = [];
    for (let i = 0; i < numSeeds; i++) {
      seeds.push({
        x: rand() * width,
        y: rand() * height,
        color: fgColors[i % fgColors.length],
      });
    }

    // Border thickness in pixels
    const borderWidth = getParam(options, paramDefs, 'borderWidth');
    const borderThreshold = borderWidth / granularity;

    // Use ImageData for pixel-level rendering
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Parse border color once; borderDarkness controls the darken factor (formerly hardcoded 0.5). (pgen#2462)
    const borderDarkness = getParam(options, paramDefs, 'borderDarkness');
    const borderColor = darken(bg, borderDarkness);
    const [borderR, borderG, borderB] = hexToRgb(borderColor);

    // Pre-parse seed colors
    const seedRgb = seeds.map((s) => hexToRgb(s.color));

    // pgen#2366: grid-bucket spatial index replaces the O(W×H×N) brute-force
    // scan. findTwoNearestSeeds is EXACT (incl. index tie-breaks), so
    // rendered pixels are identical — locked by voronoi-crystal-grid-parity.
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
        const closestIdx = nearest.index;

        const idx = (y * width + x) * 4;
        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const borderDist = d2 - d1;

        if (borderDist < borderThreshold) {
          // Border pixel
          data[idx] = borderR;
          data[idx + 1] = borderG;
          data[idx + 2] = borderB;
          data[idx + 3] = 255;
        } else {
          // Cell interior
          const [r, g, b] = seedRgb[closestIdx];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
