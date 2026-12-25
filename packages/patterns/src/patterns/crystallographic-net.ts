import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellDivisions', label: 'Cell Divisions', min: 3, max: 14, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'shear', label: 'Lattice Shear', min: 0, max: 0.6, step: 0.05, defaultValue: 0.3 },
  { type: 'slider', key: 'nodeRadius', label: 'Node Radius', min: 0.04, max: 0.16, step: 0.01, defaultValue: 0.09 },
  { type: 'slider', key: 'edgeWidth', label: 'Edge Width', min: 0.5, max: 3, step: 0.25, defaultValue: 1 },
  granularityParam(),
];

/**
 * Crystallographic Net — a sheared parallelogram crystal net with unit-cell edges.
 *
 * Lattice points sit on an oblique (sheared) grid; each cell is outlined as a
 * parallelogram and lattice nodes are marked, evoking a crystallographic projection.
 */
// scheme-mode: semantic — bg + net edges/nodes from fg pool
export const crystallographicNet: PatternGenerator = {
  name: 'crystallographic-net',
  displayName: 'Crystallographic Net',
  description: 'Oblique unit-cell net of a sheared crystal lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const shear = getParam(options, paramDefs, 'shear');
    const nodeRadiusFrac = getParam(options, paramDefs, 'nodeRadius');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / cellDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const nodeR = cell * nodeRadiusFrac;

    const cols = Math.ceil(width / cell) + 6;
    const rows = Math.ceil(height / cell) + 6;

    // map lattice index to a sheared point
    const pt = (col: number, row: number): [number, number] => {
      const x = col * cell + row * cell * shear + ox;
      const y = row * cell + oy;
      return [x, y];
    };

    const edgeColor = fgColors[0];
    ctx.lineWidth = edgeWidth;
    ctx.strokeStyle = withAlpha(edgeColor, 0.75);

    // unit-cell edges
    ctx.beginPath();
    for (let row = -3; row < rows; row++) {
      for (let col = -3; col < cols; col++) {
        const [x0, y0] = pt(col, row);
        const [x1] = pt(col + 1, row);
        const [x2, y2] = pt(col, row + 1);
        if (x0 < -cell * 2 || x0 > width + cell * 2 || y0 < -cell * 2 || y0 > height + cell * 2) continue;
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y0);
        ctx.moveTo(x0, y0);
        ctx.lineTo(x2, y2);
      }
    }
    ctx.stroke();

    // lattice nodes
    for (let row = -3; row < rows; row++) {
      for (let col = -3; col < cols; col++) {
        const [x, y] = pt(col, row);
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) {
          rand();
          continue;
        }
        const idx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[(idx + 1) % fgColors.length];
        ctx.beginPath();
        ctx.arc(x, y, nodeR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
