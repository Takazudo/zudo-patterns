import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, lighten } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 8, max: 80, step: 1, defaultValue: 30 },
  { type: 'slider', key: 'wireWidth', label: 'Wire Width', min: 0.5, max: 4, step: 0.5, defaultValue: 1.5 },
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
export const cloisonneEnamel: PatternGenerator = {
  name: 'cloisonne-enamel',
  displayName: 'Enamel Cloisonne',
  description:
    'Cloisonne enamelwork where thin metal wires fence small compartments of glassy colour, curling cell walls outlining a jewel-bright floral or scroll motif.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const wireWidth = getParam(options, paramDefs, 'wireWidth');

    const numSeeds = Math.max(8, Math.round(cellCount * granularity * granularity));
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);

    // Cluster seeds in organic floral arrangement
    const cx = width / 2;
    const cy = height / 2;
    // Central cluster
    const clusterCount = Math.floor(numSeeds * 0.4);
    for (let i = 0; i < clusterCount; i++) {
      const angle = rand() * Math.PI * 2;
      const r = rand() * Math.min(width, height) * 0.25;
      seedXs[i] = cx + Math.cos(angle) * r;
      seedYs[i] = cy + Math.sin(angle) * r;
    }
    // Outer ring seeds
    for (let i = clusterCount; i < numSeeds; i++) {
      seedXs[i] = rand() * width;
      seedYs[i] = rand() * height;
    }

    const wireThreshold = wireWidth / granularity;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Bright metal wire color (golden/silver)
    const wireColor = lighten(bg, 0.6);
    const [wireR, wireG, wireB] = hexToRgb(wireColor);
    const fgRgb = fgColors.map((c) => hexToRgb(c));

    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const pi = (y * width + x) * 4;

        if (d2 - d1 < wireThreshold) {
          // Bright metal wire
          const t = 1 - (d2 - d1) / wireThreshold;
          data[pi] = Math.round(wireR + (255 - wireR) * t * 0.4);
          data[pi + 1] = Math.round(wireG + (255 - wireG) * t * 0.4);
          data[pi + 2] = Math.round(wireB + (255 - wireB) * t * 0.2);
        } else {
          // Saturated enamel fill
          const c = fgRgb[nearest.index % fgRgb.length];
          data[pi] = c[0];
          data[pi + 1] = c[1];
          data[pi + 2] = c[2];
        }
        data[pi + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);

    // Draw a central floral motif with curved wire paths
    const petalRadius = Math.min(width, height) * 0.06 / granularity;
    const numPetals = 5;
    ctx.save();
    ctx.strokeStyle = wireColor;
    ctx.lineWidth = Math.max(0.5, wireWidth / granularity);
    for (let p = 0; p < numPetals; p++) {
      const angle = (p / numPetals) * Math.PI * 2;
      const px = cx + Math.cos(angle) * petalRadius * 2;
      const py = cy + Math.sin(angle) * petalRadius * 2;
      // Draw curved petal outline
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      const cpX = cx + Math.cos(angle + 0.4) * petalRadius * 2.5;
      const cpY = cy + Math.sin(angle + 0.4) * petalRadius * 2.5;
      ctx.quadraticCurveTo(cpX, cpY, px, py);
      const cp2X = cx + Math.cos(angle - 0.4) * petalRadius * 2.5;
      const cp2Y = cy + Math.sin(angle - 0.4) * petalRadius * 2.5;
      ctx.quadraticCurveTo(cp2X, cp2Y, cx, cy);
      ctx.stroke();
    }
    ctx.restore();
  },
};
