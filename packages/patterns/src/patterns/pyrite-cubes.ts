import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cubeCount',
    label: 'Cube Count',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 9,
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

function drawIsoCube(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  topColor: string,
  leftColor: string,
  rightColor: string,
  stripeColor: string,
): void {
  // Isometric cube projection vectors
  const a = size * 0.866; // cos(30°) * size
  const b = size * 0.5;   // sin(30°) * size

  // Top face vertices
  const top = [cx, cy - size];
  const topR = [cx + a, cy - b];
  const ctr = [cx, cy];
  const topL = [cx - a, cy - b];

  // Bottom vertices
  const botR = [cx + a, cy + b];
  const bot = [cx, cy + size];
  const botL = [cx - a, cy + b];

  // Top face
  ctx.fillStyle = topColor;
  ctx.beginPath();
  ctx.moveTo(top[0], top[1]);
  ctx.lineTo(topR[0], topR[1]);
  ctx.lineTo(ctr[0], ctr[1]);
  ctx.lineTo(topL[0], topL[1]);
  ctx.closePath();
  ctx.fill();

  // Right face
  ctx.fillStyle = rightColor;
  ctx.beginPath();
  ctx.moveTo(ctr[0], ctr[1]);
  ctx.lineTo(topR[0], topR[1]);
  ctx.lineTo(botR[0], botR[1]);
  ctx.lineTo(bot[0], bot[1]);
  ctx.closePath();
  ctx.fill();

  // Left face
  ctx.fillStyle = leftColor;
  ctx.beginPath();
  ctx.moveTo(ctr[0], ctr[1]);
  ctx.lineTo(topL[0], topL[1]);
  ctx.lineTo(botL[0], botL[1]);
  ctx.lineTo(bot[0], bot[1]);
  ctx.closePath();
  ctx.fill();

  // Striated face lines (horizontal) on right face
  ctx.strokeStyle = stripeColor;
  ctx.globalAlpha = 0.35;
  const numStripes = Math.max(2, Math.floor(size / 5));
  ctx.lineWidth = 0.5;
  for (let i = 1; i < numStripes; i++) {
    const t = i / numStripes;
    // Interpolate along right face
    const lx = ctr[0] * (1 - t) + bot[0] * t;
    const ly = ctr[1] * (1 - t) + bot[1] * t;
    const rx = topR[0] * (1 - t) + botR[0] * t;
    const ry = topR[1] * (1 - t) + botR[1] * t;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(rx, ry);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Outline edges
  ctx.strokeStyle = stripeColor;
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.6;
  ctx.beginPath();
  ctx.moveTo(top[0], top[1]);
  ctx.lineTo(topR[0], topR[1]);
  ctx.lineTo(botR[0], botR[1]);
  ctx.lineTo(bot[0], bot[1]);
  ctx.lineTo(botL[0], botL[1]);
  ctx.lineTo(topL[0], topL[1]);
  ctx.closePath();
  ctx.moveTo(top[0], top[1]);
  ctx.lineTo(topL[0], topL[1]);
  ctx.moveTo(top[0], top[1]);
  ctx.lineTo(topR[0], topR[1]);
  ctx.moveTo(ctr[0], ctr[1]);
  ctx.lineTo(topR[0], topR[1]);
  ctx.moveTo(ctr[0], ctr[1]);
  ctx.lineTo(topL[0], topL[1]);
  ctx.moveTo(ctr[0], ctr[1]);
  ctx.lineTo(bot[0], bot[1]);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

// scheme-mode: indexed
export const pyriteCubes: PatternGenerator = {
  name: 'pyrite-cubes',
  displayName: 'Pyrite Cube Cluster',
  description: 'Interpenetrating pyrite cubes jutting at angles from a matrix, shaded metallic boxes with striated faces clustered like a fool\'s-gold mineral specimen.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cubeCount = Math.round(getParam(options, paramDefs, 'cubeCount'));
    const baseSize = Math.max(8, Math.min(width, height) * 0.1 * granularity);

    // Place cubes — pre-compute positions and sizes so we can sort back-to-front
    type CubeData = { cx: number; cy: number; size: number; depth: number };
    const cubes: CubeData[] = [];
    for (let i = 0; i < cubeCount; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const sizeVar = rand() * 0.8 + 0.5;
      const size = baseSize * sizeVar;
      const depth = cy + size; // sort key: lower y = in front
      cubes.push({ cx, cy, size, depth });
    }

    // Sort back to front (painter's algorithm)
    cubes.sort((a, b) => a.depth - b.depth);

    // Draw cubes in order
    for (let i = 0; i < cubes.length; i++) {
      const { cx, cy, size } = cubes[i];
      const topColor = fgColors[i % fgColors.length];
      const rightColor = fgColors[(i + 1) % fgColors.length];
      const leftColor = fgColors[(i + 2) % fgColors.length];
      const stripeColor = fgColors[(i + 3) % fgColors.length];
      drawIsoCube(ctx, cx, cy, size, topColor, leftColor, rightColor, stripeColor);
    }
  },
};
