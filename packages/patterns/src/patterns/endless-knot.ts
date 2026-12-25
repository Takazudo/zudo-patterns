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
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'gridSize',
    label: 'Grid Size',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
];

/**
 * Draw the Tibetan endless knot (ashtamangala) as an orthogonal weave per tile.
 * The knot is a closed single cord woven through a lattice with alternating over/under crossings.
 */
function drawEndlessKnot(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  cellSize: number,
  gridN: number,
  strandColor: string,
  bg: string,
  strandWidth: number,
): void {
  const step = cellSize / gridN;
  const gapW = strandWidth + 3;

  // Draw horizontal strands (even rows)
  const hStrands: Array<{ x1: number; y1: number; x2: number; y2: number; over: boolean }> = [];
  const vStrands: Array<{ x1: number; y1: number; x2: number; y2: number; over: boolean }> = [];

  for (let row = 0; row <= gridN; row++) {
    const y = oy + row * step;
    for (let col = 0; col < gridN; col++) {
      const x1 = ox + col * step;
      const x2 = ox + (col + 1) * step;
      // Alternate over/under by (row + col) parity
      const over = (row + col) % 2 === 0;
      hStrands.push({ x1, y1: y, x2, y2: y, over });
    }
  }

  for (let col = 0; col <= gridN; col++) {
    const x = ox + col * step;
    for (let row = 0; row < gridN; row++) {
      const y1 = oy + row * step;
      const y2 = oy + (row + 1) * step;
      // Vertical is over when horizontal is under
      const over = (row + col) % 2 === 1;
      vStrands.push({ x1: x, y1, x2: x, y2, over });
    }
  }

  // Draw under strands
  ctx.lineCap = 'butt';
  for (const s of [...hStrands, ...vStrands]) {
    if (s.over) continue;
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.strokeStyle = strandColor;
    ctx.lineWidth = strandWidth;
    ctx.stroke();
  }

  // Draw over strands with gap
  for (const s of [...hStrands, ...vStrands]) {
    if (!s.over) continue;
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.strokeStyle = bg;
    ctx.lineWidth = gapW;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.strokeStyle = strandColor;
    ctx.lineWidth = strandWidth;
    ctx.stroke();
  }
}

// scheme-mode: minimal-2
export const endlessKnot: PatternGenerator = {
  name: 'endless-knot',
  displayName: 'Endless Knot Lattice',
  description: 'The auspicious eternal knot of right-angle interlacing, a single unbroken closed cord woven through a tidy lattice of over-and-under square crossings.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strandWidth = getParam(options, paramDefs, 'strandWidth') / granularity;
    const gridN = Math.max(2, Math.round(getParam(options, paramDefs, 'gridSize')));

    const strandColor = fgColors[0 % fgColors.length];
    const cellSize = Math.max(20, 80 / granularity);
    const { ox: gridOx, oy: gridOy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const ox = col * cellSize + gridOx;
        const oy = row * cellSize + gridOy;
        if (ox > width + cellSize || oy > height + cellSize) continue;
        drawEndlessKnot(ctx, ox, oy, cellSize, gridN, strandColor, bg, strandWidth);
      }
    }
  },
};
