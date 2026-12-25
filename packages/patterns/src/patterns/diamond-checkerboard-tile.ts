import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * Diamond checkerboard — a diagonally-rotated checkerboard: square cells
 * tinted in a two-tone checker, each filled with an inscribed diamond so
 * the board reads as a field of alternating-tone diamonds.
 */
// scheme-mode: semantic — bg + two-tone checker diamonds from fg pool
export const diamondCheckerboardTile: PatternGenerator = {
  name: 'diamond-checkerboard-tile',
  displayName: 'Diamond Checkerboard Tile',
  description: 'Two-tone diagonal checkerboard of inscribed diamonds',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / divisions) / granularity;
    const half = cell / 2;

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Two checker tones — rand() consumed unconditionally.
    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = Math.floor(rand() * fgColors.length);
    const toneA = fgColors[aIdx % fgColors.length];
    const toneB = fgColors[(bIdx + 1) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + half + ox;
        const cy = row * cell + half + oy;
        const checker = (col + row) & 1;
        ctx.fillStyle = checker ? toneA : toneB;
        ctx.beginPath();
        ctx.moveTo(cx, cy - half);
        ctx.lineTo(cx + half, cy);
        ctx.lineTo(cx, cy + half);
        ctx.lineTo(cx - half, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
