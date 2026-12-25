import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base number of scattered discs at granularity 1.
  { type: 'slider', key: 'discCount', label: 'Disc Count', min: 30, max: 160, step: 5, defaultValue: 80 },
  // Maximum disc radius relative to the smaller canvas dimension.
  { type: 'slider', key: 'maxRadius', label: 'Max Radius', min: 0.02, max: 0.12, step: 0.005, defaultValue: 0.06 },
  // Granularity scales the disc count (density).
  granularityParam({ label: 'Disc Density' }),
];

/**
 * Scattered Disc Field — randomly placed solid discs of varied size, a loose
 * confetti-like field of filled circles. Count-based granularity.
 */
// scheme-mode: semantic — bg + fgColors randomly assigned per disc
export const scatteredDiscField: PatternGenerator = {
  name: 'scattered-disc-field',
  displayName: 'Scattered Disc Field',
  description: 'A loose scattered field of solid discs at random positions and sizes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const discCount = Math.round(getParam(options, paramDefs, 'discCount'));
    const maxRadius = getParam(options, paramDefs, 'maxRadius');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const count = Math.max(1, Math.floor(discCount * granularity * granularity));
    const maxR = minDim * maxRadius;

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const radius = maxR * (0.25 + rand() * 0.75);
      const colorIdx = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
