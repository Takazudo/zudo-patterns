import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'branchCount', label: 'Branch Count', min: 3, max: 20, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'depth', label: 'Depth', min: 2, max: 7, step: 1, defaultValue: 4 },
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

function drawFrostBranch(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  depth: number,
  rand: () => number,
): void {
  if (depth <= 0 || length < 1) return;

  const ex = x + Math.cos(angle) * length;
  const ey = y + Math.sin(angle) * length;

  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  // Consume rand unconditionally for PRNG stability
  const sideAngleL = rand() * 0.4 + 0.3;
  const sideAngleR = rand() * 0.4 + 0.3;
  const branchLen = rand() * 0.5 + 0.35;

  // Two side branches at each node
  drawFrostBranch(ctx, ex, ey, angle - sideAngleL, length * branchLen, depth - 1, rand);
  drawFrostBranch(ctx, ex, ey, angle + sideAngleR, length * branchLen * 0.9, depth - 1, rand);

  // Feathery short side spike
  const spikeLen = length * 0.3;
  const spikeSide = rand() * 0.5 + 0.5;
  ctx.beginPath();
  ctx.moveTo(
    x + Math.cos(angle) * length * 0.5,
    y + Math.sin(angle) * length * 0.5,
  );
  ctx.lineTo(
    x + Math.cos(angle) * length * 0.5 + Math.cos(angle - Math.PI / 2) * spikeLen * spikeSide,
    y + Math.sin(angle) * length * 0.5 + Math.sin(angle - Math.PI / 2) * spikeLen * spikeSide,
  );
  ctx.stroke();
}

// scheme-mode: minimal-2
export const frostedCrackle: PatternGenerator = {
  name: 'frosted-crackle',
  displayName: 'Frosted Crackle Glaze',
  description:
    'A frosted ice-glaze crackle, branching frost ferns and fissures spreading across a translucent pane like crystallised window frost on a cold morning.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const branchCount = getParam(options, paramDefs, 'branchCount');
    const depth = getParam(options, paramDefs, 'depth');

    const numBranches = Math.max(3, Math.round(branchCount * granularity));
    const maxDepth = Math.max(2, Math.round(depth));
    const baseLength = Math.min(width, height) * 0.35 / granularity;

    ctx.save();
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(0.5, 1 / granularity);
    ctx.globalAlpha = 0.85;

    // Branches from edges and corners
    for (let i = 0; i < numBranches; i++) {
      // Consume rand unconditionally
      const edgeSide = Math.floor(rand() * 4);
      const edgePos = rand();
      const angleJitter = rand() * 0.5 - 0.25;

      let startX: number, startY: number, angle: number;
      if (edgeSide === 0) {
        // top edge
        startX = edgePos * width;
        startY = 0;
        angle = Math.PI / 2 + angleJitter;
      } else if (edgeSide === 1) {
        // bottom edge
        startX = edgePos * width;
        startY = height;
        angle = -Math.PI / 2 + angleJitter;
      } else if (edgeSide === 2) {
        // left edge
        startX = 0;
        startY = edgePos * height;
        angle = angleJitter;
      } else {
        // right edge
        startX = width;
        startY = edgePos * height;
        angle = Math.PI + angleJitter;
      }

      drawFrostBranch(ctx, startX, startY, angle, baseLength, maxDepth, rand);
    }

    ctx.restore();
  },
};
