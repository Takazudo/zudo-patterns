import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of brick columns across the canvas at granularity 1.
  { type: 'slider', key: 'columns', label: 'Columns', min: 4, max: 24, step: 1, defaultValue: 10 },
  // Aspect ratio (length / width) of each herringbone brick.
  { type: 'slider', key: 'brickRatio', label: 'Brick Ratio', min: 2, max: 6, step: 0.5, defaultValue: 3 },
  // Granularity scales the brick size (tiling).
  granularityParam({ label: 'Brick Size' }),
];

/**
 * Herringbone Zigzag Weave — interlocking diagonal bricks alternating +45/-45,
 * producing the classic herringbone V-column zigzag of parquet flooring and tweed.
 */
// scheme-mode: semantic — bg + alternating fg bricks
export const herringboneZigzagWeave: PatternGenerator = {
  name: 'herringbone-zigzag-weave',
  displayName: 'Herringbone Zigzag Weave',
  description: 'Interlocking diagonal bricks forming a herringbone zigzag weave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const brickRatio = getParam(options, paramDefs, 'brickRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const unit = ((Math.max(width, height) / columns) * granularity) / 2;
    const brickLen = unit * brickRatio;
    const cell = unit + brickLen / 2; // herringbone repeat block
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineWidth = Math.max(1, unit * 0.7);
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const bx = col * cell + ox;
        const by = row * cell + oy;
        const upright = (((col + row) % 2) + 2) % 2 === 0;
        ctx.strokeStyle = fgColors[(pick + col + row + 1000) % fgColors.length];
        ctx.beginPath();
        if (upright) {
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + brickLen * 0.7071, by + brickLen * 0.7071);
        } else {
          ctx.moveTo(bx + cell, by);
          ctx.lineTo(bx + cell - brickLen * 0.7071, by + brickLen * 0.7071);
        }
        ctx.stroke();
      }
    }
  },
};
