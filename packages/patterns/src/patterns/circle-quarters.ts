import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { COLOR_OFFSET_OPTIONS, setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the tile color cycling start position; varies by seed.
  },
];

/**
 * Circle Quarters — Bauhaus-inspired quarter-circle tiles. Each tile contains
 * a filled quarter-disc drawn from one corner of the cell, alternating orientation
 * and colors in a checkerboard arrangement for a bold, graphic look.
 */
// scheme-mode: semantic
export const circleQuarters: PatternGenerator = {
  name: 'circle-quarters',
  displayName: 'Circle Quarters',
  description: 'Bauhaus quarter-circle tiles alternating orientation and color across a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string =>
      fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;

        if (x + cell < 0 || x > width + cell ||
            y + cell < 0 || y > height + cell) continue;

        // Four orientations cycle by (col + row) % 4:
        //   0 = corner at top-left, arc sweeps to bottom-right
        //   1 = corner at top-right, arc sweeps to bottom-left
        //   2 = corner at bottom-right, arc sweeps to top-left
        //   3 = corner at bottom-left, arc sweeps to top-right
        const orientation = wrapIndex(col + row, 4);

        ctx.fillStyle = pick(col + row);
        ctx.beginPath();

        switch (orientation) {
          case 0: // corner top-left
            ctx.arc(x, y, cell, 0, Math.PI / 2);
            ctx.lineTo(x, y);
            break;
          case 1: // corner top-right
            ctx.arc(x + cell, y, cell, Math.PI / 2, Math.PI);
            ctx.lineTo(x + cell, y);
            break;
          case 2: // corner bottom-right
            ctx.arc(x + cell, y + cell, cell, Math.PI, Math.PI * 1.5);
            ctx.lineTo(x + cell, y + cell);
            break;
          default: // corner bottom-left
            ctx.arc(x, y + cell, cell, Math.PI * 1.5, Math.PI * 2);
            ctx.lineTo(x, y + cell);
            break;
        }

        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
