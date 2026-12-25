import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Columns',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * Triangle tessellation — a full triangular tessellation where each square
 * cell is split into two right triangles along a per-cell-random diagonal,
 * each half flipping to its own foreground color.
 */
// scheme-mode: semantic — bg + triangle halves from fg pool
export const triangleTessellationFlip: PatternGenerator = {
  name: 'triangle-tessellation-flip',
  displayName: 'Triangle Tessellation Flip',
  description: 'Square cells split into two flipped right triangles per cell',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / columns) / granularity;

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        const x1 = x0 + cell;
        const y1 = y0 + cell;

        // Per-cell diagonal direction + two colors — all rand() consumed unconditionally.
        const diag = rand() < 0.5;
        const ia = Math.floor(rand() * fgColors.length);
        const ib = Math.floor(rand() * fgColors.length);
        const ca = fgColors[ia % fgColors.length];
        const cb = fgColors[(ib + 1) % fgColors.length];

        if (diag) {
          // Diagonal from top-left to bottom-right.
          ctx.fillStyle = ca;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y0);
          ctx.lineTo(x1, y1);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = cb;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x0, y1);
          ctx.closePath();
          ctx.fill();
        } else {
          // Diagonal from top-right to bottom-left.
          ctx.fillStyle = ca;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y0);
          ctx.lineTo(x0, y1);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = cb;
          ctx.beginPath();
          ctx.moveTo(x1, y0);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x0, y1);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
