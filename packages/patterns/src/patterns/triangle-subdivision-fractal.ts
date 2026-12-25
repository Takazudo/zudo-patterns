import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellDivisions',
    label: 'Cell Divisions',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    // Recursion depth of the Sierpinski-style subdivision inside each macro triangle.
    key: 'subdivideDepth',
    label: 'Subdivide Depth',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    // Probability that the central (inverted) sub-triangle is carved out (left as bg)
    // versus filled — controls how lacy/dense the fractal reads.
    key: 'carveChance',
    label: 'Carve Chance',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Triangle Subdivision Fractal — a grid of equilateral triangles, each one
 * recursively subdivided Sierpinski-style. Every macro triangle splits into
 * four sub-triangles per level; the central inverted sub-triangle is randomly
 * carved out (bg) or filled, producing a lacy nested-triangle fractal lattice.
 */
// scheme-mode: semantic — bg + recursive sub-triangle fills from fg pool
export const triangleSubdivisionFractal: PatternGenerator = {
  name: 'triangle-subdivision-fractal',
  displayName: 'Triangle Subdivision Fractal',
  description:
    'Equilateral triangle grid where each tile recursively subdivides Sierpinski-style, carving out central sub-triangles into a lacy nested fractal',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'cellDivisions')));
    const depth = Math.max(1, Math.round(getParam(options, paramDefs, 'subdivideDepth')));
    const carveChance = getParam(options, paramDefs, 'carveChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const triW = Math.max(width, height) / cellDivisions / granularity;
    const triH = (triW * Math.sqrt(3)) / 2;

    const cols = Math.ceil(width / triW) + 4;
    const rows = Math.ceil(height / triH) + 4;

    // Recursively fill a triangle: split into 4, fill the 3 corner sub-triangles,
    // and either fill or carve (leave bg) the central inverted one.
    const drawTri = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      cx: number,
      cy: number,
      level: number,
      color: string,
      carve: boolean,
    ): void => {
      if (level <= 0) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.lineTo(cx, cy);
        ctx.closePath();
        ctx.fill();
        return;
      }

      const mabx = (ax + bx) / 2;
      const maby = (ay + by) / 2;
      const mbcx = (bx + cx) / 2;
      const mbcy = (by + cy) / 2;
      const macx = (ax + cx) / 2;
      const macy = (ay + cy) / 2;

      drawTri(ax, ay, mabx, maby, macx, macy, level - 1, color, carve);
      drawTri(mabx, maby, bx, by, mbcx, mbcy, level - 1, color, carve);
      drawTri(macx, macy, mbcx, mbcy, cx, cy, level - 1, color, carve);

      // Central inverted sub-triangle: filled when not carved.
      if (!carve) {
        drawTri(mabx, maby, mbcx, mbcy, macx, macy, level - 1, color, carve);
      }
    };

    let colorIdx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * triW + (row % 2 !== 0 ? triW / 2 : 0);
        const y = row * triH;

        // Pull rand() unconditionally for PRNG stability.
        const carveRoll = rand();
        const tint = fgColors[colorIdx % fgColors.length];
        colorIdx++;

        if (x < -triW * 2 || x > width + triW * 2 || y < -triH * 2 || y > height + triH * 2) {
          continue;
        }

        const carve = carveRoll < carveChance;

        // Two interlocking triangles per cell (upward + downward) tile the plane.
        // Upward triangle.
        drawTri(x, y + triH, x + triW / 2, y, x + triW, y + triH, depth, tint, carve);
        // Downward triangle (shares the top edge of the next row).
        const tint2 = fgColors[(colorIdx + 1) % fgColors.length];
        drawTri(x + triW / 2, y, x + triW * 1.5, y, x + triW, y + triH, depth, tint2, carve);
      }
    }
  },
};
