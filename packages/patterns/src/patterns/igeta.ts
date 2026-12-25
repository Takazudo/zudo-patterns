import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    // Bar thickness as a fraction of the cell. hardcoded-const: was 0.28.
    key: 'barWidth',
    label: 'Bar Width',
    type: 'slider',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Igeta — the well-crib motif: two pairs of parallel bars crossing at right
 * angles to form the "#" frame of a traditional well head, tiled into a lattice
 * where each crib's bars over-extend past the crossings like notched timber.
 */
// scheme-mode: semantic — bg fill + well-crib bars cycled from fg pool
export const igeta: PatternGenerator = {
  name: 'igeta',
  displayName: 'Igeta',
  description: 'The well-crib motif — interlocking pairs of crossing bars forming the notched "#" frame of a traditional well head, tiled into a timber lattice.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const barW = cell * getParam(options, paramDefs, 'barWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Bars over-extend past the crossings (notched-timber look).
    const over = barW * 0.9;
    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) {
          idx++;
          continue;
        }
        // Two vertical bars + two horizontal bars inset from the cell edges.
        const inset = cell * 0.28;
        ctx.fillStyle = pick(idx);
        // verticals
        ctx.fillRect(x + inset - barW / 2, y - over, barW, cell + over * 2);
        ctx.fillRect(x + cell - inset - barW / 2, y - over, barW, cell + over * 2);
        // horizontals
        ctx.fillRect(x - over, y + inset - barW / 2, cell + over * 2, barW);
        ctx.fillRect(x - over, y + cell - inset - barW / 2, cell + over * 2, barW);
        idx++;
      }
    }
  },
};
