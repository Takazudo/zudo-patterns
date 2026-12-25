import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Ring Density',
    min: 12,
    max: 40,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'driftRadius',
    label: 'Drift Radius',
    min: 0.02,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam(),
];

/**
 * ring-moire-drift — two overlapping families of evenly spaced concentric rings
 * whose centers slowly circle each other. Where the two ring sets cross, a
 * shimmering moiré interference pattern emerges and drifts as the offset shifts.
 *
 * Motion: the second center orbits the first once over the 4s loop (seamless),
 * continuously sliding the moiré fringes across the canvas.
 */
// scheme-mode: indexed — the two ring families pick two fgColors
export const ringMoireDrift: PatternGenerator = {
  name: 'ring-moire-drift',
  displayName: 'Ring Moiré Drift',
  description: 'Two families of concentric rings whose centers slowly circle each other, conjuring a shimmering moiré interference pattern that drifts across the canvas',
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
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const driftRadius = getParam(options, paramDefs, 'driftRadius');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : ['#888888'];
    const colorA = palette[0];
    const colorB = palette[1 % palette.length];

    const ringCount = Math.max(6, Math.round(rings * granularity));
    const maxR = Math.hypot(width, height) * 0.6;
    const minDim = Math.min(width, height);

    const cx = width / 2;
    const cy = height / 2;
    // Second center orbits the first; +0.25 turn so t=0 is mid-drift.
    const a = loopPhase(options.timeSec, 4, 1) + Math.PI * 0.5;
    const off = minDim * driftRadius;
    const c2x = cx + Math.cos(a) * off;
    const c2y = cy + Math.sin(a) * off;

    ctx.lineWidth = Math.max(1, maxR * 0.004);

    for (let i = 1; i <= ringCount; i++) {
      const r = (maxR * i) / ringCount;
      ctx.strokeStyle = withAlpha(colorA, 0.4);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(colorB, 0.4);
      ctx.beginPath();
      ctx.arc(c2x, c2y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
};
