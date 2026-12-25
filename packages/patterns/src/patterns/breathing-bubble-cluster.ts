import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'count',
    label: 'Bubble Count',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'breathAmt',
    label: 'Breath Depth',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * breathing-bubble-cluster — a scattered field of translucent bubbles, each with
 * a soft rim and a small specular highlight, all gently breathing: every bubble
 * swells and contracts on its own phase so the cluster pulses asynchronously.
 *
 * Motion: each bubble's radius is modulated by a sine of a per-bubble phase plus
 * one full loop cycle (seamless); randomized phases stagger the breathing.
 */
// scheme-mode: semantic — translucent bubbles drawn from fg pool
export const breathingBubbleCluster: PatternGenerator = {
  name: 'breathing-bubble-cluster',
  displayName: 'Breathing Bubble Cluster',
  description: 'A scattered field of translucent rimmed bubbles, each swelling and contracting on its own phase so the whole cluster breathes asynchronously',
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
    const count = Math.round(getParam(options, paramDefs, 'count'));
    const breathAmt = getParam(options, paramDefs, 'breathAmt');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : ['#888888'];
    const minDim = Math.min(width, height);
    const baseR = (minDim * 0.08) / granularity;

    // One full breathing cycle per loop; per-bubble phase offsets stagger it.
    const phase = loopPhase(options.timeSec, 4, 1);

    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const r0 = baseR * (0.5 + rand() * 1.2);
      const ph = rand() * Math.PI * 2;
      const color = palette[i % palette.length];

      const breath = 1 + breathAmt * Math.sin(phase + ph);
      const r = r0 * breath;

      // Soft fill.
      ctx.fillStyle = withAlpha(color, 0.32);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();

      // Rim.
      ctx.strokeStyle = withAlpha(color, 0.6);
      ctx.lineWidth = Math.max(1, r * 0.06);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();

      // Specular highlight (upper-left).
      ctx.fillStyle = withAlpha(lighten(color, 0.5), 0.7);
      ctx.beginPath();
      ctx.arc(x - r * 0.3, y - r * 0.3, r * 0.16, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
