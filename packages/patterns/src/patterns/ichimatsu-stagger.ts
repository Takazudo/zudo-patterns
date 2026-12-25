import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  {
    // Per-row horizontal stagger as a fraction of a cell. The defining trait that
    // separates this from a plain checkerboard. was 0.5 (brick offset).
    key: 'stagger',
    label: 'Stagger',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    // Gap between filled tiles as a fraction of the cell. was 0.0.
    key: 'gap',
    label: 'Tile Gap',
    type: 'slider',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.06,
  },
  colorOffsetParam(),
];

/**
 * Ichimatsu-stagger — the ichimatsu checkerboard with a per-row horizontal
 * stagger, so the filled squares step sideways course-by-course like offset
 * stone paving rather than a rigid grid. Two alternating fg tones per row.
 */
// scheme-mode: semantic — bg fill + staggered ichimatsu tiles cycled from fg pool
export const ichimatsuStagger: PatternGenerator = {
  name: 'ichimatsu-stagger',
  displayName: 'Ichimatsu Stagger',
  description: 'A staggered ichimatsu checkerboard — filled squares stepping sideways course-by-course like offset stone paving, in two alternating tones per row.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const stagger = getParam(options, paramDefs, 'stagger');
    const gap = getParam(options, paramDefs, 'gap') * cell;
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const tile = cell - gap;

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      const shift = (row * stagger) % 1; // accumulating per-row stagger
      for (let col = -2; col < cols; col++) {
        // Checkerboard parity: only fill alternate cells.
        const filled = (row + col) % 2 === 0;
        const tone = rand() * 0.001; // unconditional rand() for PRNG stability
        const x = col * cell + shift * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) {
          idx++;
          continue;
        }
        if (filled) {
          ctx.fillStyle = pick(idx + (row % 2));
          ctx.fillRect(x + gap / 2 + tone, y + gap / 2, tile, tile);
        }
        idx++;
      }
    }
  },
};
