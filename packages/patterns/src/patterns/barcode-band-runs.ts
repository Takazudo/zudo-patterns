import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Width (px, pre-granularity) of the thinnest barcode bar unit.
  { type: 'slider', key: 'unitWidth', label: 'Bar Unit', min: 2, max: 16, step: 1, defaultValue: 5 },
  // Largest bar width as a multiple of the thinnest unit.
  { type: 'slider', key: 'maxWeight', label: 'Max Bar Weight', min: 1, max: 6, step: 1, defaultValue: 4 },
  // Probability a given column slot is an inked bar rather than a blank gap.
  { type: 'slider', key: 'density', label: 'Bar Density', min: 0.3, max: 0.9, step: 0.05, defaultValue: 0.62 },
  granularityParam({ label: 'Bar Scale' }),
];

/**
 * Barcode Band Runs — full-height vertical bars of pseudo-random varying weights
 * and gaps, reading like a barcode. Granularity divides the unit bar width so
 * higher values give wider, fewer bars.
 */
// scheme-mode: minimal-2 — bg gaps with a single inked bar color from the fg pool
export const barcodeBandRuns: PatternGenerator = {
  name: 'barcode-band-runs',
  displayName: 'Barcode Band Runs',
  description: 'Full-height vertical bars of varying weights like a barcode',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const unitWidth = getParam(options, paramDefs, 'unitWidth');
    const maxWeight = getParam(options, paramDefs, 'maxWeight');
    const density = getParam(options, paramDefs, 'density');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = unitWidth / granularity;
    const inkColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    // Walk left-to-right placing bars of randomized weight, advancing by a gap.
    let x = -unit * maxWeight;
    while (x < width + unit) {
      const weight = 1 + Math.floor(rand() * maxWeight);
      const inked = rand() < density;
      const barW = weight * unit;
      if (inked && x + barW > 0 && x < width) {
        ctx.fillStyle = inkColor;
        ctx.fillRect(x, 0, barW, height);
      }
      // Advance by the bar plus a one-unit minimum gap.
      x += barW + unit;
    }
  },
};
