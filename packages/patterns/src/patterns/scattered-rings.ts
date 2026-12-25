import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'ringScale',
    label: 'Ring Size',
    type: 'slider',
    min: 8,
    max: 50,
    step: 1,
    defaultValue: 22,
  },
  {
    key: 'sizeVariance',
    label: 'Size Variance',
    type: 'slider',
    min: 0,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    key: 'ringThickness',
    label: 'Ring Thickness',
    type: 'slider',
    min: 0.04,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Scattered Rings — randomly scattered stroked rings of varied radius
 * sprinkled freely across the canvas like overlapping ripples on water.
 */
// scheme-mode: semantic
export const scatteredRings: PatternGenerator = {
  name: 'scattered-rings',
  displayName: 'Scattered Rings',
  description:
    'Outlined circles of assorted sizes strewn randomly across the canvas, overlapping like ripples or bubbles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseScale = getParam(options, paramDefs, 'ringScale');
    const sizeVariance = getParam(options, paramDefs, 'sizeVariance');
    const ringThickness = getParam(options, paramDefs, 'ringThickness');
    const scale = baseScale / granularity;

    // Count from canvas area / ring footprint, scaled by granularity^2.
    const area = (width + 4) * (height + 4);
    const footprint = Math.max(1, scale * scale);
    const count = Math.min(
      Math.floor(width * height),
      Math.max(4, Math.floor((area / footprint) * 0.9 * granularity * granularity)),
    );

    for (let i = 0; i < count; i++) {
      const x = rand() * (width + 4) - 2;
      const y = rand() * (height + 4) - 2;
      const v = rand();
      const radius = scale * (0.35 + v * sizeVariance + 0.1);
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      if (radius < 0.5) continue;
      if (
        x + radius < 0 ||
        x - radius > width ||
        y + radius < 0 ||
        y - radius > height
      )
        continue;

      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, radius * ringThickness * 2);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
};
