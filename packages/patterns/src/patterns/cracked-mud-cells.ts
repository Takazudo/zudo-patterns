import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'seedCount', label: 'Cell Count', type: 'slider', min: 10, max: 140, step: 1, defaultValue: 50 },
  { key: 'crackWidth', label: 'Crack Width', type: 'slider', min: 0.5, max: 6, step: 0.25, defaultValue: 2 },
  { key: 'shadeVariation', label: 'Shade Variation', type: 'slider', min: 0, max: 0.5, step: 0.05, defaultValue: 0.25 },
  granularityParam(),
  { type: 'slider', key: 'crackDarkness', label: 'Crack Darkness', min: 0, max: 1, step: 0.05, defaultValue: 0.7, advanced: true },
];

/**
 * Cracked mud / dried-earth cells — a Voronoi distance field where only the
 * inter-cell seams are darkened into cracks; each plate gets a slightly varied
 * earthy shade so the surface reads as parched, peeling clay. Bounded per-pixel
 * distance field (seed-count bounded, like voronoi.ts).
 */
// scheme-mode: semantic — bg + earthy plate shades from fg pool, dark cracks
export const crackedMudCells: PatternGenerator = {
  name: 'cracked-mud-cells',
  displayName: 'Cracked Mud Cells',
  description: 'Dried-earth plates separated by dark Voronoi crack seams',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const seedCount = getParam(options, paramDefs, 'seedCount');
    const numSeeds = Math.max(10, Math.floor(seedCount * granularity * granularity));
    const crackWidth = getParam(options, paramDefs, 'crackWidth');
    const crackThreshold = crackWidth / granularity;
    const shadeVariation = getParam(options, paramDefs, 'shadeVariation');
    const crackDarkness = getParam(options, paramDefs, 'crackDarkness');

    const sx = new Float64Array(numSeeds);
    const sy = new Float64Array(numSeeds);
    const plateRgb: [number, number, number][] = [];
    for (let i = 0; i < numSeeds; i++) {
      sx[i] = rand() * width;
      sy[i] = rand() * height;
      // Per-plate earthy shade: base fg darkened a varied amount.
      const base = fgColors[i % fgColors.length];
      plateRgb.push(hexToRgb(darken(base, rand() * shadeVariation)));
    }

    const [cR, cG, cB] = hexToRgb(darken(bg, crackDarkness));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let d1 = Infinity;
        let d2 = Infinity;
        let idxBest = 0;
        for (let i = 0; i < numSeeds; i++) {
          const dx = x - sx[i];
          const dy = y - sy[i];
          const d = dx * dx + dy * dy;
          if (d < d1) {
            d2 = d1;
            d1 = d;
            idxBest = i;
          } else if (d < d2) {
            d2 = d;
          }
        }
        const p = (y * width + x) * 4;
        if (Math.sqrt(d2) - Math.sqrt(d1) < crackThreshold) {
          data[p] = cR;
          data[p + 1] = cG;
          data[p + 2] = cB;
        } else {
          const c = plateRgb[idxBest];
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
