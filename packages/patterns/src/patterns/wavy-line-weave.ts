import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Wave Scale (Granularity)' }),
  colorOffsetParam(),
  {
    // Amplitude of the sinusoidal undulation as a fraction of row spacing.
    key: 'amplitude',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 0.1,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.6,
    advanced: true,
  },
  {
    // Number of full wave cycles spanning the canvas width.
    key: 'frequency',
    label: 'Wave Cycles',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
  {
    // Stroke thickness as a fraction of row spacing.
    key: 'lineWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.05,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.25,
    advanced: true,
  },
];

const BASE_ROW = 18;

/**
 * Wavy Line Weave — stacked horizontal sinusoidal lines whose phase advances
 * row to row, so the strokes interlace into a woven undulating mesh of wavy
 * lines.
 */
// scheme-mode: semantic — bg from palette[0]; wavy strokes from fg pool
export const wavyLineWeave: PatternGenerator = {
  name: 'wavy-line-weave',
  displayName: 'Wavy Line Weave',
  description: 'Stacked phase-shifted sine lines interlacing into a wavy weave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowSpacing = Math.max(5, BASE_ROW * granularity);
    const amplitude = getParam(options, paramDefs, 'amplitude') * rowSpacing;
    const frequency = Math.max(1, Math.round(getParam(options, paramDefs, 'frequency')));
    const lineWeight = Math.max(1, getParam(options, paramDefs, 'lineWeight') * rowSpacing);
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const { oy } = centeredGridOrigin(width, height, rowSpacing);

    const rows = Math.ceil(height / rowSpacing) + 4;
    const k = (frequency * 2 * Math.PI) / width;
    const stepX = Math.max(2, width / 120);

    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      const baseY = row * rowSpacing + oy;
      // Per-row phase wobble — consume rand() unconditionally for stability.
      const phase = rand() * Math.PI * 2 + row * 0.8;
      ctx.strokeStyle = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.lineWidth = lineWeight;
      ctx.beginPath();
      for (let x = -stepX; x <= width + stepX; x += stepX) {
        const y = baseY + Math.sin(x * k + phase) * amplitude;
        if (x <= -stepX) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
