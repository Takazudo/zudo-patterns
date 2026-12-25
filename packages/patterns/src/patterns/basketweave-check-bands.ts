import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Weave Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    // Number of paired threads per over/under block in the basketweave.
    key: 'groupSize',
    label: 'Thread Group',
    type: 'slider',
    min: 2,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Basketweave check — grouped warp/weft bands that alternate over-under in
 * blocks, like a woven basket. Translucent block bands cross so the "under"
 * cells show the perpendicular thread darker. Built from overlapping bands.
 */
// scheme-mode: semantic — two thread colors woven in blocks
export const basketweaveCheckBands: PatternGenerator = {
  name: 'basketweave-check-bands',
  displayName: 'Basketweave Check Bands',
  description: 'Grouped over-under woven bands forming a basketweave check',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const groupSize = Math.max(2, Math.round(getParam(options, paramDefs, 'groupSize')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const block = cell * groupSize;
    const warpColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const weftColor = fgColors[(Math.floor(rand() * fgColors.length) + 1) % fgColors.length];

    const cols = Math.ceil(width / block) + 4;
    const rows = Math.ceil(height / block) + 4;

    // Warp blocks (vertical) drawn on even block columns.
    ctx.fillStyle = withAlpha(warpColor, 0.55);
    for (let col = -2; col < cols; col++) {
      if (((col % 2) + 2) % 2 !== 0) continue;
      ctx.fillRect(col * block, -2 * block, block, (rows + 4) * block);
    }
    // Weft blocks (horizontal) drawn on even block rows, overlapping → checks.
    ctx.fillStyle = withAlpha(weftColor, 0.55);
    for (let row = -2; row < rows; row++) {
      if (((row % 2) + 2) % 2 !== 0) continue;
      ctx.fillRect(-2 * block, row * block, (cols + 4) * block, block);
    }
  },
};
