import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of twinkle stars at granularity 1.
  { type: 'slider', key: 'starCount', label: 'Star Count', min: 40, max: 200, step: 5, defaultValue: 110 },
  // Maximum star radius relative to the smaller canvas dimension.
  { type: 'slider', key: 'maxSize', label: 'Max Size', min: 0.015, max: 0.06, step: 0.005, defaultValue: 0.03 },
  // Granularity scales the star count (density).
  granularityParam({ label: 'Star Density' }),
];

/**
 * Twinkle Star Net — a dense scatter of tiny twinkle stars (a dot with four
 * thin radiating spikes) across the field, like a night sky. Count-based.
 */
// scheme-mode: semantic — bg + fgColors randomly assigned per star
export const twinkleStarNet: PatternGenerator = {
  name: 'twinkle-star-net',
  displayName: 'Twinkle Star Net',
  description: 'A dense scatter of tiny twinkle stars across the field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const starCount = Math.round(getParam(options, paramDefs, 'starCount'));
    const maxSize = getParam(options, paramDefs, 'maxSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const count = Math.max(1, Math.floor(starCount * granularity * granularity));
    const maxR = minDim * maxSize;

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const r = maxR * (0.35 + rand() * 0.65);
      const colorIdx = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];
      ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
      ctx.lineWidth = Math.max(1, r * 0.18);
      ctx.beginPath();
      ctx.arc(x, y, r * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x, y + r);
      ctx.moveTo(x - r, y);
      ctx.lineTo(x + r, y);
      ctx.stroke();
    }
  },
};
