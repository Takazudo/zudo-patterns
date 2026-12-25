import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of horizontal wave bands stacked down the canvas at granularity 1.
  { type: 'slider', key: 'bandCount', label: 'Band Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Vertical wave amplitude as a fraction of band height.
  { type: 'slider', key: 'amplitude', label: 'Amplitude', min: 0.05, max: 0.5, step: 0.01, defaultValue: 0.25 },
  // Number of full sine cycles across the canvas width.
  { type: 'slider', key: 'frequency', label: 'Frequency', min: 1, max: 6, step: 0.5, defaultValue: 3 },
  // Granularity scales the band height (tiling).
  granularityParam({ label: 'Band Size' }),
];

/**
 * Wave Sine Bands — horizontal bands whose top edge follows a smooth sine wave,
 * stacking into rolling colored sea-swell stripes.
 */
// scheme-mode: semantic — bg + alternating fg band colors
export const waveSineBands: PatternGenerator = {
  name: 'wave-sine-bands',
  displayName: 'Wave Sine Bands',
  description: 'Horizontal bands with smooth sine-wave top edges forming rolling swell stripes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const frequency = getParam(options, paramDefs, 'frequency');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const band = (height / bandCount) * granularity;
    const amp = band * amplitude;
    const { oy } = centeredGridOrigin(width, height, band);

    const rows = Math.ceil(height / band) + 4;
    const omega = (frequency * 2 * Math.PI) / Math.max(1, width);
    const step = Math.max(2, Math.floor(width / 120));

    // Each polygon covers everything below its wave edge, so painting upward
    // would let the final upper row cover every band drawn before it.
    for (let row = -2; row <= rows; row++) {
      const baseY = row * band + oy;
      const ci = (row + pick) % fgColors.length;
      ctx.fillStyle = fgColors[((ci % fgColors.length) + fgColors.length) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(-step, height + band);
      for (let x = -step; x <= width + step; x += step) {
        const y = baseY + Math.sin(x * omega) * amp;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width + step, height + band);
      ctx.closePath();
      ctx.fill();
    }
  },
};
