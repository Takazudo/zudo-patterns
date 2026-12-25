import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Base cells across the canvas width (before granularity fold).
  { type: 'slider', key: 'cellsAcross', label: 'Cells Across', min: 6, max: 24, step: 1, defaultValue: 12 },
  // Per-row horizontal shift increment (as fraction of a cell) — cumulative, not just alternating.
  { type: 'slider', key: 'stagger', label: 'Stagger', min: 0, max: 0.5, step: 0.02, defaultValue: 0.25 },
  // Mortar line thickness in px between block rows.
  { type: 'slider', key: 'mortar', label: 'Mortar Width', min: 0, max: 6, step: 0.5, defaultValue: 2 },
];

/**
 * Café-wall stagger — like the classic café-wall illusion but the per-row
 * offset accumulates (and reverses) in a triangular wave rather than simply
 * alternating, so the apparent slope of the mortar lines fans out and back.
 */
// scheme-mode: minimal-2
export const cafeWallStagger: PatternGenerator = {
  name: 'cafe-wall-stagger',
  displayName: 'Café Wall Stagger',
  description: 'Café-wall blocks with accumulating triangular row offsets for fanning slope',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellsAcross = getParam(options, paramDefs, 'cellsAcross');
    const stagger = getParam(options, paramDefs, 'stagger');
    const mortar = getParam(options, paramDefs, 'mortar');

    const cell = (width / cellsAcross) / granularity;
    const rowH = cell;

    const lightIdx = Math.floor(rand() * fgColors.length);
    const darkIdx = (lightIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const light = fgColors[lightIdx];
    const dark = fgColors[darkIdx];

    const cols = Math.ceil(width / cell) + 8;
    const rows = Math.ceil(height / rowH) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Triangular-wave period of 8 rows for the cumulative stagger.
    const period = 8;
    for (let row = -2; row < rows; row++) {
      const y = row * rowH + oy;
      if (y > height + rowH || y < -rowH * 2) continue;
      const phase = wrapIndex(row, period);
      const tri = phase <= period / 2 ? phase : period - phase;
      const off = tri * stagger * cell;
      for (let col = -4; col < cols; col++) {
        const x = col * cell + off + ox;
        if (x > width + cell || x < -cell * 2) continue;
        ctx.fillStyle = wrapIndex(col, 2) === 0 ? light : dark;
        ctx.fillRect(x, y + mortar, cell, rowH - mortar);
      }
    }
  },
};
