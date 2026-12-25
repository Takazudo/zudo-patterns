import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 10,
    max: 56,
    step: 1,
    defaultValue: 26,
  },
  {
    type: 'slider',
    key: 'taper',
    label: 'Taper Amount',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Tapered Wedge Stripes — vertical bands that narrow from top to bottom,
 * forming tapered wedges that lean against one another.
 */
// scheme-mode: semantic — bg + tapered wedge colors from fg pool
export const taperedWedgeStripes: PatternGenerator = {
  name: 'tapered-wedge-stripes',
  displayName: 'Tapered Wedge Stripes',
  description: 'Vertical bands tapering from top to bottom into wedges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;
    const taper = getParam(options, paramDefs, 'taper');
    const offset = Math.floor(rand() * fgColors.length);

    // Bottom width shrinks by taper; shift accumulates so wedges interlock.
    const bottomW = bandWidth * (1 - taper * 0.8);
    const cols = Math.ceil(width / bandWidth) + 6;
    for (let i = -3; i < cols; i++) {
      const xTop = i * bandWidth;
      const xBot = i * bottomW + (width / 2) * (1 - bottomW / bandWidth);
      ctx.fillStyle = fgColors[wrapIndex(i + offset, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(xTop, 0);
      ctx.lineTo(xTop + bandWidth, 0);
      ctx.lineTo(xBot + bottomW, height);
      ctx.lineTo(xBot, height);
      ctx.closePath();
      ctx.fill();
    }
  },
};
