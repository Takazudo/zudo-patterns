import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hubs',
    label: 'Signal Hubs',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'rippleCycles',
    label: 'Ripple Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * signal-ripple-network — scattered transmitter hubs each emitting expanding
 * concentric signal rings that grow outward and fade, like radio broadcast pulses.
 *
 * Motion: each ring's radius grows with the loop phase and wraps an integer number
 * of times over 4s (loopPhase), so the broadcast cycle repeats seamlessly.
 */
// scheme-mode: indexed — hub markers one fg, expanding signal rings another
export const signalRippleNetwork: PatternGenerator = {
  name: 'signal-ripple-network',
  displayName: 'Signal Ripple Network',
  description: 'Scattered transmitter hubs each radiate expanding concentric signal rings that grow and fade, mapping wireless broadcast pulses rolling across the field',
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
    const hubs = Math.round(getParam(options, paramDefs, 'hubs'));
    const rippleCycles = Math.round(getParam(options, paramDefs, 'rippleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const hubColor = palette[0];
    const ringColor = palette[1 % palette.length];

    const count = Math.max(2, Math.round(hubs * granularity));
    const maxR = Math.hypot(width, height) * 0.5;
    const ringsPerHub = 3;

    const phase = loopPhase(options.timeSec, 4, rippleCycles);
    const frac = phase / (2 * Math.PI);

    ctx.lineWidth = Math.max(0.6, Math.min(width, height) * 0.01);

    for (let i = 0; i < count; i++) {
      // rand: fixed per-hub position + phase offset.
      const hx = rand() * width;
      const hy = rand() * height;
      const hubOffset = rand();

      for (let k = 0; k < ringsPerHub; k++) {
        // Each ring is offset within the 0..1 expansion window.
        const t = (frac + hubOffset + k / ringsPerHub) % 1;
        const radius = t * maxR;
        const alpha = (1 - t) * 0.8;
        ctx.strokeStyle = withAlpha(ringColor, alpha);
        ctx.beginPath();
        ctx.arc(hx, hy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = hubColor;
      ctx.beginPath();
      ctx.arc(hx, hy, Math.max(1.5, maxR * 0.02), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
