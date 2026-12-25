import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of ruled writing lines across the canvas height.
  { type: 'slider', key: 'lines', label: 'Ruled Lines', min: 8, max: 30, step: 1, defaultValue: 16 },
  // Horizontal position of the red margin rule, as a fraction of width.
  { type: 'slider', key: 'marginPos', label: 'Margin Position', min: 0.08, max: 0.3, step: 0.01, defaultValue: 0.14 },
  // Weight of the horizontal ruling lines.
  { type: 'slider', key: 'ruleWeight', label: 'Rule Weight', min: 1, max: 4, step: 0.5, defaultValue: 1.5 },
  granularityParam({ label: 'Line Scale' }),
];

/**
 * Ledger Ruled Lines — ruled writing paper: evenly spaced horizontal rules with
 * a single bold vertical margin rule down the left side, like a ledger or
 * notebook page.
 */
// scheme-mode: semantic — bg paper with faint horizontal rules + bold margin rule from the fg pool
export const ledgerRuledLines: PatternGenerator = {
  name: 'ledger-ruled-lines',
  displayName: 'Ledger Ruled Lines',
  description: 'Evenly ruled writing lines with a bold vertical margin rule',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const lines = getParam(options, paramDefs, 'lines');
    const marginPos = getParam(options, paramDefs, 'marginPos');
    const ruleWeight = getParam(options, paramDefs, 'ruleWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (height / lines) / granularity;
    // Only the vertical axis is ruled — center the horizontal rules on canvas mid.
    const { oy } = centeredGridOrigin(width, height, cell);

    const ruleColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const marginColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    // Faint horizontal ruling lines.
    ctx.fillStyle = withAlpha(ruleColor, 0.55);
    const rows = Math.ceil(height / cell) + 4;
    for (let row = -2; row < rows; row++) {
      const y = row * cell + oy;
      if (y < -cell || y > height + cell) continue;
      ctx.fillRect(0, y - ruleWeight / 2, width, ruleWeight);
    }

    // Bold vertical margin rule.
    const marginX = width * marginPos;
    const marginWeight = Math.max(2, ruleWeight * 1.6);
    ctx.fillStyle = marginColor;
    ctx.fillRect(marginX - marginWeight / 2, 0, marginWeight, height);
  },
};
