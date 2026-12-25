import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

// Fg color indices as select options (7 colors).
const FG_COLOR_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'dotSize',
    label: 'Dot Size',
    type: 'slider',
    min: 0,
    max: 3,
    step: 0.25,
    defaultValue: 1.2,
  },
  {
    // Loop line color index into fgColors. Originally drawn once via
    // fgColors[floor(rand()*len)] (kolam-sikku.ts:71).
    key: 'lineColorIndex',
    label: 'Line Color',
    type: 'select',
    options: FG_COLOR_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
  {
    // Dot (pulli) color index into fgColors, offset from line color.
    // Originally (floor(rand()*len) + 1) % len (kolam-sikku.ts:72).
    key: 'dotColorIndex',
    label: 'Dot Color',
    type: 'select',
    options: FG_COLOR_OPTIONS,
    defaultValue: 1,
    advanced: true,
  },
  {
    // Loop stroke width as a fraction of cell size. Hardcoded at cell*0.16 (kolam-sikku.ts:99).
    key: 'strokeWidthRatio',
    label: 'Stroke Width Ratio',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
    advanced: true,
  },
];

/**
 * Kolam (sikku) — a single self-avoiding closed loop that weaves around a
 * lattice of dots (pulli), never crossing itself and never lifting the line.
 *
 * Rather than searching for a self-avoiding walk (which risks a hang at small
 * canvas sizes), the loop is built constructively as a Hamiltonian cycle over
 * the cell grid (boustrophedon serpentine + a return column). It is
 * self-avoiding by construction, closes into exactly one loop, and is
 * O(cells) with no bounded search needed. Corners are rounded for the
 * characteristic flowing kolam curve.
 */
// scheme-mode: semantic — bg fill + single looping line + dots, both from fg pool
export const kolamSikku: PatternGenerator = {
  name: 'kolam-sikku',
  displayName: 'Kolam Sikku',
  description: 'A single unbroken line that loops gracefully around a grid of dots, in the style of South Indian kolam floor art',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(4, baseCell);
    const dotR = getParam(options, paramDefs, 'dotSize') * Math.max(0.4, cell * 0.06);

    // Grid of cells; the loop walks cell centers. Force an even row count so
    // the serpentine cycle returns cleanly to the start column.
    let rows = Math.max(2, Math.ceil(height / cell) + 1);
    if (rows % 2 !== 0) rows += 1;
    const cols = Math.max(2, Math.ceil(width / cell) + 1);

    // Center the grid in the canvas.
    const gridW = (cols - 1) * cell;
    const gridH = (rows - 1) * cell;
    const ox = (width - gridW) / 2;
    const oy = (height - gridH) / 2;

    const cx = (c: number): number => ox + c * cell;
    const cy = (r: number): number => oy + r * cell;

    const strokeWidthRatio = getParam(options, paramDefs, 'strokeWidthRatio');

    // Line and dot colors: seed-randomized via select params (replace direct rand() draws).
    const lineColorIndex = Math.round(getParam(options, paramDefs, 'lineColorIndex')) % fgColors.length;
    const dotColorIndex = Math.round(getParam(options, paramDefs, 'dotColorIndex')) % fgColors.length;
    const lineColor = fgColors[lineColorIndex];
    const dotColor = fgColors[dotColorIndex];

    // Build the Hamiltonian cycle path as an ordered list of cell coords.
    // Top row left->right; serpentine the body within columns 1..cols-1;
    // then descend to bottom of column 0 and run straight up column 0 back
    // to the start — closing the single loop.
    const path: Array<[number, number]> = [];

    // Top row, all columns, left -> right.
    for (let c = 0; c < cols; c++) path.push([0, c]);

    // Body rows 1..rows-1, serpentine within columns cols-1 .. 1.
    for (let r = 1; r < rows; r++) {
      if (r % 2 === 1) {
        // moving down-then-left: traverse columns cols-1 -> 1
        for (let c = cols - 1; c >= 1; c--) path.push([r, c]);
      } else {
        // traverse columns 1 -> cols-1
        for (let c = 1; c < cols; c++) path.push([r, c]);
      }
    }

    // Return up column 0 from the bottom back toward the top (closing loop).
    for (let r = rows - 1; r >= 1; r--) path.push([r, 0]);

    // Stroke the loop with rounded corners (quadratic through midpoints).
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = Math.max(1, cell * strokeWidthRatio);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const n = path.length;
    ctx.beginPath();
    // Start at the midpoint of the last->first edge so the rounded path is closed.
    const startMx = (cx(path[n - 1][1]) + cx(path[0][1])) / 2;
    const startMy = (cy(path[n - 1][0]) + cy(path[0][0])) / 2;
    ctx.moveTo(startMx, startMy);
    for (let i = 0; i < n; i++) {
      const cur = path[i];
      const nxt = path[(i + 1) % n];
      const px = cx(cur[1]);
      const py = cy(cur[0]);
      const mx = (cx(cur[1]) + cx(nxt[1])) / 2;
      const my = (cy(cur[0]) + cy(nxt[0])) / 2;
      ctx.quadraticCurveTo(px, py, mx, my);
    }
    ctx.closePath();
    ctx.stroke();

    // Scatter the pulli (dots) at every cell center.
    if (dotR > 0.2) {
      ctx.fillStyle = dotColor;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          ctx.beginPath();
          ctx.arc(cx(c), cy(r), dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
