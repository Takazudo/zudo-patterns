import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'braidAmount',
    label: 'Braid Amount',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'pathWidth',
    label: 'Path Width',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.32,
  },
  granularityParam(),
];

/**
 * Braided maze loops — carves a perfect maze then braids it by removing
 * dead-ends (opening an extra wall), yielding looping corridors with no
 * stubs. Both the carve and braid pre-passes are bounded to width*height.
 */
// scheme-mode: semantic — bg + corridor colors from fg pool
export const mazeBraidLoops: PatternGenerator = {
  name: 'maze-braid-loops',
  displayName: 'Maze Braid Loops',
  description: 'Looping braided maze with dead-ends removed',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const braidAmount = getParam(options, paramDefs, 'braidAmount');
    const pathWidthFrac = getParam(options, paramDefs, 'pathWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const gw = Math.max(2, Math.ceil(width / cell) + 1);
    const gh = Math.max(2, Math.ceil(height / cell) + 1);
    const maxVisits = gw * gh;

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
      const [nx, ny, wc, wn] = neigh[pick % neigh.length];
      walls[cur] &= ~wc;
      walls[idx(nx, ny)] &= ~wn;
      visited[idx(nx, ny)] = 1;
      stack.push(idx(nx, ny));
    }

    // Braid pass — bounded to one sweep of all cells (width*height).
    for (let cy = 0; cy < gh; cy++) {
      for (let cx = 0; cx < gw; cx++) {
        const w = walls[idx(cx, cy)];
        const openCount = (w & 1 ? 0 : 1) + (w & 2 ? 0 : 1) + (w & 4 ? 0 : 1) + (w & 8 ? 0 : 1);
        const roll = rand();
        if (openCount <= 1 && roll < braidAmount) {
          // Open one closed wall toward an in-bounds neighbor.
          const opts: Array<[number, number, number]> = [];
          if (cy > 0 && w & 1) opts.push([1, idx(cx, cy - 1), 4]);
          if (cx < gw - 1 && w & 2) opts.push([2, idx(cx + 1, cy), 8]);
          if (cy < gh - 1 && w & 4) opts.push([4, idx(cx, cy + 1), 1]);
          if (cx > 0 && w & 8) opts.push([8, idx(cx - 1, cy), 2]);
          if (opts.length > 0) {
            const o = opts[Math.floor(roll * opts.length) % opts.length];
            walls[idx(cx, cy)] &= ~o[0];
            walls[o[1]] &= ~o[2];
          }
        }
      }
    }

    const pw = Math.max(1, cell * pathWidthFrac);
    ctx.lineWidth = pw;
    ctx.lineCap = 'round';

    for (let cy = 0; cy < gh; cy++) {
      for (let cx = 0; cx < gw; cx++) {
        const w = walls[idx(cx, cy)];
        const px = cx * cell + cell / 2;
        const py = cy * cell + cell / 2;
        ctx.strokeStyle = fgColors[((cx + cy) % fgColors.length)];
        ctx.beginPath();
        if (!(w & 2) && cx < gw - 1) { ctx.moveTo(px, py); ctx.lineTo(px + cell, py); }
        if (!(w & 4) && cy < gh - 1) { ctx.moveTo(px, py); ctx.lineTo(px, py + cell); }
        ctx.stroke();
      }
    }
  },
};
