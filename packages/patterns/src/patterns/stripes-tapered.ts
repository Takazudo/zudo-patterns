import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'narrowRatio',
    label: 'Narrow Band Ratio',
    min: 0.05,
    max: 1,
    step: 0.05,
    defaultValue: 0.36,
  },
  colorOffsetParam(),
];

/**
 * Awning stripes: full-coverage alternating wide/narrow colored bands with no background showing.
 * Two colors from the fg palette alternate using wide and narrow widths,
 * producing the classic awning or barbershop stripe look.
 *
 * narrowRatio: narrow band width as a fraction of wide band width.
 * Default 0.36 ≈ 8/22 (original ratio).
 * colorOffset: rotates which shuffled fg color starts the band cycle (seed-varied).
 */
// scheme-mode: semantic
export const stripesTapered: PatternGenerator = {
  name: 'stripes-tapered',
  displayName: 'Awning Stripes',
  description: 'Alternating wide and narrow colored bands — the classic awning stripe',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const narrowRatio = getParam(options, paramDefs, 'narrowRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const wideBand = 22 / g;
    // narrowRatio controls wide:narrow proportion; default 0.36 ≈ 8/22
    const narrowBand = wideBand * narrowRatio;

    // Period = wide + narrow
    const period = wideBand + narrowBand;
    // Anchor the awning-stripe phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, period);
    const colCount = Math.ceil(width / period) + 4;

    for (let i = -2; i < colCount; i++) {
      const baseX = i * period + ox;

      // Wide band — uses first fg color in cycle (shifted by colorOffset)
      const idx0 = wrapIndex(i * 2 + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx0];
      ctx.fillRect(baseX, 0, wideBand, height);

      // Narrow band — uses next fg color
      const idx1 = wrapIndex(i * 2 + colorOffset + 1, fgColors.length);
      ctx.fillStyle = fgColors[idx1];
      ctx.fillRect(baseX + wideBand, 0, narrowBand, height);
    }
  },
};
