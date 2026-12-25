import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blobs',
    label: 'Blob Count',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'blobSize',
    label: 'Blob Size',
    min: 0.4,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  granularityParam(),
];

/**
 * bokeh-blob-drift — a few oversized, heavily-defocused color blobs that drift and
 * overlap across the whole frame, blending into a soft lava-lamp wash. Distinct
 * from bokeh-drift's many small twinkling discs: here a handful of huge, gauzy
 * blobs fill and mix the entire canvas.
 *
 * Motion: each blob's center traces an ellipse (cos/sin of phase × per-blob
 * cycle) over the 4s loop, returning to its start position at t=4s.
 */
// scheme-mode: indexed — a few huge translucent fg blobs drifting and mixing
export const bokehBlobDrift: PatternGenerator = {
  name: 'bokeh-blob-drift',
  displayName: 'Bokeh Blob Drift',
  description: 'A few oversized defocused color blobs drift and overlap into a soft lava-lamp wash across the frame',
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

    const { width, height, rand } = options;
    const blobs = Math.round(getParam(options, paramDefs, 'blobs'));
    const blobSize = getParam(options, paramDefs, 'blobSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const minDim = Math.min(width, height);
    // Granularity scales blob radius (higher = larger, gauzier blobs).
    const baseR = minDim * blobSize * granularity;

    type Blob = { bx: number; by: number; r: number; col: string; ex: number; ey: number; ph: number; cyc: number };
    const list: Blob[] = [];
    for (let i = 0; i < blobs; i++) {
      list.push({
        bx: rand() * width,
        by: rand() * height,
        r: baseR * (0.7 + rand() * 0.6),
        col: palette[Math.floor(rand() * palette.length)],
        ex: (0.1 + rand() * 0.25) * width,
        ey: (0.1 + rand() * 0.25) * height,
        ph: rand() * Math.PI * 2,
        // Odd cycle counts {1,3} keep each blob's t=0 and t=2 states distinct.
        cyc: 1 + 2 * Math.floor(rand() * 2),
      });
    }

    for (const b of list) {
      const a = phase * b.cyc + b.ph;
      const x = b.bx + Math.cos(a) * b.ex;
      const y = b.by + Math.sin(a) * b.ey;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, b.r);
      grad.addColorStop(0, withAlpha(b.col, 0.5));
      grad.addColorStop(0.6, withAlpha(b.col, 0.22));
      grad.addColorStop(1, withAlpha(b.col, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
  },
};
