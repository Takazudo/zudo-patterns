import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Spacing (in tile units) between adjacent fine pinstripes before granularity.
  { type: 'slider', key: 'spacing', label: 'Stripe Spacing', min: 8, max: 40, step: 1, defaultValue: 18 },
  // Width of each hairline pinstripe as a fraction of the spacing.
  { type: 'slider', key: 'lineRatio', label: 'Line Width', min: 0.06, max: 0.4, step: 0.02, defaultValue: 0.16 },
  // Strength of the secondary cross-weave running the perpendicular direction.
  { type: 'slider', key: 'weave', label: 'Cross Weave', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ label: 'Stripe Scale' }),
];

/**
 * Pinstripe Weave — fine vertical hairlines overlaid with a fainter perpendicular
 * set, producing a quiet woven-fabric pinstripe. Granularity divides the spacing
 * so higher values yield larger, sparser stripes.
 */
// scheme-mode: semantic — bg base with hairline stripes drawn from the fg pool
export const pinstripeWeave: PatternGenerator = {
  name: 'pinstripe-weave',
  displayName: 'Pinstripe Weave',
  description: 'Fine vertical hairlines crossed by a fainter perpendicular weave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const spacing = getParam(options, paramDefs, 'spacing');
    const lineRatio = getParam(options, paramDefs, 'lineRatio');
    const weave = getParam(options, paramDefs, 'weave');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = spacing / granularity;
    const lineW = Math.max(0.5, cell * lineRatio);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const vColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const hColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Faint perpendicular weave first (back).
    ctx.fillStyle = withAlpha(hColor, 0.35 + weave * 0.55);
    for (let row = -2; row < rows; row++) {
      const y = row * cell + oy;
      if (y < -cell || y > height + cell) continue;
      ctx.fillRect(0, y, width, lineW);
    }

    // Primary vertical pinstripes (front).
    ctx.fillStyle = vColor;
    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox;
      if (x < -cell || x > width + cell) continue;
      ctx.fillRect(x, 0, lineW, height);
    }
  },
};
