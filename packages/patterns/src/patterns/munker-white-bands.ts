import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of horizontal carrier rows packed into the canvas height. Drives how
    // many alternating "test" stripes the eye must compare.
    key: 'rowCount',
    label: 'Row Count',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    // Width of one full grating cell (one overlay bar + one gap) in px. Finer
    // gratings strengthen the assimilation (Munker–White) hue shift.
    key: 'gratingPitch',
    label: 'Grating Pitch',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    // Fraction of each grating cell painted by the overlay bar (0..1). 0.5 = even
    // bar/gap; higher values let the inducer color dominate each test stripe.
    key: 'barRatio',
    label: 'Bar Coverage',
    type: 'slider',
    min: 0.25,
    max: 0.75,
    step: 0.05,
    defaultValue: 0.5,
  },
];

/**
 * Munker–White assimilation illusion. Identical "test" stripes are laid down as
 * wide horizontal rows, then a fine vertical grating of inducer bars is drawn so
 * that on alternating rows the SAME test color is flanked by a different inducer
 * color. The flanking grating makes one set of identical stripes read warmer /
 * lighter and the other cooler / darker, even though the underlying band color is
 * unchanged. A textbook colour-context illusion.
 */
// scheme-mode: semantic — bg + test/inducer colors from fg pool
export const munkerWhiteBands: PatternGenerator = {
  name: 'munker-white-bands',
  displayName: 'Munker White Bands',
  description:
    'Munker–White assimilation: one test color flanked by alternating fine vertical inducer gratings, so identical stripes appear to split into two different hues.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowCount = Math.max(2, Math.round(getParam(options, paramDefs, 'rowCount')));
    const barRatio = getParam(options, paramDefs, 'barRatio');
    const pitch = Math.max(2, getParam(options, paramDefs, 'gratingPitch') / granularity);

    // One single test color is shared across every row (that is the illusion).
    const testColor = fgColors[0 % fgColors.length];
    // Two contrasting inducer colors alternate row-by-row.
    const inducerA = fgColors[1 % fgColors.length];
    const inducerB = fgColors[2 % fgColors.length];

    const rowH = height / rowCount;
    // Center-anchor the vertical grating phase so granularity grows symmetrically.
    const { ox } = centeredGridOrigin(width, height, pitch);
    const barW = pitch * barRatio;

    const cols = Math.ceil(width / pitch) + 4;

    for (let row = 0; row < rowCount; row++) {
      const y = row * rowH;
      // Lay the shared test color across the full row.
      ctx.fillStyle = testColor;
      ctx.fillRect(0, y, width, rowH + 1);

      // Alternate which inducer flanks this row.
      const inducer = row % 2 === 0 ? inducerA : inducerB;
      ctx.fillStyle = inducer;
      for (let col = -2; col < cols; col++) {
        const x = col * pitch + ox;
        if (x > width || x + barW < 0) continue;
        ctx.fillRect(x, y, barW, rowH + 1);
      }
    }
  },
};
