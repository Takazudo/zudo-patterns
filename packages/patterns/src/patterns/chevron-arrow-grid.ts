import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of arrow cells across the canvas at granularity 1.
  { type: 'slider', key: 'gridCols', label: 'Grid Columns', min: 4, max: 20, step: 1, defaultValue: 8 },
  // Fatness of each filled arrowhead (0.2 thin .. 0.9 chunky).
  { type: 'slider', key: 'arrowFat', label: 'Arrow Fatness', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.55 },
  // Granularity scales the arrow cell size (tiling).
  granularityParam({ label: 'Arrow Size' }),
];

/**
 * Chevron Arrow Grid — a grid of solid filled chevron arrowheads all pointing
 * the same direction, like a directional signage field.
 */
// scheme-mode: semantic — bg + per-cell fg arrowheads
export const chevronArrowGrid: PatternGenerator = {
  name: 'chevron-arrow-grid',
  displayName: 'Chevron Arrow Grid',
  description: 'A grid of solid filled chevron arrowheads pointing one direction',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridCols = Math.round(getParam(options, paramDefs, 'gridCols'));
    const arrowFat = getParam(options, paramDefs, 'arrowFat');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / gridCols) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const thick = cell * arrowFat;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cxp = col * cell + ox;
        const cyp = row * cell + oy;
        if (cxp < -cell || cxp > width + cell || cyp < -cell || cyp > height + cell) continue;
        ctx.fillStyle = fgColors[(pick + col + row * 3 + 1000) % fgColors.length];
        ctx.beginPath();
        // downward-pointing chevron arrowhead within the cell
        ctx.moveTo(cxp, cyp + cell * 0.1);
        ctx.lineTo(cxp + cell * 0.5, cyp + cell * 0.1 + thick);
        ctx.lineTo(cxp + cell, cyp + cell * 0.1);
        ctx.lineTo(cxp + cell, cyp + cell * 0.1 + thick * 0.4);
        ctx.lineTo(cxp + cell * 0.5, cyp + cell * 0.1 + thick + thick * 0.4);
        ctx.lineTo(cxp, cyp + cell * 0.1 + thick * 0.4);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
