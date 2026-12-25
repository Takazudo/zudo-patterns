import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Rows',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  granularityParam(),
];

/**
 * Equilateral triangle mesh — a true equilateral triangular mesh where each
 * staggered row of triangles shares edges with the next, the canonical
 * triangular grid. Every triangle pulls a foreground color.
 */
// scheme-mode: semantic — bg + triangle fills from fg pool
export const equilateralTriangleMesh: PatternGenerator = {
  name: 'equilateral-triangle-mesh',
  displayName: 'Equilateral Triangle Mesh',
  description: 'Canonical equilateral triangular mesh of edge-sharing triangles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const rowsParam = Math.round(getParam(options, paramDefs, 'rows'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowsParam) / granularity;
    const triW = rowH * 1.1547; // 2/sqrt(3) — equilateral base for given height
    const half = triW / 2;

    const { ox, oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / triW) + 4;

    for (let row = -2; row < rows; row++) {
      const y0 = row * rowH + oy;
      const y1 = y0 + rowH;
      // Stagger alternate rows by half a triangle.
      const shift = (row & 1) ? half : 0;

      for (let col = -2; col < cols; col++) {
        const x = col * triW + shift + ox;

        // Up-pointing triangle.
        const upIdx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[upIdx % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(x, y1);
        ctx.lineTo(x + half, y0);
        ctx.lineTo(x + triW, y1);
        ctx.closePath();
        ctx.fill();

        // Down-pointing triangle interlocking with it.
        const dnIdx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[(dnIdx + 1) % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(x + half, y0);
        ctx.lineTo(x + triW + half, y0);
        ctx.lineTo(x + triW, y1);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
