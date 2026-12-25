import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spacing',
    label: 'Stripe Spacing',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Pinstripe Rows — thin evenly spaced vertical pinstripes on a solid ground,
 * the classic suiting motif. Each stripe takes a foreground color in rotation.
 */
// scheme-mode: semantic — bg + thin stripe colors from fg pool
export const pinstripeRows: PatternGenerator = {
  name: 'pinstripe-rows',
  displayName: 'Pinstripe Rows',
  description: 'Thin evenly spaced vertical pinstripes on a solid ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const offset = Math.floor(rand() * fgColors.length);

    const cols = Math.ceil(width / spacing) + 4;
    for (let i = -2; i < cols; i++) {
      const x = i * spacing;
      ctx.fillStyle = fgColors[wrapIndex(i + offset, fgColors.length)];
      ctx.fillRect(x - lineWidth / 2, 0, lineWidth, height);
    }
  },
};
