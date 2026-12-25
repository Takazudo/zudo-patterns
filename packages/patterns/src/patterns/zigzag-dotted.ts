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
    max: 20,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'dotSize',
    label: 'Dot Size',
    type: 'slider',
    min: 1,
    max: 10,
    step: 0.5,
    defaultValue: 3,
  },
  {
    key: 'dotSpacing',
    label: 'Dot Spacing',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.1,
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
    // Zigzag amplitude as a fraction of rowSpacing (hardcoded-const 0.42).
    key: 'amplitude',
    label: 'Amplitude',
    type: 'slider',
    min: 0.1,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.42,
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
 * Zigzag drawn with dots — dots placed along a zigzag path, creating a
 * dashed/dotted zigzag effect. Distinctly different from solid-line zigzag.
 */
// scheme-mode: semantic
export const zigzagDotted: PatternGenerator = {
  name: 'zigzag-dotted',
  displayName: 'Zigzag Dotted',
  description: 'Zigzag pattern drawn as a series of dots along the path',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowCount = getParam(options, paramDefs, 'rowCount');
    const dotSize = getParam(options, paramDefs, 'dotSize') / granularity;
    const dotSpacingFactor = getParam(options, paramDefs, 'dotSpacing');
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowSpacing = (Math.max(width, height) / rowCount) / granularity;
    const amplitude = rowSpacing * getParam(options, paramDefs, 'amplitude');
    const period = rowSpacing * getParam(options, paramDefs, 'period');
    // Dot spacing along the zigzag path
    const dotStep = dotSize * dotSpacingFactor * 2;

    // Anchor the dotted-zigzag row phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowSpacing);
    const totalRows = Math.ceil(height / rowSpacing) + 4;

    for (let row = -2; row < totalRows; row++) {
      const cy = row * rowSpacing + oy;
      const colorIdx = wrapIndex(row + colorOffset, colorCount);
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];

      // Walk along zigzag path, placing dots at regular intervals
      const startX = -period * 2;
      const endX = width + period * 2;

      // Segment endpoints of the zigzag
      // Each half-period is one segment
      const segLength = Math.sqrt((period / 2) ** 2 + (2 * amplitude) ** 2);
      let x = startX;
      let goingUp = true;

      while (x < endX) {
        const x0 = x;
        const y0 = cy;
        const x1 = x + period / 2;
        const y1 = cy + (goingUp ? -amplitude : amplitude);

        // Place dots along this segment
        const steps = Math.max(1, Math.floor(segLength / dotStep));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const dx = x0 + (x1 - x0) * t;
          const dy = y0 + (y1 - y0) * t;
          ctx.beginPath();
          ctx.arc(dx, dy, Math.max(0.5, dotSize / 2), 0, Math.PI * 2);
          ctx.fill();
        }

        x = x1;
        // Next segment goes from trough/peak back to center
        goingUp = !goingUp;
      }
    }

    void bg;
  },
};
