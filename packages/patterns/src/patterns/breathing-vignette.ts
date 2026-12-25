import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Vignette Depth',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'breathAmount',
    label: 'Breath Amount',
    min: 0.05,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.25,
  },
  granularityParam(),
];

/**
 * breathing-vignette — a radial darkening that pulses in and out from the edges,
 * as if the frame were slowly breathing. The bright center stays put while the
 * dark falloff radius expands and contracts.
 *
 * Motion: the falloff radius is modulated by cos(phase) over exactly one cycle
 * per 4s loop, so t=0 (cos=1, widest) equals t=4s.
 */
// scheme-mode: semantic — bright fg center fading to dark bg edges
export const breathingVignette: PatternGenerator = {
  name: 'breathing-vignette',
  displayName: 'Breathing Vignette',
  description: 'A radial edge-darkening that slowly pulses inward and outward, making the frame appear to breathe',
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
    const depth = getParam(options, paramDefs, 'depth');
    const breathAmount = getParam(options, paramDefs, 'breathAmount');
    const granularity = getParam(options, paramDefs, 'granularity');

    const center = fgColors[0] ?? bg;
    const phase = loopPhase(options.timeSec, 4, 1);
    // cos(phase): 1 at t=0 → falloff at its widest (calm), shrinks then returns.
    const breath = Math.cos(phase);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(cx, cy);
    // Granularity scales how many concentric rings approximate the falloff:
    // higher granularity = more rings = smoother gradient.
    const rings = Math.max(24, Math.floor(64 * granularity));

    // Fill the bright center first.
    ctx.fillStyle = center;
    ctx.fillRect(0, 0, width, height);

    // The vignette radius breathes around its base.
    const baseInner = 0.35 + breathAmount * breath;
    for (let i = rings; i >= 0; i--) {
      const t = i / rings;
      const r = maxR * t;
      // Falloff: bright inside baseInner, darkening toward the edge.
      const fall = Math.max(0, (t - baseInner) / (1 - baseInner));
      const k = Math.pow(fall, 1.6) * depth;
      ctx.fillStyle = lerpColor(center, bg, k);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
