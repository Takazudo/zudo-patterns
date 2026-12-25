import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'leaks',
    label: 'Leak Count',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'bloom',
    label: 'Bloom Size',
    min: 0.3,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * light-leak-drift — warm blooms of light bleed in from the canvas edges and
 * slowly slide along the borders, like film light leaks. Each leak orbits an
 * edge anchor on its own looped path.
 *
 * Motion: each leak's anchor advances around an elliptical edge path by an
 * integer number of cycles over 4s, so all leaks return to their start at t=4s.
 */
// scheme-mode: indexed — additive fg blooms over a dark bg base
export const lightLeakDrift: PatternGenerator = {
  name: 'light-leak-drift',
  displayName: 'Light Leak Drift',
  description: 'Warm blooms of light bleed in from the edges and slide along the borders like analog film light leaks',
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

    const { width, height, rand } = options;
    const leaks = Math.round(getParam(options, paramDefs, 'leaks'));
    const bloom = getParam(options, paramDefs, 'bloom');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const minDim = Math.min(width, height);
    // Granularity scales the bloom radius (larger granularity = bigger leaks).
    const baseR = minDim * bloom * granularity;

    for (let i = 0; i < leaks; i++) {
      // Fixed per-leak structural offsets from rand (never advance for motion).
      const seedAngle = rand() * Math.PI * 2;
      // Odd cycle counts {1,3} keep each leak's t=0 and t=2 states distinct.
      const cycles = 1 + 2 * Math.floor(rand() * 2);
      const orbit = 0.3 + rand() * 0.3;
      const hueIdx = Math.floor(rand() * palette.length);

      const a = seedAngle + phase * cycles;
      // Anchor drifts on an elliptical path hugging the canvas perimeter.
      const ax = width * 0.5 + Math.cos(a) * width * orbit;
      const ay = height * 0.5 + Math.sin(a * 1.3 + seedAngle) * height * orbit;

      const r = baseR * (0.7 + 0.3 * Math.cos(phase * cycles + seedAngle));
      const grad = ctx.createRadialGradient(ax, ay, 0, ax, ay, Math.max(1, r));
      const tint = lerpColor(palette[hueIdx], '#ffffff', 0.2);
      grad.addColorStop(0, withAlpha(tint, 0.7));
      grad.addColorStop(0.5, withAlpha(tint, 0.25));
      grad.addColorStop(1, withAlpha(tint, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
  },
};
