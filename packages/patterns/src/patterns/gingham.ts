import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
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
    key: 'alpha',
    label: 'Band Alpha',
    type: 'slider',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    // Seed-picks which shuffled fg color becomes the band color (rng-choice).
    key: 'fgColorIndex',
    label: 'Band Color',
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
    advanced: true,
  },
];

/**
 * Gingham check pattern — two translucent crossed bands create a woven look.
 * Vertical and horizontal semi-transparent stripes overlap to produce 3 tonal areas.
 */
// scheme-mode: minimal-2
export const gingham: PatternGenerator = {
  name: 'gingham',
  displayName: 'Gingham',
  description: 'Woven check with two translucent crossed bands on a plain background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const alpha = getParam(options, paramDefs, 'alpha');
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    // Draw vertical stripes (every other column)
    const cols = Math.ceil(width / cellSize) + 3;
    const rows = Math.ceil(height / cellSize) + 3;

    ctx.fillStyle = withAlpha(fg, alpha);

    // Vertical bands — every other cell column
    for (let col = -2; col < cols; col++) {
      if (col % 2 === 0) {
        ctx.fillRect(col * cellSize + ox, 0, cellSize, height);
      }
    }

    // Horizontal bands — every other cell row
    for (let row = -2; row < rows; row++) {
      if (row % 2 === 0) {
        ctx.fillRect(0, row * cellSize + oy, width, cellSize);
      }
    }
  },
};
