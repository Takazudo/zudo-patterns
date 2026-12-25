import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    // Crossbar translucency: large overlapping H/V bars give the dark buffalo square.
    key: 'barAlpha',
    label: 'Bar Opacity',
    type: 'slider',
    min: 0.3,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Buffalo check — bold large-scale lumberjack check. Wide translucent bars in
 * one fg color cross a second-color base; overlapping bars compound to the
 * deep third square. Two-color buffalo built from overlapping bands.
 */
// scheme-mode: semantic — base square + crossing bars from fg pool
export const buffaloCheckBlocks: PatternGenerator = {
  name: 'buffalo-check-blocks',
  displayName: 'Buffalo Check Blocks',
  description: 'Bold lumberjack buffalo check from wide overlapping translucent bars',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const barAlpha = getParam(options, paramDefs, 'barAlpha');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const baseColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const barColor = fgColors[(Math.floor(rand() * fgColors.length) + 1) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Solid base fill of the lighter buffalo color across the field.
    ctx.fillStyle = withAlpha(baseColor, 0.35);
    ctx.fillRect(0, 0, width, height);

    const bar = withAlpha(barColor, barAlpha);
    ctx.fillStyle = bar;
    for (let col = -2; col < cols; col++) {
      if (((col % 2) + 2) % 2 !== 0) continue;
      ctx.fillRect(col * cell, -2 * cell, cell, (rows + 4) * cell);
    }
    for (let row = -2; row < rows; row++) {
      if (((row % 2) + 2) % 2 !== 0) continue;
      ctx.fillRect(-2 * cell, row * cell, (cols + 4) * cell, cell);
    }
  },
};
