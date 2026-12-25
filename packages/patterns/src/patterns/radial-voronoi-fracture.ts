import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  {
    key: 'seedCount',
    label: 'Seed Count',
    type: 'slider',
    min: 8,
    max: 220,
    step: 1,
    defaultValue: 60,
  },
  {
    key: 'crackWidth',
    label: 'Crack Width',
    type: 'slider',
    min: 0.5,
    max: 8,
    step: 0.5,
    defaultValue: 2,
  },
  // Granularity (pgen#2095): seed count scales with granularity², crack width inversely.
  granularityParam(),
  // How strongly the fracture cracks darken toward the outer rim.
  { type: 'slider', key: 'rimDarken', label: 'Rim Darken', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
];

/**
 * Radial Voronoi Fracture — a Voronoi cell decomposition whose interiors are
 * tinted by their radial distance from the canvas center (concentric color
 * bands of cells rather than one color per seed), with cell edges rendered as
 * shattered-glass fracture cracks that grow darker toward the outer rim.
 */
// scheme-mode: semantic — bg + radial cell bands from fg pool
export const radialVoronoiFracture: PatternGenerator = {
  name: 'radial-voronoi-fracture',
  displayName: 'Radial Voronoi Fracture',
  description:
    'Voronoi cells tinted in concentric radial bands radiating from the center, split by shattered-glass fracture cracks that darken toward the rim',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const seedCount = getParam(options, paramDefs, 'seedCount');
    const crackWidth = getParam(options, paramDefs, 'crackWidth');
    const rimDarken = getParam(options, paramDefs, 'rimDarken');

    const numSeeds = Math.max(10, Math.floor(seedCount * granularity * granularity));

    const cx = width / 2;
    const cy = height / 2;
    const maxRadius = Math.sqrt(cx * cx + cy * cy) || 1;

    // Seed positions; one rand() pair per seed (unconditional).
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = rand() * width;
      seedYs[i] = rand() * height;
    }

    // Pre-parse the fg band colors once, outside the per-pixel loop.
    const bandRgb = fgColors.map((c) => hexToRgb(c));
    const numBands = bandRgb.length;

    const crackThreshold = crackWidth / granularity;
    const [baseCrackR, baseCrackG, baseCrackB] = hexToRgb(darken(bg, 0.5));

    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = y - cy;
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const idx = (y * width + x) * 4;

        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const dx = x - cx;
        const radial = Math.sqrt(dx * dx + dy * dy) / maxRadius; // 0 center .. 1 corner

        if (d2 - d1 < crackThreshold) {
          // Fracture crack — darkens toward the outer rim.
          const f = 1 - rimDarken * radial;
          data[idx] = baseCrackR * f;
          data[idx + 1] = baseCrackG * f;
          data[idx + 2] = baseCrackB * f;
          data[idx + 3] = 255;
        } else {
          // Cell interior tinted by radial band, not by seed identity.
          const band = Math.min(numBands - 1, Math.floor(radial * numBands));
          const [r, g, b] = bandRgb[band];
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
