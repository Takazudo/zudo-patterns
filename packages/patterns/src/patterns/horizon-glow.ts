import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'horizonBlur',
    label: 'Horizon Blur',
    min: 0.1,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'drift',
    label: 'Horizon Drift',
    min: 0.02,
    max: 0.2,
    step: 0.02,
    defaultValue: 0.1,
  },
  granularityParam(),
];

/**
 * horizon-glow — a wide sky-to-ground wash with a bright glowing band where the
 * horizon sits, as if the sun were resting just below it. The horizon line drifts
 * slowly up and down so the glow rises and sets.
 *
 * Motion: the horizon height is modulated by cos(phase) over one cycle per 4s
 * loop, so the glow returns to its t=0 elevation at t=4s.
 */
// scheme-mode: indexed — sky fg above, ground fg below, bright horizon glow between
export const horizonGlow: PatternGenerator = {
  name: 'horizon-glow',
  displayName: 'Horizon Glow',
  description: 'A sky-to-ground wash with a bright glowing horizon band that slowly rises and sets like a low sun',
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
    const horizonBlur = getParam(options, paramDefs, 'horizonBlur');
    const drift = getParam(options, paramDefs, 'drift');
    const granularity = getParam(options, paramDefs, 'granularity');

    const sky = fgColors[0] ?? bg;
    const ground = fgColors[1] ?? bg;
    const glow = fgColors[2] ?? sky;

    const phase = loopPhase(options.timeSec, 4, 1);
    // Horizon line drifts up/down around the middle.
    const horizon = 0.5 + drift * Math.cos(phase);
    const blur = horizonBlur;

    // Granularity scales vertical sampling resolution: higher = finer rows.
    const step = Math.max(1, Math.round(2 / granularity));
    for (let y = 0; y < height; y += step) {
      const t = y / height;
      // Distance from the horizon band, normalized by blur.
      const d = Math.abs(t - horizon) / blur;
      // Base sky/ground split.
      const base = t < horizon ? lerpColor(sky, lerpColor(sky, bg, 0.3), t / horizon) : ground;
      // Glow concentrated at the horizon, fading with distance.
      const glowK = Math.max(0, 1 - d);
      ctx.fillStyle = lerpColor(base, glow, glowK * glowK);
      ctx.fillRect(0, y, width, step + 1);
    }
  },
};
