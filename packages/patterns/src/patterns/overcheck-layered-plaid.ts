import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'baseDivisions',
    label: 'Base Divisions',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    // The overcheck rides at a multiple of the base check spacing.
    key: 'overMultiple',
    label: 'Overcheck Spacing',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Overcheck layered plaid — a fine ground check with a bolder "overcheck" line
 * grid laid on top at a wider multiple. Two scales of translucent crossing
 * bands stack, the classic overcheck of suiting fabric.
 */
// scheme-mode: indexed — ground check + accent overcheck color
export const overcheckLayeredPlaid: PatternGenerator = {
  name: 'overcheck-layered-plaid',
  displayName: 'Overcheck Layered Plaid',
  description: 'Fine ground check overlaid with a bolder wide-spaced overcheck grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDivisions = getParam(options, paramDefs, 'baseDivisions');
    const overMultiple = Math.max(2, Math.round(getParam(options, paramDefs, 'overMultiple')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / baseDivisions) / granularity;
    const groundColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const overColor = fgColors[(Math.floor(rand() * fgColors.length) + 2) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Ground check: thin crossing rules on every cell.
    const ground = withAlpha(groundColor, 0.4);
    const thinW = Math.max(1, cell * 0.1);
    ctx.fillStyle = ground;
    for (let col = -2; col < cols; col++) {
      ctx.fillRect(col * cell - thinW / 2, -2 * cell, thinW, (rows + 4) * cell);
    }
    for (let row = -2; row < rows; row++) {
      ctx.fillRect(-2 * cell, row * cell - thinW / 2, (cols + 4) * cell, thinW);
    }

    // Overcheck: bolder bands every `overMultiple` cells.
    const over = withAlpha(overColor, 0.55);
    const boldW = Math.max(2, cell * 0.3);
    ctx.fillStyle = over;
    for (let col = -2; col < cols; col++) {
      if (((col % overMultiple) + overMultiple) % overMultiple !== 0) continue;
      ctx.fillRect(col * cell - boldW / 2, -2 * cell, boldW, (rows + 4) * cell);
    }
    for (let row = -2; row < rows; row++) {
      if (((row % overMultiple) + overMultiple) % overMultiple !== 0) continue;
      ctx.fillRect(-2 * cell, row * cell - boldW / 2, (cols + 4) * cell, boldW);
    }
  },
};
