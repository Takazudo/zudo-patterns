import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripeCount',
    label: 'Stripe Count',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'tilt',
    label: 'Tilt',
    min: 0.3,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * barber-pole — diagonal candy-stripe bands that scroll perpendicular to their
 * own slant, recreating the rising-helix illusion of a barbershop pole.
 *
 * Motion: the stripe phase offset advances by an integer number of full stripe
 * periods over the 4s loop, so the bands appear to climb endlessly yet land
 * back on their t=0 positions at t=4s (seamless).
 */
// scheme-mode: indexed — diagonal bands cycle through fgColors over the bg
export const barberPole: PatternGenerator = {
  name: 'barber-pole',
  displayName: 'Barber Pole',
  description: 'Diagonal candy bands scroll perpendicular to their slant, climbing endlessly like a spinning barbershop pole',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const stripeCount = Math.round(getParam(options, paramDefs, 'stripeCount'));
    const tilt = getParam(options, paramDefs, 'tilt');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity multiplies the effective stripe density (finer bands).
    const bands = Math.max(2, Math.round(stripeCount * granularity));
    const span = width + height * tilt;
    const period = span / bands;
    const phase = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);
    const scroll = phase * period;

    // Over-scan +4 periods so the tilted bands fully cover the canvas corners.
    const cols = bands + 4;
    for (let i = -2; i < cols; i++) {
      // Diagonal band: x position depends on row via the tilt shear.
      const base = i * period + scroll;
      ctx.fillStyle = palette[((i % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      ctx.moveTo(base, 0);
      ctx.lineTo(base + period, 0);
      ctx.lineTo(base + period - height * tilt, height);
      ctx.lineTo(base - height * tilt, height);
      ctx.closePath();
      ctx.fill();
    }
  },
};
