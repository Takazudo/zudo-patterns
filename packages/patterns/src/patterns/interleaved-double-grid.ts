import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'nodeRatio',
    label: 'Node Size',
    min: 0.06,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Interleaved double grid — two square node lattices superimposed, the second
 * shifted by half a cell in both axes so its nodes sit at the centers of the
 * first grid's cells. Primary lattice uses square nodes, the half-offset
 * lattice uses diamond nodes, giving an interlocking two-tone weave.
 */
// scheme-mode: semantic — bg + two lattices from fg pool
export const interleavedDoubleGrid: PatternGenerator = {
  name: 'interleaved-double-grid',
  displayName: 'Interleaved Double Grid',
  description: 'Two superimposed node lattices offset by half a cell with square and diamond nodes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const nodeRatio = getParam(options, paramDefs, 'nodeRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const half = cell * nodeRatio;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const px = col * cell + ox;
        const py = row * cell + oy;

        // Primary lattice — square node on grid intersections.
        if (px >= -cell && px <= width + cell && py >= -cell && py <= height + cell) {
          const i1 = Math.floor(rand() * fgColors.length);
          ctx.fillStyle = fgColors[i1 % fgColors.length];
          ctx.fillRect(px - half, py - half, half * 2, half * 2);
        }

        // Secondary lattice — diamond node at cell centers (half-offset).
        const dx = px + cell / 2;
        const dy = py + cell / 2;
        if (dx >= -cell && dx <= width + cell && dy >= -cell && dy <= height + cell) {
          const i2 = Math.floor(rand() * fgColors.length);
          ctx.fillStyle = fgColors[i2 % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(dx, dy - half);
          ctx.lineTo(dx + half, dy);
          ctx.lineTo(dx, dy + half);
          ctx.lineTo(dx - half, dy);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
