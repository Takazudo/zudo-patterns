import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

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
];

function drawSnowflakeArm(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  depth: number,
  maxDepth: number,
): void {
  if (depth > maxDepth || length < 1.5) return;

  const ex = x + Math.cos(angle) * length;
  const ey = y + Math.sin(angle) * length;

  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  // Side branches at 60 degrees for true hex symmetry
  const subLen = length * 0.42;
  const numSideBranches = 3;
  for (let i = 0; i < numSideBranches; i++) {
    const t = (i + 1) / (numSideBranches + 1);
    const bx = x + Math.cos(angle) * length * t;
    const by = y + Math.sin(angle) * length * t;
    drawSnowflakeArm(ctx, bx, by, angle + Math.PI / 3, subLen * (1 - t * 0.3), depth + 1, maxDepth);
    drawSnowflakeArm(ctx, bx, by, angle - Math.PI / 3, subLen * (1 - t * 0.3), depth + 1, maxDepth);
  }
}

function drawSnowflake(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  maxDepth: number,
): void {
  // 6-fold symmetry: draw 6 arms
  for (let arm = 0; arm < 6; arm++) {
    const angle = (arm / 6) * Math.PI * 2;
    drawSnowflakeArm(ctx, cx, cy, angle, size, 0, maxDepth);
  }
}

// scheme-mode: minimal-2
export const snowflakeCrystal: PatternGenerator = {
  name: 'snowflake-crystal',
  displayName: 'Snowflake Crystal Grid',
  description: 'Six-fold dendritic ice crystals in a grid, each snowflake grown by symmetric branching arms tipped with side-fronds in true hexagonal symmetry.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = Math.max(12, Math.round(60 / granularity));
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const snowflakeSize = cellSize * 0.44;

    const fg = fgColors[0];
    ctx.strokeStyle = fg;
    ctx.lineWidth = Math.max(0.5, 1.2 / granularity);
    ctx.lineCap = 'round';

    // Max depth ensures detail at any size but stays bounded
    const maxDepth = Math.min(4, Math.floor(Math.log2(snowflakeSize / 1.5)));

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + ox + cellSize / 2;
        const cy = row * cellSize + oy + cellSize / 2;

        if (cx < -cellSize || cx > width + cellSize) continue;
        if (cy < -cellSize || cy > height + cellSize) continue;

        drawSnowflake(ctx, cx, cy, snowflakeSize, maxDepth);
      }
    }
  },
};
