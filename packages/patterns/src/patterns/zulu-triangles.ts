import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Bead Size',
    type: 'slider',
    min: 8,
    max: 34,
    step: 1,
    defaultValue: 16,
  },
  {
    // Probability a cell splits into two triangles vs a solid diamond.
    key: 'splitBias',
    label: 'Split Bias',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  // [rng-choice] fg palette rotation — shifts which bead colors are in play.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Zulu triangles — Zulu beadwork. Square cells each filled with either a
 * solid color diamond or two opposed color triangles, packed into a grid of
 * bold flat color blocks reminiscent of beaded panels (isiZulu ubuhlalu).
 */
// scheme-mode: semantic — ground from bg, beadwork triangle blocks from fg pool
export const zuluTriangles: PatternGenerator = {
  name: 'zulu-triangles',
  displayName: 'Zulu Triangles',
  description: 'Bold triangles and diamonds in solid blocks of color, evoking the geometric look of traditional Zulu beadwork',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(6, baseCell / granularity);
    const splitBias = getParam(options, paramDefs, 'splitBias');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Anchor the bead grid about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". Square cell → one call. Per-cell rand() draws are unaffected (the
    // offset is added to screen x/y only). At granularity=1 the offsets vanish.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        const splitRoll = rand();
        const colSel = Math.floor(rand() * fgColors.length);
        const orient = Math.floor(rand() * 2);
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const cA = pick(colSel + colorOffset);
        const cB = pick(colSel + colorOffset + 3);

        if (splitRoll < splitBias) {
          // two opposed triangles split along a diagonal
          ctx.fillStyle = cA;
          ctx.beginPath();
          if (orient === 0) {
            ctx.moveTo(x, y);
            ctx.lineTo(x + cell, y);
            ctx.lineTo(x, y + cell);
          } else {
            ctx.moveTo(x + cell, y);
            ctx.lineTo(x + cell, y + cell);
            ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = cB;
          ctx.beginPath();
          if (orient === 0) {
            ctx.moveTo(x + cell, y);
            ctx.lineTo(x + cell, y + cell);
            ctx.lineTo(x, y + cell);
          } else {
            ctx.moveTo(x, y);
            ctx.lineTo(x + cell, y + cell);
            ctx.lineTo(x, y + cell);
          }
          ctx.closePath();
          ctx.fill();
        } else {
          // solid diamond on a ground square
          ctx.fillStyle = cB;
          ctx.fillRect(x, y, cell, cell);
          ctx.fillStyle = cA;
          ctx.beginPath();
          ctx.moveTo(x + cell / 2, y);
          ctx.lineTo(x + cell, y + cell / 2);
          ctx.lineTo(x + cell / 2, y + cell);
          ctx.lineTo(x, y + cell / 2);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
