import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 5, max: 28, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'apexShift', label: 'Apex Lift', min: 0.1, max: 0.5, step: 0.02, defaultValue: 0.3 },
  { type: 'slider', key: 'sideContrast', label: 'Facet Contrast', min: 0.1, max: 0.7, step: 0.05, defaultValue: 0.4 },
  colorOffsetParam(),
];

/**
 * Pyramid relief grid — a tiled field of four-sided pyramids viewed top-down.
 * Each square cell splits into 4 triangular facets meeting at a lifted apex;
 * the four facets carry top/bottom/left/right shading so the grid reads as an
 * embossed relief of studs. Facets are drawn per-cell with no overlap, so a
 * simple cell loop suffices; offscreen cells are skipped.
 */
// scheme-mode: semantic — bg + 4 facet shades per fg color
export const pyramidReliefGrid: PatternGenerator = {
  name: 'pyramid-relief-grid',
  displayName: 'Pyramid Relief Grid',
  description: 'Top-down grid of shaded four-sided pyramid studs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const apexShift = getParam(options, paramDefs, 'apexShift');
    const sideContrast = getParam(options, paramDefs, 'sideContrast');

    const cell = Math.max(width, height) / gridDivisions;
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const colors: string[][] = [];
    for (let row = 0; row < rows + 4; row++) {
      const line: string[] = [];
      for (let col = 0; col < cols + 4; col++) {
        line.push(rotatedFg[Math.floor(rand() * rotatedFg.length)]);
      }
      colors.push(line);
    }

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const color = colors[(row + 2) % colors.length][(col + 2) % colors[0].length];
        // Apex lifted toward top-left light source.
        const ax = x + cell / 2 - cell * apexShift * 0.5;
        const ay = y + cell / 2 - cell * apexShift * 0.5;

        // top facet (lightest)
        facet(ctx, x, y, x + cell, y, ax, ay, lighten(color, sideContrast));
        // left facet
        facet(ctx, x, y, x, y + cell, ax, ay, lighten(color, sideContrast * 0.4));
        // right facet
        facet(ctx, x + cell, y, x + cell, y + cell, ax, ay, darken(color, sideContrast * 0.4));
        // bottom facet (darkest)
        facet(ctx, x, y + cell, x + cell, y + cell, ax, ay, darken(color, sideContrast));
      }
    }
  },
};

function facet(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  ax: number,
  ay: number,
  fill: string,
): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(ax, ay);
  ctx.closePath();
  ctx.fill();
}
