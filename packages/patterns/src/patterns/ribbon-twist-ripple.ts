import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbons',
    label: 'Ribbon Count',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'rippleCycles',
    label: 'Ripple Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * ribbon-twist-ripple — broad interwoven ribbons whose width pinches and flares
 * as a twist ripple runs along each band, mimicking a turning glossy ribbon.
 *
 * Motion: a width-modulating wave travels along every ribbon by integer cycles
 * over the 4s loop (seamless); at t=0 the ribbons sit in their rest twist.
 */
// scheme-mode: indexed — each ribbon band is tinted from a rotating fgColors slot
export const ribbonTwistRipple: PatternGenerator = {
  name: 'ribbon-twist-ripple',
  displayName: 'Ribbon Twist Ripple',
  description: 'Broad interwoven ribbons whose width pinches and flares as a twist ripple runs along each glossy band like a turning length of ribbon',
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
    const ribbons = Math.round(getParam(options, paramDefs, 'ribbons'));
    const rippleCycles = Math.round(getParam(options, paramDefs, 'rippleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, rippleCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const bandH = height / ribbons;
    // Granularity sets horizontal segment resolution of each ribbon.
    const segs = Math.max(20, Math.floor(40 * granularity)) + 4;
    const stepX = width / segs;

    for (let b = 0; b < ribbons + 4; b++) {
      if (b >= ribbons) break;
      const yMid = (b + 0.5) * bandH;
      const color = palette[b % palette.length];
      const accent = palette[(b + 1) % palette.length];

      for (let s = 0; s < segs; s++) {
        const x0 = s * stepX;
        // Twist ripple: ribbon half-width modulated by a travelling wave.
        const u = (s / segs) * Math.PI * 2 * rippleCycles + b * 0.6;
        const w = (0.18 + 0.3 * (0.5 + 0.5 * Math.cos(u - phase))) * bandH;
        // Tint shifts with the same wave so the twist reads as a shimmer.
        const tint = 0.5 + 0.5 * Math.cos(u - phase);
        ctx.fillStyle = lerpColor(color, accent, tint * 0.5);
        ctx.fillRect(x0, yMid - w / 2, stepX + 1, w);
      }
    }
  },
};
