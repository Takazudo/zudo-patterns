import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripes',
    label: 'Sun Stripes',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * retro-sun-pulse — the classic 80s synthwave sun: a large disc low on the
 * horizon, sliced by horizontal cut-out stripes, that gently pulses in radius
 * and whose stripe gaps breathe open and closed in time.
 *
 * Motion: the sun radius breathes with sin(phase) while the horizontal cut-out
 * stripes scroll upward by exactly one stripe-span per loop, so the gaps drift
 * through the disc. phase completes one full cycle over the 4s loop (loopPhase,
 * cycles=1) so both the breath and the stripe scroll return to t=0 at t=4s.
 * Disc centre/colours are fixed.
 */
// scheme-mode: indexed — sun gradient between two fgColors over bg
export const retroSunPulse: PatternGenerator = {
  name: 'retro-sun-pulse',
  displayName: 'Retro Sun Pulse',
  description: 'A synthwave horizon sun sliced by horizontal cut-out stripes that pulses in radius while its stripe gaps breathe open and closed',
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
    const stripes = Math.round(getParam(options, paramDefs, 'stripes'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const pulse = (Math.sin(phase) + 1) / 2; // 0..1
    const scroll = phase / (Math.PI * 2); // 0..1 over the loop

    const palette = fgColors.length > 0 ? fgColors : [bg, bg];
    const top = palette[0];
    const bottom = palette[palette.length > 1 ? 1 : 0];

    const cx = width / 2;
    const cy = height * 0.62;
    // Granularity scales the sun's base size; pulse adds ±12%.
    const baseR = (Math.min(width, height) * 0.42) * granularity;
    const radius = baseR * (0.88 + pulse * 0.24);

    // Draw the sun as horizontal scan-rows so we can tint top→bottom and carve
    // the cut-out stripes that breathe with the pulse.
    const rows = Math.max(32, Math.floor(radius * 2));
    const gapThickness = (radius / stripes) * (0.15 + pulse * 0.5);
    const stripeSpan = (radius * 2) / stripes;

    for (let i = 0; i <= rows; i++) {
      const y = cy - radius + (i / rows) * radius * 2;
      const dy = y - cy;
      if (Math.abs(dy) > radius) continue;
      const half = Math.sqrt(Math.max(0, radius * radius - dy * dy));
      // Carve breathing gaps that scroll upward by one stripe-span per loop:
      // skip rows whose phase-shifted distance into a stripe slot falls within
      // the gap thickness (only on the lower half, synthwave-style).
      if (dy > 0) {
        const shifted = dy - scroll * stripeSpan;
        const into = ((shifted % stripeSpan) + stripeSpan) % stripeSpan;
        if (into < gapThickness) continue;
      }
      const t = (y - (cy - radius)) / (radius * 2);
      ctx.fillStyle = lerpColor(top, bottom, t);
      ctx.fillRect(cx - half, y, half * 2, (radius * 2) / rows + 1);
    }
  },
};
