import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pitch',
    label: 'Stripe Pitch',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'inkRatio',
    label: 'Ink Ratio',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * Ticking Stripe Field — narrow vertical "mattress ticking" stripes: a thin
 * inked bar repeated over a wider unprinted gap, the classic ticking weave.
 */
// scheme-mode: minimal-2 — bg ground + single ticking ink color from fg pool
export const tickingStripeField: PatternGenerator = {
  name: 'ticking-stripe-field',
  displayName: 'Ticking Stripe Field',
  description: 'Narrow vertical mattress-ticking stripes over a plain ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pitch = getParam(options, paramDefs, 'pitch') / granularity;
    const inkRatio = getParam(options, paramDefs, 'inkRatio');
    const pick = Math.floor(rand() * fgColors.length);

    const inkWidth = Math.max(1, pitch * inkRatio);
    ctx.fillStyle = fgColors[wrapIndex(pick, fgColors.length)];
    const cols = Math.ceil(width / pitch) + 4;
    for (let i = -2; i < cols; i++) {
      const x = i * pitch;
      ctx.fillRect(x, 0, inkWidth, height);
    }
  },
};
