import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

// Two patterns in one file, so neither is named after it.
function bars(name: string, displayName: string, tall: boolean): PatternGenerator {
  return {
    name,
    displayName,
    description: 'Bars side by side',
    paramDefs: [granularityParam()],
    generate(ctx, options) {
      const { width, height } = options;
      const { fgColors } = setupPatternRender(ctx, options);
      for (let i = 0; i < 10; i++) {
        ctx.fillStyle = fgColors[i % fgColors.length];
        if (tall) ctx.fillRect((i * width) / 10, 0, width / 20, height);
        else ctx.fillRect(0, (i * height) / 10, width, height / 20);
      }
    },
  };
}

export const tallBars = bars('tall-bars', 'Tall Bars', true);
export const wideBars = bars('wide-bars', 'Wide Bars', false);
