import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 100,
    step: 2,
    defaultValue: 36,
  },
  {
    key: 'gap',
    label: 'Gap',
    type: 'slider',
    min: 0,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    // Seed-picks which shuffled fg color starts the cycling sequence (rng-choice).
    key: 'colorOffset',
    label: 'Color Offset',
    type: 'select',
    options: [
      { value: 0, label: '0' },
      { value: 1, label: '1' },
      { value: 2, label: '2' },
      { value: 3, label: '3' },
      { value: 4, label: '4' },
      { value: 5, label: '5' },
      { value: 6, label: '6' },
    ],
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Brick squares — half-drop offset square tiles arranged like brick courses.
 * Each row is offset by half a cell width, creating a staggered/brick-bond layout
 * with square tiles instead of rectangular bricks.
 */
// scheme-mode: semantic
export const brickSquares: PatternGenerator = {
  name: 'brick-squares',
  displayName: 'Brick Squares',
  description: 'Square tiles in a half-drop brick-bond offset layout',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const gapFraction = getParam(options, paramDefs, 'gap');
    const gap = cellSize * gapFraction;
    const tileSize = cellSize - gap;
    // colorOffset shifts the color cycling sequence; seed-picked by default
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // The per-row half-cell brick offset is unchanged; only the base origin shifts.
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      // Half-drop offset: odd rows shift right by half a cell (brick bond — unchanged)
      const offsetX = (row % 2 === 0) ? 0 : cellSize / 2;
      const y = row * cellSize + oy + gap / 2;

      for (let col = -2; col < cols; col++) {
        const x = col * cellSize + ox + offsetX + gap / 2;

        // Skip if fully off-screen
        if (x + tileSize < 0 || x > width || y + tileSize < 0 || y > height) continue;

        // Cycle through fg colors for subtle variation
        const colorIdx = wrapIndex(row * 7 + col * 3 + colorOffset, fgColors.length);
        ctx.fillStyle = fgColors[colorIdx];
        ctx.fillRect(x, y, tileSize, tileSize);
      }
    }
  },
};
