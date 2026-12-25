import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Width (px, pre-granularity) of one awning stripe column.
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 16, max: 72, step: 2, defaultValue: 38 },
  // Height of the scalloped valance hanging from the bottom edge, in stripe widths.
  { type: 'slider', key: 'valance', label: 'Valance Drop', min: 0, max: 1.2, step: 0.05, defaultValue: 0.7 },
  // Darkening applied to the alternating (recessed) stripe color.
  { type: 'slider', key: 'contrast', label: 'Stripe Contrast', min: 0, max: 0.45, step: 0.05, defaultValue: 0.22 },
  granularityParam({ label: 'Stripe Scale' }),
];

/**
 * Awning Stripe Canopy — bold alternating vertical awning stripes finished with a
 * scalloped valance arc at the bottom, like a shop canopy. Granularity divides the
 * stripe width so higher values give wider, fewer stripes.
 */
// scheme-mode: minimal-2 — bg base with two alternating awning stripe tones
export const awningStripeCanopy: PatternGenerator = {
  name: 'awning-stripe-canopy',
  displayName: 'Awning Stripe Canopy',
  description: 'Bold alternating awning stripes finished with a scalloped valance',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const valance = getParam(options, paramDefs, 'valance');
    const contrast = getParam(options, paramDefs, 'contrast');
    const granularity = getParam(options, paramDefs, 'granularity');

    const sw = stripeWidth / granularity;
    const { ox } = centeredGridOrigin(width, height, sw);

    const colorA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const colorB = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const valanceDrop = sw * valance;
    const cols = Math.ceil(width / sw) + 4;

    for (let c = -2; c < cols; c++) {
      const x = c * sw + ox;
      if (x > width + sw || x + sw < -sw) continue;
      const even = ((c % 2) + 2) % 2 === 0;
      ctx.fillStyle = even ? colorA : darken(colorB, contrast);
      // Stripe body ending in a downward scallop (triangle) cut into the canvas,
      // forming the hanging valance edge along the bottom.
      const shoulder = height - valanceDrop;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + sw, 0);
      ctx.lineTo(x + sw, shoulder);
      ctx.lineTo(x + sw / 2, height);
      ctx.lineTo(x, shoulder);
      ctx.closePath();
      ctx.fill();
    }
  },
};
