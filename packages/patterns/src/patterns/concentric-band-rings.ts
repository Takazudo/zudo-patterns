import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'gapRatio',
    label: 'Gap Ratio',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.25,
  },
  granularityParam(),
];

/**
 * Concentric band rings — solid filled annular bands radiating from the canvas
 * center, each band a different palette color separated by an optional gap.
 * A radial, center-rooted pattern.
 */
// scheme-mode: semantic — bg + ring band colors from fg pool
export const concentricBandRings: PatternGenerator = {
  name: 'concentric-band-rings',
  displayName: 'Concentric Band Rings',
  description: 'Solid annular bands radiating from center in alternating palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;
    const gapRatio = getParam(options, paramDefs, 'gapRatio');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const ringCount = Math.ceil(maxR / bandWidth) + 2;

    // Draw outermost-first so inner bands paint on top (back-to-front).
    for (let i = ringCount; i >= 0; i--) {
      const colorPick = Math.floor(rand() * fgColors.length);
      const rOuter = (i + 1) * bandWidth;
      const rInner = i * bandWidth + bandWidth * gapRatio;
      if (rOuter <= 0) continue;

      ctx.fillStyle = fgColors[colorPick % fgColors.length];
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
      if (rInner > 0) {
        ctx.arc(cx, cy, rInner, 0, Math.PI * 2, true);
      }
      ctx.fill('evenodd');
    }
  },
};
