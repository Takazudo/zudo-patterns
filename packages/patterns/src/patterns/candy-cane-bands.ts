import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'slant',
    label: 'Slant',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * Candy Cane Bands — bold diagonal two-tone stripes evoking a candy cane,
 * alternating between paired foreground colors at a steep slant.
 */
// scheme-mode: semantic — bg + alternating candy band colors from fg pool
export const candyCaneBands: PatternGenerator = {
  name: 'candy-cane-bands',
  displayName: 'Candy Cane Bands',
  description: 'Bold diagonal two-tone candy-cane stripes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;
    const slant = getParam(options, paramDefs, 'slant');
    const offset = Math.floor(rand() * fgColors.length);

    // Diagonal bands: shear each band as a parallelogram across the canvas.
    const shear = slant * height;
    const span = width + Math.abs(shear) + bandWidth * 2;
    const count = Math.ceil(span / bandWidth) + 4;
    for (let i = -2; i < count; i++) {
      const x0 = i * bandWidth - Math.abs(shear);
      ctx.fillStyle = fgColors[wrapIndex(i + offset, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0 + bandWidth, 0);
      ctx.lineTo(x0 + bandWidth + shear, height);
      ctx.lineTo(x0 + shear, height);
      ctx.closePath();
      ctx.fill();
    }
  },
};
