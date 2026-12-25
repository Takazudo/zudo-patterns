import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  granularityParam(),
];

/**
 * Half-triangle blocks — half-square triangle quilt blocks. Each cell is a
 * solid foreground square with one corner triangle in a second color, the
 * corner randomly rotated per cell (the classic "HST" quilt block).
 */
// scheme-mode: semantic — bg + square base + corner triangle from fg pool
export const halfTriangleBlockTile: PatternGenerator = {
  name: 'half-triangle-block-tile',
  displayName: 'Half-Triangle Block Tile',
  description: 'Half-square triangle quilt blocks with rotating corner triangles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / divisions) / granularity;

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        const x1 = x0 + cell;
        const y1 = y0 + cell;

        // Base square color + corner triangle color + corner choice — all rand() unconditional.
        const baseIdx = Math.floor(rand() * fgColors.length);
        const triIdx = Math.floor(rand() * fgColors.length);
        const corner = Math.floor(rand() * 4);

        ctx.fillStyle = fgColors[baseIdx % fgColors.length];
        ctx.fillRect(x0, y0, cell, cell);

        ctx.fillStyle = fgColors[(triIdx + 1) % fgColors.length];
        ctx.beginPath();
        // Corner triangle covering one half along a diagonal; corner picks which 90° vertex.
        if (corner === 0) {
          ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); ctx.lineTo(x0, y1);
        } else if (corner === 1) {
          ctx.moveTo(x1, y0); ctx.lineTo(x1, y1); ctx.lineTo(x0, y0);
        } else if (corner === 2) {
          ctx.moveTo(x1, y1); ctx.lineTo(x0, y1); ctx.lineTo(x1, y0);
        } else {
          ctx.moveTo(x0, y1); ctx.lineTo(x0, y0); ctx.lineTo(x1, y1);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
