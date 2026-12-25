import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'lineWidth',
    label: 'Strap Width',
    type: 'slider',
    min: 0.04,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.1,
    advanced: true,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell size.
  granularityParam(),
];

function drawTwelvefoldStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
): void {
  const points = 12;
  // Draw strapwork: lines connecting alternate star tips
  for (let i = 0; i < points; i++) {
    const a0 = (i / points) * Math.PI * 2 - Math.PI / 2;
    const a1 = ((i + 2) / points) * Math.PI * 2 - Math.PI / 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r);
    ctx.lineTo(cx + Math.cos(a1) * r, cy + Math.sin(a1) * r);
    ctx.stroke();
  }
  // Draw outer star polygon outline
  ctx.beginPath();
  for (let i = 0; i < points; i++) {
    const outerA = (i / points) * Math.PI * 2 - Math.PI / 2;
    const innerA = ((i + 0.5) / points) * Math.PI * 2 - Math.PI / 2;
    const outerX = cx + Math.cos(outerA) * r;
    const outerY = cy + Math.sin(outerA) * r;
    const innerX = cx + Math.cos(innerA) * r * 0.5;
    const innerY = cy + Math.sin(innerA) * r * 0.5;
    if (i === 0) {
      ctx.moveTo(outerX, outerY);
    } else {
      ctx.lineTo(outerX, outerY);
    }
    ctx.lineTo(innerX, innerY);
  }
  ctx.closePath();
  ctx.stroke();
}

// scheme-mode: minimal-2
export const girihTwelvefold: PatternGenerator = {
  name: 'girih-twelvefold',
  displayName: 'Twelvefold Girih Strapwork',
  description: 'Interlaced strapwork laid over a twelvefold girih tiling, the over-under ribbons threading the decagon, pentagon, and bowtie tiles into a Timurid star web.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWidthRatio = getParam(options, paramDefs, 'lineWidth');

    const cell = Math.max(8, (Math.min(width, height) * 0.22) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(1, cell * lineWidthRatio);

    // Fill bg first (already done by setupPatternRender)
    void bg;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }
        drawTwelvefoldStar(ctx, cx, cy, cell * 0.46);
      }
    }
  },
};
