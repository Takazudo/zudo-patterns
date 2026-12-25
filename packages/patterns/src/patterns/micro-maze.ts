import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Cell Size', min: 4, max: 18, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'wallWidth', label: 'Wall Width', min: 1, max: 4, step: 0.5, defaultValue: 1.5 },
  colorOffsetParam(),
  granularityParam(),
];

interface Cell {
  open: [boolean, boolean, boolean, boolean]; // N, E, S, W
  visited: boolean;
}

/**
 * Micro maze — a dense small-cell orthogonal maze carved with an iterative
 * recursive-backtracker (DFS), then its un-carved walls are stroked. The tiny
 * cell size gives a busy, intricate labyrinth texture. Granularity sizes the
 * cell. Carve loop is area-bounded (each cell visited once).
 */
// scheme-mode: semantic — bg as floor, one fg color strokes the dense walls
export const microMaze: PatternGenerator = {
  name: 'micro-maze',
  displayName: 'Micro Maze',
  description: 'Dense small-cell orthogonal maze walls',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(3, getParam(options, paramDefs, 'cellSize') / granularity);
    const wallWidth = getParam(options, paramDefs, 'wallWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.max(2, Math.ceil(width / cell));
    const rows = Math.max(2, Math.ceil(height / cell));

    const grid: Cell[] = [];
    for (let i = 0; i < cols * rows; i++) {
      grid.push({ open: [false, false, false, false], visited: false });
    }
    const at = (x: number, y: number) => grid[y * cols + x];

    const dirs = [
      { dx: 0, dy: -1, idx: 0, opp: 2 },
      { dx: 1, dy: 0, idx: 1, opp: 3 },
      { dx: 0, dy: 1, idx: 2, opp: 0 },
      { dx: -1, dy: 0, idx: 3, opp: 1 },
    ];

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

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    ctx.strokeStyle = fgColors[colorOffset % fgColors.length];
    ctx.lineWidth = Math.max(0.5, wallWidth);
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const c = at(x, y);
        const px = x * cell + ox;
        const py = y * cell + oy;
        if (!c.open[0]) {
          ctx.moveTo(px, py);
          ctx.lineTo(px + cell, py);
        }
        if (!c.open[3]) {
          ctx.moveTo(px, py);
          ctx.lineTo(px, py + cell);
        }
        if (x === cols - 1 && !c.open[1]) {
          ctx.moveTo(px + cell, py);
          ctx.lineTo(px + cell, py + cell);
        }
        if (y === rows - 1 && !c.open[2]) {
          ctx.moveTo(px, py + cell);
          ctx.lineTo(px + cell, py + cell);
        }
      }
    }
    ctx.stroke();
  },
};
