import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'gapRatio',
    label: 'Pennant Gap',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.1,
  },
  granularityParam(),
];

/**
 * Triangle pennant rows — bunting-style rows of downward-hanging filled
 * triangles, each row alternating its horizontal phase so successive rows
 * interlock like festival flags. Per-pennant fg color.
 */
// scheme-mode: semantic — bg + filled pennant triangles from fg pool
export const trianglePennantRows: PatternGenerator = {
  name: 'triangle-pennant-rows',
  displayName: 'Triangle Pennant Rows',
  description: 'Bunting-style rows of hanging triangle pennants with alternating phase',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = getParam(options, paramDefs, 'rowCount');
    const gapRatio = getParam(options, paramDefs, 'gapRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = Math.max(width, height) / rowCount / granularity;
    const cellW = rowH; // square pennant cell
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / rowH) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, rowH);

    const gap = cellW * gapRatio;

    for (let row = -2; row < rows; row++) {
      const phase = ((row % 2) + 2) % 2 === 0 ? 0 : cellW / 2;
      const yTop = row * rowH + oy;
      const yBottom = yTop + rowH;
      for (let col = -2; col < cols; col++) {
        const xLeft = col * cellW + ox + phase + gap / 2;
        const xRight = xLeft + cellW - gap;
        const cx = (xLeft + xRight) / 2;
        if (cx < -cellW || cx > width + cellW) continue;

        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[colorIndex % fgColors.length];

        // Triangle hanging point-down from the row's top edge.
        ctx.beginPath();
        ctx.moveTo(xLeft, yTop);
        ctx.lineTo(xRight, yTop);
        ctx.lineTo(cx, yBottom);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
