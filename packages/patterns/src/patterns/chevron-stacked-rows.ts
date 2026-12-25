import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of chevron rows stacked down the canvas at granularity 1.
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 4, max: 20, step: 1, defaultValue: 9 },
  // Stroke width of each chevron band in px.
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 2, max: 16, step: 0.5, defaultValue: 6 },
  // Granularity scales the chevron row height (tiling).
  granularityParam({ label: 'Row Height' }),
];

/**
 * Chevron Stacked Rows — solid horizontal bands of repeating V-shapes, each row
 * a different foreground color, stacked top-to-bottom like classic chevron knitwear.
 */
// scheme-mode: semantic — bg + per-row fgColors
export const chevronStackedRows: PatternGenerator = {
  name: 'chevron-stacked-rows',
  displayName: 'Chevron Stacked Rows',
  description: 'Stacked horizontal rows of repeating V-shaped chevron bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const rowH = (Math.max(width, height) / rowCount) * granularity;
    const cellW = rowH;
    const { ox, oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / cellW) + 4;

    ctx.lineWidth = bandWidth;
    ctx.lineJoin = 'miter';

    for (let row = -2; row < rows; row++) {
      const y = row * rowH + oy;
      ctx.strokeStyle = fgColors[(pick + row + 1000) % fgColors.length];
      ctx.beginPath();
      for (let col = -2; col < cols; col++) {
        const x = col * cellW + ox;
        ctx.moveTo(x, y + rowH * 0.5);
        ctx.lineTo(x + cellW * 0.5, y);
        ctx.lineTo(x + cellW, y + rowH * 0.5);
      }
      ctx.stroke();
    }
  },
};
