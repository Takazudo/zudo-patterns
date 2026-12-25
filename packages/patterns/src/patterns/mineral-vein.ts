import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'crackDensity',
    label: 'Crack Density',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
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

function drawVein(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  depth: number,
  maxDepth: number,
  rand: () => number,
): void {
  if (depth > maxDepth || length < 2) return;

  // Jittered path — slight angle variation at each step
  const segLen = Math.min(length, length * 0.4);
  const jitter = (rand() - 0.5) * 0.4;
  const newAngle = angle + jitter;

  const ex = x + Math.cos(newAngle) * segLen;
  const ey = y + Math.sin(newAngle) * segLen;

  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  const remaining = length - segLen;

  // Continue primary vein
  drawVein(ctx, ex, ey, newAngle, remaining, depth, maxDepth, rand);

  // Occasional branches — consume rand() unconditionally for PRNG stability
  const branchVal = rand();
  if (branchVal < 0.25 && depth < maxDepth - 1) {
    const branchAngle = newAngle + (rand() > 0.5 ? 1 : -1) * (Math.PI / 5 + rand() * Math.PI / 6);
    drawVein(ctx, ex, ey, branchAngle, remaining * 0.55, depth + 1, maxDepth, rand);
  }
}

// scheme-mode: minimal-2
export const mineralVein: PatternGenerator = {
  name: 'mineral-vein',
  displayName: 'Mineral Vein Fill',
  description: 'Bright ore veins threading dark rock, branching crack-fill channels of crystallised mineral cutting across the matrix in a fault-and-fissure network.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const crackDensity = Math.round(getParam(options, paramDefs, 'crackDensity'));

    const fg = fgColors[0];
    ctx.strokeStyle = fg;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const maxVeinLength = Math.max(30, Math.min(width, height) * 0.6 * granularity);
    // Depth bounded by log of length to prevent infinite recursion
    const maxDepth = Math.min(8, Math.ceil(Math.log2(maxVeinLength / 2)) + 2);
    const veinWidth = Math.max(1, 3 * granularity * 0.6);

    const numCracks = Math.max(2, crackDensity);

    for (let i = 0; i < numCracks; i++) {
      // Start veins from canvas edges or interior — consume rand() unconditionally
      const startSide = Math.floor(rand() * 4);
      let sx = rand() * width;
      let sy = rand() * height;

      // Set start on a canvas edge
      if (startSide === 0) { sy = 0; }
      else if (startSide === 1) { sy = height; }
      else if (startSide === 2) { sx = 0; }
      else { sx = width; }

      const angle = rand() * Math.PI * 2;
      const lw = veinWidth * (rand() * 0.7 + 0.5);
      ctx.lineWidth = lw;

      drawVein(ctx, sx, sy, angle, maxVeinLength, 0, maxDepth, rand);
    }
  },
};
