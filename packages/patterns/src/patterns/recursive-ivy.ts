import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Recursion Depth',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'leafSize',
    label: 'Leaf Size',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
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
];

// Draw a heart-shaped ivy leaf
function drawLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  angle: number,
  color: string,
): void {
  if (size < 1.5) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  // Simple heart-leaf approximation using two arcs
  const r = size * 0.5;
  ctx.moveTo(0, r);
  ctx.bezierCurveTo(-r * 1.2, 0, -r * 1.2, -r, 0, -r * 0.4);
  ctx.bezierCurveTo(r * 1.2, -r, r * 1.2, 0, 0, r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

interface IvyNode {
  x: number;
  y: number;
  angle: number;
  segLen: number;
  depth: number;
}

function collectIvyNodes(
  nodes: IvyNode[],
  x: number,
  y: number,
  angle: number,
  segLen: number,
  depth: number,
  maxDepth: number,
): void {
  nodes.push({ x, y, angle, segLen, depth });
  if (depth >= maxDepth || segLen < 2) return;

  const rad = (angle * Math.PI) / 180;
  const nx = x + Math.cos(rad) * segLen;
  const ny = y + Math.sin(rad) * segLen;
  const childLen = segLen * 0.6;

  // Main runner continues
  collectIvyNodes(nodes, nx, ny, angle + 15, childLen, depth + 1, maxDepth);
  // Side tendril alternates
  collectIvyNodes(nodes, nx, ny, angle - 70, childLen * 0.7, depth + 1, maxDepth);
}

// scheme-mode: semantic
export const recursiveIvy: PatternGenerator = {
  name: 'recursive-ivy',
  displayName: 'Recursive Ivy Wall',
  description: 'Ivy creeping across a wall, a runner sending out alternating tendrils that each spawn a heart-leaf and a finer runner, recursing into a leafy carpet.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = Math.round(getParam(options, paramDefs, 'depth'));
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseSegLen = Math.max(6, leafSize * 1.5 / granularity);

    // Tile ivy runners across the canvas in a grid
    const tileW = Math.max(20, baseSegLen * 4);
    const tileH = Math.max(20, baseSegLen * 4);
    const cols = Math.ceil(width / tileW) + 2;
    const rows = Math.ceil(height / tileH) + 2;

    ctx.lineCap = 'round';

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const tx = col * tileW;
        const ty = row * tileH;

        if (tx > width + tileW || tx < -tileW || ty > height + tileH || ty < -tileH) continue;

        // Consume rand unconditionally
        const startAngle = 10 + rand() * 20;

        const nodes: IvyNode[] = [];
        collectIvyNodes(nodes, tx, ty, startAngle, baseSegLen, 0, maxDepth);

        // Draw back-to-front (deepest first)
        nodes.sort((a, b) => b.depth - a.depth);

        for (const node of nodes) {
          const colorIdx = node.depth % fgColors.length;
          const color = fgColors[colorIdx];
          const stemAlpha = 0.6 + (1 - node.depth / maxDepth) * 0.4;

          // Draw stem segment
          const rad = (node.angle * Math.PI) / 180;
          const ex = node.x + Math.cos(rad) * node.segLen;
          const ey = node.y + Math.sin(rad) * node.segLen;

          ctx.strokeStyle = withAlpha(color, stemAlpha);
          ctx.lineWidth = Math.max(0.5, node.segLen * 0.06);
          ctx.beginPath();
          ctx.moveTo(node.x, node.y);
          ctx.lineTo(ex, ey);
          ctx.stroke();

          // Draw leaf at node
          const leafColor = fgColors[(colorIdx + 1) % fgColors.length];
          const scaledLeaf = leafSize * 0.5 * Math.pow(0.6, node.depth);
          drawLeaf(ctx, node.x, node.y, Math.max(2, scaledLeaf), rad + Math.PI / 4, withAlpha(leafColor, 0.8));
        }
      }
    }
  },
};
