import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Stripes packed into each cluster before a wide gutter separates clusters.
  { type: 'slider', key: 'perGroup', label: 'Stripes / Group', min: 2, max: 8, step: 1, defaultValue: 4 },
  // Base width of a single stripe (in px, before granularity).
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 4, max: 24, step: 1, defaultValue: 9 },
  // Gutter between clusters, as a multiple of one stripe width.
  { type: 'slider', key: 'gutter', label: 'Group Gutter', min: 1, max: 6, step: 0.5, defaultValue: 2.5 },
  granularityParam({ label: 'Stripe Scale' }),
];

/**
 * Grouped Stripe Clusters — vertical stripes bundled into tight clusters of N,
 * each cluster separated by a wider blank gutter, like grouped rule lines.
 * Granularity divides the stripe width so higher values give larger clusters.
 */
// scheme-mode: semantic — bg base with clustered vertical stripes from the fg pool
export const groupedStripeClusters: PatternGenerator = {
  name: 'grouped-stripe-clusters',
  displayName: 'Grouped Stripe Clusters',
  description: 'Vertical stripes bundled into clusters separated by wide gutters',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const perGroup = getParam(options, paramDefs, 'perGroup');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const gutter = getParam(options, paramDefs, 'gutter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const sw = stripeWidth / granularity;
    const groupSpan = perGroup * sw + gutter * sw;
    const groups = Math.ceil(width / groupSpan) + 4;

    const colorA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const colorB = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    for (let g = -2; g < groups; g++) {
      const groupX = g * groupSpan;
      if (groupX > width + groupSpan || groupX + groupSpan < -groupSpan) continue;
      for (let s = 0; s < perGroup; s++) {
        const x = groupX + s * sw;
        ctx.fillStyle = s % 2 === 0 ? colorA : colorB;
        ctx.fillRect(x, 0, Math.max(0.5, sw - 0.5), height);
      }
    }
  },
};
