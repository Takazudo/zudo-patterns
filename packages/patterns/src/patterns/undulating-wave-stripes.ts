import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of undulating stripes across the canvas at granularity 1.
  { type: 'slider', key: 'stripeCount', label: 'Stripe Count', min: 5, max: 20, step: 1, defaultValue: 10 },
  // Horizontal undulation amplitude as a fraction of stripe width.
  { type: 'slider', key: 'amplitude', label: 'Amplitude', min: 0.1, max: 0.8, step: 0.02, defaultValue: 0.4 },
  // Number of vertical wave cycles down the canvas.
  { type: 'slider', key: 'frequency', label: 'Frequency', min: 1, max: 5, step: 0.5, defaultValue: 2.5 },
  // Granularity scales the stripe width (tiling).
  granularityParam({ label: 'Stripe Width' }),
];

/**
 * Undulating Wave Stripes — vertical stripes whose centerlines snake left and
 * right in phase, producing a woven undulating-wave field.
 */
// scheme-mode: semantic — bg + alternating fg stripe colors
export const undulatingWaveStripes: PatternGenerator = {
  name: 'undulating-wave-stripes',
  displayName: 'Undulating Wave Stripes',
  description: 'Vertical stripes whose centerlines snake left and right in phase',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const stripeCount = Math.round(getParam(options, paramDefs, 'stripeCount'));
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const frequency = getParam(options, paramDefs, 'frequency');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const stripe = (width / stripeCount) * granularity;
    const amp = stripe * amplitude;
    const { ox } = centeredGridOrigin(width, height, stripe);

    const cols = Math.ceil(width / stripe) + 4;
    const omega = (frequency * 2 * Math.PI) / Math.max(1, height);
    const step = Math.max(2, Math.floor(height / 120));

    for (let col = -2; col < cols; col++) {
      const baseX = col * stripe + ox;
      const ci = (col + pick) % fgColors.length;
      ctx.fillStyle = fgColors[((ci % fgColors.length) + fgColors.length) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(baseX, -step);
      for (let y = -step; y <= height + step; y += step) {
        const x = baseX + Math.sin(y * omega) * amp;
        ctx.lineTo(x, y);
      }
      for (let y = height + step; y >= -step; y -= step) {
        const x = baseX + stripe + Math.sin(y * omega) * amp;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
