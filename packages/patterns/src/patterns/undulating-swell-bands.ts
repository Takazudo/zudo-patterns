import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Band Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Undulation amplitude as a fraction of band height.
    key: 'amplitude',
    label: 'Swell Amplitude',
    type: 'slider',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
  {
    // Number of wave cycles across the canvas width.
    key: 'frequency',
    label: 'Swell Cycles',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
    advanced: true,
  },
];

const BASE_BAND = 22;

/**
 * Undulating Swell Bands — solid filled horizontal bands whose top and bottom
 * edges are sinusoids of the same phase, so each band is a uniform-width swell
 * that rises and falls across the canvas like a stack of ocean rollers.
 */
// scheme-mode: semantic — bg from palette[0]; swell bands from fg pool
export const undulatingSwellBands: PatternGenerator = {
  name: 'undulating-swell-bands',
  displayName: 'Undulating Swell Bands',
  description: 'Stacked solid bands with sinusoidal edges forming undulating swells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandHeight = Math.max(6, BASE_BAND * granularity);
    const amplitude = getParam(options, paramDefs, 'amplitude') * bandHeight;
    const frequency = Math.max(1, Math.round(getParam(options, paramDefs, 'frequency')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const { oy } = centeredGridOrigin(width, height, bandHeight);

    const rows = Math.ceil((height + amplitude * 2) / bandHeight) + 4;
    const k = (frequency * 2 * Math.PI) / width;
    const stepX = Math.max(2, width / 140);

    // Draw top→bottom; each band is a filled ribbon between two parallel sinusoids.
    for (let row = -3; row < rows; row++) {
      const baseY = row * bandHeight + oy;
      // Per-band phase offset — rand() consumed unconditionally.
      const phase = rand() * Math.PI * 2;
      ctx.fillStyle = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.beginPath();
      // Top edge left→right.
      for (let x = -stepX; x <= width + stepX; x += stepX) {
        const y = baseY + Math.sin(x * k + phase) * amplitude;
        if (x <= -stepX) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      // Bottom edge right→left (shifted down one band height, same phase).
      for (let x = width + stepX; x >= -stepX; x -= stepX) {
        const y = baseY + bandHeight + Math.sin(x * k + phase) * amplitude;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
