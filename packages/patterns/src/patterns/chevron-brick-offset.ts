import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of chevron cells across the canvas at granularity 1.
  { type: 'slider', key: 'gridCols', label: 'Grid Columns', min: 4, max: 20, step: 1, defaultValue: 9 },
  // Horizontal offset of alternate rows (0 aligned .. 1 half-cell brick).
  { type: 'slider', key: 'offset', label: 'Row Offset', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  // Granularity scales the chevron cell size (tiling).
  granularityParam({ label: 'Chevron Size' }),
];

/**
 * Chevron Brick Offset — a field of filled chevron tiles where every other row
 * is shifted horizontally like running-bond brickwork, breaking the vertical seams.
 */
// scheme-mode: semantic — bg + per-cell fg chevrons
export const chevronBrickOffset: PatternGenerator = {
  name: 'chevron-brick-offset',
  displayName: 'Chevron Brick Offset',
  description: 'Filled chevron tiles with brick-offset alternating rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridCols = Math.round(getParam(options, paramDefs, 'gridCols'));
    const offset = getParam(options, paramDefs, 'offset');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / gridCols) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const thick = cell * 0.4;

    for (let row = -2; row < rows; row++) {
      const rowShift = (((row % 2) + 2) % 2 === 1) ? offset * cell : 0;
      for (let col = -2; col < cols; col++) {
        const cxp = col * cell + ox + rowShift;
        const cyp = row * cell + oy;
        if (cxp < -cell * 2 || cxp > width + cell * 2 || cyp < -cell || cyp > height + cell) continue;
        ctx.fillStyle = fgColors[(pick + col + row * 2 + 1000) % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(cxp, cyp + cell * 0.7);
        ctx.lineTo(cxp + cell * 0.5, cyp + cell * 0.2);
        ctx.lineTo(cxp + cell, cyp + cell * 0.7);
        ctx.lineTo(cxp + cell, cyp + cell * 0.7 - thick);
        ctx.lineTo(cxp + cell * 0.5, cyp + cell * 0.2 - thick);
        ctx.lineTo(cxp, cyp + cell * 0.7 - thick);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
