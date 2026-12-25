import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripes',
    label: 'Stripe Count',
    min: 6,
    max: 32,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'shimmerWidth',
    label: 'Shimmer Width',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
  },
  granularityParam(),
];

/**
 * shimmer-sweep — fixed vertical stripes overlaid by a soft diagonal highlight
 * band that glides across the field, like light raking over brushed metal or
 * a "skeleton loading" shimmer.
 *
 * Motion: the highlight's centre travels one full width over the 4s loop and
 * wraps, so the gleam sweeps continuously and the t=0 frame equals the t=4s
 * frame (seamless). The stripes themselves never move — only the gleam.
 */
// scheme-mode: indexed — stripes cycle fgColors, highlight lerps toward white
export const shimmerSweep: PatternGenerator = {
  name: 'shimmer-sweep',
  displayName: 'Shimmer Sweep',
  description: 'A soft diagonal highlight glides across fixed stripes like light raking over brushed metal or a loading shimmer',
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
    const stripes = Math.round(getParam(options, paramDefs, 'stripes'));
    const shimmerWidth = getParam(options, paramDefs, 'shimmerWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity multiplies stripe density and column sampling resolution.
    const count = Math.max(2, Math.round(stripes * granularity));
    const pitch = width / count;
    const step = Math.max(1, Math.round(2 / granularity));
    const phaseNorm = loopPhase(options.timeSec, 4, 1) / (2 * Math.PI);
    const half = shimmerWidth / 2;

    // Slice the canvas into short vertical bands so the gleam can rake at a
    // slant: each row-band offsets the gleam coordinate, giving a diagonal sweep.
    const rowStep = Math.max(2, Math.round(8 / granularity));
    for (let y = 0; y < height; y += rowStep) {
      const slant = (y / height) * 0.5;
      for (let x = 0; x < width; x += step) {
        const idx = Math.floor(x / pitch) % palette.length;
        const base = palette[idx];
        const u = (x / width + slant) % 1;
        // Wrapped distance of this column from the travelling gleam centre.
        let d = Math.abs(u - phaseNorm);
        d = Math.min(d, 1 - d);
        const gleam = d < half ? Math.pow(1 - d / half, 2) : 0;
        ctx.fillStyle = gleam > 0 ? lerpColor(base, '#ffffff', gleam * 0.85) : base;
        ctx.fillRect(x, y, step + 1, rowStep + 1);
      }
    }
  },
};
