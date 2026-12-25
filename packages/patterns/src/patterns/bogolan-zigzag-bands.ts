import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandDivisions',
    label: 'Band Divisions',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    // Zigzag teeth across the width — controls horizontal frequency of each band.
    type: 'slider',
    key: 'teeth',
    label: 'Zigzag Teeth',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    // Fraction of bands rendered as plain mud stripes vs zigzag (rhythm of the cloth).
    type: 'slider',
    key: 'plainChance',
    label: 'Plain Stripe Density',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.35,
  },
  granularityParam(),
];

/**
 * bogolan-zigzag-bands — Malian bògòlanfini (mud cloth) horizontal banding: stacked
 * rows alternate between plain mud stripes and zigzag sawtooth bands drawn as filled
 * triangle strips, each band taking a fresh palette color for the hand-dyed rhythm.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const bogolanZigzagBands: PatternGenerator = {
  name: 'bogolan-zigzag-bands',
  displayName: 'Bogolan Zigzag Bands',
  description: 'Mud-cloth horizontal bands alternating plain stripes and sawtooth zigzags',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'bandDivisions');
    const teeth = Math.max(3, Math.round(getParam(options, paramDefs, 'teeth')));
    const plainChance = getParam(options, paramDefs, 'plainChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const bandH = Math.max(width, height) / divisions / granularity;
    const rows = Math.ceil(height / bandH) + 4;
    const { oy } = centeredGridOrigin(width, height, bandH);

    const toothW = width / teeth;

    for (let row = -2; row < rows; row++) {
      const y = row * bandH + oy;
      if (y < -bandH || y > height + bandH) {
        // Keep rand() draws unconditional for PRNG stability.
        rand();
        rand();
        continue;
      }

      const colIdx = Math.floor(rand() * fgColors.length);
      const plainRoll = rand();
      const color = fgColors[colIdx % fgColors.length];
      ctx.fillStyle = color;

      if (plainRoll < plainChance) {
        // Plain mud stripe.
        ctx.fillRect(0, y, width, bandH * 0.6);
      } else {
        // Sawtooth zigzag band as a filled strip.
        ctx.beginPath();
        ctx.moveTo(-toothW, y + bandH);
        for (let t = -1; t <= teeth + 1; t++) {
          ctx.lineTo(t * toothW + toothW / 2, y);
          ctx.lineTo((t + 1) * toothW, y + bandH);
        }
        ctx.lineTo(width + toothW, y + bandH);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
