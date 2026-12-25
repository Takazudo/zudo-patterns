import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of scattered four-point sparkles at granularity 1.
  { type: 'slider', key: 'sparkleCount', label: 'Sparkle Count', min: 40, max: 200, step: 5, defaultValue: 100 },
  // Maximum sparkle radius relative to the smaller canvas dimension.
  { type: 'slider', key: 'maxSize', label: 'Max Size', min: 0.015, max: 0.07, step: 0.005, defaultValue: 0.035 },
  // Granularity scales the sparkle count (density).
  granularityParam({ label: 'Sparkle Density' }),
];

/**
 * Sparkle Star Scatter — randomly placed four-point sparkle stars of varied
 * size, a glittering confetti-like field. Count-based granularity.
 */
// scheme-mode: semantic — bg + fgColors randomly assigned per sparkle
export const sparkleStarScatter: PatternGenerator = {
  name: 'sparkle-star-scatter',
  displayName: 'Sparkle Star Scatter',
  description: 'A scattered field of four-point sparkle stars at random positions and sizes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const sparkleCount = Math.round(getParam(options, paramDefs, 'sparkleCount'));
    const maxSize = getParam(options, paramDefs, 'maxSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const count = Math.max(1, Math.floor(sparkleCount * granularity * granularity));
    const maxR = minDim * maxSize;

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const r = maxR * (0.3 + rand() * 0.7);
      const waist = r * 0.18;
      const colorIdx = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];
      // Four-point sparkle: two opposing concave diamonds sharing a center.
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + waist, y - waist);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x + waist, y + waist);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - waist, y + waist);
      ctx.lineTo(x - r, y);
      ctx.lineTo(x - waist, y - waist);
      ctx.closePath();
      ctx.fill();
    }
  },
};
