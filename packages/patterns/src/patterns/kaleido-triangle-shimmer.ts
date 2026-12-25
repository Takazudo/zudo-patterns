import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'mirrors',
    label: 'Mirror Wedges',
    min: 4,
    max: 16,
    step: 2,
    defaultValue: 8,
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
 * kaleido-triangle-shimmer — a kaleidoscope built from mirrored triangular
 * wedges fanning out from the center; the wedge ring slowly rotates while each
 * wedge's fill brightens and dims out of phase, giving a faceted shimmer.
 *
 * Motion: a global rotation (phase) plus a per-wedge shimmer = sin(phase·2 +
 * wedgeIndex); both are phase-locked to the 4s loop so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — mirrored wedges shimmer between adjacent fgColors
export const kaleidoTriangleShimmer: PatternGenerator = {
  name: 'kaleido-triangle-shimmer',
  displayName: 'Kaleido Triangle Shimmer',
  description: 'Mirrored triangular wedges fanning from the center, the ring slowly rotating while each facet brightens and dims out of phase for a shimmering kaleidoscope',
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
    const mirrors = Math.round(getParam(options, paramDefs, 'mirrors'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    // Granularity multiplies the wedge count for a denser kaleidoscope.
    const wedges = Math.max(4, Math.round(mirrors * Math.max(0.5, granularity)));
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.hypot(width, height);
    const step = (Math.PI * 2) / wedges;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let i = 0; i < wedges; i++) {
      const a0 = i * step + phase;
      const a1 = a0 + step;
      const shimmer = 0.5 + 0.5 * Math.sin(phase * 2 + i);
      const colA = palette[i % palette.length];
      const colB = palette[(i + 1) % palette.length];
      ctx.fillStyle = lerpColor(colA, colB, shimmer);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius);
      ctx.lineTo(cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius);
      ctx.closePath();
      ctx.fill();
    }
  },
};
