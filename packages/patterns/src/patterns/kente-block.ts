import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'stripWidth',
    label: 'Strip Width',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    // Number of warp stripes bundled into one woven block before a weft break.
    key: 'blockSpan',
    label: 'Block Span',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  // [rng-choice] fg palette rotation — shifts which pair of warp colors starts the cycle.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Kente block — Ghanaian strip-weave. Narrow vertical warp stripes of
 * alternating color are bundled into rectangular blocks; periodic horizontal
 * weft breaks rotate the warp colors, producing the staggered woven-block grid.
 */
// scheme-mode: semantic — ground from bg, alternating warp stripe blocks from fg pool
export const kenteBlock: PatternGenerator = {
  name: 'kente-block',
  displayName: 'Kente Block',
  description: 'Bold kente-style blocks of alternating colored stripes punctuated by crosswise color breaks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseStrip = Math.max(width, height) / getParam(options, paramDefs, 'stripWidth');
    const strip = Math.max(3, baseStrip / granularity);
    const blockSpan = getParam(options, paramDefs, 'blockSpan');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // a woven block is blockSpan strips wide and one block-row tall
    const blockW = strip * blockSpan;
    const blockH = blockW; // square woven blocks

    const blockCols = Math.ceil(width / blockW) + 4;
    const blockRows = Math.ceil(height / blockH) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, blockW);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    for (let br = -2; br < blockRows; br++) {
      const by = br * blockH + oy;
      for (let bc = -2; bc < blockCols; bc++) {
        const bx = bc * blockW + ox;
        if (bx < -blockW || bx > width + blockW || by < -blockH || by > height + blockH) {
          rand();
          continue;
        }
        // per-block color-pair rotation + orientation, consumed unconditionally
        const rot = rand();
        const colA = pick(br + bc + colorOffset);
        const colB = pick(br + bc + colorOffset + 2);
        // alternate orientation per block so adjacent blocks read as warp/weft
        const horizontal = (br + bc) % 2 === (rot < 0.5 ? 0 : 1);

        for (let k = 0; k < blockSpan; k++) {
          ctx.fillStyle = k % 2 === 0 ? colA : colB;
          if (horizontal) {
            // weft-oriented: horizontal stripes within the block
            ctx.fillRect(bx, by + k * strip, blockW, strip);
          } else {
            // warp-oriented: vertical stripes within the block
            ctx.fillRect(bx + k * strip, by, strip, blockH);
          }
        }
      }
    }
  },
};
