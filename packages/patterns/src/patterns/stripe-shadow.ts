import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'shadowOffset',
    label: 'Shadow Offset',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'shadowDarkness',
    label: 'Shadow Darkness',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    // Stripe width as a fraction of lane band (hardcoded-const was 0.62).
    type: 'slider',
    key: 'stripeRatio',
    label: 'Stripe Width Ratio',
    min: 0.2,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.62,
  },
  colorOffsetParam(),
];

/**
 * Stripe Shadow — vertical stripes each backed by an offset darker shadow
 * stripe, giving a lifted 3D ribbon feel. Shadows are drawn first (back-to-front
 * painter's order) so each bright stripe appears to float above its own shadow.
 */
// scheme-mode: semantic
export const stripeShadow: PatternGenerator = {
  name: 'stripe-shadow',
  displayName: 'Stripe Shadow',
  description: 'Stripes with offset drop-shadow stripes for a 3D ribbon feel',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const shadowOffset = getParam(options, paramDefs, 'shadowOffset') / g;
    const shadowDarkness = getParam(options, paramDefs, 'shadowDarkness');
    const stripeRatio = getParam(options, paramDefs, 'stripeRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Stripe occupies part of its lane so the shadow gap reads as a gutter.
    const band = 28 / g;
    const stripeW = band * stripeRatio;
    const colCount = Math.ceil(width / band) + 4;

    // Anchor column grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, band);

    // Pass 1: shadows (back layer).
    for (let i = -2; i < colCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      // Consume rand unconditionally for stability.
      const jitter = (rand() * 2 - 1) * shadowOffset * 0.2;
      const x = i * band + ox + jitter;
      ctx.fillStyle = darken(fgColors[idx], 1 - shadowDarkness);
      ctx.fillRect(x + shadowOffset, 0, stripeW, height);
    }

    // Pass 2: bright stripes (front layer).
    for (let i = -2; i < colCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      const x = i * band + ox;
      ctx.fillStyle = fgColors[idx];
      ctx.fillRect(x, 0, stripeW, height);
    }
  },
};
