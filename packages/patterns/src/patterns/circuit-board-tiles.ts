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
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'traceWidth',
    label: 'Trace Width',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 2.5,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'padChance',
    label: 'Pad Chance',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
  granularityParam(),
];

// Wang-style trace tiles: each cell connects a subset of its 4 edge midpoints
// through the cell center, so adjacent tiles join into continuous PCB traces.
type EdgeMask = boolean[]; // [top, right, bottom, left]

/**
 * Circuit Board Tiles — a grid of trace tiles, each routing copper between its
 * edge midpoints through the centre, with occasional solder pads. Adjacent tiles
 * connect into continuous traces, evoking a tiled printed-circuit-board texture.
 */
// scheme-mode: semantic — bg + trace/pad colors from fg pool
export const circuitBoardTiles: PatternGenerator = {
  name: 'circuit-board-tiles',
  displayName: 'Circuit Board Tiles',
  description: 'Grid of copper trace tiles joining into a PCB texture',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const traceWidth = getParam(options, paramDefs, 'traceWidth');
    const padChance = getParam(options, paramDefs, 'padChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineWidth = traceWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const half = cell / 2;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x0 = c * cell + ox;
        const y0 = r * cell + oy;
        const cx = x0 + half;
        const cy = y0 + half;

        // Decide which edges connect (consume 4 rand() unconditionally).
        const mask: EdgeMask = [rand() < 0.6, rand() < 0.6, rand() < 0.6, rand() < 0.6];
        const ci = Math.floor(rand() * fgColors.length);
        const padRoll = rand();
        const color = fgColors[ci % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.strokeStyle = color;
        const edges: [number, number][] = [
          [cx, y0], // top
          [x0 + cell, cy], // right
          [cx, y0 + cell], // bottom
          [x0, cy], // left
        ];
        let connected = 0;
        for (let e = 0; e < 4; e++) {
          if (mask[e]) {
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(edges[e][0], edges[e][1]);
            ctx.stroke();
            connected++;
          }
        }

        // Pad at the centre when this is a junction or by chance.
        if (connected >= 3 || padRoll < padChance) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(cx, cy, traceWidth * 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
