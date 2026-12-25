import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Fine Divisions',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 20,
  },
  {
    // Every Nth fine rule is a heavier "major" line, as on graph paper.
    key: 'majorEvery',
    label: 'Major Every',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Graph-ruled check — fine ruled grid with heavier major lines every Nth
 * division, like engineering graph paper read as a check. Thin and thick
 * translucent rules cross to weave the grid.
 */
// scheme-mode: minimal-2 — single rule color, fine + major weights
export const graphRuledCheck: PatternGenerator = {
  name: 'graph-ruled-check',
  displayName: 'Graph Ruled Check',
  description: 'Fine ruled grid with heavier major lines forming a graph-paper check',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const majorEvery = Math.max(2, Math.round(getParam(options, paramDefs, 'majorEvery')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const ruleColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const fineW = Math.max(1, cell * 0.06);
    const majorW = Math.max(1, cell * 0.16);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let col = -2; col < cols; col++) {
      const major = ((col % majorEvery) + majorEvery) % majorEvery === 0;
      const w = major ? majorW : fineW;
      ctx.fillStyle = withAlpha(ruleColor, major ? 0.7 : 0.4);
      ctx.fillRect(col * cell - w / 2, -2 * cell, w, (rows + 4) * cell);
    }
    for (let row = -2; row < rows; row++) {
      const major = ((row % majorEvery) + majorEvery) % majorEvery === 0;
      const w = major ? majorW : fineW;
      ctx.fillStyle = withAlpha(ruleColor, major ? 0.7 : 0.4);
      ctx.fillRect(-2 * cell, row * cell - w / 2, (cols + 4) * cell, w);
    }
  },
};
