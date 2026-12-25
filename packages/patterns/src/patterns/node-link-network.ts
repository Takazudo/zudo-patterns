import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'nodeDensity',
    label: 'Node Density',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'linkRadius',
    label: 'Link Radius',
    min: 1,
    max: 4,
    step: 0.1,
    defaultValue: 1.8,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'nodeSize',
    label: 'Node Size',
    min: 2,
    max: 12,
    step: 0.5,
    defaultValue: 5,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Node-Link Network — scattered nodes connected by edges to nearby neighbours,
 * a force-directed-graph aesthetic. Edges are thin lines, nodes are filled dots.
 */
// scheme-mode: semantic — bg + node/link colors from fg pool
export const nodeLinkNetwork: PatternGenerator = {
  name: 'node-link-network',
  displayName: 'Node-Link Network',
  description: 'Scattered nodes joined to nearby neighbours like a graph diagram',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const nodeDensity = getParam(options, paramDefs, 'nodeDensity');
    const linkRadius = getParam(options, paramDefs, 'linkRadius');
    const nodeSize = getParam(options, paramDefs, 'nodeSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / nodeDensity) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Jittered grid of node positions (bounded by grid extent, never width*height).
    const nodes: { x: number; y: number; c: string }[] = [];
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const jx = (rand() - 0.5) * cell * 0.7;
        const jy = (rand() - 0.5) * cell * 0.7;
        const ci = Math.floor(rand() * fgColors.length);
        nodes.push({
          x: c * cell + cell / 2 + jx,
          y: r * cell + cell / 2 + jy,
          c: fgColors[ci % fgColors.length],
        });
      }
    }

    const linkDist = cell * linkRadius;
    ctx.lineWidth = Math.max(0.6, cell * 0.04);

    // Draw links first (behind nodes).
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        if (dx * dx + dy * dy < linkDist * linkDist) {
          ctx.strokeStyle = withAlpha(a.c, 0.55);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }

    // Draw nodes on top.
    const r = Math.max(1.5, nodeSize * (cell / 40));
    for (const n of nodes) {
      ctx.fillStyle = n.c;
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
