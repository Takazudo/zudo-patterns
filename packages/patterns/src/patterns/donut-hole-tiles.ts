import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of donut tiles across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Tile Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Outer disc radius relative to the cell.
  { type: 'slider', key: 'outerRatio', label: 'Donut Size', min: 0.3, max: 0.5, step: 0.01, defaultValue: 0.46 },
  // Hole radius relative to the outer disc.
  { type: 'slider', key: 'holeRatio', label: 'Hole Size', min: 0.2, max: 0.7, step: 0.01, defaultValue: 0.45 },
  // Granularity scales the tile size (tiling).
  granularityParam({ label: 'Tile Size' }),
];

/**
 * Donut Hole Tiles — a grid of filled donuts, each a foreground disc with a
 * background-colored hole punched through the center.
 */
// scheme-mode: semantic — bg + fgColors cycle, hole reveals bg
export const donutHoleTiles: PatternGenerator = {
  name: 'donut-hole-tiles',
  displayName: 'Donut Hole Tiles',
  description: 'A grid of filled donuts with background-colored center holes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const outerRatio = getParam(options, paramDefs, 'outerRatio');
    const holeRatio = getParam(options, paramDefs, 'holeRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const outerR = cell * outerRatio;
    const holeR = outerR * holeRatio;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillStyle = fgColors[wrapIndex(offset + col + row, fgColors.length)];
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(cx, cy, holeR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
