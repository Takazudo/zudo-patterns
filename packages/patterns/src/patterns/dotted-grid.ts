import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.5,
    max: 5,
    step: 0.5,
    defaultValue: 1.5,
  },
  {
    // hardcoded-const: base grid division of 14 cells across the longer edge
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
    advanced: true,
  },
  colorOffsetParam(),
];

/**
 * Dotted Grid — grid drawn with small dots at intersection points.
 * Minimal, airy grid pattern using filled circles instead of lines.
 */
// scheme-mode: semantic
export const dottedGrid: PatternGenerator = {
  name: 'dotted-grid',
  displayName: 'Dotted Grid',
  description: 'A minimal, airy grid sketched only at its corners — tiny filled dots mark where the lines would cross, leaving the spaces open',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = Math.max(width, height) / (gridDivisions * granularity);

    // Center the dot lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.fillStyle = fgColors[colorOffset % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        ctx.beginPath();
        ctx.arc(x, y, dotSize, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
