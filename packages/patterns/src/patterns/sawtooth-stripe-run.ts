import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'teeth',
    label: 'Teeth',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Sawtooth Stripe Run — asymmetric ramp-then-drop sawtooth bands.
 *
 * Unlike a symmetric zigzag, each tooth ramps gradually up then snaps straight
 * down, giving a directional sawtooth run. Bands stack with cycling fg colors.
 */
// scheme-mode: semantic — bg + sawtooth band colors from fg pool
export const sawtoothStripeRun: PatternGenerator = {
  name: 'sawtooth-stripe-run',
  displayName: 'Sawtooth Stripe Run',
  description: 'Asymmetric sawtooth bands that ramp up then snap down',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const teeth = Math.max(2, Math.round(getParam(options, paramDefs, 'teeth')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowCount) / granularity;
    const toothW = width / teeth;
    const amp = rowH;

    const rows = Math.ceil(height / rowH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < rows; row++) {
      const y0 = row * rowH;
      ctx.fillStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(-toothW, y0 + amp);
      // Top edge: ramp up across each tooth then vertical drop.
      for (let t = -1; t <= teeth; t++) {
        ctx.lineTo((t + 1) * toothW, y0);
        ctx.lineTo((t + 1) * toothW, y0 + amp);
      }
      // Bottom edge mirrors back to close the band.
      for (let t = teeth; t >= -1; t--) {
        ctx.lineTo((t + 1) * toothW, y0 + rowH + amp);
        ctx.lineTo(t * toothW, y0 + rowH);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
