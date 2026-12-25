import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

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
    key: 'diagonalChance',
    label: 'Diagonal Chance',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Jitter',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Mesh Net Weave — a full mesh network: a jittered grid of routers wired to all
 * orthogonal (and some diagonal) neighbours, producing a redundant mesh fabric.
 */
// scheme-mode: semantic — bg + router/link colors from fg pool
export const meshNetWeave: PatternGenerator = {
  name: 'mesh-net-weave',
  displayName: 'Mesh Net Weave',
  description: 'Jittered router grid wired to neighbours like a mesh network',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const diagonalChance = getParam(options, paramDefs, 'diagonalChance');
    const jitter = getParam(options, paramDefs, 'jitter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const node: { x: number; y: number; c: string }[][] = [];
    for (let r = 0; r < rows; r++) {
      const rowArr: { x: number; y: number; c: string }[] = [];
      for (let c = 0; c < cols; c++) {
        const jx = (rand() - 0.5) * cell * jitter * 2;
        const jy = (rand() - 0.5) * cell * jitter * 2;
        const ci = Math.floor(rand() * fgColors.length);
        rowArr.push({
          x: (c - 2) * cell + jx,
          y: (r - 2) * cell + jy,
          c: fgColors[ci % fgColors.length],
        });
      }
      node.push(rowArr);
    }

    ctx.lineWidth = Math.max(0.6, cell * 0.05);
    ctx.lineCap = 'round';

    const link = (a: { x: number; y: number; c: string }, b: { x: number; y: number; c: string }, alpha: number) => {
      ctx.strokeStyle = withAlpha(a.c, alpha);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = node[r][c];
        const diagRoll = rand();
        if (c + 1 < cols) link(a, node[r][c + 1], 0.6);
        if (r + 1 < rows) link(a, node[r + 1][c], 0.6);
        if (r + 1 < rows && c + 1 < cols && diagRoll < diagonalChance) {
          link(a, node[r + 1][c + 1], 0.35);
        }
      }
    }

    const nodeR = Math.max(1.5, cell * 0.1);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const n = node[r][c];
        ctx.fillStyle = n.c;
        ctx.beginPath();
        ctx.arc(n.x, n.y, nodeR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
