import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'rowCount',
    label: 'Row Count',
    type: 'slider',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    // How many arrowheads sit side-by-side across the canvas width.
    key: 'perRow',
    label: 'Per Row',
    type: 'slider',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    // Depth of the concave notch at the arrowhead tail, as a fraction of cell
    // height (hardcoded-const 0.4). 0 would make a plain triangle.
    key: 'notchDepth',
    label: 'Notch Depth',
    type: 'slider',
    min: 0.1,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
  {
    // Brick-style horizontal stagger between consecutive rows, as a fraction of
    // cell width (hardcoded-const 0.5 = half-cell offset).
    key: 'rowOffset',
    label: 'Row Offset',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Chevron arrowheads — rows of solid filled arrowhead glyphs all pointing up.
 *
 * Each glyph is a triangle with a concave V notch cut into its tail, giving the
 * familiar directional arrowhead silhouette; rows are brick-offset. Distinct
 * from the continuous-line zigzag members and from the gradient/flat bands —
 * here the motif is a field of discrete, identically-oriented solid shapes.
 */
// scheme-mode: semantic
export const chevronArrowheads: PatternGenerator = {
  name: 'chevron-arrowheads',
  displayName: 'Chevron Arrowheads',
  description: 'Field of discrete solid arrowhead glyphs pointing one way in brick-offset rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowCount = getParam(options, paramDefs, 'rowCount');
    const perRow = Math.max(2, Math.round(getParam(options, paramDefs, 'perRow')));
    const notchDepth = getParam(options, paramDefs, 'notchDepth');
    const rowOffset = getParam(options, paramDefs, 'rowOffset');

    const cellW = width / perRow;
    const cellH = (Math.max(width, height) / rowCount) / granularity;
    // Vertical extents of one arrowhead within its cell.
    const tipY = cellH * 0.05;            // tip near the top of the cell
    const wingY = cellH * 0.85;           // back corners (wings)
    const notchY = wingY - cellH * notchDepth; // depth of the tail notch

    const colorStart = Math.floor(rand() * fgColors.length);

    ctx.lineJoin = 'round';

    // Anchor the row phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, cellH);
    const totalRows = Math.ceil(height / cellH) + 4;

    for (let row = -2; row < totalRows; row++) {
      const top = row * cellH + oy;
      // Brick offset alternates every other row.
      const shift = (wrapIndex(row, 2) === 0 ? 0 : rowOffset) * cellW;

      for (let col = -1; col < perRow + 1; col++) {
        const cx = col * cellW + cellW / 2 + shift;
        const half = cellW * 0.42;

        ctx.fillStyle = fgColors[wrapIndex(row + col + colorStart, fgColors.length)];
        ctx.beginPath();
        // Up-pointing arrowhead: tip, right wing, tail notch, left wing.
        ctx.moveTo(cx, top + tipY);
        ctx.lineTo(cx + half, top + wingY);
        ctx.lineTo(cx, top + notchY);
        ctx.lineTo(cx - half, top + wingY);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
