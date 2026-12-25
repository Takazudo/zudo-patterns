import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Branch Depth',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'forkAngle',
    label: 'Fork Angle',
    min: 40,
    max: 90,
    step: 1,
    defaultValue: 65,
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

interface Branch {
  x: number;
  y: number;
  angle: number;
  length: number;
  lineW: number;
  depth: number;
}

function collectBranches(
  branches: Branch[],
  x: number,
  y: number,
  angle: number,
  length: number,
  lineW: number,
  depth: number,
  maxDepth: number,
  forkAngle: number,
): void {
  branches.push({ x, y, angle, length, lineW, depth });
  if (depth >= maxDepth || length < 1) return;
  const rad = (angle * Math.PI) / 180;
  const nx = x + Math.cos(rad) * length;
  const ny = y + Math.sin(rad) * length;
  const childLen = length * 0.7;
  const childW = lineW * 0.65;
  // Wide symmetric fork — dragon blood tree umbrella shape
  collectBranches(branches, nx, ny, angle - forkAngle / 2, childLen, childW, depth + 1, maxDepth, forkAngle);
  collectBranches(branches, nx, ny, angle + forkAngle / 2, childLen, childW, depth + 1, maxDepth, forkAngle);
}

// scheme-mode: minimal-2
export const dragonTree: PatternGenerator = {
  name: 'dragon-tree',
  displayName: 'Dragon Tree Canopy',
  description: 'A dichotomous succulent crown where every limb splits into two equal forks at a wide angle, building the rounded umbrella silhouette of a dragon-blood tree.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = Math.round(getParam(options, paramDefs, 'depth'));
    const forkAngle = getParam(options, paramDefs, 'forkAngle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const fg1 = fgColors[0 % fgColors.length];
    const fg2 = fgColors[1 % fgColors.length];

    // Tile dragon trees across the canvas
    const treeW = Math.max(24, width * 0.35 / granularity);
    const treeH = Math.max(24, height * 0.5 / granularity);
    const cols = Math.ceil(width / treeW) + 2;
    const rows = Math.ceil(height / treeH) + 2;

    ctx.lineCap = 'round';

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * treeW + treeW * 0.5;
        const cy = row * treeH + treeH * 0.85;

        if (cx < -treeW || cx > width + treeW || cy < -treeH || cy > height + treeH) continue;

        const baseLen = Math.max(4, treeH * 0.35);
        const baseW = Math.max(1, baseLen * 0.1);

        // Consume rand unconditionally for PRNG stability
        const lean = (rand() * 2 - 1) * 5;

        const branches: Branch[] = [];
        collectBranches(branches, cx, cy, -90 + lean, baseLen, baseW, 0, maxDepth, forkAngle);

        // Draw back-to-front (deepest first)
        branches.sort((a, b) => b.depth - a.depth);
        for (const br of branches) {
          const rad = (br.angle * Math.PI) / 180;
          const ex = br.x + Math.cos(rad) * br.length;
          const ey = br.y + Math.sin(rad) * br.length;
          ctx.lineWidth = Math.max(0.5, br.lineW);
          ctx.strokeStyle = br.depth % 2 === 0 ? fg1 : fg2;
          ctx.beginPath();
          ctx.moveTo(br.x, br.y);
          ctx.lineTo(ex, ey);
          ctx.stroke();

          // Draw rounded leaf caps at the tips
          if (br.depth === maxDepth) {
            ctx.fillStyle = fg1;
            ctx.beginPath();
            ctx.arc(ex, ey, Math.max(1.5, br.lineW * 1.5), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  },
};
