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
 * Even vertical bands cycling through palette colors.
 * Clean, flat stripes suited as a background behind text or images.
 *
 * stripeWidth: band width in pixels at granularity 1 (seed-varied).
 * colorOffset: rotates which shuffled fg color starts the column cycle (seed-varied).
 */
// scheme-mode: semantic
export const stripesVertical: PatternGenerator = {
  name: 'stripes-vertical',
  displayName: 'Vertical Stripes',
  description: 'Even vertical bands cycling through palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const baseWidth = getParam(options, paramDefs, 'stripeWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const band = baseWidth / g;
    // Anchor the vertical stripe grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, band);
    const colCount = Math.ceil(width / band) + 4;

    for (let i = -2; i < colCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      ctx.fillRect(i * band + ox, 0, band, height);
    }
  },
};
