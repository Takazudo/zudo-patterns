import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'widthVariation',
    label: 'Width Variation',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    // Minimum bar width as a fraction of base width (hardcoded-const was 0.25).
    type: 'slider',
    key: 'minWidthRatio',
    label: 'Min Bar Width',
    min: 0.05,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.25,
  },
  colorOffsetParam(),
];

/**
 * Barcode Bands — vertical bars of randomized widths like a barcode, drawn in
 * multiple palette colors. Bars are packed left-to-right with widths varying
 * around a base width controlled by granularity.
 */
// scheme-mode: semantic
export const barcodeBands: PatternGenerator = {
  name: 'barcode-bands',
  displayName: 'Barcode Bands',
  description: 'Vertical bars of randomized widths like a multi-color barcode',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const widthVariation = getParam(options, paramDefs, 'widthVariation');
    const minWidthRatio = getParam(options, paramDefs, 'minWidthRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const baseWidth = 16 / g;
    const minWidth = Math.max(1, baseWidth * minWidthRatio);

    let x = -baseWidth;
    let i = 0;
    while (x < width + baseWidth) {
      const factor = 1 - widthVariation + rand() * widthVariation * 2;
      const barWidth = Math.max(minWidth, baseWidth * factor);
      const colorRoll = rand();
      const idx = wrapIndex(i + colorOffset + Math.floor(colorRoll * fgColors.length), fgColors.length);
      ctx.fillStyle = fgColors[idx];
      ctx.fillRect(x, 0, barWidth, height);
      x += barWidth;
      i++;
    }
  },
};
