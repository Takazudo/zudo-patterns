import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of cells across the short axis for the primary grid.
  { type: 'slider', key: 'divisions', label: 'Divisions', min: 5, max: 20, step: 1, defaultValue: 10 },
  // Phase offset of the second grid, as a fraction of cell size (creates the moire weave).
  { type: 'slider', key: 'shift', label: 'Overlay Shift', min: 0.2, max: 0.5, step: 0.05, defaultValue: 0.5 },
  // Stroke weight of the grid lines.
  { type: 'slider', key: 'weight', label: 'Line Weight', min: 1, max: 4, step: 0.5, defaultValue: 1.5 },
  granularityParam({ label: 'Grid Scale' }),
];

/**
 * Bigrid Overlay Weave — two identical square grids superimposed, the second
 * shifted by a fraction of a cell on both axes, so the offset rules interleave
 * into a fine plaid/weave lattice with a quartered sub-cell.
 */
// scheme-mode: semantic — bg field with two offset grid families from the fg pool
export const bigridOverlayWeave: PatternGenerator = {
  name: 'bigrid-overlay-weave',
  displayName: 'Bigrid Overlay Weave',
  description: 'Two square grids superimposed with a fractional-cell shift into a fine weave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'divisions');
    const shift = getParam(options, paramDefs, 'shift');
    const weight = getParam(options, paramDefs, 'weight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / divisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const off = cell * shift;

    const colorA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const colorB = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    drawGrid(ctx, width, height, cell, ox, oy, weight, colorA, 1, cols, rows);
    drawGrid(ctx, width, height, cell, ox + off, oy + off, weight, withAlpha(colorB, 0.7), 0.85, cols, rows);
  },
};

function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cell: number,
  ox: number,
  oy: number,
  weight: number,
  color: string,
  alpha: number,
  cols: number,
  rows: number,
): void {
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  for (let col = -2; col < cols; col++) {
    const x = col * cell + ox;
    if (x < -cell || x > width + cell) continue;
    ctx.fillRect(x - weight / 2, 0, weight, height);
  }
  for (let row = -2; row < rows; row++) {
    const y = row * cell + oy;
    if (y < -cell || y > height + cell) continue;
    ctx.fillRect(0, y - weight / 2, width, weight);
  }
  ctx.globalAlpha = 1;
}
