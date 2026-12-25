import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'wedges',
    label: 'Color Wedges',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * conic-gradient-spin — an angular (conic) color sweep that rotates continuously
 * around the canvas center, blending between foreground palette wedges.
 *
 * Motion: the whole conic wheel rotates by an integer number of full turns over
 * the 4s loop, so t=0 and t=4s land on the same angular offset (seamless).
 */
// scheme-mode: indexed — wedges cycle through fgColors around the center
export const conicGradientSpin: PatternGenerator = {
  name: 'conic-gradient-spin',
  displayName: 'Conic Gradient Spin',
  description: 'An angular color wheel that rotates around the canvas center, sweeping smoothly through palette wedges',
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
    const wedges = Math.round(getParam(options, paramDefs, 'wedges'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the angular resolution of the sampled wheel: higher
    // granularity = finer angular steps (smoother blend, more draw segments).
    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const segments = Math.max(48, Math.floor(120 * granularity));

    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.hypot(width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ringStops: string[] = [];
    for (let i = 0; i <= wedges; i++) {
      ringStops.push(palette[i % palette.length]);
    }

    for (let s = 0; s < segments; s++) {
      const a0 = (s / segments) * Math.PI * 2 - phase;
      const a1 = ((s + 1) / segments) * Math.PI * 2 - phase;
      // Map the segment's angular position to a continuous wedge coordinate.
      const u = (s / segments) * wedges;
      const lo = Math.floor(u) % wedges;
      const frac = u - Math.floor(u);
      ctx.fillStyle = lerpColor(ringStops[lo], ringStops[lo + 1], frac);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, a0, a1 + 0.01);
      ctx.closePath();
      ctx.fill();
    }
  },
};
