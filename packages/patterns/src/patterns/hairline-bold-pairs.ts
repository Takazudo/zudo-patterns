import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spacing',
    label: 'Pair Spacing',
    min: 12,
    max: 64,
    step: 1,
    defaultValue: 30,
  },
  {
    type: 'slider',
    key: 'boldWidth',
    label: 'Bold Width',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'offsetRatio',
    label: 'Hairline Offset',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Hairline & Bold Pairs — a thick bold vertical bar paired with a thin
 * hairline rule, the unit repeating across the canvas (a regency-stripe motif).
 */
// scheme-mode: semantic — bg + bold bar and hairline colors from fg pool
export const hairlineBoldPairs: PatternGenerator = {
  name: 'hairline-bold-pairs',
  displayName: 'Hairline & Bold Pairs',
  description: 'Thick bold vertical bars paired with thin hairline rules',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const boldWidth = getParam(options, paramDefs, 'boldWidth') / granularity;
    const offsetRatio = getParam(options, paramDefs, 'offsetRatio');
    const offset = Math.floor(rand() * fgColors.length);

    const cols = Math.ceil(width / spacing) + 4;
    for (let i = -2; i < cols; i++) {
      const x = i * spacing;
      const boldColor = fgColors[wrapIndex(i + offset, fgColors.length)];
      const hairColor = fgColors[wrapIndex(i + offset + 1, fgColors.length)];
      // Bold bar.
      ctx.fillStyle = boldColor;
      ctx.fillRect(x, 0, Math.max(2, boldWidth), height);
      // Hairline rule sitting in the gap after the bold bar.
      ctx.fillStyle = hairColor;
      ctx.fillRect(x + boldWidth + (spacing - boldWidth) * offsetRatio, 0, 1, height);
    }
  },
};
