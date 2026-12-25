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
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    // Band translucency for the woven look: overlapping H/V bands darken at crossings.
    key: 'bandAlpha',
    label: 'Band Opacity',
    type: 'slider',
    min: 0.25,
    max: 0.75,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Gingham woven check — two perpendicular sets of evenly spaced translucent
 * bands of the same color. Where horizontal and vertical bands overlap the
 * alpha compounds, producing the classic three-tone gingham square grid.
 */
// scheme-mode: minimal-2 — single fg color woven over bg
export const ginghamWovenCheck: PatternGenerator = {
  name: 'gingham-woven-check',
  displayName: 'Gingham Woven Check',
  description: 'Translucent perpendicular bands woven into a three-tone gingham check',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const bandAlpha = getParam(options, paramDefs, 'bandAlpha');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const bandColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const banded = withAlpha(bandColor, bandAlpha);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Vertical bands (every other cell), extended past the canvas edges.
    ctx.fillStyle = banded;
    for (let col = -2; col < cols; col++) {
      if (((col % 2) + 2) % 2 !== 0) continue;
      const x = col * cell;
      ctx.fillRect(x, -2 * cell, cell, (rows + 4) * cell);
    }
    // Horizontal bands overlap the verticals → crossings darken (woven look).
    for (let row = -2; row < rows; row++) {
      if (((row % 2) + 2) % 2 !== 0) continue;
      const y = row * cell;
      ctx.fillRect(-2 * cell, y, (cols + 4) * cell, cell);
    }
  },
};
