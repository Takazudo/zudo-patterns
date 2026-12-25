import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'strands',
    label: 'Braid Strands',
    min: 3,
    max: 7,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * braid-shimmer-flow — horizontal bands of multi-strand braid whose over-under
 * crossings catch a shimmer of light that flows steadily along the length.
 *
 * Motion: a brightness wave travels horizontally across the woven crossings; its
 * phase advances by an integer number of cycles over the 4s loop (seamless).
 */
// scheme-mode: indexed — each braid strand takes a distinct fgColors entry
export const braidShimmerFlow: PatternGenerator = {
  name: 'braid-shimmer-flow',
  displayName: 'Braid Shimmer Flow',
  description: 'Horizontal braided bands whose over-and-under crossings catch a band of light that flows endlessly along the woven strands',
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
    const strands = Math.round(getParam(options, paramDefs, 'strands'));
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, shimmerCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity controls the horizontal density of crossings along each band.
    const bandHeight = height / strands;
    const cols = Math.max(8, Math.floor(14 * granularity)) + 4;
    const stepX = width / cols;

    for (let s = 0; s < strands + 4; s++) {
      if (s >= strands) break;
      const yMid = (s + 0.5) * bandHeight;
      const base = palette[s % palette.length];
      ctx.lineWidth = bandHeight * 0.6;
      ctx.lineCap = 'round';

      for (let c = 0; c < cols; c++) {
        const x0 = c * stepX;
        const x1 = x0 + stepX;
        // Over (up) / under (down) alternates per cell — the woven crossing.
        const over = (c + s) % 2 === 0;
        const sway = over ? -bandHeight * 0.3 : bandHeight * 0.3;
        // Shimmer: a travelling cosine highlight along x.
        const u = (c / cols) * Math.PI * 2 * shimmerCycles;
        const shimmer = 0.5 + 0.5 * Math.cos(u - phase);
        ctx.strokeStyle = lerpColor(base, '#ffffff', shimmer * 0.55);
        ctx.beginPath();
        ctx.moveTo(x0, yMid - sway);
        ctx.quadraticCurveTo((x0 + x1) / 2, yMid + sway, x1, yMid - sway);
        ctx.stroke();
      }
    }
  },
};
