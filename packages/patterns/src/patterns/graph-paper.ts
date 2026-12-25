import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'majorEvery',
    label: 'Major Line Interval',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    // hardcoded-const: minor line width (was literal 0.5)
    type: 'slider',
    key: 'minorLineWidth',
    label: 'Minor Line Width',
    min: 0.25,
    max: 2,
    step: 0.25,
    defaultValue: 0.5,
    advanced: true,
  },
  {
    // hardcoded-const: major line width (was literal 1.5)
    type: 'slider',
    key: 'majorLineWidth',
    label: 'Major Line Width',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
    advanced: true,
  },
];

/**
 * Graph paper — fine minor grid lines with bolder major lines at regular intervals.
 * Classic engineering/math notebook grid aesthetic.
 */
// scheme-mode: semantic
export const graphPaper: PatternGenerator = {
  name: 'graph-paper',
  displayName: 'Graph Paper',
  description: 'Fine minor grid lines with bolder major lines at regular intervals',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const majorEvery = Math.round(getParam(options, paramDefs, 'majorEvery'));
    const minorLineWidth = getParam(options, paramDefs, 'minorLineWidth');
    const majorLineWidth = getParam(options, paramDefs, 'majorLineWidth');

    const cell = Math.max(width, height) / (16 * granularity);
    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // At granularity=1 the offset vanishes (identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const minorColor = fgColors[0];
    const majorColor = fgColors[1] ?? fgColors[0];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.setLineDash([]);

    // Draw minor lines first (thinner)
    ctx.strokeStyle = minorColor;
    ctx.lineWidth = minorLineWidth;

    for (let c = -2; c < cols; c++) {
      if (c % majorEvery === 0) continue;
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    for (let r = -2; r < rows; r++) {
      if (r % majorEvery === 0) continue;
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Draw major lines (thicker)
    ctx.strokeStyle = majorColor;
    ctx.lineWidth = majorLineWidth;

    for (let c = -2; c < cols; c++) {
      if (c % majorEvery !== 0) continue;
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    for (let r = -2; r < rows; r++) {
      if (r % majorEvery !== 0) continue;
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
