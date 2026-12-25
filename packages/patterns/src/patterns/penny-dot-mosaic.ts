import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of penny dots across the canvas width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 6, max: 28, step: 1, defaultValue: 14 },
  // Dot radius as a fraction of the cell size (0.5 = touching circles).
  { type: 'slider', key: 'fill', label: 'Coin Fill', min: 0.3, max: 0.5, step: 0.02, defaultValue: 0.46 },
  // Granularity divides the cell size: higher = smaller, denser pennies.
  granularityParam({ label: 'Dot Density' }),
];

/**
 * Penny Dot Mosaic — a tight square lattice of large fully-saturated coins
 * that nearly touch, each filled with a palette color, like a sheet of stacked
 * pennies. The classic penny-dot rendering: dense, round, edge-to-edge.
 */
// scheme-mode: semantic — bg base tiled with fg-colored coins
export const pennyDotMosaic: PatternGenerator = {
  name: 'penny-dot-mosaic',
  displayName: 'Penny Dot Mosaic',
  description: 'Tight lattice of large edge-to-edge coins, each a palette color',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const fill = getParam(options, paramDefs, 'fill');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Tiling pattern: divide the cell size by granularity (higher = denser).
    const cell = Math.max(2, width / cols / granularity);
    const radius = cell * fill;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;
    // Per-seed hue rotation start (consume rand() unconditionally).
    const start = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < nRows; row++) {
      for (let col = -2; col < nCols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillStyle = fgColors[wrapIndex(start + col + row, fgColors.length)];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
