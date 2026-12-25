import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of crest contour bands down the canvas at granularity 1.
  { type: 'slider', key: 'crestCount', label: 'Crest Count', min: 4, max: 14, step: 1, defaultValue: 8 },
  // Sharpness of the crest peaks (higher = peakier cusp waves).
  { type: 'slider', key: 'sharpness', label: 'Sharpness', min: 1, max: 5, step: 0.1, defaultValue: 2 },
  // Number of crest cycles across the canvas width.
  { type: 'slider', key: 'frequency', label: 'Frequency', min: 1, max: 6, step: 0.5, defaultValue: 3 },
  // Granularity scales the crest spacing (tiling).
  granularityParam({ label: 'Crest Spacing' }),
];

/**
 * Wave Crest Contours — filled bands whose top edge is a sharpened sine forming
 * pointed wave crests, like a contour map of breaking swells.
 */
// scheme-mode: semantic — bg + alternating fg crest colors
export const waveCrestContours: PatternGenerator = {
  name: 'wave-crest-contours',
  displayName: 'Wave Crest Contours',
  description: 'Filled bands with sharpened sine crests like contoured breaking swells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const crestCount = Math.round(getParam(options, paramDefs, 'crestCount'));
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const frequency = getParam(options, paramDefs, 'frequency');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const band = (height / crestCount) * granularity;
    const amp = band * 0.6;
    const rows = Math.ceil(height / band) + 4;
    const omega = (frequency * 2 * Math.PI) / Math.max(1, width);
    const step = Math.max(2, Math.floor(width / 140));

    for (let row = rows; row >= -2; row--) {
      const baseY = row * band;
      const ci = (row + pick) % fgColors.length;
      ctx.fillStyle = fgColors[((ci % fgColors.length) + fgColors.length) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(-step, height + band);
      for (let x = -step; x <= width + step; x += step) {
        // Sharpened sine: sign-preserving power gives pointed crests.
        const s = Math.sin(x * omega + row);
        const crest = Math.sign(s) * Math.pow(Math.abs(s), 1 / sharpness);
        const y = baseY + crest * amp;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width + step, height + band);
      ctx.closePath();
      ctx.fill();
    }
  },
};
