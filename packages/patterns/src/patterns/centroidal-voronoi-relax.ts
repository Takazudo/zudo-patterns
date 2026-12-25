import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'seedCount', label: 'Seed Count', type: 'slider', min: 5, max: 90, step: 1, defaultValue: 28 },
  { key: 'relaxSteps', label: 'Relaxation Steps', type: 'slider', min: 0, max: 6, step: 1, defaultValue: 3 },
  { key: 'borderWidth', label: 'Border Width', type: 'slider', min: 0, max: 8, step: 0.5, defaultValue: 2 },
  granularityParam(),
  { type: 'slider', key: 'borderDarkness', label: 'Border Darkness', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Centroidal Voronoi tessellation — Lloyd-relaxed seeds. A coarse grid sampling
 * estimates each cell centroid, seeds migrate toward it over a few iterations,
 * yielding evenly-sized, organically-rounded cells. Relaxation grid and the
 * final per-pixel pass are both bounded (seed-count / fixed coarse grid).
 */
// scheme-mode: semantic — bg + relaxed-Voronoi cell colors from fg pool
export const centroidalVoronoiRelax: PatternGenerator = {
  name: 'centroidal-voronoi-relax',
  displayName: 'Centroidal Voronoi Relax',
  description: 'Lloyd-relaxed centroidal Voronoi with evenly-sized rounded cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const seedCount = getParam(options, paramDefs, 'seedCount');
    const numSeeds = Math.max(8, Math.floor(seedCount * granularity * granularity));
    const relaxSteps = getParam(options, paramDefs, 'relaxSteps');

    const borderWidth = getParam(options, paramDefs, 'borderWidth');
    const borderThreshold = borderWidth / Math.max(0.01, granularity);
    const borderDarkness = getParam(options, paramDefs, 'borderDarkness');

    const sx = new Float64Array(numSeeds);
    const sy = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      sx[i] = rand() * width;
      sy[i] = rand() * height;
    }

    // Lloyd relaxation on a bounded coarse grid (samples << width*height).
    const gw = Math.min(width, 96);
    const gh = Math.min(height, 96);
    const accX = new Float64Array(numSeeds);
    const accY = new Float64Array(numSeeds);
    const accN = new Float64Array(numSeeds);
    for (let step = 0; step < relaxSteps; step++) {
      accX.fill(0);
      accY.fill(0);
      accN.fill(0);
      for (let gy = 0; gy < gh; gy++) {
        const py = ((gy + 0.5) / gh) * height;
        for (let gx = 0; gx < gw; gx++) {
          const px = ((gx + 0.5) / gw) * width;
          let best = 0;
          let bd = Infinity;
          for (let i = 0; i < numSeeds; i++) {
            const dx = px - sx[i];
            const dy = py - sy[i];
            const d = dx * dx + dy * dy;
            if (d < bd) {
              bd = d;
              best = i;
            }
          }
          accX[best] += px;
          accY[best] += py;
          accN[best] += 1;
        }
      }
      for (let i = 0; i < numSeeds; i++) {
        if (accN[i] > 0) {
          sx[i] = accX[i] / accN[i];
          sy[i] = accY[i] / accN[i];
        }
      }
    }

    const seedRgb: [number, number, number][] = [];
    for (let i = 0; i < numSeeds; i++) {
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
          const dx = x - sx[i];
          const dy = y - sy[i];
          const d = Math.sqrt(dx * dx + dy * dy);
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
