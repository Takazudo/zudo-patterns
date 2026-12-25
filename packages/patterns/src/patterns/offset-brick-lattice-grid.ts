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
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  granularityParam(),
];

/**
 * Offset brick lattice — a grid of rectangular cell outlines where every other
 * row is shifted by half a cell (running-bond brickwork), drawn as strokes so
 * the lattice reads as mortar lines between bricks.
 */
// scheme-mode: semantic — bg + per-cell stroke from fg pool
export const offsetBrickLatticeGrid: PatternGenerator = {
  name: 'offset-brick-lattice-grid',
  displayName: 'Offset Brick Lattice Grid',
  description: 'Running-bond lattice of cell outlines with alternating half-cell row offset',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const lw = Math.max(1, cell * lineWidth);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineWidth = lw;

    for (let row = -2; row < rows; row++) {
      const rowShift = (((row % 2) + 2) % 2 === 0 ? 0 : cell / 2);
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox + rowShift;
        const y = row * cell + oy;
        if (x < -cell * 2 || x > width + cell || y < -cell || y > height + cell) continue;

        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.strokeStyle = fgColors[colorIndex % fgColors.length];
        ctx.strokeRect(x + lw / 2, y + lw / 2, cell - lw, cell - lw);
      }
    }
  },
};
