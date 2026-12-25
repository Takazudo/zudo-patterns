import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'nodeCount',
    label: 'Node Count',
    min: 8,
    max: 60,
    step: 2,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'nodeRadius',
    label: 'Node Radius',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
];

// scheme-mode: semantic
export const graphMesh: PatternGenerator = {
  name: 'graph-mesh',
  displayName: 'Network Graph Mesh',
  description: 'A force-directed network of nodes and edges, hubs and clusters linked by straight connectors into the spring-laid topology of a social or data graph.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const nodeCount = Math.round(getParam(options, paramDefs, 'nodeCount'));
    const nodeRadius = getParam(options, paramDefs, 'nodeRadius') * granularity;

    const shuffled = shuffleArray(fgColors, rand);

    // Generate clustered nodes
    const clusterCount = Math.max(2, Math.round(rand() * 3) + 2);
    const clusterCenters: { x: number; y: number }[] = [];
    for (let c = 0; c < clusterCount; c++) {
      clusterCenters.push({
        x: rand() * width * 0.8 + width * 0.1,
        y: rand() * height * 0.8 + height * 0.1,
      });
    }

    const nodes: { x: number; y: number; color: string; cluster: number }[] = [];
    for (let i = 0; i < nodeCount; i++) {
      const cluster = Math.floor(rand() * clusterCount);
      const cc = clusterCenters[cluster];
      const spread = Math.min(width, height) * 0.15 * granularity;
      const angle = rand() * Math.PI * 2;
      const dist = rand() * spread;
      nodes.push({
        x: Math.max(nodeRadius, Math.min(width - nodeRadius, cc.x + Math.cos(angle) * dist)),
        y: Math.max(nodeRadius, Math.min(height - nodeRadius, cc.y + Math.sin(angle) * dist)),
        color: shuffled[i % shuffled.length],
        cluster,
      });
    }

    // Draw edges: each node connects to nearest neighbors in its cluster
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(0.5, nodeRadius * 0.2);
    ctx.globalAlpha = 0.4;
    for (let i = 0; i < nodes.length; i++) {
      const ni = nodes[i];
      // Find 2-3 nearest neighbors
      const maxEdges = Math.floor(rand() * 2) + 2;
      const distances = nodes
        .map((nj, j) => ({ j, dist: Math.hypot(nj.x - ni.x, nj.y - ni.y) }))
        .filter(({ j }) => j !== i)
        .sort((a, b) => a.dist - b.dist);

      for (let e = 0; e < Math.min(maxEdges, distances.length); e++) {
        const nj = nodes[distances[e].j];
        ctx.beginPath();
        ctx.moveTo(ni.x, ni.y);
        ctx.lineTo(nj.x, nj.y);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Draw nodes
    for (const node of nodes) {
      ctx.fillStyle = node.color;
      ctx.beginPath();
      ctx.arc(node.x, node.y, nodeRadius, 0, Math.PI * 2);
      ctx.fill();

      // Hub nodes slightly larger
      if (rand() < 0.2) {
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(1, nodeRadius * 0.3);
        ctx.beginPath();
        ctx.arc(node.x, node.y, nodeRadius * 1.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
