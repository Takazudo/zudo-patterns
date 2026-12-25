import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Stripe Scale (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of full sine cycles down the canvas height (vertical wave).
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
    // Horizontal displacement amplitude as a fraction of stripe width.
    key: 'amplitude',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 0.2,
    max: 3,
    step: 0.1,
    defaultValue: 1.2,
    advanced: true,
  },
];

const BASE_STRIPE = 16;

/**
 * Sine-Wave Stripes — vertical solid stripes whose left/right edges are
 * displaced by a shared sine wave running down the canvas, so the whole field
 * of coloured stripes cascades sideways in a synchronized swell.
 */
// scheme-mode: semantic — bg from palette[0]; vertical stripes from fg pool
export const sineStripeCascade: PatternGenerator = {
  name: 'sine-stripe-cascade',
  displayName: 'Sine Stripe Cascade',
  description: 'Vertical colour stripes displaced sideways by a cascading sine wave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = Math.max(5, BASE_STRIPE * granularity);
    const frequency = Math.max(1, Math.round(getParam(options, paramDefs, 'frequency')));
    const amplitude = getParam(options, paramDefs, 'amplitude') * stripeWidth;
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const { ox } = centeredGridOrigin(width, height, stripeWidth);

    const cols = Math.ceil((width + amplitude * 2) / stripeWidth) + 4;
    const k = (frequency * 2 * Math.PI) / height;
    const stepY = Math.max(2, height / 140);

    for (let col = -3; col < cols; col++) {
      const baseX = col * stripeWidth + ox;
      // Per-stripe phase — rand() consumed unconditionally for stability.
      const phase = rand() * 0.4 + col * 0.05;
      ctx.fillStyle = fgColors[wrapIndex(col + colorOffset, fgColors.length)];
      ctx.beginPath();
      // Left edge top→bottom.
      for (let y = -stepY; y <= height + stepY; y += stepY) {
        const x = baseX + Math.sin(y * k + phase) * amplitude;
        if (y <= -stepY) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      // Right edge bottom→top (same phase, shifted one stripe width).
      for (let y = height + stepY; y >= -stepY; y -= stepY) {
        const x = baseX + stripeWidth + Math.sin(y * k + phase) * amplitude;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
