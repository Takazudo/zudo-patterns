import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cols',
    label: 'Columns',
    type: 'slider',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'wallWidth',
    label: 'Wall Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const plantCellWall: PatternGenerator = {
  name: 'plant-cell-wall',
  displayName: 'Plant Cell Wall',
  description: 'Brick-like plant cells in a tissue cross-section, rectangular boxes packed in rows with thick cellulose walls and a faint vacuole shading each chamber.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cols = Math.max(1, Math.round(getParam(options, paramDefs, 'cols') / granularity));
    const wallWidth = getParam(options, paramDefs, 'wallWidth');

    // Consume rand unconditionally for offset seed
    const rowOffsetSeed = rand();

    const cellW = width / cols;
    const cellH = cellW * 0.65; // slightly shorter than wide, brick-like

    const totalCols = Math.ceil(width / cellW) + 4;
    const totalRows = Math.ceil(height / cellH) + 4;

    const { ox, oy } = centeredGridOrigin(width, height, cellW);

    const wallColor = darken(bg, 0.1);
    const half = wallWidth / 2;

    for (let row = -2; row < totalRows; row++) {
      // Offset alternate rows (brick pattern) using rowOffsetSeed as a deterministic shift
      const rowShift = row % 2 === 0 ? 0 : cellW * (0.4 + rowOffsetSeed * 0.2);

      for (let col = -2; col < totalCols; col++) {
        const x = col * cellW + ox + rowShift;
        const y = row * cellH + oy;

        if (x + cellW < 0 || x > width || y + cellH < 0 || y > height) continue;

        // Cell fill color by index
        const cellIdx = (Math.abs(row) * totalCols + Math.abs(col)) % fgColors.length;
        const cellColor = fgColors[cellIdx];

        // Fill the cell
        ctx.fillStyle = cellColor;
        ctx.beginPath();
        roundRect(ctx, x + half, y + half, cellW - wallWidth, cellH - wallWidth, Math.max(1, (cellW - wallWidth) * 0.12));
        ctx.fill();

        // Faint vacuole shading (inner rectangle, slightly transparent)
        ctx.fillStyle = darken(cellColor, 0.18);
        ctx.globalAlpha = 0.35;
        const vx = x + half + (cellW - wallWidth) * 0.18;
        const vy = y + half + (cellH - wallWidth) * 0.18;
        const vw = (cellW - wallWidth) * 0.64;
        const vh = (cellH - wallWidth) * 0.64;
        ctx.beginPath();
        roundRect(ctx, vx, vy, vw, vh, Math.max(0.5, Math.min(vw, vh) * 0.15));
        ctx.fill();
        ctx.globalAlpha = 1;

        // Thick wall (stroke)
        ctx.strokeStyle = wallColor;
        ctx.lineWidth = wallWidth;
        ctx.beginPath();
        roundRect(ctx, x + half, y + half, cellW - wallWidth, cellH - wallWidth, Math.max(1, (cellW - wallWidth) * 0.12));
        ctx.stroke();
      }
    }
  },
};

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  if (w <= 0 || h <= 0) return;
  r = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}
