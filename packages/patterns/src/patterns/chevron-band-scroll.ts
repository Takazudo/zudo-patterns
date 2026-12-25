import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandHeight',
    label: 'Band Height',
    min: 10,
    max: 40,
    step: 1,
    defaultValue: 22,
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
 * chevron-band-scroll — solid filled chevron bands (alternating palette colors)
 * that scroll continuously downward as a single conveyor of nested Vs.
 *
 * Motion: the vertical offset advances by an integer number of band pitches over
 * the 4s loop, so the band lattice re-registers exactly at t=4s (seamless). The
 * bands are FILLED ribbons (not strokes), distinguishing this from chevron-scroll.
 */
// scheme-mode: indexed — alternating filled bands take consecutive palette colors
export const chevronBandScroll: PatternGenerator = {
  name: 'chevron-band-scroll',
  displayName: 'Chevron Band Scroll',
  description: 'Solid filled chevron bands of alternating color flowing downward like a conveyor of stacked nested Vs',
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
    const bandHeight = Math.round(getParam(options, paramDefs, 'bandHeight'));
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the chevron span: higher granularity = narrower Vs (more apexes).
    const apexSpan = Math.max(20, Math.round(80 / granularity));
    const cols = Math.ceil(width / apexSpan) + 2;
    const peak = bandHeight * 0.8;

    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    const scrollY = (phase / (2 * Math.PI)) * bandHeight;

    const bands = Math.ceil(height / bandHeight) + 4;
    for (let b = -2; b < bands; b++) {
      const baseY = b * bandHeight + scrollY;
      ctx.fillStyle = palette[((b % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      // Top zigzag edge (down the V), left to right.
      for (let c = 0; c <= cols; c++) {
        const x = c * apexSpan;
        const y = baseY + (c % 2 === 0 ? 0 : peak);
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      // Bottom zigzag edge (parallel, one band lower), right to left.
      for (let c = cols; c >= 0; c--) {
        const x = c * apexSpan;
        const y = baseY + bandHeight + (c % 2 === 0 ? 0 : peak);
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
