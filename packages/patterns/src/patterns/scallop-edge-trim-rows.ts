import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of trimmed rows down the canvas at granularity 1.
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 4, max: 16, step: 1, defaultValue: 9 },
  // Number of scallop bumps along each row's bottom edge per cell width.
  { type: 'slider', key: 'bumpCount', label: 'Bump Count', min: 4, max: 18, step: 1, defaultValue: 10 },
  // Granularity scales the row height (tiling).
  granularityParam({ label: 'Row Height' }),
];

/**
 * Scallop Edge Trim Rows — solid horizontal bands whose lower edge is finished
 * with a row of scallop bumps, the decorative scalloped-trim border repeated.
 */
// scheme-mode: semantic — bg + alternating fg trim colors
export const scallopEdgeTrimRows: PatternGenerator = {
  name: 'scallop-edge-trim-rows',
  displayName: 'Scallop Edge Trim Rows',
  description: 'Horizontal bands finished with a scalloped lower edge',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const bumpCount = Math.round(getParam(options, paramDefs, 'bumpCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const rowH = (height / rowCount) * granularity;
    const { oy } = centeredGridOrigin(width, height, rowH);
    const bumpR = width / bumpCount / 2;

    const rows = Math.ceil(height / rowH) + 4;

    for (let row = -2; row < rows; row++) {
      const top = row * rowH + oy;
      const edge = top + rowH * 0.7;
      const ci = (row + pick) % fgColors.length;
      ctx.fillStyle = fgColors[((ci % fgColors.length) + fgColors.length) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(0, top - rowH);
      ctx.lineTo(width, top - rowH);
      ctx.lineTo(width, edge);
      // Scalloped lower edge: row of upward semicircle bumps right-to-left.
      for (let b = bumpCount; b >= 0; b--) {
        const cx = b * bumpR * 2;
        ctx.arc(cx, edge, bumpR, 0, Math.PI, false);
      }
      ctx.lineTo(0, edge);
      ctx.closePath();
      ctx.fill();
    }
  },
};
