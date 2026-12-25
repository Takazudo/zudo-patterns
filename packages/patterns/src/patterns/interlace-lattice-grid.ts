import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Lattice Cell',
    min: 16,
    max: 96,
    step: 2,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 3,
    max: 22,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'gapWidth',
    label: 'Gap Width',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Interlace lattice — a square grid of orthogonal bands woven in a basket
 * over-under lattice. Horizontal and vertical bands are drawn, then the
 * crossing nodes alternate which band passes over, redrawn on top to fake
 * the interlace weave.
 */
// scheme-mode: semantic — bg + band colors from fg pool
export const interlaceLatticeGrid: PatternGenerator = {
  name: 'interlace-lattice-grid',
  displayName: 'Interlace Lattice',
  description: 'Woven over-under lattice of orthogonal bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;
    const gapWidth = getParam(options, paramDefs, 'gapWidth') / granularity;

    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    const colorBase = Math.floor(rand() * fgColors.length);
    const horizColor = fgColors[colorBase % fgColors.length];
    const vertColor = fgColors[(colorBase + 2) % fgColors.length];

    ctx.lineWidth = bandWidth;
    ctx.lineCap = 'butt';

    // Horizontal bands.
    ctx.strokeStyle = horizColor;
    for (let row = -2; row < rows; row++) {
      const y = row * cellSize + oy + cellSize / 2;
      ctx.beginPath();
      ctx.moveTo(-cellSize, y);
      ctx.lineTo(width + cellSize, y);
      ctx.stroke();
    }

    // Vertical bands.
    ctx.strokeStyle = vertColor;
    for (let col = -2; col < cols; col++) {
      const x = col * cellSize + ox + cellSize / 2;
      ctx.beginPath();
      ctx.moveTo(x, -cellSize);
      ctx.lineTo(x, height + cellSize);
      ctx.stroke();
    }

    // At each crossing, redraw the "over" band segment on top, alternating
    // which axis passes over to produce the basket over-under interlace.
    const seg = bandWidth + gapWidth;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellSize + ox + cellSize / 2;
        const y = row * cellSize + oy + cellSize / 2;
        if (x < -cellSize || x > width + cellSize || y < -cellSize || y > height + cellSize) continue;
        const horizOver = (((row + col) % 2) + 2) % 2 === 0;
        if (horizOver) {
          ctx.strokeStyle = horizColor;
          ctx.beginPath();
          ctx.moveTo(x - seg, y);
          ctx.lineTo(x + seg, y);
          ctx.stroke();
        } else {
          ctx.strokeStyle = vertColor;
          ctx.beginPath();
          ctx.moveTo(x, y - seg);
          ctx.lineTo(x, y + seg);
          ctx.stroke();
        }
      }
    }
  },
};
