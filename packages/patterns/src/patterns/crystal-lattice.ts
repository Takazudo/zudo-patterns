import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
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
];

// scheme-mode: minimal-2
export const crystalLattice: PatternGenerator = {
  name: 'crystal-lattice',
  displayName: 'Crystal Lattice Net',
  description: 'A ball-and-stick crystal lattice projected flat, atom nodes joined by bond rods into a repeating unit cell, the orderly scaffold of a mineral structure.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = Math.max(8, Math.round(48 / granularity));
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const nodeRadius = Math.max(2, cellSize * 0.12);

    const fg = fgColors[0];
    ctx.strokeStyle = fg;
    ctx.fillStyle = fg;
    ctx.lineWidth = Math.max(1, nodeRadius * 0.5);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;
    const offX = -2 * cellSize + ox;
    const offY = -2 * cellSize + oy;

    // Draw bond lines (cubic lattice projected flat — horizontal + vertical)
    ctx.beginPath();
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const x = offX + col * cellSize;
        const y = offY + row * cellSize;
        // horizontal bond
        ctx.moveTo(x, y);
        ctx.lineTo(x + cellSize, y);
        // vertical bond
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + cellSize);
      }
    }
    ctx.stroke();

    // Draw atom nodes at lattice points
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const x = offX + col * cellSize;
        const y = offY + row * cellSize;
        if (x < -cellSize || x > width + cellSize || y < -cellSize || y > height + cellSize) continue;
        ctx.beginPath();
        ctx.arc(x, y, nodeRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
