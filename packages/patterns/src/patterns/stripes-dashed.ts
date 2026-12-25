import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'dashLen',
    label: 'Dash Length',
    min: 4,
    max: 60,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'dashGap',
    label: 'Dash Gap',
    min: 1,
    max: 40,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'rowGap',
    label: 'Row Gap',
    min: 0,
    max: 20,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
];

/**
 * Rows of dashed stripe segments: each horizontal row is drawn as a series of
 * colored rectangles with background gaps between them, creating a broken-stripe grid.
 */
// scheme-mode: semantic
export const stripesDashed: PatternGenerator = {
  name: 'stripes-dashed',
  displayName: 'Dashed Stripes',
  description: 'Horizontal rows of dashed colored stripe segments',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const rowHeight = 12 / g;
    const rowGap = getParam(options, paramDefs, 'rowGap') / g;
    const dashLen = getParam(options, paramDefs, 'dashLen') / g;
    const dashGap = getParam(options, paramDefs, 'dashGap') / g;

    const rowPeriod = rowHeight + rowGap;
    const dashPeriod = dashLen + dashGap;
    // Anchor both axes about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, rowPeriod);
    const oxDash = centeredGridOrigin(width, height, dashPeriod).ox;
    const rowCount = Math.ceil(height / rowPeriod) + 4;
    const dashCount = Math.ceil(width / dashPeriod) + 4;

    for (let ri = -2; ri < rowCount; ri++) {
      const y = ri * rowPeriod + oy;
      const colorIdx = wrapIndex(ri, fgColors.length);
      ctx.fillStyle = fgColors[colorIdx];

      for (let di = -2; di < dashCount; di++) {
        const x = di * dashPeriod + oxDash;
        ctx.fillRect(x, y, dashLen, rowHeight);
      }
    }
  },
};
