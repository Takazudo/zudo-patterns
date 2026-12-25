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
    defaultValue: 5,
  },
  {
    key: 'thickness',
    label: 'Thickness',
    type: 'slider',
    min: 2,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'colorCount',
    label: 'Color Count',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 2,
  },
  {
    // Rotates which shuffled fg color starts the row color cycle (rng-choice).
    key: 'colorOffset',
    label: 'Color Offset',
    type: 'select',
    options: [
      { value: 0, label: '0' },
      { value: 1, label: '1' },
      { value: 2, label: '2' },
      { value: 3, label: '3' },
      { value: 4, label: '4' },
      { value: 5, label: '5' },
      { value: 6, label: '6' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  {
    // Zigzag amplitude as a fraction of rowSpacing (hardcoded-const 0.48).
    key: 'amplitude',
    label: 'Amplitude',
    type: 'slider',
    min: 0.1,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.48,
    advanced: true,
  },
  {
    // Zigzag period as a multiple of rowSpacing (hardcoded-const 2.2).
    key: 'period',
    label: 'Period',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2.2,
    advanced: true,
  },
];

// Skip: miter limit (hardcoded 10) — too subtle to expose as a user control.

/**
 * Bold low-frequency zigzag — thick stroked zigzag lines with wide amplitude
 * and low row count. The thick line creates a strong graphic impact.
 * Uses miter joins for sharp V-points. Distinct from zigzag-lines (thin/many rows).
 */
// scheme-mode: semantic
export const zigzagThick: PatternGenerator = {
  name: 'zigzag-thick',
  displayName: 'Zigzag Thick',
  description: 'Bold low-frequency zigzag with thick strokes and sharp miter points',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowCount = getParam(options, paramDefs, 'rowCount');
    const thickness = getParam(options, paramDefs, 'thickness') / granularity;
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowSpacing = (Math.max(width, height) / rowCount) / granularity;
    // Large amplitude — zigzag takes up most of the row spacing
    const amplitude = rowSpacing * getParam(options, paramDefs, 'amplitude');
    const period = rowSpacing * getParam(options, paramDefs, 'period');

    ctx.lineWidth = Math.max(2, thickness);
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 10;

    const totalRows = Math.ceil(height / rowSpacing) + 4;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowSpacing);

    for (let row = -2; row < totalRows; row++) {
      const cy = row * rowSpacing + oy;
      const colorIdx = wrapIndex(row + colorOffset, colorCount);
      ctx.strokeStyle = fgColors[colorIdx % fgColors.length];

      ctx.beginPath();
      const startX = -period * 2;
      const endX = width + period * 2;
      let x = startX;
      let goingUp = true;
      ctx.moveTo(x, cy);
      x += period / 2;
      while (x <= endX) {
        const y = cy + (goingUp ? -amplitude : amplitude);
        ctx.lineTo(x, y);
        x += period / 2;
        goingUp = !goingUp;
      }
      ctx.stroke();
    }

    void bg;
  },
};
