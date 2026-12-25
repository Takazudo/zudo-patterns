import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 4,
    max: 80,
    step: 1,
    defaultValue: 20,
  },
  colorOffsetParam(),
];

/**
 * Even horizontal bands cycling through palette colors.
 * Clean, flat stripes suited as a background behind text or images.
 *
 * stripeWidth: band height in pixels at granularity 1 (seed-varied).
 * colorOffset: rotates which shuffled fg color starts the row cycle (seed-varied).
 */
// scheme-mode: semantic
export const stripesHorizontal: PatternGenerator = {
  name: 'stripes-horizontal',
  displayName: 'Horizontal Stripes',
  description: 'Even horizontal bands cycling through palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const baseWidth = getParam(options, paramDefs, 'stripeWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const band = baseWidth / g;
    // Anchor the horizontal stripe grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, band);
    const rowCount = Math.ceil(height / band) + 4;

    for (let i = -2; i < rowCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      ctx.fillRect(0, i * band + oy, width, band);
    }
  },
};
