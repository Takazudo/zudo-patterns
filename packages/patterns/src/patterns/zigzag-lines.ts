import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineCount',
    label: 'Line Count',
    type: 'slider',
    min: 2,
    max: 30,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 2,
  },
  {
    key: 'colorCount',
    label: 'Color Count',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 3,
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
    // Zigzag amplitude as a fraction of rowSpacing (hardcoded-const 0.45).
    key: 'amplitude',
    label: 'Amplitude',
    type: 'slider',
    min: 0.1,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.45,
    advanced: true,
  },
  {
    // Zigzag period as a multiple of rowSpacing (hardcoded-const 1.8).
    key: 'period',
    label: 'Period',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.8,
    advanced: true,
  },
];

/**
 * Even zigzag stroke lines — thin horizontal zigzag rows across the canvas.
 * Each row uses a different fg color. Sharp V-shape, no gradients.
 */
// scheme-mode: semantic
export const zigzagLines: PatternGenerator = {
  name: 'zigzag-lines',
  displayName: 'Zigzag Lines',
  description: 'Even horizontal zigzag stroke lines with cycling palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineCount = getParam(options, paramDefs, 'lineCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowSpacing = (Math.max(width, height) / lineCount) / granularity;
    const amplitude = rowSpacing * getParam(options, paramDefs, 'amplitude');
    // Each row has a horizontal zigzag period (full V width)
    const period = rowSpacing * getParam(options, paramDefs, 'period');

    // Anchor the zigzag row phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowSpacing);
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'miter';

    const totalRows = Math.ceil(height / rowSpacing) + 4;

    for (let row = -2; row < totalRows; row++) {
      const cy = row * rowSpacing + oy;
      const colorIdx = wrapIndex(row + colorOffset, colorCount);
      ctx.strokeStyle = fgColors[colorIdx % fgColors.length];

      ctx.beginPath();
      // Draw zigzag from left to right, extending past bounds
      const startX = -period;
      const endX = width + period;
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

    void bg; // bg is already painted by setupPatternRender
  },
};
