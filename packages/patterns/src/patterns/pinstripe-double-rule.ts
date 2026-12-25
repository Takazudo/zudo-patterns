import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Spacing (px, pre-granularity) between each double-rule pair.
  { type: 'slider', key: 'spacing', label: 'Rule Spacing', min: 16, max: 64, step: 2, defaultValue: 32 },
  // Gap (px, pre-granularity) between the two hairlines of one double rule.
  { type: 'slider', key: 'pairGap', label: 'Pair Gap', min: 2, max: 16, step: 1, defaultValue: 5 },
  // Width of each hairline in the pair (px, pre-granularity).
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 6, step: 0.5, defaultValue: 1.5 },
  granularityParam({ label: 'Rule Scale' }),
];

/**
 * Pinstripe Double Rule — pairs of closely-set vertical hairlines (a double rule)
 * repeated across the canvas, like ledger ruling. The second line of each pair is
 * drawn fainter. Granularity divides the spacing so higher values give wider gaps.
 */
// scheme-mode: semantic — bg base with double-rule hairline pairs from the fg pool
export const pinstripeDoubleRule: PatternGenerator = {
  name: 'pinstripe-double-rule',
  displayName: 'Pinstripe Double Rule',
  description: 'Repeated pairs of vertical hairlines like ledger double-ruling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const spacing = getParam(options, paramDefs, 'spacing');
    const pairGap = getParam(options, paramDefs, 'pairGap');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = spacing / granularity;
    const gap = pairGap / granularity;
    const lw = Math.max(0.5, lineWidth / granularity);
    const { ox } = centeredGridOrigin(width, height, cell);

    const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const cols = Math.ceil(width / cell) + 4;

    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      if (x < -cell || x > width + cell) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, 0, lw, height);
      ctx.fillStyle = withAlpha(color, 0.55);
      ctx.fillRect(x + gap, 0, lw, height);
    }
  },
};
