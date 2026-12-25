import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'strips',
    label: 'Strips per Block',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 5,
    step: 0.5,
    defaultValue: 1.5,
  },
];

/**
 * Basketweave tile blocks — square blocks each made of N parallel strips, with
 * horizontal and vertical blocks alternating like a checkerboard so the weave
 * appears to over-and-under itself. A classic floor-tile and parquet bond.
 */
// scheme-mode: semantic — bg = grout, fgColors = strip tints
export const basketweaveTileBlocks: PatternGenerator = {
  name: 'basketweave-tile-blocks',
  displayName: 'Basketweave Tile Blocks',
  description: 'Alternating horizontal and vertical strip blocks woven like a basket',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strips = Math.max(2, Math.round(getParam(options, paramDefs, 'strips')));
    const groutWidth = getParam(options, paramDefs, 'groutWidth');

    const block = Math.max(12, Math.min(width, height) / 6 / granularity);
    const stripW = block / strips;

    const { ox, oy } = centeredGridOrigin(width, height, block);
    const cols = Math.ceil(width / block) + 4;
    const rows = Math.ceil(height / block) + 4;

    const g = groutWidth / 2;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * block + ox;
        const y = row * block + oy;
        const horizontal = (row + col) % 2 === 0;
        const tint = rand();
        const baseIdx = Math.floor(tint * fgColors.length);
        if (x > width + block || y > height + block) continue;
        for (let s = 0; s < strips; s++) {
          ctx.fillStyle = darken(
            fgColors[(baseIdx + s) % fgColors.length],
            0.82 + ((s / strips) * 0.3),
          );
          if (horizontal) {
            ctx.fillRect(x + g, y + s * stripW + g, block - groutWidth, stripW - groutWidth);
          } else {
            ctx.fillRect(x + s * stripW + g, y + g, stripW - groutWidth, block - groutWidth);
          }
        }
      }
    }
  },
};
