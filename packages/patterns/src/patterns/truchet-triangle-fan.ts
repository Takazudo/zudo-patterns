import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'fillRatio',
    label: 'Fill Ratio',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.55,
  },
  granularityParam(),
];

/**
 * Triangle Truchet fan — each square tile is split by a diagonal and one half
 * is filled, with the diagonal oriented one of four ways, producing a fan of
 * triangular wedges that tessellate into larger path-like shapes.
 */
// scheme-mode: semantic — bg + triangle colors from fg pool
export const truchetTriangleFan: PatternGenerator = {
  name: 'truchet-triangle-fan',
  displayName: 'Truchet Triangle Fan',
  description: 'Triangle-split Truchet tiles forming a fan of wedges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const orient = Math.floor(rand() * 4);
        const drawIt = rand() < fillRatio;
        const color = fgColors[((row * 3 + col) % fgColors.length + fgColors.length) % fgColors.length];
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        if (!drawIt) continue;

        ctx.fillStyle = color;
        ctx.beginPath();
        // Four corners; pick a corner-anchored right triangle by orient.
        const corners = [
          [x, y],
          [x + cell, y],
          [x + cell, y + cell],
          [x, y + cell],
        ];
        const a = corners[orient];
        const b = corners[(orient + 1) % 4];
        const c = corners[(orient + 3) % 4];
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.lineTo(c[0], c[1]);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
