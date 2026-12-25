import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 20,
    max: 130,
    step: 1,
    defaultValue: 56,
  },
  {
    // Amplitude of the interlocking bump/notch on each cell edge — the Escher
    // signature where a protrusion on one tile is the bite out of its neighbour.
    type: 'slider',
    key: 'interlock',
    label: 'Interlock',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.26,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Edge Width',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Escher-like interlocking tiles — a square-lattice tessellation where each tile's
 * right/bottom edge bulges out by exactly the bite taken from its left/top edge,
 * so identical tiles interlock seamlessly (the classic Escher "translation" tiling
 * construction). A checkerboard of palette colors makes the interlock legible.
 */
// scheme-mode: semantic
export const escherInterlockTiles: PatternGenerator = {
  name: 'escher-interlock-tiles',
  displayName: 'Escher Interlock Tiles',
  description: 'Interlocking square tiles with matching bump/notch edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const interlock = getParam(options, paramDefs, 'interlock');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;
    const b = cellSize * interlock; // bump magnitude

    // Build one interlocking tile outline at (x,y). The right and bottom edges
    // protrude by +b; the left and top edges are notched by +b so a translated
    // copy nests exactly into this one.
    const tilePath = (x: number, y: number) => {
      const s = cellSize;
      const m = s * 0.5;
      ctx.beginPath();
      // Top edge (left→right): notch inward (down by b) at the midpoint.
      ctx.moveTo(x, y);
      ctx.lineTo(x + m - b, y);
      ctx.lineTo(x + m, y + b);
      ctx.lineTo(x + m + b, y);
      ctx.lineTo(x + s, y);
      // Right edge (top→bottom): bump outward (right by b) at the midpoint.
      ctx.lineTo(x + s, y + m - b);
      ctx.lineTo(x + s + b, y + m);
      ctx.lineTo(x + s, y + m + b);
      ctx.lineTo(x + s, y + s);
      // Bottom edge (right→left): bump outward (down by b) at the midpoint.
      ctx.lineTo(x + m + b, y + s);
      ctx.lineTo(x + m, y + s + b);
      ctx.lineTo(x + m - b, y + s);
      ctx.lineTo(x, y + s);
      // Left edge (bottom→top): notch inward (right by b) at the midpoint.
      ctx.lineTo(x, y + m + b);
      ctx.lineTo(x + b, y + m);
      ctx.lineTo(x, y + m - b);
      ctx.closePath();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellSize + ox;
        const y = row * cellSize + oy;
        if (x < -cellSize * 2 || x > width + cellSize || y < -cellSize * 2 || y > height + cellSize) {
          rand();
          continue;
        }
        const pick = Math.floor(rand() * fgColors.length);
        const checker = ((row + col) % 2 + 2) % 2;
        tilePath(x, y);
        ctx.fillStyle = fgColors[(pick + colorOffset + checker) % fgColors.length];
        ctx.fill();
        if (lineWidth > 0) {
          ctx.strokeStyle = fgColors[(pick + colorOffset + 4) % fgColors.length];
          ctx.stroke();
        }
      }
    }
  },
};
