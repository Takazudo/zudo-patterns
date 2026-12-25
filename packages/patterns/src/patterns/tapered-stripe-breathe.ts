import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'stripeCount',
    label: 'Stripe Count',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'breatheAmount',
    label: 'Breathe Amount',
    min: 0.1,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
  },
  colorOffsetParam(),
];

/**
 * Tapered Stripe Breathe — vertical stripes whose individual widths swell and
 * shrink in a traveling wave, so the field of stripes appears to "breathe."
 * Each stripe's width is modulated by a sinusoid keyed to its index plus a
 * time phase; the total width is renormalized to the canvas so no gaps appear.
 *
 * Motion: the modulation phase advances by an integer number of 2π cycles over
 * the 4s loop (via loopPhase), so t=0 and t=duration match (seamless). The
 * per-stripe index offset means the still frame at t=0 already shows an uneven
 * (mid-breath) profile, so t=0 differs from t=2.
 */
// scheme-mode: indexed — successive stripes cycle through fgColors
export const taperedStripeBreathe: PatternGenerator = {
  name: 'tapered-stripe-breathe',
  displayName: 'Tapered Stripe Breathe',
  description: 'A row of vertical stripes whose widths swell and pinch in a slow traveling wave, like an accordion catching its breath',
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
    const g = getParam(options, paramDefs, 'granularity');
    const breatheAmount = getParam(options, paramDefs, 'breatheAmount');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Granularity scales the stripe count: higher granularity = more, thinner stripes.
    const baseCount = Math.round(getParam(options, paramDefs, 'stripeCount'));
    const count = Math.max(3, Math.round(baseCount * g));

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Phase advances a whole number of cycles over 4s → seamless loop.
    const t = options.timeSec ?? 0;
    const phase = (2 * Math.PI * t) / 4;
    // Spatial frequency of the width-modulation wave across the stripe row.
    const waveFreq = (Math.PI * 2 * 2) / count;

    // First pass: compute each stripe's modulated weight, then normalize so the
    // weights sum to the canvas width (keeps coverage gapless every frame).
    const weights: number[] = [];
    let total = 0;
    for (let i = 0; i < count; i++) {
      const w = 1 + breatheAmount * Math.sin(i * waveFreq - phase);
      weights.push(w);
      total += w;
    }

    let xCursor = 0;
    for (let i = 0; i < count; i++) {
      const sw = (weights[i] / total) * width;
      // Round to avoid sub-pixel seams; last stripe extends to the edge.
      const x0 = Math.round(xCursor);
      xCursor += sw;
      const x1 = i === count - 1 ? width : Math.round(xCursor);
      const colorIdx = wrapIndex(i + colorOffset, palette.length);
      ctx.fillStyle = palette[colorIdx];
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0), height);
    }
  },
};
