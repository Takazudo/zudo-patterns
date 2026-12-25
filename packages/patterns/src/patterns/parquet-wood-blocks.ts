import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'planks',
    label: 'Planks per Square',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'grainContrast',
    label: 'Grain Contrast',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.18,
  },
];

/**
 * Parquet wood blocks — square parquet tiles, each filled with parallel planks,
 * the plank direction rotating 90° between adjacent squares (the classic
 * herringbone-square parquet floor). Per-plank tint mimics wood grain.
 */
// scheme-mode: semantic — bg = seam, fgColors = wood tints
export const parquetWoodBlocks: PatternGenerator = {
  name: 'parquet-wood-blocks',
  displayName: 'Parquet Wood Blocks',
  description: 'Square parquet tiles of planks alternating direction',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const planks = Math.max(3, Math.round(getParam(options, paramDefs, 'planks')));
    const grainContrast = getParam(options, paramDefs, 'grainContrast');

    const square = Math.max(16, Math.min(width, height) / 5 / granularity);
    const plankW = square / planks;

    const { ox, oy } = centeredGridOrigin(width, height, square);
    const cols = Math.ceil(width / square) + 4;
    const rows = Math.ceil(height / square) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * square + ox;
        const y = row * square + oy;
        const horizontal = (row + col) % 2 === 0;
        const tint = rand();
        const baseIdx = Math.floor(tint * fgColors.length);
        if (x > width + square || y > height + square) continue;
        for (let p = 0; p < planks; p++) {
          const wobble = ((p % 2) - 0.5) * 2 * grainContrast;
          ctx.fillStyle = darken(fgColors[(baseIdx + (p % 3)) % fgColors.length], 1 - Math.abs(wobble));
          if (horizontal) {
            ctx.fillRect(x, y + p * plankW, square, plankW - 0.5);
          } else {
            ctx.fillRect(x + p * plankW, y, plankW - 0.5, square);
          }
        }
      }
    }
  },
};
