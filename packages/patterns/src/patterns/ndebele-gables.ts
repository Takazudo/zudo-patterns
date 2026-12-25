import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Gable Size',
    type: 'slider',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    key: 'outlineWeight',
    label: 'Outline Weight',
    type: 'slider',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.09,
    advanced: true,
  },
  {
    // [hardcoded-const] Number of gable shape variants in the random pool (triangle,
    // stepped block, chevron band, diamond). Higher = more varied grid.
    key: 'shapeVariety',
    label: 'Shape Variety',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 4,
  },
  // [rng-choice] fg palette rotation — shifts the outline and fill color cycle.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Ndebele gables — South African Ndebele house painting. Rows of bold,
 * black-outlined geometric gable shapes (stepped triangles, rectangles,
 * chevrons) in flat saturated fills, each cell heavily outlined.
 */
// scheme-mode: semantic — ground from bg, outlined gable shapes from fg pool
export const ndebeleGables: PatternGenerator = {
  name: 'ndebele-gables',
  displayName: 'Ndebele Gables',
  description: 'Bold outlined geometric gable shapes in rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(6, baseCell / granularity);
    const outlineWeight = getParam(options, paramDefs, 'outlineWeight');
    const shapeVariety = Math.max(1, Math.round(getParam(options, paramDefs, 'shapeVariety')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];
    const outline = pick(colorOffset);

    ctx.lineJoin = 'miter';
    ctx.lineWidth = Math.max(1.5, cell * outlineWeight);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) {
          rand();
          rand();
          continue;
        }
        const shape = Math.floor(rand() * shapeVariety);
        const colSel = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = pick(colSel + colorOffset + 1);
        ctx.strokeStyle = outline;

        ctx.beginPath();
        switch (shape) {
          case 0: // upward gable (triangle)
            ctx.moveTo(x, y + cell);
            ctx.lineTo(x + cell / 2, y);
            ctx.lineTo(x + cell, y + cell);
            ctx.closePath();
            break;
          case 1: // stepped block
            ctx.rect(x + cell * 0.1, y + cell * 0.1, cell * 0.8, cell * 0.8);
            break;
          case 2: // chevron band
            ctx.moveTo(x, y + cell * 0.6);
            ctx.lineTo(x + cell / 2, y + cell * 0.2);
            ctx.lineTo(x + cell, y + cell * 0.6);
            ctx.lineTo(x + cell, y + cell);
            ctx.lineTo(x + cell / 2, y + cell * 0.6);
            ctx.lineTo(x, y + cell);
            ctx.closePath();
            break;
          default: // diamond gable
            ctx.moveTo(x + cell / 2, y);
            ctx.lineTo(x + cell, y + cell / 2);
            ctx.lineTo(x + cell / 2, y + cell);
            ctx.lineTo(x, y + cell / 2);
            ctx.closePath();
            break;
        }
        ctx.fill();
        ctx.stroke();
      }
    }
  },
};
