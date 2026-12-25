import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.04,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Diagonal-slash Truchet — each tile holds one of two diagonal strokes
 * (/ or \), forming the classic Smith-style maze-like diagonal lattice.
 */
// scheme-mode: semantic — bg + slash colors from fg pool
export const truchetDiagonalSlash: PatternGenerator = {
  name: 'truchet-diagonal-slash',
  displayName: 'Truchet Diagonal Slash',
  description: 'Diagonal Truchet tiles forming a maze-like slash lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const lineWidthFrac = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineWidth = Math.max(1, cell * lineWidthFrac);
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const slash = rand() < 0.5;
        const color = fgColors[((row + col) % fgColors.length + fgColors.length) % fgColors.length];
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        ctx.strokeStyle = color;
        ctx.beginPath();
        if (slash) {
          ctx.moveTo(x, y + cell);
          ctx.lineTo(x + cell, y);
        } else {
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y + cell);
        }
        ctx.stroke();
      }
    }
  },
};
