import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Pane Divisions',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    // Thin grid lines spaced wide apart — the windowpane "pane" ratio.
    key: 'lineWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.04,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.1,
  },
  granularityParam(),
];

/**
 * Windowpane check — widely spaced single thin lines forming large open squares
 * like a window's panes. Translucent crossing rules darken at intersections.
 */
// scheme-mode: minimal-2 — single fg rule color over bg
export const windowpaneGridLines: PatternGenerator = {
  name: 'windowpane-grid-lines',
  displayName: 'Windowpane Grid Lines',
  description: 'Widely spaced thin crossing rules forming open windowpane squares',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const lineW = Math.max(1, cell * lineWeight);
    const lineColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const rule = withAlpha(lineColor, 0.7);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = rule;
    // Vertical rules at each pane boundary.
    for (let col = -2; col < cols; col++) {
      const x = col * cell - lineW / 2;
      ctx.fillRect(x, -2 * cell, lineW, (rows + 4) * cell);
    }
    // Horizontal rules overlap → crossings appear denser (woven look).
    for (let row = -2; row < rows; row++) {
      const y = row * cell - lineW / 2;
      ctx.fillRect(-2 * cell, y, (cols + 4) * cell, lineW);
    }
  },
};
