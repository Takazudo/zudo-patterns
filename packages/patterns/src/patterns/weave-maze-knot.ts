import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.26,
  },
  {
    type: 'slider',
    key: 'gapWidth',
    label: 'Gap Width',
    min: 1.2,
    max: 3,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Weave-maze knot — horizontal and vertical strands cross every cell, but each
 * crossing renders one strand passing OVER the other (drawn last) with the
 * under-strand interrupted by a background gap, producing a woven Celtic-knot
 * lattice. Over/under choice alternates by parity plus a per-cell seed flip.
 */
// scheme-mode: semantic — bg + strand colors from fg pool
export const weaveMazeKnot: PatternGenerator = {
  name: 'weave-maze-knot',
  displayName: 'Weave Maze Knot',
  description: 'Over-under woven strand lattice forming a knotwork maze',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const strandWidthFrac = getParam(options, paramDefs, 'strandWidth');
    const gapWidth = getParam(options, paramDefs, 'gapWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const sw = Math.max(1, cell * strandWidthFrac);
    ctx.lineCap = 'butt';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const px = x + cell / 2;
        const py = y + cell / 2;
        // Over/under choice: parity XOR a per-cell seed flip (always drawn).
        const flip = rand() < 0.5;
        const hOver = ((col + row) % 2 === 0) !== flip;
        const hColor = fgColors[((row * 3 + col) % fgColors.length + fgColors.length) % fgColors.length];
        const vColor = fgColors[((row * 3 + col + 1) % fgColors.length + fgColors.length) % fgColors.length];
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const half = cell / 2;
        const gap = sw * gapWidth;
        const drawH = () => {
          ctx.strokeStyle = hColor;
          ctx.lineWidth = sw;
          ctx.beginPath();
          ctx.moveTo(x, py);
          ctx.lineTo(x + cell, py);
          ctx.stroke();
        };
        const drawV = () => {
          ctx.strokeStyle = vColor;
          ctx.lineWidth = sw;
          ctx.beginPath();
          ctx.moveTo(px, y);
          ctx.lineTo(px, y + cell);
          ctx.stroke();
        };
        // Erase a gap in the under-strand at the crossing, then redraw over-strand.
        if (hOver) {
          drawV();
          ctx.strokeStyle = bg;
          ctx.lineWidth = sw + gap;
          ctx.beginPath();
          ctx.moveTo(px - half, py);
          ctx.lineTo(px + half, py);
          ctx.stroke();
          drawH();
        } else {
          drawH();
          ctx.strokeStyle = bg;
          ctx.lineWidth = sw + gap;
          ctx.beginPath();
          ctx.moveTo(px, py - half);
          ctx.lineTo(px, py + half);
          ctx.stroke();
          drawV();
        }
      }
    }
  },
};
