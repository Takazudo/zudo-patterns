import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of diamonds across the canvas at granularity 1.
  { type: 'slider', key: 'diamondCount', label: 'Diamond Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Width of the thin overlaid argyle line (fraction of cell).
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.02, max: 0.12, step: 0.01, defaultValue: 0.05 },
  // Granularity scales the diamond size (tiling).
  granularityParam({ label: 'Diamond Size' }),
];

/**
 * Argyle Diamond Lattice — alternating-color diamonds in a rotated check grid,
 * crossed by thin diagonal lattice lines, the signature golf-sweater argyle.
 */
// scheme-mode: semantic — diamonds + lattice lines from palette
export const argyleDiamondLattice: PatternGenerator = {
  name: 'argyle-diamond-lattice',
  displayName: 'Argyle Diamond Lattice',
  description: 'Alternating-color diamonds crossed by thin diagonal lattice lines, classic argyle',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const diamondCount = Math.round(getParam(options, paramDefs, 'diamondCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / diamondCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Seeded color rotation (consume rand() unconditionally).
    const rot = Math.floor(rand() * fgColors.length);
    const colA = fgColors[rot % fgColors.length];
    const colB = fgColors[(rot + 1) % fgColors.length];
    const lineCol = fgColors[(rot + 2) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const h = cell / 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + h;
        const cy = row * cell + oy + h;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillStyle = ((row + col) % 2 === 0) ? colA : colB;
        ctx.beginPath();
        ctx.moveTo(cx, cy - h);
        ctx.lineTo(cx + h, cy);
        ctx.lineTo(cx, cy + h);
        ctx.lineTo(cx - h, cy);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Thin crossing lattice lines along the diamond diagonals.
    ctx.strokeStyle = withAlpha(lineCol, 0.85);
    ctx.lineWidth = Math.max(1, cell * lineWidth);
    for (let k = -rows - cols; k < cols + rows; k++) {
      const off = k * cell;
      ctx.beginPath();
      ctx.moveTo(ox + off, oy - cell);
      ctx.lineTo(ox + off + height + 2 * cell, oy + height + cell);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ox + off, oy + height + cell);
      ctx.lineTo(ox + off + height + 2 * cell, oy - cell);
      ctx.stroke();
    }
  },
};
