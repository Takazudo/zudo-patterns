import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Mesh Size',
    min: 18,
    max: 90,
    step: 2,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'knotSize',
    label: 'Knot Size',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Macramé mesh — the diagonal diamond net of square-knot macramé: cords run on
 * both diagonals meeting at square knots at each lattice node. Knot squares are
 * drawn on top of the cords to fake the bulky over-under macramé junction.
 */
// scheme-mode: semantic — bg + cord/knot colors from fg pool
export const macrameSquareMesh: PatternGenerator = {
  name: 'macrame-square-mesh',
  displayName: 'Macramé Mesh',
  description: 'Diagonal diamond net of square-knot macramé cords',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const knotSize = getParam(options, paramDefs, 'knotSize') / granularity;
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';

    const cordColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const knotColor = fgColors[(fgColors.indexOf(cordColor) + 2) % fgColors.length];

    // Diagonal cords forming the diamond net.
    ctx.strokeStyle = cordColor;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellSize + ox;
        const y = row * cellSize + oy;
        if (x < -cellSize || x > width + cellSize || y < -cellSize || y > height + cellSize) continue;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + cellSize, y + cellSize);
        ctx.moveTo(x + cellSize, y);
        ctx.lineTo(x, y + cellSize);
        ctx.stroke();
      }
    }

    // Square knots at every node, drawn on top of the cords.
    ctx.fillStyle = knotColor;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellSize + ox;
        const y = row * cellSize + oy;
        if (x < -cellSize || x > width + cellSize || y < -cellSize || y > height + cellSize) continue;
        ctx.fillRect(x - knotSize / 2, y - knotSize / 2, knotSize, knotSize);
      }
    }
  },
};
