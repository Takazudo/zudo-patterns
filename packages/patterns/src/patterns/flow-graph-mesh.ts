import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'layers',
    label: 'Layers',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'nodesPerLayer',
    label: 'Nodes Per Layer',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'edgeChance',
    label: 'Edge Chance',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Flow Graph Mesh — a left-to-right layered DAG: columns of nodes with directed
 * edges fanning from each layer to the next, evoking a dataflow / pipeline graph.
 */
// scheme-mode: semantic — bg + node/edge colors from fg pool
export const flowGraphMesh: PatternGenerator = {
  name: 'flow-graph-mesh',
  displayName: 'Flow Graph Mesh',
  description: 'Layered left-to-right directed graph of nodes and fan-out edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const layersParam = getParam(options, paramDefs, 'layers');
    const nodesPerLayer = Math.round(getParam(options, paramDefs, 'nodesPerLayer'));
    const edgeChance = getParam(options, paramDefs, 'edgeChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the number of layers (count-based) and node radius.
    const layers = Math.max(3, Math.round(layersParam * granularity));
    const colGap = width / (layers - 1);
    const rowGap = height / (nodesPerLayer + 1);
    const nodeR = Math.max(2, Math.min(colGap, rowGap) * 0.18);

    // Build node grid with per-node jitter and color.
    const grid: { x: number; y: number; c: string }[][] = [];
    for (let l = 0; l < layers; l++) {
      const col: { x: number; y: number; c: string }[] = [];
      for (let n = 0; n < nodesPerLayer; n++) {
        const jy = (rand() - 0.5) * rowGap * 0.4;
        const ci = Math.floor(rand() * fgColors.length);
        col.push({
          x: l * colGap,
          y: (n + 1) * rowGap + jy,
          c: fgColors[ci % fgColors.length],
        });
      }
      grid.push(col);
    }

    ctx.lineWidth = Math.max(0.7, nodeR * 0.35);
    ctx.lineCap = 'round';

    // Directed edges between adjacent layers (bounded: layers*nodes²).
    for (let l = 0; l < layers - 1; l++) {
      for (const a of grid[l]) {
        for (const b of grid[l + 1]) {
          const draw = rand() < edgeChance;
          if (draw) {
            ctx.strokeStyle = a.c;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }
    }

    // Nodes on top.
    for (const col of grid) {
      for (const node of col) {
        ctx.fillStyle = node.c;
        ctx.beginPath();
        ctx.arc(node.x, node.y, nodeR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
