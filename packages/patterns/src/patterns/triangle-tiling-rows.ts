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
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * Triangle tiling — rows of alternating up/down triangles forming a
 * continuous tessellated band. Each triangle takes a foreground color,
 * giving a classic isosceles-triangle tiling.
 */
// scheme-mode: semantic — bg + triangle fills from fg pool
export const triangleTilingRows: PatternGenerator = {
  name: 'triangle-tiling-rows',
  displayName: 'Triangle Tiling Rows',
  description: 'Rows of alternating up/down triangles forming a tessellated band',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const rowsParam = Math.round(getParam(options, paramDefs, 'rows'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowsParam) / granularity;
    const triW = rowH * 1.1547; // equilateral-ish base width relative to height

    const { ox, oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / triW) + 4;

    for (let row = -2; row < rows; row++) {
      const y0 = row * rowH + oy;
      const y1 = y0 + rowH;
      for (let col = -2; col < cols; col++) {
        const x0 = col * triW + ox;
        const x1 = x0 + triW;
        const xm = (x0 + x1) / 2;

        // Up-pointing triangle — consume rand() unconditionally.
        const upIdx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[upIdx % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(x0, y1);
        ctx.lineTo(xm, y0);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();

        // Down-pointing triangle filling the gap to the right — consume rand() unconditionally.
        const dnIdx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[dnIdx % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(xm, y0);
        ctx.lineTo(x1 + triW / 2, y0);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
