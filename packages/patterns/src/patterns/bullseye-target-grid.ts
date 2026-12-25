import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 24,
    max: 120,
    step: 2,
    defaultValue: 56,
  },
  {
    type: 'slider',
    key: 'ringsPerTarget',
    label: 'Rings Per Target',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Bullseye target grid — a grid of concentric-ring bullseye targets, each cell
 * holding a multi-ring target whose bands alternate between two picked palette
 * colors. Tiled across the canvas.
 */
// scheme-mode: semantic — bg + target ring colors from fg pool
export const bullseyeTargetGrid: PatternGenerator = {
  name: 'bullseye-target-grid',
  displayName: 'Bullseye Target Grid',
  description: 'Grid of concentric bullseye targets with alternating ring bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const ringsPerTarget = Math.max(2, Math.round(getParam(options, paramDefs, 'ringsPerTarget')));

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;
    const bandW = (cellSize * 0.5) / ringsPerTarget;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = (col + 0.5) * cellSize;
        const cy = (row + 0.5) * cellSize;

        // Consume rand() unconditionally for two ring colors per target.
        const a = Math.floor(rand() * fgColors.length);
        const b = Math.floor(rand() * fgColors.length);

        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) {
          continue;
        }

        // Draw outermost ring first so inner rings overlap on top.
        for (let r = ringsPerTarget; r >= 1; r--) {
          const radius = r * bandW;
          ctx.fillStyle = r % 2 === 0 ? fgColors[a % fgColors.length] : fgColors[b % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
