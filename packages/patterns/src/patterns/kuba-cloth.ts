import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Block Size',
    type: 'slider',
    min: 10,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    // Stroke weight of the interlocking maze lines as a fraction of cell.
    key: 'strokeWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.08,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.2,
    advanced: true,
  },
  // [rng-choice] fg palette rotation — shifts which color lands on each block.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Kuba cloth — Congolese raffia textile. A grid of square blocks each carrying
 * an interlocking maze / hook motif drawn in one of four rotations, producing
 * the characteristic woven labyrinth that fills the plane edge to edge.
 */
// scheme-mode: semantic — ground from bg, maze blocks from fg pool
export const kubaCloth: PatternGenerator = {
  name: 'kuba-cloth',
  displayName: 'Kuba Cloth',
  description: 'Raffia interlocking-maze geometric blocks in a woven grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(6, baseCell / granularity);
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = Math.max(1, cell * strokeWeight);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) {
          rand();
          rand();
          continue;
        }
        const rot = Math.floor(rand() * 4);
        const fillSel = Math.floor(rand() * fgColors.length);

        // block ground fill (alternating to read as a weave)
        ctx.fillStyle = pick(fillSel + colorOffset + ((r + c) % 2));
        ctx.fillRect(x, y, cell, cell);

        // interlocking maze motif drawn in cell-local coords with rotation
        ctx.save();
        ctx.translate(x + cell / 2, y + cell / 2);
        ctx.rotate((rot * Math.PI) / 2);
        ctx.translate(-cell / 2, -cell / 2);
        ctx.strokeStyle = pick(fillSel + colorOffset + 3);
        const m = cell * 0.18;
        ctx.beginPath();
        // hook / L maze stroke
        ctx.moveTo(m, cell - m);
        ctx.lineTo(m, m);
        ctx.lineTo(cell - m, m);
        ctx.moveTo(cell * 0.5, m);
        ctx.lineTo(cell * 0.5, cell * 0.55);
        ctx.lineTo(cell - m, cell * 0.55);
        ctx.stroke();
        ctx.restore();
      }
    }
  },
};
