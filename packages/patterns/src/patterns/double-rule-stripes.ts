import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spacing',
    label: 'Pair Spacing',
    min: 12,
    max: 60,
    step: 1,
    defaultValue: 26,
  },
  {
    type: 'slider',
    key: 'gap',
    label: 'Inner Gap',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 1,
    max: 5,
    step: 0.5,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Double Rule Stripes — closely paired horizontal rule lines (a "double rule")
 * repeated down the canvas, as in typographic dividers and ruled forms.
 */
// scheme-mode: semantic — bg + paired rule colors from fg pool
export const doubleRuleStripes: PatternGenerator = {
  name: 'double-rule-stripes',
  displayName: 'Double Rule Stripes',
  description: 'Closely paired horizontal double-rule lines repeated down the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const gap = getParam(options, paramDefs, 'gap');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const offset = Math.floor(rand() * fgColors.length);

    const rows = Math.ceil(height / spacing) + 4;
    for (let i = -2; i < rows; i++) {
      const y = i * spacing;
      ctx.fillStyle = fgColors[wrapIndex(i + offset, fgColors.length)];
      ctx.fillRect(0, y, width, lineWidth);
      ctx.fillRect(0, y + lineWidth + gap, width, lineWidth);
    }
  },
};
