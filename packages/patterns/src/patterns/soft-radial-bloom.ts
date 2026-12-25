import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spread',
    label: 'Bloom Spread',
    min: 0.4,
    max: 1.3,
    step: 0.05,
    defaultValue: 0.85,
  },
  {
    type: 'slider',
    key: 'breathAmount',
    label: 'Breath Amount',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * soft-radial-bloom — a centered soft radial gradient that swells and recedes,
 * like a lamp slowly brightening behind frosted glass. A single fg color blooms
 * out of the bg, its radius gently breathing.
 *
 * Motion: the bloom radius is modulated by cos(phase) over exactly one cycle per
 * 4s loop, so t=0 (cos=1, widest) lands on the same frame as t=4s (seamless).
 */
// scheme-mode: semantic — one fg color blooming softly out of the bg
export const softRadialBloom: PatternGenerator = {
  name: 'soft-radial-bloom',
  displayName: 'Soft Radial Bloom',
  description: 'A centered soft radial glow that swells and recedes like a lamp brightening behind frosted glass',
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
    const spread = getParam(options, paramDefs, 'spread');
    const breathAmount = getParam(options, paramDefs, 'breathAmount');
    const granularity = getParam(options, paramDefs, 'granularity');

    const bloom = fgColors[0] ?? bg;
    const phase = loopPhase(options.timeSec, 4, 1);
    const breath = Math.cos(phase);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(cx, cy);
    // Granularity scales the number of concentric rings approximating the gradient:
    // higher granularity = more rings = smoother falloff.
    const rings = Math.max(24, Math.floor(72 * granularity));
    const radius = maxR * spread * (1 + breathAmount * breath);

    for (let i = rings; i >= 0; i--) {
      const t = i / rings;
      const r = radius * t;
      // Bright at the center, fading to bg toward the edge.
      const k = Math.pow(t, 1.7);
      ctx.fillStyle = lerpColor(bloom, bg, k);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
