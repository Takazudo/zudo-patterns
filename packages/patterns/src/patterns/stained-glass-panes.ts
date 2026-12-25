import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findNearestSeed } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  { key: 'paneCount', label: 'Pane Count', type: 'slider', min: 8, max: 90, step: 1, defaultValue: 32 },
  { key: 'leadWidth', label: 'Lead Width', type: 'slider', min: 0, max: 4, step: 0.5, defaultValue: 1.5 },
  granularityParam(),
];

/**
 * Stained glass panes — a Voronoi tessellation of solid colored panes
 * separated by dark leading, evoking a leaded stained-glass window.
 */
// scheme-mode: semantic — bg + pane colors from fg pool
export const stainedGlassPanes: PatternGenerator = {
  name: 'stained-glass-panes',
  displayName: 'Stained Glass Panes',
  description: 'Voronoi panes of jewel color bordered by dark lead like a stained-glass window',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const paneCount = Math.round(getParam(options, paramDefs, 'paneCount'));
    const leadWidth = getParam(options, paramDefs, 'leadWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Count-based: multiply pane count by granularity squared.
    const numSeeds = Math.max(6, Math.floor(paneCount * granularity * granularity));

    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    const seedColors: string[] = [];
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = rand() * width;
      seedYs[i] = rand() * height;
      seedColors.push(fgColors[i % fgColors.length]);
    }
    const grid = buildSeedGrid(seedXs, seedYs, width, height);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const rgbCache = seedColors.map((c) => hexToRgb(c));
    const leadRgb = hexToRgb(darken(bg, 0.6));

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = findNearestSeed(grid, x, y);
        // Lead detection: a 4-neighbor belonging to a different pane.
        let isLead = false;
        if (leadWidth > 0) {
          const t = Math.max(1, Math.round(leadWidth));
          for (const [ox, oy] of [[t, 0], [-t, 0], [0, t], [0, -t]] as const) {
            const nx = x + ox;
            const ny = y + oy;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            if (findNearestSeed(grid, nx, ny) !== idx) { isLead = true; break; }
          }
        }
        const [r, g, b] = isLead ? leadRgb : rgbCache[idx];
        const p = (y * width + x) * 4;
        data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
