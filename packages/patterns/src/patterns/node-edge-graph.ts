import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 4, max: 16, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'jitter', label: 'Node Jitter', min: 0, max: 0.45, step: 0.01, defaultValue: 0.28 },
  { type: 'slider', key: 'edgeChance', label: 'Edge Density', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55, advanced: true },
  { type: 'slider', key: 'nodeRadius', label: 'Node Radius', min: 0.05, max: 0.22, step: 0.01, defaultValue: 0.12 },
  granularityParam(),
];

/**
 * Node-Edge Graph — a force-directed-looking network of jittered nodes linked by
 * straight edges.
 *
 * Nodes sit on a perturbed grid; each node draws edges to its right and lower
 * neighbours with a seeded probability, then filled node disks are painted on
 * top so edges tuck behind the nodes.
 */
// scheme-mode: semantic — bg + edges/nodes from fg pool
export const nodeEdgeGraph: PatternGenerator = {
  name: 'node-edge-graph',
  displayName: 'Node-Edge Graph',
  description: 'Jittered network graph of nodes connected by straight edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const jitter = getParam(options, paramDefs, 'jitter');
    const edgeChance = getParam(options, paramDefs, 'edgeChance');
    const nodeRadiusFrac = getParam(options, paramDefs, 'nodeRadius');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const nr = cell * nodeRadiusFrac;

    // Build a jittered node position grid (+4 over-scan). Pre-pass bounded by
    // grid size, which is bounded by canvas area.
    type Node = { x: number; y: number; color: string };
    const grid: Node[][] = [];
    for (let row = -2; row < rows; row++) {
      const rowArr: Node[] = [];
      for (let col = -2; col < cols; col++) {
        const jx = (rand() * 2 - 1) * jitter * cell;
        const jy = (rand() * 2 - 1) * jitter * cell;
        const ci = Math.floor(rand() * fgColors.length);
        rowArr.push({
          x: col * cell + ox + jx,
          y: row * cell + oy + jy,
          color: fgColors[ci % fgColors.length],
        });
      }
      grid.push(rowArr);
    }
    const at = (r: number, c: number) => grid[r + 2][c + 2];

    // edges first (so nodes paint over them)
    ctx.lineWidth = Math.max(1, cell * 0.03);
    ctx.lineCap = 'round';
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const n = at(row, col);
        const eRight = rand();
        const eDown = rand();
        const eDiag = rand();
        const onScreen = n.x > -cell && n.x < width + cell && n.y > -cell && n.y < height + cell;
        if (!onScreen) continue;

        if (col + 1 < cols - 2 && eRight < edgeChance) {
          const m = at(row, col + 1);
          ctx.strokeStyle = withAlpha(n.color, 0.55);
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(m.x, m.y);
          ctx.stroke();
        }
        if (row + 1 < rows - 2 && eDown < edgeChance) {
          const m = at(row + 1, col);
          ctx.strokeStyle = withAlpha(n.color, 0.55);
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(m.x, m.y);
          ctx.stroke();
        }
        if (col + 1 < cols - 2 && row + 1 < rows - 2 && eDiag < edgeChance * 0.5) {
          const m = at(row + 1, col + 1);
          ctx.strokeStyle = withAlpha(n.color, 0.4);
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(m.x, m.y);
          ctx.stroke();
        }
      }
    }

    // nodes on top
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const n = at(row, col);
        if (n.x < -cell || n.x > width + cell || n.y < -cell || n.y > height + cell) continue;
        ctx.fillStyle = n.color;
        ctx.beginPath();
        ctx.arc(n.x, n.y, nr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
