import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'shear',
    label: 'Diagonal Shear',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'dotRatio',
    label: 'Dot Ratio',
    min: 0.15,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'connect',
    label: 'Lattice Line Width',
    min: 0,
    max: 0.15,
    step: 0.01,
    defaultValue: 0.05,
  },
  granularityParam(),
];

/**
 * Diagonal Dot Trellis — dots arranged on a sheared diagonal lattice, optionally
 * linked by thin trellis lines so the dots read as nodes of a lattice.
 */
// scheme-mode: semantic — bg + lattice dots from fg pool
export const diagonalDotTrellis: PatternGenerator = {
  name: 'diagonal-dot-trellis',
  displayName: 'Diagonal Dot Trellis',
  description: 'Dots on a sheared diagonal lattice linked by thin trellis lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = getParam(options, paramDefs, 'cellCount');
    const shear = getParam(options, paramDefs, 'shear');
    const dotRatio = getParam(options, paramDefs, 'dotRatio');
    const connect = getParam(options, paramDefs, 'connect');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / cellCount / granularity;
    const dotR = (cell * dotRatio) / 2;
    const cols = Math.ceil(width / cell) + 6;
    const rows = Math.ceil(height / cell) + 6;
    const lineW = cell * connect;

    // Guaranteed central dot.
    ctx.fillStyle = fgColors[0];
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(1, dotR), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -3; row < rows; row++) {
      // Each row shifts horizontally by `shear * cell` to form the diagonal lattice.
      const rowShift = row * shear * cell;
      for (let col = -3; col < cols; col++) {
        const cx = col * cell + (rowShift % cell) - cell + cell / 2;
        const cy = row * cell + cell / 2;
        const colorPick = rand();
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const idx = Math.floor(colorPick * fgColors.length) % fgColors.length;

        if (lineW > 0.3) {
          ctx.strokeStyle = fgColors[idx];
          ctx.lineWidth = lineW;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + cell, cy);
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + shear * cell, cy + cell);
          ctx.stroke();
        }

        if (dotR >= 0.4) {
          ctx.fillStyle = fgColors[idx];
          ctx.beginPath();
          ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
