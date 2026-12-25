import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of vertical stripes across the canvas before granularity scaling.
  { type: 'slider', key: 'stripes', label: 'Stripe Count', min: 8, max: 48, step: 1, defaultValue: 22 },
  // How sharply each stripe narrows from its base to its tip (0 = parallel).
  { type: 'slider', key: 'taper', label: 'Taper', min: 0, max: 0.9, step: 0.05, defaultValue: 0.55 },
  // Fraction of each stripe slot actually painted at its widest point.
  { type: 'slider', key: 'fill', label: 'Stripe Fill', min: 0.3, max: 0.95, step: 0.05, defaultValue: 0.7 },
  granularityParam({ label: 'Stripe Scale' }),
];

/**
 * Tapered Stripe Fan — vertical wedge stripes that narrow from a wide base at the
 * bottom to a thin tip at the top, fanning the column like pleats. Granularity
 * divides the stripe slot width so higher values give fewer, broader wedges.
 */
// scheme-mode: semantic — bg base with tapered wedge stripes from the fg pool
export const taperedStripeFan: PatternGenerator = {
  name: 'tapered-stripe-fan',
  displayName: 'Tapered Stripe Fan',
  description: 'Vertical wedge stripes narrowing from a wide base to a thin tip',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const stripes = getParam(options, paramDefs, 'stripes');
    const taper = getParam(options, paramDefs, 'taper');
    const fill = getParam(options, paramDefs, 'fill');
    const granularity = getParam(options, paramDefs, 'granularity');

    const slot = (width / stripes) / granularity;
    const cols = Math.ceil(width / slot) + 4;

    for (let col = -2; col < cols; col++) {
      const cx = (col + 0.5) * slot;
      if (cx < -slot || cx > width + slot) {
        // Keep rand() consumption stable per column.
        rand();
        continue;
      }
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      const baseHalf = (slot * fill) / 2;
      const tipHalf = baseHalf * (1 - taper);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx - baseHalf, height);
      ctx.lineTo(cx + baseHalf, height);
      ctx.lineTo(cx + tipHalf, 0);
      ctx.lineTo(cx - tipHalf, 0);
      ctx.closePath();
      ctx.fill();
    }
  },
};
