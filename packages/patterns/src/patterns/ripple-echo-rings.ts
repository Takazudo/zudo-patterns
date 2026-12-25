import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ripple Rings',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'echoes',
    label: 'Echo Sources',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * ripple-echo-rings — one or more concentric ring sources whose rings continuously
 * march outward and fade, like raindrop ripples echoing across a pond. New rings
 * are born at the center as old ones dissolve at the rim.
 *
 * Motion: each ring's radius grows linearly with a looping phase; the fractional
 * loop offset (modulo 1) recycles rings seamlessly so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — concentric rings cycle fgColors outward
export const rippleEchoRings: PatternGenerator = {
  name: 'ripple-echo-rings',
  displayName: 'Ripple Echo Rings',
  description: 'Concentric rings marching steadily outward and fading like raindrop ripples echoing across a pond, reborn at the center as they dissolve at the rim',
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
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const echoes = Math.round(getParam(options, paramDefs, 'echoes'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : ['#888888'];

    const totalRings = Math.max(3, Math.round(ringCount * granularity));
    const maxR = Math.hypot(width, height) * 0.55;

    // Looping phase in [0,1); rings advance by this fraction each frame.
    const t = ((options.timeSec ?? 0) / 4) % 1;

    ctx.lineWidth = Math.max(1, maxR * 0.012);

    for (let e = 0; e < echoes; e++) {
      // Echo sources scattered toward the canvas center region.
      const ex = echoes === 1 ? width / 2 : width * (0.3 + rand() * 0.4);
      const ey = echoes === 1 ? height / 2 : height * (0.3 + rand() * 0.4);
      for (let i = 0; i < totalRings; i++) {
        // Each ring's normalized lifetime cycles through [0,1).
        const life = ((i / totalRings) + t) % 1;
        const radius = life * maxR;
        // Fade in near birth, fade out near the rim.
        const alpha = Math.sin(life * Math.PI) * 0.7;
        if (alpha <= 0.01) continue;
        ctx.strokeStyle = withAlpha(palette[i % palette.length], alpha);
        ctx.beginPath();
        ctx.arc(ex, ey, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
