import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of nested-vee rows stacked down the canvas at granularity 1.
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 3, max: 16, step: 1, defaultValue: 7 },
  // Number of concentric V outlines nested inside each row.
  { type: 'slider', key: 'nestCount', label: 'Nest Count', min: 2, max: 8, step: 1, defaultValue: 4 },
  // Stroke width of each V outline in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 6, step: 0.5, defaultValue: 2 },
  // Granularity scales the row height (tiling).
  granularityParam({ label: 'Row Height' }),
];

/**
 * Nested Chevron Vees — rows of concentric V outlines nested one inside another,
 * each row cycling foreground colors for a layered chevron-target effect.
 */
// scheme-mode: semantic — bg + per-nest fg outlines
export const nestedChevronVees: PatternGenerator = {
  name: 'nested-chevron-vees',
  displayName: 'Nested Chevron Vees',
  description: 'Rows of concentric nested V outlines forming layered chevrons',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const nestCount = Math.round(getParam(options, paramDefs, 'nestCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const rowH = (Math.max(width, height) / rowCount) * granularity;
    const cellW = rowH * 2;
    const { ox, oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / cellW) + 4;

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'miter';

    const step = (rowH * 0.9) / nestCount;

    for (let row = -2; row < rows; row++) {
      const y = row * rowH + oy;
      for (let col = -2; col < cols; col++) {
        const x = col * cellW + ox;
        for (let n = 0; n < nestCount; n++) {
          const off = n * step;
          ctx.strokeStyle = fgColors[(pick + row + n + 1000) % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(x, y + off);
          ctx.lineTo(x + cellW * 0.5, y + off + rowH * 0.6);
          ctx.lineTo(x + cellW, y + off);
          ctx.stroke();
        }
      }
    }
  },
};
