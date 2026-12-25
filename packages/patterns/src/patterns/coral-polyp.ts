import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Recursion Depth',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'branchAngle',
    label: 'Branch Angle',
    min: 15,
    max: 60,
    step: 1,
    defaultValue: 30,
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

interface BranchTask {
  x: number;
  y: number;
  angle: number;
  length: number;
  width: number;
  depth: number;
}

function drawCoralBranch(
  ctx: CanvasRenderingContext2D,
  fgColors: string[],
  task: BranchTask,
  maxDepth: number,
  branchAngle: number,
  lengthDecay: number,
): void {
  // Iterative branch drawing (back-to-front via sorted queue)
  const queue: BranchTask[] = [task];
  // Collect all segments grouped by depth for back-to-front painting
  const depthGroups: BranchTask[][] = Array.from({ length: maxDepth + 1 }, () => []);

  while (queue.length > 0) {
    const t = queue.shift()!;
    depthGroups[t.depth].push(t);
    if (t.depth < maxDepth && t.length > 1) {
      const rad = (t.angle * Math.PI) / 180;
      const nx = t.x + Math.cos(rad) * t.length;
      const ny = t.y + Math.sin(rad) * t.length;
      const childLen = t.length * lengthDecay;
      const childW = t.width * 0.7;
      queue.push({ x: nx, y: ny, angle: t.angle - branchAngle, length: childLen, width: childW, depth: t.depth + 1 });
      queue.push({ x: nx, y: ny, angle: t.angle + branchAngle, length: childLen, width: childW, depth: t.depth + 1 });
    }
  }

  // Draw from deepest (thinnest) to shallowest (thickest) — back-to-front
  for (let d = maxDepth; d >= 0; d--) {
    const colorIdx = d % fgColors.length;
    const alpha = 0.6 + (d / maxDepth) * 0.4;
    ctx.strokeStyle = withAlpha(fgColors[colorIdx], alpha);

    for (const t of depthGroups[d]) {
      ctx.lineWidth = Math.max(0.5, t.width);
      const rad = (t.angle * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(t.x, t.y);
      ctx.lineTo(t.x + Math.cos(rad) * t.length, t.y + Math.sin(rad) * t.length);
      ctx.stroke();
    }
  }
}

// scheme-mode: semantic
export const coralPolyp: PatternGenerator = {
  name: 'coral-polyp',
  displayName: 'Branching Coral Polyp',
  description: 'Stony coral colonies grown by repeated forking, thick basal trunks tapering into a crown of fine antler tips, each branch a scaled echo of its parent.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = Math.round(getParam(options, paramDefs, 'depth'));
    const branchAngle = getParam(options, paramDefs, 'branchAngle');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Tile coral colonies across the canvas
    const colonyW = Math.max(20, width * 0.3 / granularity);
    const colonyH = Math.max(20, height * 0.4 / granularity);
    const cols = Math.ceil(width / colonyW) + 2;
    const rows = Math.ceil(height / colonyH) + 2;

    ctx.lineCap = 'round';

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * colonyW + colonyW * 0.5;
        const cy = row * colonyH + colonyH * 0.9;

        // Skip entirely offscreen colonies
        if (cx < -colonyW || cx > width + colonyW || cy < -colonyH || cy > height + colonyH) continue;

        const baseLen = Math.max(4, colonyH * 0.4);
        const baseW = Math.max(1, baseLen * 0.12);
        // Slight random lean (consume rand unconditionally)
        const lean = (rand() * 2 - 1) * 15;

        drawCoralBranch(ctx, fgColors, {
          x: cx,
          y: cy,
          angle: -90 + lean,
          length: baseLen,
          width: baseW,
          depth: 0,
        }, maxDepth, branchAngle, 0.65);
      }
    }
  },
};
