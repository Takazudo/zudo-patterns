import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'beamSize',
    label: 'Beam Size',
    min: 0.25,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'wander',
    label: 'Wander Radius',
    min: 0.1,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * spotlight-drift — a soft elliptical pool of light that drifts in a slow closed
 * loop over a dim wash, like a theatre spotlight wandering across a backdrop. The
 * beam is wider than it is tall, giving an angled-stage feel.
 *
 * Motion: the spotlight center traces an ellipse (cos/sin of phase) over exactly
 * one cycle per 4s loop, returning to its start at t=4s.
 */
// scheme-mode: semantic — one fg spotlight pool drifting over a dim bg
export const spotlightDrift: PatternGenerator = {
  name: 'spotlight-drift',
  displayName: 'Spotlight Drift',
  description: 'A soft elliptical pool of light wanders in a slow closed loop like a theatre spotlight across a backdrop',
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
    const beamSize = getParam(options, paramDefs, 'beamSize');
    const wander = getParam(options, paramDefs, 'wander');
    const granularity = getParam(options, paramDefs, 'granularity');

    const beam = fgColors[0] ?? bg;
    const phase = loopPhase(options.timeSec, 4, 1);

    const cx = width / 2 + Math.cos(phase) * width * wander;
    const cy = height / 2 + Math.sin(phase) * height * wander;
    // Granularity scales the beam radius (higher = a broader, softer pool).
    const rx = Math.min(width, height) * beamSize * 1.4 * granularity;
    const ry = Math.min(width, height) * beamSize * granularity;

    // Draw the elliptical beam by scaling a circular radial gradient.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx / ry, 1);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
    grad.addColorStop(0, withAlpha(beam, 0.85));
    grad.addColorStop(0.55, withAlpha(beam, 0.35));
    grad.addColorStop(1, withAlpha(beam, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, ry, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },
};
