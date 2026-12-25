import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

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
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
];

/**
 * Draw a carrick bend medallion centered at (cx, cy) with given radius.
 * Uses two overlapping loops with over/under crossing.
 */
function drawCarrickBend(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  strandWidth: number,
  color1: string,
  color2: string,
  bg: string,
): void {
  const r = radius * 0.42;
  const gapW = strandWidth + 3;

  // Simplified carrick bend: two interlaced figure-eight loops
  // Loop 1: tilted ellipse
  // Loop 2: perpendicular tilted ellipse
  // We approximate as two bezier loops

  // Define control points for loop 1 (horizontal emphasis)
  const loops: Array<{ pts: [number, number][]; color: string }> = [
    {
      pts: [
        [cx - r, cy],
        [cx - r, cy - r * 1.1],
        [cx + r, cy - r * 1.1],
        [cx + r, cy],
        [cx + r, cy + r * 1.1],
        [cx - r, cy + r * 1.1],
        [cx - r, cy],
      ],
      color: color1,
    },
    {
      pts: [
        [cx, cy - r],
        [cx + r * 1.1, cy - r],
        [cx + r * 1.1, cy + r],
        [cx, cy + r],
        [cx - r * 1.1, cy + r],
        [cx - r * 1.1, cy - r],
        [cx, cy - r],
      ],
      color: color2,
    },
  ];

  // Draw under loop first (loop 0 is under at crossings, loop 1 is over)
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    ctx.beginPath();
    ctx.moveTo(loop.pts[0][0], loop.pts[0][1]);
    for (let i = 1; i < loop.pts.length - 1; i += 2) {
      const cp = loop.pts[i];
      const ep = loop.pts[i + 1] ?? loop.pts[0];
      ctx.quadraticCurveTo(cp[0], cp[1], ep[0], ep[1]);
    }
    ctx.closePath();
    ctx.strokeStyle = loop.color;
    ctx.lineWidth = strandWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  // Re-draw loop 1 over loop 0 at crossing points with gap technique
  // Draw gap for loop 1 sections that cross loop 0
  const overLoop = loops[1];
  // Draw gap at crossing regions (simplified: draw portions of loop 1 over loop 0)
  ctx.beginPath();
  ctx.moveTo(overLoop.pts[0][0], overLoop.pts[0][1]);
  for (let i = 1; i < overLoop.pts.length - 1; i += 2) {
    const cp = overLoop.pts[i];
    const ep = overLoop.pts[i + 1] ?? overLoop.pts[0];
    ctx.quadraticCurveTo(cp[0], cp[1], ep[0], ep[1]);
  }
  ctx.closePath();
  ctx.strokeStyle = bg;
  ctx.lineWidth = gapW;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(overLoop.pts[0][0], overLoop.pts[0][1]);
  for (let i = 1; i < overLoop.pts.length - 1; i += 2) {
    const cp = overLoop.pts[i];
    const ep = overLoop.pts[i + 1] ?? overLoop.pts[0];
    ctx.quadraticCurveTo(cp[0], cp[1], ep[0], ep[1]);
  }
  ctx.closePath();
  ctx.strokeStyle = overLoop.color;
  ctx.lineWidth = strandWidth;
  ctx.stroke();
}

// scheme-mode: semantic
export const carrickGrid: PatternGenerator = {
  name: 'carrick-grid',
  displayName: 'Carrick Bend Grid',
  description: 'Decorative carrick-bend knot medallions tiled on a grid, each a symmetric eight-crossing pretzel of two interlaced loops resolving over and under.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strandWidth = getParam(options, paramDefs, 'strandWidth') / granularity;

    const cellSize = Math.max(32, 100 / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const radius = cellSize * 0.45;

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + cellSize / 2 + ox;
        const cy = row * cellSize + cellSize / 2 + oy;
        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) continue;

        const idx = wrapIndex(row + col, fgColors.length);
        const idx2 = wrapIndex(row + col + 1, fgColors.length);
        drawCarrickBend(ctx, cx, cy, radius, strandWidth, fgColors[idx], fgColors[idx2], bg);
      }
    }
  },
};
