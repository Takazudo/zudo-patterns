import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    // Pattern Granularity Refactor (pgen#2107): cellSize slider is now the granularity
    // control (A-type). The former / zoom is dropped; at default cellSize=12 output
    // is byte-identical to old zoom=1.
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 32,
    step: 1,
    defaultValue: 12,
    // A-type granularity (no granularity:true flag); dimension key misses the
    // needle list → heuristic 'stepped'.
  },
  {
    key: 'wallWidth',
    label: 'Wall Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
];

interface Cell {
  // passages carved out of this cell: [N, E, S, W]
  open: [boolean, boolean, boolean, boolean];
  visited: boolean;
}

/**
 * Recursive-backtracker (DFS) maze. Cells are visited depth-first, carving
 * passages between them; the resulting walls are stroked, giving the long
 * twisty corridors characteristic of this algorithm. Naturally area-bounded
 * (each cell visited once).
 */
// scheme-mode: semantic — bg as floor, one fg color strokes the maze walls
export const mazeRecursiveBacktracker: PatternGenerator = {
  name: 'maze-recursive-backtracker',
  displayName: 'Maze (Recursive Backtracker)',
  description: 'A maze whose passages wind into long, twisting corridors that snake far across the grid before branching',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(4, getParam(options, paramDefs, 'cellSize'));
    const wallWidth = getParam(options, paramDefs, 'wallWidth');

    const cols = Math.max(2, Math.ceil(width / cell));
    const rows = Math.max(2, Math.ceil(height / cell));
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const grid: Cell[] = [];
    for (let i = 0; i < cols * rows; i++) {
      grid.push({ open: [false, false, false, false], visited: false });
    }
    const at = (x: number, y: number) => grid[y * cols + x];

    // Direction deltas: N, E, S, W with their opposite index.
    const dirs = [
      { dx: 0, dy: -1, idx: 0, opp: 2 },
      { dx: 1, dy: 0, idx: 1, opp: 3 },
      { dx: 0, dy: 1, idx: 2, opp: 0 },
      { dx: -1, dy: 0, idx: 3, opp: 1 },
    ];

    // Iterative DFS carve. Each cell pushed/popped once → area-bounded.
    const startX = Math.floor(rand() * cols);
    const startY = Math.floor(rand() * rows);
    const stack: Array<{ x: number; y: number }> = [{ x: startX, y: startY }];
    at(startX, startY).visited = true;

    while (stack.length > 0) {
      const { x, y } = stack[stack.length - 1];
      const order = shuffleArray(dirs, rand);
      let carved = false;
      for (const d of order) {
        const nx = x + d.dx;
        const ny = y + d.dy;
        if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
        const neighbour = at(nx, ny);
        if (neighbour.visited) continue;
        at(x, y).open[d.idx] = true;
        neighbour.open[d.opp] = true;
        neighbour.visited = true;
        stack.push({ x: nx, y: ny });
        carved = true;
        break;
      }
      if (!carved) stack.pop();
    }

    // Stroke the walls (edges that were NOT carved open).
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(1, wallWidth);
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const c = at(x, y);
        const px = x * cell + ox;
        const py = y * cell + oy;
        // top wall
        if (!c.open[0]) {
          ctx.moveTo(px, py);
          ctx.lineTo(px + cell, py);
        }
        // left wall
        if (!c.open[3]) {
          ctx.moveTo(px, py);
          ctx.lineTo(px, py + cell);
        }
        // right border
        if (x === cols - 1 && !c.open[1]) {
          ctx.moveTo(px + cell, py);
          ctx.lineTo(px + cell, py + cell);
        }
        // bottom border
        if (y === rows - 1 && !c.open[2]) {
          ctx.moveTo(px, py + cell);
          ctx.lineTo(px + cell, py + cell);
        }
      }
    }
    ctx.stroke();
  },
};
