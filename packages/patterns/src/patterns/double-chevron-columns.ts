import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of vertical columns across the canvas at granularity 1.
  { type: 'slider', key: 'columnCount', label: 'Column Count', min: 3, max: 16, step: 1, defaultValue: 6 },
  // Vertical pitch of the repeating double-chevron per column.
  { type: 'slider', key: 'pitch', label: 'Pitch', min: 0.4, max: 2, step: 0.05, defaultValue: 1 },
  // Stroke width of each chevron line in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 2, max: 12, step: 0.5, defaultValue: 5 },
  // Granularity scales the column width (tiling).
  granularityParam({ label: 'Column Width' }),
];

/**
 * Double Chevron Columns — vertical columns each filled with a stacked pair of
 * down-pointing chevrons per repeat, alternating column colors like braid trim.
 */
// scheme-mode: semantic — bg + per-column fg chevrons
export const doubleChevronColumns: PatternGenerator = {
  name: 'double-chevron-columns',
  displayName: 'Double Chevron Columns',
  description: 'Vertical columns of stacked double chevrons in alternating colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const columnCount = Math.round(getParam(options, paramDefs, 'columnCount'));
    const pitch = getParam(options, paramDefs, 'pitch');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const colW = (Math.max(width, height) / columnCount) * granularity;
    const stepY = colW * pitch * 0.5;
    const { ox, oy } = centeredGridOrigin(width, height, colW);

    const cols = Math.ceil(width / colW) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'miter';

    for (let col = -2; col < cols; col++) {
      const x = col * colW + ox;
      ctx.strokeStyle = fgColors[(pick + col + 1000) % fgColors.length];
      ctx.beginPath();
      for (let r = -2; r < rows; r++) {
        const y = r * stepY + oy;
        ctx.moveTo(x, y);
        ctx.lineTo(x + colW * 0.5, y + stepY * 0.55);
        ctx.lineTo(x + colW, y);
      }
      ctx.stroke();
    }
  },
};
