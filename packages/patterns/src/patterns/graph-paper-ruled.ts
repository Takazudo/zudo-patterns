import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'minorDivisions',
    label: 'Minor Divisions',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'majorEvery',
    label: 'Major Every N',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'minorAlpha',
    label: 'Minor Line Opacity',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.45,
    advanced: true,
  },
];

/**
 * Graph paper ruled — fine minor grid with bolder accented major lines every N cells.
 * Distinct from graph-paper by using a faded minor line via alpha and emphasised majors.
 */
// scheme-mode: semantic
export const graphPaperRuled: PatternGenerator = {
  name: 'graph-paper-ruled',
  displayName: 'Graph Paper Ruled',
  description: 'Faint minor grid overlaid with emphasised major rule lines every N cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const minorDivisions = Math.round(getParam(options, paramDefs, 'minorDivisions'));
    const majorEvery = Math.round(getParam(options, paramDefs, 'majorEvery'));
    const minorAlpha = getParam(options, paramDefs, 'minorAlpha');

    const cell = Math.max(width, height) / (minorDivisions * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Unconditional seed pick for the major accent color.
    const majorPick = Math.floor(rand() * fgColors.length);
    const minorColor = withAlpha(fgColors[0], minorAlpha);
    const majorColor = fgColors[majorPick % fgColors.length] ?? fgColors[0];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.setLineDash([]);

    ctx.strokeStyle = minorColor;
    ctx.lineWidth = 0.5;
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

    ctx.strokeStyle = majorColor;
    ctx.lineWidth = 1.75;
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
