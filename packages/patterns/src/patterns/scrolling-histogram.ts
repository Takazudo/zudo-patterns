import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bars',
    label: 'Bar Count',
    min: 8,
    max: 28,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'scrollCycles',
    label: 'Scroll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * scrolling-histogram — a bar chart whose columns march steadily leftward, like
 * a live data feed. Each bar's height is sampled from a continuous wave that
 * scrolls with the bars, so new columns rise in from the right edge and old
 * ones slide off the left in a seamless ticker.
 *
 * Motion: the horizontal scroll offset advances exactly one bar-width per
 * 1/bars of the loop and the height wave shares the same loopPhase, so the
 * chart at t=0 is identical to t=4s.
 */
// scheme-mode: indexed — each bar tinted by height bucket into fgColors
export const scrollingHistogram: PatternGenerator = {
  name: 'scrolling-histogram',
  displayName: 'Scrolling Histogram',
  description: 'A live-feed bar chart whose columns march leftward as new bars rise in from the right edge, heights sampled from a scrolling wave so the ticker loops seamlessly',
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
    const bars = Math.round(getParam(options, paramDefs, 'bars'));
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // phase normalised 0..2π; convert to a 0..1 scroll fraction.
    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    const scroll = phase / (Math.PI * 2);

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // granularity scales the effective bar density.
    const effBars = Math.max(4, Math.round(bars * granularity));
    const barW = width / effBars;
    const gap = barW * 0.18;
    // Draw extra columns on both sides so the scroll never reveals a gap.
    const startIdx = -2;
    const endIdx = effBars + 4;
    const scrollPx = scroll * barW;

    for (let i = startIdx; i < endIdx; i++) {
      // The data index that owns this slot advances as the chart scrolls.
      const dataIdx = i + Math.floor(scroll);
      // Continuous height wave sampled at the data index (scrolls with bars).
      const w = dataIdx * 0.55;
      const h01 =
        0.25 +
        0.35 * (Math.sin(w) * 0.5 + 0.5) +
        0.3 * (Math.sin(w * 2.3 + 1.7) * 0.5 + 0.5);
      const barH = h01 * height * 0.9;
      const x = i * barW - scrollPx;
      const y = height - barH;
      const bucket = Math.min(palette.length - 1, Math.floor(h01 * palette.length));
      ctx.fillStyle = palette[bucket];
      ctx.fillRect(x + gap / 2, y, barW - gap, barH);
    }
  },
};
