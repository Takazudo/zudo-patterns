import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'knotSpacing',
    label: 'Knot Spacing',
    min: 16,
    max: 60,
    step: 2,
    defaultValue: 32,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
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

/**
 * Draw a single square knot unit at (cx, cy).
 * A square knot has two working cords wrapping around a core.
 */
function drawSquareKnot(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  cordWidth: number,
  cordColor: string,
  bg: string,
): void {
  const hs = size * 0.4;
  const gapW = cordWidth + 2;

  // Square knot components:
  // 1. Two vertical core cords
  // 2. Two working cords crossing over them

  // Core cords (under)
  const coreCords = [
    { x: cx - size * 0.1, y1: cy - size * 0.5, y2: cy + size * 0.5 },
    { x: cx + size * 0.1, y1: cy - size * 0.5, y2: cy + size * 0.5 },
  ];

  ctx.lineCap = 'round';

  // Draw core cords (under)
  for (const c of coreCords) {
    ctx.beginPath();
    ctx.moveTo(c.x, c.y1);
    ctx.lineTo(c.x, c.y2);
    ctx.strokeStyle = cordColor;
    ctx.lineWidth = cordWidth;
    ctx.stroke();
  }

  // Working cords form an X crossing over the core
  // Left working cord: starts at top-left, loops around the right
  // Right working cord: starts at top-right, loops around the left

  // Top half knot: left cord crosses right (two quadratic curves)
  const tk0x = cx - hs;           const tk0y = cy - size * 0.25;
  const tk1cpx = cx - hs * 0.3;  const tk1cpy = cy - size * 0.35; const tk1ex = cx;      const tk1ey = cy - size * 0.05;
  const tk2cpx = cx + hs * 0.3;  const tk2cpy = cy + size * 0.15; const tk2ex = cx + hs; const tk2ey = cy - size * 0.25;

  // Bottom half knot: right cord crosses left
  const bk0x = cx + hs;           const bk0y = cy + size * 0.25;
  const bk1cpx = cx + hs * 0.3;  const bk1cpy = cy + size * 0.35; const bk1ex = cx;      const bk1ey = cy + size * 0.05;
  const bk2cpx = cx - hs * 0.3;  const bk2cpy = cy - size * 0.15; const bk2ex = cx - hs; const bk2ey = cy + size * 0.25;

  // Draw top working cord - under
  ctx.beginPath();
  ctx.moveTo(tk0x, tk0y);
  ctx.quadraticCurveTo(tk1cpx, tk1cpy, tk1ex, tk1ey);
  ctx.quadraticCurveTo(tk2cpx, tk2cpy, tk2ex, tk2ey);
  ctx.strokeStyle = cordColor;
  ctx.lineWidth = cordWidth;
  ctx.stroke();

  // Draw bottom working cord - under
  ctx.beginPath();
  ctx.moveTo(bk0x, bk0y);
  ctx.quadraticCurveTo(bk1cpx, bk1cpy, bk1ex, bk1ey);
  ctx.quadraticCurveTo(bk2cpx, bk2cpy, bk2ex, bk2ey);
  ctx.strokeStyle = cordColor;
  ctx.lineWidth = cordWidth;
  ctx.stroke();

  // Now re-draw the over portions (where working cords cross each other)
  // The working cords cross at the center — draw the top-right portion over
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.05, cy - size * 0.08);
  ctx.lineTo(cx + hs * 0.7, cy - size * 0.22);
  ctx.strokeStyle = bg;
  ctx.lineWidth = gapW;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.05, cy - size * 0.08);
  ctx.lineTo(cx + hs * 0.7, cy - size * 0.22);
  ctx.strokeStyle = cordColor;
  ctx.lineWidth = cordWidth;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx + size * 0.05, cy + size * 0.08);
  ctx.lineTo(cx - hs * 0.7, cy + size * 0.22);
  ctx.strokeStyle = bg;
  ctx.lineWidth = gapW;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx + size * 0.05, cy + size * 0.08);
  ctx.lineTo(cx - hs * 0.7, cy + size * 0.22);
  ctx.strokeStyle = cordColor;
  ctx.lineWidth = cordWidth;
  ctx.stroke();
}

// scheme-mode: indexed
export const macrameMesh: PatternGenerator = {
  name: 'macrame-mesh',
  displayName: 'Macrame Square-Knot Mesh',
  description: 'Rows of square knots cinched into an open macrame net, paired working cords wrapping the core into a diamond lattice of knotted intersections.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const knotSpacing = getParam(options, paramDefs, 'knotSpacing') / granularity;
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, knotSpacing);

    const numCols = Math.ceil(width / knotSpacing) + 4;
    const numRows = Math.ceil(height / knotSpacing) + 4;

    // Staggered diamond grid: odd rows offset by half spacing
    for (let row = -2; row < numRows; row++) {
      for (let col = -2; col < numCols; col++) {
        const stagger = row % 2 === 0 ? 0 : knotSpacing / 2;
        const cx = col * knotSpacing + ox + stagger;
        const cy = row * knotSpacing + oy;
        if (cx < -knotSpacing || cx > width + knotSpacing || cy < -knotSpacing || cy > height + knotSpacing) continue;

        const colorIdx = ((row + col) % fgColors.length + fgColors.length) % fgColors.length;
        const cordColor = fgColors[colorIdx];

        // Draw connecting cords between knots (the net)
        ctx.beginPath();
        ctx.moveTo(cx, cy - knotSpacing * 0.4);
        ctx.lineTo(cx, cy + knotSpacing * 0.4);
        ctx.strokeStyle = cordColor;
        ctx.lineWidth = cordWidth;
        ctx.lineCap = 'round';
        ctx.stroke();

        drawSquareKnot(ctx, cx, cy, knotSpacing * 0.7, cordWidth, cordColor, bg);
      }
    }
  },
};
