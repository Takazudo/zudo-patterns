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
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 1.5,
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
    // Tooth amplitude as a fraction of rowSpacing (hardcoded-const 0.42).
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
    // Tooth width as a multiple of rowSpacing (hardcoded-const 1.6).
    key: 'period',
    label: 'Period',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.6,
    advanced: true,
  },
  {
    // Rise sharpness: near-vertical drop offset as a fraction of period (hardcoded-const 0.05).
    // Controls the asymmetry of the sawtooth — smaller = sharper drop.
    key: 'riseSharpness',
    label: 'Rise Sharpness',
    type: 'slider',
    min: 0.01,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.05,
    advanced: true,
  },
];

/**
 * Asymmetric sawtooth-wave lines — each row is a saw wave:
 * a sharp vertical rise followed by a gradual angled descent.
 * Visually asymmetric, distinct from the symmetric zigzag.
 */
// scheme-mode: semantic
export const sawtooth: PatternGenerator = {
  name: 'sawtooth',
  displayName: 'Sawtooth',
  description: 'Asymmetric sawtooth-wave lines with sharp rise and gradual descent',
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
    // Sawtooth period: how wide one tooth is
    const period = rowSpacing * getParam(options, paramDefs, 'period');
    // Rise sharpness: fraction of period used for the near-vertical drop
    const riseSharpness = getParam(options, paramDefs, 'riseSharpness');

    // Anchor the sawtooth row phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowSpacing);
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'miter';

    const totalRows = Math.ceil(height / rowSpacing) + 4;

    for (let row = -2; row < totalRows; row++) {
      const cy = row * rowSpacing + oy;
      const colorIdx = wrapIndex(row + colorOffset, colorCount);
      ctx.strokeStyle = fgColors[colorIdx % fgColors.length];

      ctx.beginPath();
      const startX = -period * 2;
      const endX = width + period * 2;

      // Sawtooth: start at top, near-vertical drop to bottom of tooth,
      // then gradual slope back up to peak (asymmetric vs zigzag)
      ctx.moveTo(startX, cy - amplitude);

      let x = startX;
      while (x <= endX) {
        // Peak at x
        // Sharp almost-vertical drop: move riseSharpness fraction of period right, go to bottom
        ctx.lineTo(x + period * riseSharpness, cy + amplitude);
        // Gradual slope: move to next peak
        x += period;
        ctx.lineTo(x, cy - amplitude);
      }
      ctx.stroke();
    }

    void bg;
  },
};
