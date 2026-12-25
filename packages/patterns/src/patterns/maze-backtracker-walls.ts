import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'wallWidth',
    label: 'Wall Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Recursive-backtracker maze — carves a perfect maze with a depth-first
 * backtracking pass, then strokes the corridor walls. The carve pre-pass is
 * bounded to width*height total cell visits.
 */
// scheme-mode: semantic — bg + wall colors from fg pool
export const mazeBacktrackerWalls: PatternGenerator = {
  name: 'maze-backtracker-walls',
  displayName: 'Maze Backtracker Walls',
  description: 'Perfect maze carved by depth-first recursive backtracking',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const wallWidthFrac = getParam(options, paramDefs, 'wallWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const gw = Math.max(2, Math.ceil(width / cell) + 1);
    const gh = Math.max(2, Math.ceil(height / cell) + 1);
    const maxVisits = gw * gh; // pre-pass bound

    // Wall bitmasks per cell: 1=N, 2=E, 4=S, 8=W (walls present initially).
    const walls = new Uint8Array(gw * gh).fill(0b1111);
    const visited = new Uint8Array(gw * gh);
    const idx = (cx: number, cy: number) => cy * gw + cx;

    const stack: number[] = [0];
    visited[0] = 1;
    let visits = 0;
    while (stack.length > 0 && visits < maxVisits) {
      visits++;
      const cur = stack[stack.length - 1];
      const cx = cur % gw;
      const cy = Math.floor(cur / gw);
      // Gather unvisited neighbors; consume rand() unconditionally for selection.
      const neigh: Array<[number, number, number, number]> = [];
      if (cy > 0 && !visited[idx(cx, cy - 1)]) neigh.push([cx, cy - 1, 1, 4]);
      if (cx < gw - 1 && !visited[idx(cx + 1, cy)]) neigh.push([cx + 1, cy, 2, 8]);
      if (cy < gh - 1 && !visited[idx(cx, cy + 1)]) neigh.push([cx, cy + 1, 4, 1]);
      if (cx > 0 && !visited[idx(cx - 1, cy)]) neigh.push([cx - 1, cy, 8, 2]);
      const pick = Math.floor(rand() * 4);
      if (neigh.length === 0) {
        stack.pop();
        continue;
      }
      const [nx, ny, wallCur, wallNext] = neigh[pick % neigh.length];
      walls[cur] &= ~wallCur;
      walls[idx(nx, ny)] &= ~wallNext;
      visited[idx(nx, ny)] = 1;
      stack.push(idx(nx, ny));
    }

    ctx.lineWidth = Math.max(1, cell * wallWidthFrac);
    ctx.lineCap = 'square';
    ctx.strokeStyle = fgColors[0];

    for (let cy = 0; cy < gh; cy++) {
      for (let cx = 0; cx < gw; cx++) {
        const w = walls[idx(cx, cy)];
        const x = cx * cell;
        const y = cy * cell;
        ctx.strokeStyle = fgColors[((cx + cy) % fgColors.length)];
        ctx.beginPath();
        if (w & 1) { ctx.moveTo(x, y); ctx.lineTo(x + cell, y); }
        if (w & 2) { ctx.moveTo(x + cell, y); ctx.lineTo(x + cell, y + cell); }
        if (w & 4) { ctx.moveTo(x, y + cell); ctx.lineTo(x + cell, y + cell); }
        if (w & 8) { ctx.moveTo(x, y); ctx.lineTo(x, y + cell); }
        ctx.stroke();
      }
    }
  },
};
