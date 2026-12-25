import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'softness',
    label: 'Tint Softness',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * conic-tint-sweep — a gentle two-color conic tint: a single soft transition
 * sweeps once around the canvas center, washing from one fg tone to another and
 * back. Far softer than conic-gradient-spin's many hard wedges — this is one
 * smooth bright-side/dim-side gradient that slowly rotates.
 *
 * Motion: the conic offset advances by exactly one full turn over the 4s loop,
 * so the sweep returns to its t=0 orientation at t=4s (seamless).
 */
// scheme-mode: indexed — two fg tones in a single soft conic tint, rotating
export const conicTintSweep: PatternGenerator = {
  name: 'conic-tint-sweep',
  displayName: 'Conic Tint Sweep',
  description: 'A gentle two-color conic tint with one soft transition that sweeps slowly around the canvas center',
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
    const softness = getParam(options, paramDefs, 'softness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colA = palette[colorOffset % palette.length];
    const colB = palette[(colorOffset + 1) % palette.length];

    const phase = loopPhase(options.timeSec, 4, 1);
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.hypot(width, height);
    // Granularity scales the angular resolution: higher = finer wedges = smoother.
    const segments = Math.max(48, Math.floor(160 * granularity));

    for (let s = 0; s < segments; s++) {
      const a0 = (s / segments) * Math.PI * 2 - phase;
      const a1 = ((s + 1) / segments) * Math.PI * 2 - phase;
      // Single smooth transition: cos of the angle gives one bright/dim sweep.
      const ang = (s / segments) * Math.PI * 2;
      const t = 0.5 + 0.5 * Math.cos(ang);
      // Softness eases the transition toward the midpoint for a gentler wash.
      const eased = 0.5 + (t - 0.5) * softness;
      ctx.fillStyle = lerpColor(colA, colB, eased);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, a0, a1 + 0.01);
      ctx.closePath();
      ctx.fill();
    }
  },
};
