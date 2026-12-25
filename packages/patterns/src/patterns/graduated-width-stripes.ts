import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'baseWidth',
    label: 'Base Width',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'widthVariance',
    label: 'Width Variance',
    min: 0,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Graduated Width Stripes — vertical bands whose widths vary stripe-to-stripe,
 * giving an irregular rhythm rather than uniform spacing.
 */
// scheme-mode: semantic — bg + varying-width band colors from fg pool
export const graduatedWidthStripes: PatternGenerator = {
  name: 'graduated-width-stripes',
  displayName: 'Graduated Width Stripes',
  description: 'Vertical bands with stripe-to-stripe varying widths',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseWidth = getParam(options, paramDefs, 'baseWidth') / granularity;
    const variance = getParam(options, paramDefs, 'widthVariance');
    const offset = Math.floor(rand() * fgColors.length);

    let x = -baseWidth;
    let i = 0;
    const limit = width + baseWidth * 2;
    while (x < limit) {
      const factor = 1 + (rand() * 2 - 1) * variance;
      const w = Math.max(1, baseWidth * factor);
      ctx.fillStyle = fgColors[wrapIndex(i + offset, fgColors.length)];
      ctx.fillRect(x, 0, w + 1, height);
      x += w;
      i++;
      if (i > width + 8) break;
    }
  },
};
