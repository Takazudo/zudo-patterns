import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedCount',
    label: 'Seed Count',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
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

function drawFern(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  depth: number,
  maxDepth: number,
): void {
  if (depth > maxDepth || length < 1) return;

  const ex = x + Math.cos(angle) * length;
  const ey = y + Math.sin(angle) * length;

  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  const nextLen = length * 0.65;
  const branchAngle = Math.PI / 5;

  drawFern(ctx, ex, ey, angle, nextLen, depth + 1, maxDepth);
  drawFern(ctx, ex, ey, angle - branchAngle, nextLen * 0.55, depth + 1, maxDepth);
  drawFern(ctx, ex, ey, angle + branchAngle, nextLen * 0.55, depth + 1, maxDepth);
}

// scheme-mode: minimal-2
export const dendriticManganese: PatternGenerator = {
  name: 'dendritic-manganese',
  displayName: 'Dendritic Manganese',
  description: 'Fern-like manganese dendrites crystallising across a pale stone, mineral filaments branching in feathery tree shapes like the pseudofossils in limestone.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const seedCount = Math.round(getParam(options, paramDefs, 'seedCount'));

    const fg = fgColors[0];
    ctx.strokeStyle = fg;
    ctx.lineCap = 'round';

    const maxLen = Math.max(12, Math.min(width, height) * 0.18 * granularity);
    // Max depth bounded to prevent infinite recursion at any canvas size
    const maxDepth = Math.min(7, Math.ceil(Math.log(maxLen) / Math.log(1 / 0.65)) + 1);

    const numSeeds = Math.max(1, seedCount);
    for (let s = 0; s < numSeeds; s++) {
      const sx = rand() * width;
      const sy = rand() * height;
      const baseAngle = rand() * Math.PI * 2;

      // Radiate 2-4 primary branches from each seed
      const numBranches = 2 + Math.floor(rand() * 3);
      for (let b = 0; b < numBranches; b++) {
        const branchAngle = baseAngle + (b / numBranches) * Math.PI * 2;
        ctx.lineWidth = Math.max(0.5, 1.5 / (granularity * 0.5 + 0.5));
        drawFern(ctx, sx, sy, branchAngle, maxLen, 0, maxDepth);
      }
    }
  },
};
