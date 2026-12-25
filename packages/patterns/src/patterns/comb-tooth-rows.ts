import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Vertical spacing (px, pre-granularity) between successive comb rows.
  { type: 'slider', key: 'rowSpacing', label: 'Row Spacing', min: 18, max: 72, step: 2, defaultValue: 34 },
  // Width (px) of each comb tooth before granularity scaling.
  { type: 'slider', key: 'toothWidth', label: 'Tooth Width', min: 3, max: 14, step: 1, defaultValue: 6 },
  // Length of the teeth as a fraction of the row spacing.
  { type: 'slider', key: 'toothLength', label: 'Tooth Length', min: 0.3, max: 0.9, step: 0.05, defaultValue: 0.6 },
  granularityParam({ label: 'Comb Scale' }),
];

/**
 * Comb Teeth Rows — horizontal spine lines each sprouting a row of short downward
 * teeth, like the edge of a comb repeated down the canvas. Granularity divides the
 * row spacing so higher values give fewer, larger combs.
 */
// scheme-mode: semantic — bg base with comb spines + teeth from the fg pool
export const combToothRows: PatternGenerator = {
  name: 'comb-tooth-rows',
  displayName: 'Comb Teeth Rows',
  description: 'Horizontal spines sprouting rows of short comb teeth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowSpacing = getParam(options, paramDefs, 'rowSpacing');
    const toothWidth = getParam(options, paramDefs, 'toothWidth');
    const toothLength = getParam(options, paramDefs, 'toothLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = rowSpacing / granularity;
    const tw = toothWidth / granularity;
    const teethLen = rowH * toothLength;
    const spineH = Math.max(1, rowH * 0.12);
    const toothGap = tw * 2;
    const { oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;
    const teeth = Math.ceil(width / toothGap) + 4;

    for (let r = -2; r < rows; r++) {
      const y = r * rowH + oy;
      if (y < -rowH || y > height + rowH) {
        rand();
        continue;
      }
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      ctx.fillStyle = color;
      // Spine line.
      ctx.fillRect(0, y, width, spineH);
      // Downward teeth hanging from the spine.
      for (let t = -2; t < teeth; t++) {
        const tx = t * toothGap;
        if (tx > width || tx + tw < 0) continue;
        ctx.fillRect(tx, y, tw, teethLen);
      }
    }
  },
};
