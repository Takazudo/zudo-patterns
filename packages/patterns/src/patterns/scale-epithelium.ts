import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cols',
    label: 'Columns',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'ridgeCount',
    label: 'Ridge Lines',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

// scheme-mode: semantic
export const scaleEpithelium: PatternGenerator = {
  name: 'scale-epithelium',
  displayName: 'Scale Epithelium',
  description: 'Overlapping epidermal scale cells imbricated like fish skin under magnification, each rounded plate edged with fine ridges sliding beneath the next.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cols = Math.max(2, Math.round(getParam(options, paramDefs, 'cols') / granularity));
    const ridgeCount = Math.max(1, Math.round(getParam(options, paramDefs, 'ridgeCount')));

    // Consume rand unconditionally for color offset
    const colorOffset = Math.floor(rand() * fgColors.length);

    const scaleW = width / cols;
    const scaleH = scaleW * 0.6; // scales overlap vertically

    const overlapFrac = 0.35; // how much each row overlaps the next
    const stepY = scaleH * (1 - overlapFrac);

    const totalCols = Math.ceil(width / scaleW) + 4;
    const totalRows = Math.ceil(height / stepY) + 4;

    const { ox, oy } = centeredGridOrigin(width, height, scaleW);

    for (let row = totalRows - 1; row >= -2; row--) {
      for (let col = -2; col < totalCols; col++) {
        // Alternate row offset for imbrication
        const rowShift = row % 2 === 0 ? scaleW * 0.5 : 0;
        const x = col * scaleW + ox + rowShift;
        const y = row * stepY + oy;

        if (x + scaleW < 0 || x > width || y + scaleH < 0 || y > height) continue;

        const cellIdx = (colorOffset + row + col * 3) % fgColors.length;
        const scaleColor = fgColors[Math.abs(cellIdx) % fgColors.length];
        const ridgeColor = darken(scaleColor, 0.3);

        // Draw the rounded scale plate
        const rx = Math.max(1, scaleW * 0.08);
        ctx.fillStyle = scaleColor;
        ctx.beginPath();
        drawScale(ctx, x + 1, y + 1, scaleW - 2, scaleH - 2, rx);
        ctx.fill();

        // Draw edge ridge lines along the bottom (free edge of scale)
        ctx.strokeStyle = ridgeColor;
        for (let r = 1; r <= ridgeCount; r++) {
          const rFrac = r / (ridgeCount + 1);
          const ryPos = y + scaleH * (0.55 + rFrac * 0.4);
          const rXStart = x + scaleW * 0.1;
          const rXEnd = x + scaleW * 0.9;
          ctx.lineWidth = Math.max(0.3, scaleW * 0.018);
          ctx.globalAlpha = 0.45;
          ctx.beginPath();
          ctx.moveTo(rXStart, ryPos);
          ctx.quadraticCurveTo(x + scaleW * 0.5, ryPos + scaleH * 0.05, rXEnd, ryPos);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    }
  },
};

function drawScale(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  // Rounded rectangle with slightly more rounded bottom (scale free edge)
  r = Math.min(r, w / 2, h / 2);
  const rb = Math.min(r * 2.5, w / 2, h / 2);
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - rb);
  ctx.arcTo(x + w, y + h, x + w / 2, y + h, rb);
  ctx.arcTo(x, y + h, x, y + h - rb, rb);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}
