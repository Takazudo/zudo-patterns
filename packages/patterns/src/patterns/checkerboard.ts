import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  {
    // Seed-picks which shuffled fg color becomes the check color (rng-choice).
    key: 'fgColorIndex',
    label: 'Check Color',
    type: 'select',
    options: [
      { value: 0, label: '1' },
      { value: 1, label: '2' },
      { value: 2, label: '3' },
      { value: 3, label: '4' },
      { value: 4, label: '5' },
      { value: 5, label: '6' },
      { value: 6, label: '7' },
    ],
    defaultValue: 0,
  },
];

/**
 * Classic 2-color checkerboard pattern.
 * Alternating squares in a regular grid using background and one foreground color.
 */
// scheme-mode: minimal-2
export const checkerboard: PatternGenerator = {
  name: 'checkerboard',
  displayName: 'Checkerboard',
  description: 'Classic alternating 2-color square grid pattern',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // At cellSize default (granularity=1) the offset vanishes (identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 3;
    const rows = Math.ceil(height / cellSize) + 3;

    ctx.fillStyle = fg;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        if ((row + col) % 2 === 0) {
          ctx.fillRect(col * cellSize + ox, row * cellSize + oy, cellSize, cellSize);
        }
      }
    }
  },
};
