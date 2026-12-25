import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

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

function drawCrystalPoint(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  color: string,
  highlightColor: string,
): void {
  // Hexagonal prism cross section (top-down view) with pyramid tip above
  // We draw from base to tip as a 6-sided polygon with a highlight
  const sides = 6;
  const halfH = size;
  const tipY = cy - halfH;
  const baseY = cy + halfH * 0.3;
  const r = size * 0.45;

  // Draw hexagonal base
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2 - Math.PI / 6;
    const px = cx + Math.cos(a) * r;
    const py = baseY + Math.sin(a) * r * 0.3; // flattened for perspective
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  // Draw crystal body (elongated hexagon from base to tip region)
  // Left and right facets
  const lx = cx - r * 0.6;
  const rx = cx + r * 0.6;

  // Left dark facet
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  ctx.moveTo(cx - r, baseY);
  ctx.lineTo(lx, baseY - halfH * 0.6);
  ctx.lineTo(cx, tipY);
  ctx.lineTo(cx - r * 0.3, baseY);
  ctx.closePath();
  ctx.fill();

  // Right bright facet
  ctx.fillStyle = highlightColor;
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.moveTo(cx + r, baseY);
  ctx.lineTo(rx, baseY - halfH * 0.6);
  ctx.lineTo(cx, tipY);
  ctx.lineTo(cx + r * 0.3, baseY);
  ctx.closePath();
  ctx.fill();

  // Center facet
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.7;
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.3, baseY);
  ctx.lineTo(cx, tipY);
  ctx.lineTo(cx + r * 0.3, baseY);
  ctx.closePath();
  ctx.fill();

  // Tip highlight
  ctx.fillStyle = highlightColor;
  ctx.globalAlpha = 0.8;
  ctx.beginPath();
  ctx.arc(cx, tipY + size * 0.1, size * 0.07, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 1;
}

// scheme-mode: semantic
export const quartzDruse: PatternGenerator = {
  name: 'quartz-druse',
  displayName: 'Quartz Druse',
  description: 'A druse of tiny quartz points crusting a surface, hundreds of little six-sided pyramidal terminations packed upright and glinting like a crystal-lined pocket.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const crystalSize = Math.max(4, Math.round(14 / granularity));

    // Pack crystals in a hexagonal grid pattern
    const colSpacing = crystalSize * 1.1;
    const rowSpacing = crystalSize * 0.95;

    const cols = Math.ceil(width / colSpacing) + 4;
    const rows = Math.ceil(height / rowSpacing) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const offX = (row % 2) * colSpacing * 0.5;
        const cx = col * colSpacing + offX;
        const cy = row * rowSpacing;

        if (cx < -crystalSize * 2 || cx > width + crystalSize * 2) continue;
        if (cy < -crystalSize * 2 || cy > height + crystalSize * 2) continue;

        // Size variation: consume rand() unconditionally
        const sizeVar = rand() * 0.5 + 0.7;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const size = crystalSize * sizeVar;
        const color = fgColors[colorIdx % fgColors.length];
        const hlColor = fgColors[(colorIdx + 1) % fgColors.length];

        drawCrystalPoint(ctx, cx, cy, size, color, hlColor);
      }
    }
  },
};
