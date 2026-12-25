import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 26,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'jitterRatio',
    label: 'Scatter Amount',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Floating diamond confetti — a jittered scatter of small filled diamonds, one
 * per grid cell but randomly offset within the cell and randomly sized, so the
 * field reads as confetti rather than a strict lattice. Per-diamond fg color.
 */
// scheme-mode: semantic — bg + scattered filled diamonds from fg pool
export const floatingDiamondConfetti: PatternGenerator = {
  name: 'floating-diamond-confetti',
  displayName: 'Floating Diamond Confetti',
  description: 'Jittered scatter of small randomly-sized filled diamonds',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const jitterRatio = getParam(options, paramDefs, 'jitterRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const jitter = cell * jitterRatio;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Consume rand in a stable order: jitter x, jitter y, size, color.
        const jx = (rand() - 0.5) * 2 * jitter;
        const jy = (rand() - 0.5) * 2 * jitter;
        const sizeF = 0.18 + rand() * 0.22;
        const colorIndex = Math.floor(rand() * fgColors.length);

        const cx = col * cell + ox + cell / 2 + jx;
        const cy = row * cell + oy + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const dHalf = cell * sizeF;
        ctx.fillStyle = fgColors[colorIndex % fgColors.length];

        ctx.beginPath();
        ctx.moveTo(cx, cy - dHalf);
        ctx.lineTo(cx + dHalf, cy);
        ctx.lineTo(cx, cy + dHalf);
        ctx.lineTo(cx - dHalf, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
