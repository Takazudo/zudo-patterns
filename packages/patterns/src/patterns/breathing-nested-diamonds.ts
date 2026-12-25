import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Nested Rings',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * breathing-nested-diamonds — concentric diamond outlines radiating from the
 * canvas center that expand and contract together, the whole nest inhaling and
 * exhaling so the rings periodically crowd toward the middle then spread out.
 *
 * Motion: each ring's radius gains a breathing offset cos(phase − ringIndex),
 * so the breath propagates from the center outward ring by ring; phase completes
 * whole cycles over 4s so the nest returns to rest at t=4s.
 */
// scheme-mode: indexed — successive diamond rings step through fgColors from center out
export const breathingNestedDiamonds: PatternGenerator = {
  name: 'breathing-nested-diamonds',
  displayName: 'Breathing Nested Diamonds',
  description: 'Concentric diamond outlines radiating from center that inhale and exhale together, the whole nest crowding inward then spreading out',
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
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, breathCycles);
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    // Granularity tightens or loosens the ring spacing.
    const spacing = (maxR / rings) * (1 / Math.max(0.4, granularity * 0.5 + 0.5));

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Draw outermost first so inner diamonds paint on top.
    for (let i = rings + 4; i >= 1; i--) {
      // Per-ring phase offset makes the breath propagate outward.
      const breath = (0.5 + 0.5 * Math.cos(phase - i * 0.7)) * spacing;
      const radius = i * spacing - breath;
      if (radius <= 0) continue;
      ctx.fillStyle = palette[i % palette.length];
      ctx.beginPath();
      ctx.moveTo(cx, cy - radius);
      ctx.lineTo(cx + radius, cy);
      ctx.lineTo(cx, cy + radius);
      ctx.lineTo(cx - radius, cy);
      ctx.closePath();
      ctx.fill();
    }
  },
};
