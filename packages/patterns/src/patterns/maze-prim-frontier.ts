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
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'pathWidth',
    label: 'Path Width',
    min: 0.15,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'roundness',
    label: 'Corner Roundness',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Prim's-algorithm maze — grows a perfect maze from a randomized frontier set
 * (randomized Prim's), then strokes the carved corridors as a filled path tree.
 * The frontier-growth pre-pass is bounded to width*height total cell additions.
 */
// scheme-mode: semantic — bg + corridor colors from fg pool
export const mazePrimFrontier: PatternGenerator = {
  name: 'maze-prim-frontier',
  displayName: 'Maze Prim Frontier',
  description: 'Perfect maze grown by randomized Prim frontier expansion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const pathWidthFrac = getParam(options, paramDefs, 'pathWidth');
    const roundness = getParam(options, paramDefs, 'roundness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const gw = Math.max(2, Math.ceil(width / cell) + 1);
    const gh = Math.max(2, Math.ceil(height / cell) + 1);
    const maxAdds = gw * gh; // pre-pass bound

    const inMaze = new Uint8Array(gw * gh);
    // Edge openings stored on each cell as bitmask: 1=N,2=E,4=S,8=W.
    const open = new Uint8Array(gw * gh);
    const idx = (cx: number, cy: number) => cy * gw + cx;

    // Frontier: cells adjacent to the maze but not yet in it.
    const frontier: number[] = [];
    const pushFrontier = (cx: number, cy: number) => {
      if (cx < 0 || cy < 0 || cx >= gw || cy >= gh) return;
      const i = idx(cx, cy);
      if (inMaze[i]) return;
      frontier.push(i);
    };

    inMaze[0] = 1;
    pushFrontier(1, 0);
    pushFrontier(0, 1);

    let adds = 0;
    while (frontier.length > 0 && adds < maxAdds) {
      adds++;
      // Pick a random frontier cell (consume rand() unconditionally).
      const pickIdx = Math.floor(rand() * frontier.length) % frontier.length;
      const fi = frontier[pickIdx];
      frontier[pickIdx] = frontier[frontier.length - 1];
      frontier.pop();
      if (inMaze[fi]) continue;
      const fx = fi % gw;
      const fy = Math.floor(fi / gw);
      // Connect to a random in-maze neighbor.
      const cand: Array<[number, number, number]> = [];
      if (fy > 0 && inMaze[idx(fx, fy - 1)]) cand.push([1, idx(fx, fy - 1), 4]);
      if (fx < gw - 1 && inMaze[idx(fx + 1, fy)]) cand.push([2, idx(fx + 1, fy), 8]);
      if (fy < gh - 1 && inMaze[idx(fx, fy + 1)]) cand.push([4, idx(fx, fy + 1), 1]);
      if (fx > 0 && inMaze[idx(fx - 1, fy)]) cand.push([8, idx(fx - 1, fy), 2]);
      const cr = rand();
      if (cand.length > 0) {
        const [wSelf, nIdx, wNeigh] = cand[Math.floor(cr * cand.length) % cand.length];
        open[fi] |= wSelf;
        open[nIdx] |= wNeigh;
      }
      inMaze[fi] = 1;
      pushFrontier(fx + 1, fy);
      pushFrontier(fx - 1, fy);
      pushFrontier(fx, fy + 1);
      pushFrontier(fx, fy - 1);
    }

    const pw = Math.max(1, cell * pathWidthFrac);
    ctx.lineWidth = pw;
    ctx.lineCap = roundness > 0.5 ? 'round' : 'square';
    ctx.lineJoin = roundness > 0.5 ? 'round' : 'miter';

    for (let cy = 0; cy < gh; cy++) {
      for (let cx = 0; cx < gw; cx++) {
        const o = open[idx(cx, cy)];
        const px = cx * cell + cell / 2;
        const py = cy * cell + cell / 2;
        ctx.strokeStyle = fgColors[((cx + cy) % fgColors.length)];
        ctx.beginPath();
        if (o & 2 && cx < gw - 1) { ctx.moveTo(px, py); ctx.lineTo(px + cell, py); }
        if (o & 4 && cy < gh - 1) { ctx.moveTo(px, py); ctx.lineTo(px, py + cell); }
        ctx.stroke();
      }
    }
  },
};
