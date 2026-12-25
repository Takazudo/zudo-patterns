import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowHeight',
    label: 'Row Height',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'dashLength',
    label: 'Dash Length',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'dashGap',
    label: 'Dash Gap',
    min: 2,
    max: 30,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * Dashed Rule Lines — rows of horizontal dashed lines with a staggered phase
 * per row, like a cut-here / fold-here guide grid.
 */
// scheme-mode: semantic — bg + dashed rule colors from fg pool
export const dashedRuleLines: PatternGenerator = {
  name: 'dashed-rule-lines',
  displayName: 'Dashed Rule Lines',
  description: 'Rows of horizontal dashed lines with staggered phase',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowHeight = getParam(options, paramDefs, 'rowHeight') / granularity;
    const dashLength = getParam(options, paramDefs, 'dashLength') / granularity;
    const dashGap = getParam(options, paramDefs, 'dashGap') / granularity;
    const offset = Math.floor(rand() * fgColors.length);

    const period = dashLength + dashGap;
    const rows = Math.ceil(height / rowHeight) + 4;
    const lineH = Math.max(1, rowHeight * 0.18);
    for (let r = -2; r < rows; r++) {
      const y = r * rowHeight;
      // Stagger each row by a deterministic per-row phase.
      const phase = ((r % 2) * period) / 2;
      ctx.fillStyle = fgColors[wrapIndex(r + offset, fgColors.length)];
      for (let x = -period + phase; x < width + period; x += period) {
        ctx.fillRect(x, y, dashLength, lineH);
      }
    }
  },
};
