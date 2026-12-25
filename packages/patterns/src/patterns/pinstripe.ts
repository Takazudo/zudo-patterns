import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'lineThickness',
    label: 'Line Thickness',
    min: 0.5,
    max: 8,
    step: 0.5,
    defaultValue: 1.5,
  },
  colorOffsetParam(),
];

/**
 * Thin evenly-spaced lines on a solid background — the classic pinstripe look.
 * The majority of the canvas shows the background color; narrow fg lines repeat
 * at regular intervals.
 *
 * colorOffset: rotates which shuffled fg color starts the line cycle (seed-varied).
 */
// scheme-mode: semantic
export const pinstripe: PatternGenerator = {
  name: 'pinstripe',
  displayName: 'Pinstripe',
  description: 'Thin evenly-spaced lines on a solid background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const baseThickness = getParam(options, paramDefs, 'lineThickness');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    // Spacing between line centers, scaled by granularity
    const spacing = 14 / g;
    // Line thickness scaled by granularity, clamped to at least 1px
    const lineWidth = Math.max(1, baseThickness / g);

    // Anchor the pinstripe grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, spacing);
    const colCount = Math.ceil(width / spacing) + 4;

    for (let i = -2; i < colCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      const x = i * spacing + ox;
      ctx.fillRect(x, 0, lineWidth, height);
    }
  },
};
