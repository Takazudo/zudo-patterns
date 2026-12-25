import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Vertical spacing (px, pre-granularity) between successive dashed rows.
  { type: 'slider', key: 'rowSpacing', label: 'Row Spacing', min: 10, max: 48, step: 1, defaultValue: 22 },
  // Painted length of each dash as a fraction of the dash+gap cycle.
  { type: 'slider', key: 'dashRatio', label: 'Dash Length', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.6 },
  // Length of one dash+gap cycle as a multiple of the row spacing.
  { type: 'slider', key: 'cycle', label: 'Dash Cycle', min: 0.6, max: 4, step: 0.1, defaultValue: 1.6 },
  // Horizontal offset added per row, staggering the dashes into a brick run.
  { type: 'slider', key: 'stagger', label: 'Row Stagger', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ label: 'Row Scale' }),
];

/**
 * Dashed Stripe Rows — horizontal rows of dashes, each row offset from the next
 * to create a staggered, machine-stitch run. Granularity divides the row spacing
 * so higher values produce fewer, larger rows.
 */
// scheme-mode: semantic — bg base with dashed horizontal runs from the fg pool
export const dashedStripeRows: PatternGenerator = {
  name: 'dashed-stripe-rows',
  displayName: 'Dashed Stripe Rows',
  description: 'Staggered horizontal rows of dashes forming a stitched run',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowSpacing = getParam(options, paramDefs, 'rowSpacing');
    const dashRatio = getParam(options, paramDefs, 'dashRatio');
    const cycle = getParam(options, paramDefs, 'cycle');
    const stagger = getParam(options, paramDefs, 'stagger');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = rowSpacing / granularity;
    const dashCycle = rowH * cycle;
    const dashLen = dashCycle * dashRatio;
    const lineH = Math.max(1, rowH * 0.45);
    const { oy } = centeredGridOrigin(width, height, rowH);

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / dashCycle) + 4;

    for (let r = -2; r < rows; r++) {
      const y = r * rowH + oy;
      if (y < -rowH || y > height + rowH) {
        rand();
        continue;
      }
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      ctx.fillStyle = color;
      const phase = (r * stagger * dashCycle) % dashCycle;
      for (let c = -2; c < cols; c++) {
        const x = c * dashCycle - phase;
        if (x > width || x + dashLen < 0) continue;
        ctx.fillRect(x, y, dashLen, lineH);
      }
    }
  },
};
