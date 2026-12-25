import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Horizontal offset (as fraction of a cell) applied per row, alternating sign.
  { type: 'slider', key: 'shift', label: 'Row Shift', min: 0, max: 0.9, step: 0.05, defaultValue: 0.5 },
  // Mortar (thin grey line) thickness in px.
  { type: 'slider', key: 'mortar', label: 'Mortar Width', min: 0, max: 6, step: 0.5, defaultValue: 1.5 },
];

/**
 * Cafe-wall illusion — rows of offset light/dark blocks separated by thin
 * "mortar" lines. The horizontal offset alternates per row, making the
 * parallel mortar lines appear to slope.
 */
// scheme-mode: minimal-2
export const cafeWall: PatternGenerator = {
  name: 'cafe-wall',
  displayName: 'Cafe Wall',
  description: 'Cafe-wall illusion: offset light/dark block rows with thin mortar lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const shift = getParam(options, paramDefs, 'shift');
    const mortar = getParam(options, paramDefs, 'mortar');

    const cell = (Math.max(width, height) / 14) / granularity;
    const rowH = cell;

    // Two block colors from the shuffled fg pool.
    const lightIdx = Math.floor(rand() * fgColors.length);
    const darkIdx = (lightIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const light = fgColors[lightIdx];
    const dark = fgColors[darkIdx];

    const cols = Math.ceil(width / cell) + 6;
    const rows = Math.ceil(height / rowH) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // The per-row alternating shift is added on top of the centered base origin.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      const y = row * rowH + oy;
      if (y > height + rowH || y < -rowH * 2) continue;
      // Alternate the row offset to create the slope illusion.
      const off = (wrapIndex(row, 2) === 0 ? shift : -shift) * cell;
      for (let col = -3; col < cols; col++) {
        const x = col * cell + off + ox;
        if (x > width + cell || x < -cell * 2) continue;
        // Alternating block colors along the row.
        ctx.fillStyle = wrapIndex(col, 2) === 0 ? light : dark;
        ctx.fillRect(x, y + mortar, cell, rowH - mortar);
      }
    }
  },
};
