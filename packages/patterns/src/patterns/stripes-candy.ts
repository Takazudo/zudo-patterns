import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'gapRatio',
    label: 'Gap Ratio',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.6,
  },
  colorOffsetParam(),
];

/**
 * Candy stripe: two colored stripes separated by background gaps.
 * The background shows between each colored stripe, giving the distinctive
 * candy-stripe / barber-pole look with visible bg breathing room.
 *
 * gapRatio: ratio of background gap to stripe width (default 0.6 = 6/10 original ratio).
 * colorOffset: rotates which shuffled fg color starts the stripe cycle (seed-varied).
 */
// scheme-mode: semantic
export const stripesCandy: PatternGenerator = {
  name: 'stripes-candy',
  displayName: 'Candy Stripes',
  description: 'Alternating two-color stripes separated by background gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const gapRatio = getParam(options, paramDefs, 'gapRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const stripeWidth = 10 / g;
    // Gap is gapRatio * stripeWidth; default 0.6 preserves the original 6/10 ratio
    const gap = stripeWidth * gapRatio;

    // Period: stripeA + gap + stripeB + gap
    const period = stripeWidth * 2 + gap * 2;
    // Anchor the candy-stripe phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, period);
    const colCount = Math.ceil(width / period) + 4;

    for (let i = -2; i < colCount; i++) {
      const baseX = i * period + ox;

      // First colored stripe (shifted by colorOffset)
      const idx0 = wrapIndex(i * 2 + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx0];
      ctx.fillRect(baseX, 0, stripeWidth, height);

      // Second colored stripe (after a gap)
      const idx1 = wrapIndex(i * 2 + colorOffset + 1, fgColors.length);
      ctx.fillStyle = fgColors[idx1];
      ctx.fillRect(baseX + stripeWidth + gap, 0, stripeWidth, height);

      // The two gaps between stripes remain bg (filled by setupPatternRender)
    }
  },
};
