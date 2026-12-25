import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'checkSize',
    label: 'Check Size',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'discRadius',
    label: 'Disc Radius',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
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

// scheme-mode: minimal-2
export const ouchiShift: PatternGenerator = {
  name: 'ouchi-shift',
  displayName: 'Ouchi Shift Grid',
  description: 'A central disc of checks oriented across the grain of its surround, so the inset seems to float and jitter independently whenever your gaze drifts.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const checkSize = Math.max(4, getParam(options, paramDefs, 'checkSize') / granularity);
    const discRadius = getParam(options, paramDefs, 'discRadius') * Math.min(width, height);

    const fg = fgColors[0];
    const cx = width / 2;
    const cy = height / 2;

    // Draw outer checker (horizontal checks)
    const cols = Math.ceil(width / checkSize) + 4;
    const rows = Math.ceil(height / checkSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * checkSize;
        const y = row * checkSize;

        // Check if this cell is inside the disc
        const cellCx = x + checkSize * 0.5;
        const cellCy = y + checkSize * 0.5;
        const dx = cellCx - cx;
        const dy = cellCy - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const inside = dist < discRadius;

        // Inner disc: vertical checks (swap row/col parity)
        // Outer field: horizontal checks
        const isEven = inside
          ? (Math.floor(col) + Math.floor(row)) % 2 === 0
          : (Math.floor(row) + Math.floor(col)) % 2 === 0;

        if (isEven) {
          ctx.fillStyle = fg;
        } else {
          ctx.fillStyle = bg;
        }
        ctx.fillRect(x, y, checkSize, checkSize);
      }
    }

    // Re-draw the disc area with perpendicular check orientation
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, discRadius, 0, Math.PI * 2);
    ctx.clip();

    // Redraw inner region with rotated check grid
    const innerCheckW = checkSize * 1.5; // wider cells in inner
    const innerCheckH = checkSize * 0.75; // shorter cells in inner

    const innerCols = Math.ceil(width / innerCheckW) + 4;
    const innerRows = Math.ceil(height / innerCheckH) + 4;

    for (let row = -2; row < innerRows; row++) {
      for (let col = -2; col < innerCols; col++) {
        const x = col * innerCheckW;
        const y = row * innerCheckH;
        const isEven = (Math.floor(col) + Math.floor(row)) % 2 === 0;
        ctx.fillStyle = isEven ? fg : bg;
        ctx.fillRect(x, y, innerCheckW, innerCheckH);
      }
    }

    ctx.restore();
  },
};
