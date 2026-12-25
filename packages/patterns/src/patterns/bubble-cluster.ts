import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bubbleScale',
    label: 'Bubble Size',
    type: 'slider',
    min: 10,
    max: 60,
    step: 1,
    defaultValue: 28,
  },
  {
    key: 'sizeVariance',
    label: 'Size Variance',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.5,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Bubble Cluster — loosely packed circles of varied sizes scattered like
 * a cloud of soap bubbles. Drawn back-to-front (large first) so smaller
 * bubbles nestle in front.
 */
// scheme-mode: semantic
export const bubbleCluster: PatternGenerator = {
  name: 'bubble-cluster',
  displayName: 'Bubble Cluster',
  description: 'Clustered circles of varied sizes packed loosely like bubbles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseScale = getParam(options, paramDefs, 'bubbleScale');
    const sizeVariance = getParam(options, paramDefs, 'sizeVariance');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const scale = baseScale / granularity;

    // Count based on canvas area / bubble footprint, scaled by granularity^2.
    const area = (width + 4) * (height + 4);
    const footprint = Math.max(1, scale * scale);
    const count = Math.min(
      Math.floor(width * height),
      Math.max(4, Math.floor((area / footprint) * 1.6 * granularity * granularity)),
    );

    type Bubble = { x: number; y: number; r: number; color: string };
    const bubbles: Bubble[] = [];
    for (let i = 0; i < count; i++) {
      const x = rand() * (width + 4) - 2;
      const y = rand() * (height + 4) - 2;
      const v = rand();
      const r = scale * (0.4 + v * sizeVariance + 0.1);
      const color = fgColors[(Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length];
      bubbles.push({ x, y, r, color });
    }

    // Painter's order: large bubbles behind, small in front.
    bubbles.sort((a, b) => b.r - a.r);

    for (const b of bubbles) {
      if (b.r <= 0.1) continue;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
