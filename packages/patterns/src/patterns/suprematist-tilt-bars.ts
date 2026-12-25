import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'barCount',
    label: 'Bar Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'maxLength',
    label: 'Max Bar Length',
    min: 0.3,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'tiltSpread',
    label: 'Tilt Spread',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Suprematist tilt bars — Malevich-style floating colored bars and quadrilaterals
 * tilted at dynamic angles across an empty field, a few crossing, sizes and
 * positions deliberately asymmetric. Pure geometric Suprematist composition.
 */
// scheme-mode: semantic — floating bars from fg pool
export const suprematistTiltBars: PatternGenerator = {
  name: 'suprematist-tilt-bars',
  displayName: 'Suprematist Tilt Bars',
  description: 'Floating Malevich-style tilted color bars in asymmetric balance',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const barCount = getParam(options, paramDefs, 'barCount');
    const maxLength = getParam(options, paramDefs, 'maxLength');
    const tiltSpread = getParam(options, paramDefs, 'tiltSpread');
    const granularity = getParam(options, paramDefs, 'granularity');

    const count = Math.max(2, Math.round(barCount * granularity));
    const diag = Math.hypot(width, height);
    const offset = Math.floor(rand() * fgColors.length);

    for (let i = 0; i < count; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const angle = (rand() - 0.5) * Math.PI * 2 * tiltSpread;
      const len = (0.1 + rand() * maxLength) * diag * 0.5 / granularity;
      const thick = (4 + rand() * 26) / granularity;
      const colorIdx = (offset + i) % fgColors.length;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.fillStyle = fgColors[colorIdx];
      ctx.fillRect(-len / 2, -thick / 2, len, thick);
      ctx.restore();
    }
  },
};
