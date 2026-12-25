import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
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
  {
    type: 'slider',
    key: 'finSpacing',
    label: 'Fin Spacing',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'channelRatio',
    label: 'Channel Ratio',
    min: 0.2,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
];

// scheme-mode: minimal-2
export const heatsinkFins: PatternGenerator = {
  name: 'heatsink-fins',
  displayName: 'Heatsink Fin Array',
  description: 'The combed fins of a heatsink seen from above, dense parallel metal ridges spaced by cooling channels with the shaded extrusion of a CPU cooler.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'finSpacing');
    const finSpacing = granularity * getParam(options, paramDefs, 'granularity');
    const channelRatio = getParam(options, paramDefs, 'channelRatio');

    const channelW = finSpacing * channelRatio;
    const finW = finSpacing - channelW;

    const finColor = fgColors[0];
    const channelColor = bg;
    const highlightColor = lighten(finColor, 0.3);
    const shadowColor = darken(finColor, 0.3);

    // Consume rand unconditionally for orientation choice
    const horizontal = rand() < 0.5;

    const { ox, oy } = centeredGridOrigin(width, height, finSpacing);

    const numFins = Math.ceil((horizontal ? width : height) / finSpacing) + 2;

    for (let i = 0; i < numFins; i++) {
      const pos = i * finSpacing - finSpacing;

      if (horizontal) {
        // Horizontal fins running left-to-right
        const y = pos + oy;
        if (y > height + finSpacing) continue;

        // Channel (gap)
        ctx.fillStyle = channelColor;
        ctx.fillRect(0, y, width, channelW);

        // Fin body
        ctx.fillStyle = finColor;
        ctx.fillRect(0, y + channelW, width, finW);

        // Edge highlight
        ctx.fillStyle = highlightColor;
        ctx.fillRect(0, y + channelW, width, Math.max(1, finW * 0.15));

        // Edge shadow
        ctx.fillStyle = shadowColor;
        ctx.fillRect(0, y + channelW + finW - Math.max(1, finW * 0.15), width, Math.max(1, finW * 0.15));
      } else {
        // Vertical fins running top-to-bottom
        const x = pos + ox;
        if (x > width + finSpacing) continue;

        ctx.fillStyle = channelColor;
        ctx.fillRect(x, 0, channelW, height);

        ctx.fillStyle = finColor;
        ctx.fillRect(x + channelW, 0, finW, height);

        ctx.fillStyle = highlightColor;
        ctx.fillRect(x + channelW, 0, Math.max(1, finW * 0.15), height);

        ctx.fillStyle = shadowColor;
        ctx.fillRect(x + channelW + finW - Math.max(1, finW * 0.15), 0, Math.max(1, finW * 0.15), height);
      }
    }
  },
};
