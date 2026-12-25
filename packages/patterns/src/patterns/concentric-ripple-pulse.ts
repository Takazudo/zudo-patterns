import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringGap',
    label: 'Ring Gap',
    min: 6,
    max: 18,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'rippleCycles',
    label: 'Ripple Cycles',
    min: 1,
    max: 3,
    // Odd-only (1 or 3): an even cycle count makes a 2s half-loop coincide with
    // a whole sub-period, freezing the apparent motion at the loop midpoint.
    step: 2,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * concentric-ripple-pulse — a single nested stack of concentric rings centered
 * on the canvas, whose individual stroke widths swell and thin as a wave
 * travels inward from the rim toward the center, like a still pond rippling.
 *
 * Motion: each ring's line width is a cosine of loopPhase minus its radius, so
 * the thickness crest marches inward; integer cycles close the loop at t=4s.
 */
// scheme-mode: gradient — rings blend across the palette from center outward
export const concentricRipplePulse: PatternGenerator = {
  name: 'concentric-ripple-pulse',
  displayName: 'Concentric Ripple Pulse',
  description: 'A centered stack of concentric rings whose stroke widths swell and thin as a thickness wave marches inward from the rim, like a rippling pond',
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
    const baseGap = getParam(options, paramDefs, 'ringGap');
    const rippleCycles = Math.round(getParam(options, paramDefs, 'rippleCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity tightens the ring spacing: bigger granularity = denser rings.
    const gap = Math.max(3, baseGap / granularity);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) * 0.55;
    const ringCount = Math.ceil(maxR / gap) + 4;
    const phase = loopPhase(options.timeSec, 4, rippleCycles);

    for (let i = ringCount; i >= 1; i--) {
      const radius = i * gap;
      // Thickness crest travels inward as phase advances.
      const w = 1 + 3.2 * (0.5 + 0.5 * Math.cos(phase - i * 0.55));
      const u = (i / ringCount) * (palette.length - 1);
      const lo = Math.floor(u);
      const hi = Math.min(lo + 1, palette.length - 1);
      ctx.strokeStyle = lerpColor(palette[lo], palette[hi], u - lo);
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
};
