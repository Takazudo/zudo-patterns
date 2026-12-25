import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'stitchCount',
    label: 'Stitches Per Block',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'flipChance',
    label: 'Diagonal Flip Chance',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Phulkari Bagh — Punjabi "garden" embroidery: a dense field of square
 * blocks each filled with parallel diagonal satin stitches. Adjacent blocks
 * flip diagonal direction, producing the shimmering chevron-grid of a bagh.
 */
// scheme-mode: semantic — block stitch colors from fg pool
export const phulkariBagh: PatternGenerator = {
  name: 'phulkari-bagh',
  displayName: 'Phulkari Bagh',
  description: 'Grid of blocks filled with flipped diagonal satin stitches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const stitchCount = getParam(options, paramDefs, 'stitchCount');
    const flipChance = getParam(options, paramDefs, 'flipChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'butt';
    const lw = Math.max(0.7, cell / stitchCount * 0.55);
    ctx.lineWidth = lw;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        const flip = rand() < flipChance;
        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        const color = fgColors[((row * 3 + col * 7) % fgColors.length + fgColors.length) % fgColors.length];
        ctx.strokeStyle = color;

        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, y0, cell, cell);
        ctx.clip();
        // Parallel diagonal satin stitches across the block.
        const gap = cell / stitchCount;
        for (let i = -stitchCount; i <= stitchCount * 2; i++) {
          const off = i * gap;
          ctx.beginPath();
          if (flip) {
            ctx.moveTo(x0 + off, y0);
            ctx.lineTo(x0 + off + cell, y0 + cell);
          } else {
            ctx.moveTo(x0 + off, y0 + cell);
            ctx.lineTo(x0 + off + cell, y0);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  },
};
