import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reach',
    label: 'Glow Reach',
    min: 0.4,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'intensity',
    label: 'Glow Intensity',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * corner-glow-cycle — four soft radial glows anchored in the canvas corners, each
 * a different fg color, brightening and dimming out of phase so the light appears
 * to chase around the frame.
 *
 * Motion: each corner's brightness is a sine of (phase + per-corner offset) over
 * one cycle per 4s loop, so the full chase returns to its t=0 state at t=4s.
 */
// scheme-mode: indexed — four fg corner glows pulsing out of phase
export const cornerGlowCycle: PatternGenerator = {
  name: 'corner-glow-cycle',
  displayName: 'Corner Glow Cycle',
  description: 'Four colored corner glows brighten and dim out of phase so the light seems to chase around the frame',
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
    const reach = getParam(options, paramDefs, 'reach');
    const intensity = getParam(options, paramDefs, 'intensity');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, 1);
    // Granularity scales each glow's radius (higher = larger, softer pools).
    const radius = Math.hypot(width, height) * 0.7 * reach * granularity;

    const corners: { x: number; y: number }[] = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ];
    // Pick a fg color per corner up front (structural rand, never per frame).
    const colorStart = Math.floor(rand() * palette.length);

    for (let i = 0; i < 4; i++) {
      const c = corners[i];
      const col = palette[(colorStart + i) % palette.length];
      // Out-of-phase pulse: each corner offset by a quarter cycle.
      const pulse = 0.5 + 0.5 * Math.cos(phase - (i * Math.PI) / 2);
      const a = intensity * pulse;
      const grad = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, radius);
      grad.addColorStop(0, withAlpha(col, a));
      grad.addColorStop(0.6, withAlpha(col, a * 0.4));
      grad.addColorStop(1, withAlpha(col, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
  },
};
