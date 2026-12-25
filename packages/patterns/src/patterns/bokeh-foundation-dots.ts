import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotCount',
    label: 'Dot Count',
    min: 10,
    max: 120,
    step: 1,
    defaultValue: 45,
  },
  {
    type: 'slider',
    key: 'maxRadius',
    label: 'Max Dot Radius',
    min: 0.05,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'dotOpacity',
    label: 'Dot Opacity',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Granularity multiplies the dot count (count-based contract: base * g²).
  granularityParam({ label: 'Dot Density' }),
];

/**
 * Bokeh foundation dots — soft out-of-focus light circles scattered over a
 * gentle gradient base, the look of blurred background lights. Dots are
 * translucent and drawn back-to-front; a base ramp guarantees coverage.
 */
// scheme-mode: semantic — gradient base + translucent fg light discs
export const bokehFoundationDots: PatternGenerator = {
  name: 'bokeh-foundation-dots',
  displayName: 'Bokeh Foundation Dots',
  description: 'Soft translucent light circles over a gradient base',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const dotCount = Math.max(4, Math.round(getParam(options, paramDefs, 'dotCount')));
    const maxRadius = getParam(options, paramDefs, 'maxRadius');
    const dotOpacity = getParam(options, paramDefs, 'dotOpacity');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Base gradient endpoints; consume rand() unconditionally.
    const baseIdx = Math.floor(rand() * fgColors.length);
    const topIdx = Math.floor(rand() * fgColors.length);
    const baseA = fgColors[baseIdx % fgColors.length];
    const baseB = fgColors[(topIdx + 1) % fgColors.length];

    // Lay down a vertical gradient base so the field is never empty.
    const bands = 48;
    for (let i = 0; i < bands; i++) {
      const t = i / (bands - 1);
      ctx.fillStyle = lerpColor(baseA, baseB, t);
      ctx.fillRect(0, Math.floor((i / bands) * height), width, Math.ceil(height / bands) + 1);
    }

    const minDim = Math.min(width, height);
    const count = Math.max(4, Math.round(dotCount * granularity * granularity));

    // Scatter translucent discs; every dot consumes a fixed set of rand() draws.
    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const r = (0.03 + rand() * maxRadius) * minDim;
      const colorIdx = Math.floor(rand() * fgColors.length);
      const alpha = dotOpacity * (0.4 + rand() * 0.6);
      ctx.fillStyle = withAlpha(fgColors[colorIdx % fgColors.length], alpha);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
