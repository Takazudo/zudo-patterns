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
    key: 'dotRatio',
    label: 'Dot Size',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * Dotted-line lattice grid — instead of solid rule lines, the grid is built
 * from rows of small dots along each horizontal and vertical line, so the
 * lattice reads as a dotted graticule. Sub-cell dot spacing keeps the lines
 * dense.
 */
// scheme-mode: semantic — bg + per-line dot fill from fg pool
export const dottedLineLatticeGrid: PatternGenerator = {
  name: 'dotted-line-lattice-grid',
  displayName: 'Dotted Line Lattice Grid',
  description: 'Grid graticule rendered as rows of dots along each horizontal and vertical line',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const dotRatio = getParam(options, paramDefs, 'dotRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const step = cell / 4;
    const radius = Math.max(0.75, step * dotRatio * 2);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Vertical lines (constant x), dots stepping down.
    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox;
      if (x < -cell || x > width + cell) continue;
      const colorIndex = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = fgColors[colorIndex % fgColors.length];
      for (let y = oy - cell; y < height + cell; y += step) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Horizontal lines (constant y), dots stepping across.
    for (let row = -2; row < rows; row++) {
      const y = row * cell + oy;
      if (y < -cell || y > height + cell) continue;
      const colorIndex = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = fgColors[colorIndex % fgColors.length];
      for (let x = ox - cell; x < width + cell; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
