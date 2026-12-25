import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'dashRatio',
    label: 'Dash Ratio',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'phaseShift',
    label: 'Row Phase Shift',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    // Cell width in px at granularity=1 (hardcoded-const was 30). Controls dash spacing.
    type: 'slider',
    key: 'cellWidth',
    label: 'Cell Width',
    min: 10,
    max: 60,
    step: 5,
    defaultValue: 30,
  },
  colorOffsetParam(),
];

/**
 * Dash Rows — horizontal rows of evenly spaced dashes, with each row's phase
 * shifted relative to its neighbours so dashes interlock in a staggered grid.
 * Clean and regular (no randomness in the dash layout itself).
 */
// scheme-mode: semantic
export const dashRows: PatternGenerator = {
  name: 'dash-rows',
  displayName: 'Dash Rows',
  description: 'Rows of evenly spaced dashes with alternating phase per row',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const dashRatio = getParam(options, paramDefs, 'dashRatio');
    const phaseShift = getParam(options, paramDefs, 'phaseShift');
    const cellWidthBase = getParam(options, paramDefs, 'cellWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowHeight = 18 / g;
    const cellWidth = cellWidthBase / g;
    const dashLen = cellWidth * dashRatio;
    const dashThickness = Math.max(2, rowHeight * 0.55);

    const rowCount = Math.ceil(height / rowHeight) + 4;
    const cellCount = Math.ceil(width / cellWidth) + 4;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowHeight);

    for (let row = -2; row < rowCount; row++) {
      const idx = wrapIndex(row + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      const cy = row * rowHeight + oy + (rowHeight - dashThickness) / 2;
      // Per-row global phase variation; consume rand unconditionally.
      const rng = rand();
      // Alternate phase per row, plus a small seeded wobble.
      const phase = ((row & 1) * phaseShift + rng * 0.05) * cellWidth;

      for (let c = -2; c < cellCount; c++) {
        const x = c * cellWidth + phase;
        if (x > width || x + dashLen < 0) continue;
        ctx.fillRect(x, cy, dashLen, dashThickness);
      }
    }
  },
};
