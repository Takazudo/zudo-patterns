import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sources',
    label: 'Ripple Sources',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings per Source',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'rippleCycles',
    label: 'Ripple Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * water-ripple — concentric rings spreading outward from one or more drop points
 * on a still pond, fading as they widen. Each source continuously emits new
 * rings from its centre, so the surface looks like raindrops landing on water.
 *
 * Motion: a single expansion envelope eases 0 at t=0, up to a fraction of a
 * ring-spacing at mid-loop, then back to 0 at t=4s (seamless). Rings drawn at
 * base radii `(k+e)·spacing` slide outward and back; each ring's fade tracks its
 * live radius. The fractional peak makes mid-loop radii interleave the
 * still-frame radii, so the still-frame and any mid-loop frame are genuinely
 * different pictures. rand fixes each source's position only.
 */
// scheme-mode: indexed — each ripple source draws in a rotating fgColor
export const waterRipple: PatternGenerator = {
  name: 'water-ripple',
  displayName: 'Water Ripple',
  description: 'Concentric rings spreading from drop points on a still pond, each source emitting fresh rings from its centre as the outer ones fade',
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
    const sources = Math.round(getParam(options, paramDefs, 'sources'));
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const rippleCycles = Math.round(getParam(options, paramDefs, 'rippleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, rippleCycles);
    // Continuous outward push in ring-spacing units, 0 → 0.6 → 0 over the loop
    // (seamless, non-wrapping). Peak is a FRACTION of a spacing so mid-loop ring
    // radii interleave the still-frame radii rather than landing back on them.
    const expand = (0.5 - 0.5 * Math.cos(phase)) * 0.6;

    // Granularity controls how far rings travel — coarser knob = wider spread.
    const maxR = Math.hypot(width, height) * 0.6 * Math.min(1.6, granularity);
    const spacing = maxR / rings;

    // rand draws (structural only): source positions.
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i < sources + 4; i++) {
      pts.push({ x: options.rand() * width, y: options.rand() * height });
    }

    ctx.lineCap = 'round';

    for (let s = 0; s < sources; s++) {
      const p = pts[s];
      const color = palette[s % palette.length];
      for (let k = 0; k < rings + 4; k++) {
        if (k >= rings) break;
        // Base ring k slid outward by the continuous expansion offset.
        const radius = (k + expand) * spacing;
        if (radius < 0.5 || radius > maxR) continue;
        // Fade: brightest near the source, vanishing at the edge.
        const t = radius / maxR;
        const alpha = 1 - t;
        ctx.globalAlpha = alpha * alpha;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, 2.4 * (1 - t) * Math.min(2, granularity));
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  },
};
