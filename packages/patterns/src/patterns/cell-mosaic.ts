import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellCount',
    label: 'Cell Count',
    type: 'slider',
    min: 5,
    max: 60,
    step: 1,
    defaultValue: 20,
  },
  {
    key: 'wallWidth',
    label: 'Wall Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    key: 'nucleusSize',
    label: 'Nucleus Size',
    type: 'slider',
    min: 0.05,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.15,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const cellMosaic: PatternGenerator = {
  name: 'cell-mosaic',
  displayName: 'Cell Membrane Mosaic',
  description: 'A microscope view of epithelial cells, irregular polygonal compartments walled by bright membranes each cradling a single dark nucleus, like stained tissue under glass.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellCount = Math.max(4, Math.round(getParam(options, paramDefs, 'cellCount') / granularity));
    const wallWidth = getParam(options, paramDefs, 'wallWidth');
    const nucleusSize = getParam(options, paramDefs, 'nucleusSize');

    // Scatter seed points for Voronoi
    const seeds: { x: number; y: number }[] = [];
    for (let i = 0; i < cellCount; i++) {
      seeds.push({ x: rand() * width, y: rand() * height });
    }

    // Pixel-by-pixel Voronoi coloring; bound to canvas area
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Parse wall color: bright version of bg
    const wallColor = lighten(bg, 0.8);
    const [wallR, wallG, wallB] = hexToRgb(wallColor);

    // Pre-parse cell colors (indexed by cell index)
    const cellRgb = fgColors.map((c) => hexToRgb(c));

    const borderThreshold = wallWidth / granularity;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let minDist = Infinity;
        let secondDist = Infinity;
        let closestIdx = 0;

        for (let i = 0; i < seeds.length; i++) {
          const dx = x - seeds[i].x;
          const dy = y - seeds[i].y;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < minDist) {
            secondDist = minDist;
            minDist = d;
            closestIdx = i;
          } else if (d < secondDist) {
            secondDist = d;
          }
        }

        const idx = (y * width + x) * 4;
        const borderDist = secondDist - minDist;

        if (borderDist < borderThreshold) {
          data[idx] = wallR;
          data[idx + 1] = wallG;
          data[idx + 2] = wallB;
          data[idx + 3] = 255;
        } else {
          const [r, g, b] = cellRgb[closestIdx % cellRgb.length];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);

    // Draw nucleus dots at each seed center
    const nucleusColor = '#111111';
    ctx.fillStyle = nucleusColor;
    for (let i = 0; i < seeds.length; i++) {
      const nucleusR = Math.max(1.5, (width / Math.sqrt(cellCount)) * nucleusSize * 0.5);
      ctx.beginPath();
      ctx.arc(seeds[i].x, seeds[i].y, nucleusR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
