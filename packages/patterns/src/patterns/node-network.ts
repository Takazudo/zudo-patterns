import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'nodeCount', label: 'Node Count', min: 12, max: 120, step: 1, defaultValue: 48 },
  { type: 'slider', key: 'linkRadius', label: 'Link Radius', min: 0.08, max: 0.35, step: 0.01, defaultValue: 0.18 },
  { type: 'slider', key: 'linkAlpha', label: 'Link Opacity', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  colorOffsetParam(),
  granularityParam(),
];

interface Node {
  x: number;
  y: number;
  r: number;
}

/**
 * Node network — scattered nodes connected by straight links to nearby
 * neighbours, forming a graph mesh. Node positions are seeded; links connect any
 * two nodes within a proximity radius. Granularity multiplies the node count
 * (count-based scaling). The proximity test is bounded to node pairs.
 */
// scheme-mode: semantic — bg as void; links + node discs from fg pool
export const nodeNetwork: PatternGenerator = {
  name: 'node-network',
  displayName: 'Node Network',
  description: 'Nodes connected by straight links forming a graph mesh',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseCount = Math.max(4, Math.round(getParam(options, paramDefs, 'nodeCount')));
    const linkRadiusFrac = getParam(options, paramDefs, 'linkRadius');
    const linkAlpha = getParam(options, paramDefs, 'linkAlpha');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Count-based granularity scaling, bounded by canvas area to stay linear.
    const wanted = Math.floor(baseCount * granularity * granularity);
    const nodeCount = Math.max(4, Math.min(wanted, width * height));

    const minDim = Math.min(width, height);
    const linkRadius = minDim * linkRadiusFrac;
    const linkR2 = linkRadius * linkRadius;

    const nodes: Node[] = [];
    for (let i = 0; i < nodeCount; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const r = minDim * (0.008 + rand() * 0.012);
      nodes.push({ x, y, r });
    }

    const linkColor = fgColors[colorOffset % fgColors.length];
    const nodeColor = fgColors[(colorOffset + 1) % fgColors.length];

    // Links: connect node pairs within the proximity radius (O(n^2) over nodes,
    // bounded by node count which is itself bounded by canvas area).
    ctx.lineWidth = Math.max(0.6, minDim * 0.0025);
    ctx.lineCap = 'round';
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > linkR2) continue;
        const alpha = 1 - Math.sqrt(d2) / linkRadius;
        ctx.strokeStyle = withAlpha(linkColor, Math.max(0.08, alpha * linkAlpha));
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    // Node discs on top.
    for (const n of nodes) {
      ctx.fillStyle = lighten(nodeColor, 0.1);
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
