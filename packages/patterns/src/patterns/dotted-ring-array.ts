import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 28,
    max: 110,
    step: 2,
    defaultValue: 52,
  },
  {
    type: 'slider',
    key: 'dotsPerRing',
    label: 'Dots Per Ring',
    min: 6,
    max: 32,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  granularityParam(),
];

/**
 * Dotted ring array — a grid of rings, each ring rendered not as a continuous
 * stroke but as a circular necklace of evenly spaced dots. A per-cell phase
 * rotation varies the dot positions across the array.
 */
// scheme-mode: semantic — bg + dotted ring colors from fg pool
export const dottedRingArray: PatternGenerator = {
  name: 'dotted-ring-array',
  displayName: 'Dotted Ring Array',
  description: 'Grid of rings each formed from a necklace of evenly spaced dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const dotsPerRing = Math.max(6, Math.round(getParam(options, paramDefs, 'dotsPerRing')));
    const dotRadius = getParam(options, paramDefs, 'dotRadius') / granularity;

    const ringRadius = cellSize * 0.36;

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = (col + 0.5) * cellSize;
        const cy = (row + 0.5) * cellSize;

        const colorPick = Math.floor(rand() * fgColors.length);
        const phase = rand() * Math.PI * 2;

        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) {
          continue;
        }

        ctx.fillStyle = fgColors[colorPick % fgColors.length];
        for (let k = 0; k < dotsPerRing; k++) {
          const a = phase + (k / dotsPerRing) * Math.PI * 2;
          const dx = cx + Math.cos(a) * ringRadius;
          const dy = cy + Math.sin(a) * ringRadius;
          ctx.beginPath();
          ctx.arc(dx, dy, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
