import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Check Divisions',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    // Tattersall alternates two thin line colors on a regular spacing.
    key: 'lineWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.05,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Tattersall — regularly spaced thin checks in two alternating line colors,
 * classic on shirting and horse blankets. Each axis cycles two fg colors;
 * translucent crossings weave the lines together.
 */
// scheme-mode: indexed — two alternating thin line colors
export const tattersallThinCheck: PatternGenerator = {
  name: 'tattersall-thin-check',
  displayName: 'Tattersall Thin Check',
  description: 'Evenly spaced two-color thin crossing lines in a tattersall check',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const lineW = Math.max(1, cell * lineWeight);
    const offset = Math.floor(rand() * fgColors.length);
    const colorA = fgColors[offset % fgColors.length];
    const colorB = fgColors[(offset + 1) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let col = -2; col < cols; col++) {
      const c = ((col % 2) + 2) % 2 === 0 ? colorA : colorB;
      ctx.fillStyle = withAlpha(c, 0.65);
      ctx.fillRect(col * cell - lineW / 2, -2 * cell, lineW, (rows + 4) * cell);
    }
    for (let row = -2; row < rows; row++) {
      const c = ((row % 2) + 2) % 2 === 0 ? colorA : colorB;
      ctx.fillStyle = withAlpha(c, 0.65);
      ctx.fillRect(-2 * cell, row * cell - lineW / 2, (cols + 4) * cell, lineW);
    }
  },
};
