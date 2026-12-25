import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowHeight',
    label: 'Row Height',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'marginX',
    label: 'Margin Position',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Ledger Rule Lines — horizontal ruled writing lines with a single vertical
 * margin rule down the left, as on accounting ledger paper.
 */
// scheme-mode: semantic — bg paper + horizontal rules and margin from fg pool
export const ledgerRuleLines: PatternGenerator = {
  name: 'ledger-rule-lines',
  displayName: 'Ledger Rule Lines',
  description: 'Horizontal ruled lines with a vertical margin rule',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowHeight = getParam(options, paramDefs, 'rowHeight') / granularity;
    const marginX = getParam(options, paramDefs, 'marginX');
    const pick = Math.floor(rand() * fgColors.length);

    const ruleColor = fgColors[pick % fgColors.length];
    const marginColor = fgColors[(pick + 1) % fgColors.length];

    // Horizontal ruled lines.
    ctx.fillStyle = ruleColor;
    const rows = Math.ceil(height / rowHeight) + 4;
    for (let i = -2; i < rows; i++) {
      const y = i * rowHeight;
      ctx.fillRect(0, y, width, 1);
    }

    // Single vertical margin rule (thicker, accent color).
    ctx.fillStyle = marginColor;
    ctx.fillRect(Math.round(width * marginX), 0, 2, height);
  },
};
