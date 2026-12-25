import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * Truchet quarter-arc tangle — each tile carries two quarter-circle arcs in one
 * of two orientations, producing flowing continuous loops across the grid.
 */
// scheme-mode: semantic — bg + arc colors from fg pool
export const truchetArcTangle: PatternGenerator = {
  name: 'truchet-arc-tangle',
  displayName: 'Truchet Arc Tangle',
  description: 'Quarter-arc Truchet tiles forming continuous flowing loops',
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
        const flip = rand() < 0.5;
        const color = fgColors[((row * 7 + col) % fgColors.length + fgColors.length) % fgColors.length];
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        ctx.strokeStyle = color;
        const r = cell / 2;
        ctx.beginPath();
        if (flip) {
          ctx.arc(x, y, r, 0, Math.PI / 2);
          ctx.arc(x + cell, y + cell, r, Math.PI, Math.PI * 1.5);
        } else {
          ctx.arc(x + cell, y, r, Math.PI / 2, Math.PI);
          ctx.arc(x, y + cell, r, Math.PI * 1.5, Math.PI * 2);
        }
        ctx.stroke();
      }
    }
  },
};
