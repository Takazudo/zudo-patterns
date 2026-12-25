import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 10,
    max: 64,
    step: 1,
    defaultValue: 28,
  },
  {
    type: 'slider',
    key: 'fadeSteps',
    label: 'Fade Steps',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * Fade Gradient Stripes — vertical bands that smoothly fade from one
 * palette color to the next, producing soft transitions between stripes.
 */
// scheme-mode: semantic — bg + gradient band colors interpolated across fg pool
export const fadeGradientStripes: PatternGenerator = {
  name: 'fade-gradient-stripes',
  displayName: 'Fade Gradient Stripes',
  description: 'Vertical bands fading smoothly between palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;
    const fadeSteps = Math.max(2, Math.round(getParam(options, paramDefs, 'fadeSteps')));
    const offset = Math.floor(rand() * fgColors.length);

    const sub = bandWidth / fadeSteps;
    const cols = Math.ceil(width / bandWidth) + 4;
    for (let i = -2; i < cols; i++) {
      const from = fgColors[wrapIndex(i + offset, fgColors.length)];
      const to = fgColors[wrapIndex(i + offset + 1, fgColors.length)];
      const x0 = i * bandWidth;
      for (let s = 0; s < fadeSteps; s++) {
        const t = s / fadeSteps;
        ctx.fillStyle = lerpColor(from, to, t);
        ctx.fillRect(x0 + s * sub, 0, sub + 1, height);
      }
    }
  },
};
