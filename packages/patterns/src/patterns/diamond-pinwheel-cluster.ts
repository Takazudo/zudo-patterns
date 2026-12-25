import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'spreadRatio',
    label: 'Petal Spread',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  granularityParam(),
];

/**
 * Diamond pinwheel cluster — at each grid point, four filled diamonds fan out
 * around the center (up/down/left/right) like petals of a pinwheel, each petal
 * taking its own fg color so the cluster reads as a 4-color rosette.
 */
// scheme-mode: semantic — bg + four diamond petals per node from fg pool
export const diamondPinwheelCluster: PatternGenerator = {
  name: 'diamond-pinwheel-cluster',
  displayName: 'Diamond Pinwheel Cluster',
  description: 'Grid of four-diamond pinwheel clusters fanning from each node',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const spreadRatio = getParam(options, paramDefs, 'spreadRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const off = cell * spreadRatio;
    const dHalf = cell * 0.2; // diamond petal half-size

    // Petal center offsets: up, right, down, left.
    const dirs = [
      { dx: 0, dy: -off },
      { dx: off, dy: 0 },
      { dx: 0, dy: off },
      { dx: -off, dy: 0 },
    ];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const nx = col * cell + ox + cell / 2;
        const ny = row * cell + oy + cell / 2;
        if (nx < -cell || nx > width + cell || ny < -cell || ny > height + cell) continue;

        for (const { dx, dy } of dirs) {
          const px = nx + dx;
          const py = ny + dy;
          const colorIndex = Math.floor(rand() * fgColors.length);
          ctx.fillStyle = fgColors[colorIndex % fgColors.length];

          ctx.beginPath();
          ctx.moveTo(px, py - dHalf);
          ctx.lineTo(px + dHalf, py);
          ctx.lineTo(px, py + dHalf);
          ctx.lineTo(px - dHalf, py);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
