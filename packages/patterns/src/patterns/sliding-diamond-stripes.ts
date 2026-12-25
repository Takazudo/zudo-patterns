import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'slideCycles',
    label: 'Slide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sliding-diamond-stripes — diagonal stripes packed with diamonds that drift
 * continuously along the diagonal, the whole patterned band gliding so the
 * diamonds appear to stream endlessly across the canvas in one direction.
 *
 * Motion: the diamond row index is offset by phase/(2π) cells, advancing exactly
 * one lattice step per cycle over 4s, so the stream is gap-free and t=0 ≡ t=4s.
 */
// scheme-mode: indexed — diagonal diamond rows step through fgColors as they slide
export const slidingDiamondStripes: PatternGenerator = {
  name: 'sliding-diamond-stripes',
  displayName: 'Sliding Diamond Stripes',
  description: 'Diagonal bands of diamonds that glide continuously along the diagonal, streaming endlessly across the canvas in one unbroken direction',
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
    const slideCycles = Math.round(getParam(options, paramDefs, 'slideCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, slideCycles);
    const cols = Math.max(2, Math.round(5 * granularity));
    const rows = Math.max(2, Math.round(5 * granularity));
    const cellW = width / cols;
    const cellH = height / rows;
    // Continuous diagonal drift, in pixels, advancing one cell per cycle.
    const driftX = (phase / (2 * Math.PI)) * cellW;
    const driftY = (phase / (2 * Math.PI)) * cellH;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = -2; r < rows + 4; r++) {
      for (let c = -2; c < cols + 4; c++) {
        const cx = ((c * cellW + driftX) % (width + cellW * 4)) - cellW;
        const cy = ((r * cellH + driftY) % (height + cellH * 4)) - cellH;
        const idx = (((c + r) % palette.length) + palette.length) % palette.length;
        ctx.fillStyle = palette[idx];
        ctx.beginPath();
        ctx.moveTo(cx, cy - cellH / 2);
        ctx.lineTo(cx + cellW / 2, cy);
        ctx.lineTo(cx, cy + cellH / 2);
        ctx.lineTo(cx - cellW / 2, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
