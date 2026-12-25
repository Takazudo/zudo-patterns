import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crackDensity', label: 'Crack Density', min: 10, max: 80, step: 1, defaultValue: 30 },
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

// scheme-mode: minimal-2
export const craquelureNetwork: PatternGenerator = {
  name: 'craquelure-network',
  displayName: 'Craquelure Network',
  description: 'The fine crackle of aged varnish, a web of hairline fissures dividing an old painting\'s surface into countless small irregular islands of dried paint.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const crackDensity = getParam(options, paramDefs, 'crackDensity');

    const numSeeds = Math.max(8, Math.round(crackDensity * granularity * granularity));
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = rand() * width;
      seedYs[i] = rand() * height;
    }

    // Hairline crack threshold — very thin
    const crackThreshold = 1.2 / granularity;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const [crackR, crackG, crackB] = hexToRgb(fgColors[0]);
    const [bgR, bgG, bgB] = hexToRgb(bg);

    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const pi = (y * width + x) * 4;
        // Draw hairline crack at cell borders, island interiors remain bg
        if (d2 - d1 < crackThreshold) {
          // Blend crack color — darker crack on bg
          const crackBg = darken(bg, 0.5);
          const [cR, cG, cB] = hexToRgb(crackBg);
          const t = Math.max(0, 1 - (d2 - d1) / crackThreshold);
          data[pi] = Math.round(bgR + (cR - bgR) * t);
          data[pi + 1] = Math.round(bgG + (cG - bgG) * t);
          data[pi + 2] = Math.round(bgB + (cB - bgB) * t);
        } else {
          data[pi] = bgR; data[pi + 1] = bgG; data[pi + 2] = bgB;
        }
        data[pi + 3] = 255;
      }
    }

    // Draw crack lines as strokes using canvas path (additional detail layer)
    ctx.putImageData(imageData, 0, 0);

    // Add secondary hairline cracks by drawing edges between nearby seeds
    const crackColor = fgColors[0];
    ctx.save();
    ctx.strokeStyle = crackColor;
    ctx.lineWidth = 0.5;
    ctx.globalAlpha = 0.6;
    for (let i = 0; i < numSeeds; i++) {
      for (let j = i + 1; j < numSeeds; j++) {
        const dx = seedXs[j] - seedXs[i];
        const dy = seedYs[j] - seedYs[i];
        const dist = Math.sqrt(dx * dx + dy * dy);
        const maxDist = Math.sqrt(width * width + height * height) / Math.sqrt(numSeeds) * 2;
        if (dist < maxDist) {
          ctx.beginPath();
          ctx.moveTo(seedXs[i], seedYs[i]);
          // Add slight jitter to midpoint for more natural crack look
          const mx = (seedXs[i] + seedXs[j]) / 2 + (rand() - 0.5) * 4;
          const my = (seedYs[i] + seedYs[j]) / 2 + (rand() - 0.5) * 4;
          ctx.quadraticCurveTo(mx, my, seedXs[j], seedYs[j]);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  },
};
