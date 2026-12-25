import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Gradient Bands',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sweeping-gradient-bands — broad soft-edged colour bands, each a smooth
 * gradient between two palette hues, that glide horizontally across the canvas
 * like coloured spotlights sweeping a stage.
 *
 * Motion: the band field translates by an integer number of band periods over
 * the 4s loop (sweepCycles full sweeps), so it slides continuously and the t=0
 * frame equals the t=4s frame (seamless).
 */
// scheme-mode: indexed — gradient stops drawn from consecutive fgColors
export const sweepingGradientBands: PatternGenerator = {
  name: 'sweeping-gradient-bands',
  displayName: 'Sweeping Gradient Bands',
  description: 'Broad soft-edged gradient bands glide sideways across the canvas like coloured spotlights sweeping a stage',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, sweepCycles) / (2 * Math.PI);
    const shift = phase * bands;
    // Granularity sets the horizontal sample resolution of the soft gradient.
    const step = Math.max(1, Math.round(2 / granularity));

    for (let x = 0; x < width; x += step) {
      // Continuous band coordinate, translated by the sweep over time.
      const u = (x / width) * bands + shift;
      const lo = ((Math.floor(u) % palette.length) + palette.length) % palette.length;
      const hi = (lo + 1) % palette.length;
      const frac = u - Math.floor(u);
      // Cosine ease across each band for soft, light-like edges.
      const eased = 0.5 - 0.5 * Math.cos(frac * Math.PI);
      ctx.fillStyle = lerpColor(palette[lo], palette[hi], eased);
      ctx.fillRect(x, 0, step + 1, height);
    }
  },
};
