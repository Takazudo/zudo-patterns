import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plateCount', label: 'Plate Count', min: 4, max: 40, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'crackWidth', label: 'Crack Width', min: 2, max: 10, step: 0.5, defaultValue: 4 },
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
export const terracottaCrack: PatternGenerator = {
  name: 'terracotta-crack',
  displayName: 'Terracotta Crack Mud',
  description:
    'Sun-baked terracotta slip crazing as it dries, broad polygonal plates curling at their edges and parting along deep shrinkage cracks in warm earthen tones.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const plateCount = getParam(options, paramDefs, 'plateCount');
    const crackWidth = getParam(options, paramDefs, 'crackWidth');

    const numSeeds = Math.max(4, Math.round(plateCount * granularity * granularity));
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = rand() * width;
      seedYs[i] = rand() * height;
    }

    const crackThreshold = crackWidth / granularity;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Deep dark crack — nearly black
    const [crackR, crackG, crackB] = hexToRgb(darken(bg, 0.9));
    const fgRgb = fgColors.map((c) => hexToRgb(c));

    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const borderDist = d2 - d1;
        const pi = (y * width + x) * 4;

        if (borderDist < crackThreshold) {
          // Deep crack — shadow effect with darker center
          const t = 1 - borderDist / crackThreshold;
          data[pi] = Math.round(crackR * t);
          data[pi + 1] = Math.round(crackG * t);
          data[pi + 2] = Math.round(crackB * t);
        } else {
          // Plate interior with edge-curl shading (darker near edges)
          const c = fgRgb[nearest.index % fgRgb.length];
          // Edge distance: plates curl up at edges — darker near crack boundary
          const edgeFactor = Math.min(1, (borderDist - crackThreshold) / (crackThreshold * 2));
          const darkenAmount = (1 - edgeFactor) * 0.3;
          const r = Math.round(c[0] * (1 - darkenAmount));
          const g = Math.round(c[1] * (1 - darkenAmount));
          const b = Math.round(c[2] * (1 - darkenAmount));
          data[pi] = r;
          data[pi + 1] = g;
          data[pi + 2] = b;
        }
        data[pi + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
