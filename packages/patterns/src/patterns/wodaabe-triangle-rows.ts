import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowDivisions',
    label: 'Row Divisions',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    // Triangles per row across the width.
    type: 'slider',
    key: 'perRow',
    label: 'Triangles per Row',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    // Chance a triangle is hollowed to an outline (Wodaabe embroidery mixes fill + line).
    type: 'slider',
    key: 'hollowChance',
    label: 'Hollow Density',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * wodaabe-triangle-rows — Wodaabe (Fulani) embroidered triangle banding: stacked rows of
 * up/down alternating triangles in shifting palette colors, some filled and some left as
 * crisp outlines, recreating the dense saw-edge embroidery of Wodaabe ceremonial dress.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const wodaabeTriangleRows: PatternGenerator = {
  name: 'wodaabe-triangle-rows',
  displayName: 'Wodaabe Triangle Rows',
  description: 'Stacked rows of alternating up/down triangles, mixing filled and outlined',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'rowDivisions');
    const perRow = Math.max(4, Math.round(getParam(options, paramDefs, 'perRow')));
    const hollowChance = getParam(options, paramDefs, 'hollowChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = Math.max(width, height) / divisions / granularity;
    const rows = Math.ceil(height / rowH) + 4;
    const { oy } = centeredGridOrigin(width, height, rowH);

    const triW = width / perRow;
    const lw = Math.max(1, rowH * 0.08);

    for (let row = -2; row < rows; row++) {
      const y = row * rowH + oy;
      if (y < -rowH || y > height + rowH) {
        rand();
        continue;
      }

      const rowColIdx = Math.floor(rand() * fgColors.length);

      for (let i = -1; i <= perRow; i++) {
        const up = ((i + row) & 1) === 0;
        const hollowRoll = rand();
        const tintIdx = Math.floor(rand() * fgColors.length);

        const x = i * triW;
        const color = fgColors[(rowColIdx + tintIdx) % fgColors.length];

        ctx.beginPath();
        if (up) {
          ctx.moveTo(x, y + rowH);
          ctx.lineTo(x + triW / 2, y);
          ctx.lineTo(x + triW, y + rowH);
        } else {
          ctx.moveTo(x, y);
          ctx.lineTo(x + triW / 2, y + rowH);
          ctx.lineTo(x + triW, y);
        }
        ctx.closePath();

        if (hollowRoll < hollowChance) {
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          ctx.lineJoin = 'miter';
          ctx.stroke();
        } else {
          ctx.fillStyle = color;
          ctx.fill();
        }
      }
    }
  },
};
