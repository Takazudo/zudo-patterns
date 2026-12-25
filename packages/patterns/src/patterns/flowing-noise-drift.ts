import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Color Bands',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'octaves',
    label: 'Detail Octaves',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * flowing-noise-drift — a soft fBm noise field quantized into smooth color bands
 * that continuously drifts as if blown by a slow wind.
 *
 * Motion: the noise SAMPLE point orbits a small circle in noise-space
 * (nx = cos(phase), ny = sin(phase)). Because the orbit returns to its start
 * after one integer turn over the 4s loop, t=0 and t=4s sample the identical
 * field — the drift is perfectly seamless. t=0 is the still keyframe.
 */
// scheme-mode: indexed — noise value selects a band color from fgColors
export const flowingNoiseDrift: PatternGenerator = {
  name: 'flowing-noise-drift',
  displayName: 'Flowing Noise Drift',
  description: 'A soft fractal-noise field banded into palette colors that slowly drifts as the noise sample point orbits noise-space, like wind blowing across fog',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const octaves = Math.round(getParam(options, paramDefs, 'octaves'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the spatial frequency of the noise field: higher
    // granularity = finer, busier ripples; lower = broad, smooth blobs.
    const freq = (0.025 * granularity);
    // rand is STRUCTURAL ONLY — it seeds the (fixed) permutation table.
    const noise = createNoise2D(options.rand);

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    // Sample point orbits a circle in noise-space so the field loops seamlessly.
    const driftRadius = 1.6;
    const ox = driftRadius * Math.cos(phase);
    const oy = driftRadius * Math.sin(phase);

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Cell size derived from granularity; +4 over-tile margin keeps edges filled.
    const cell = Math.max(2, Math.round(8 / Math.max(0.5, granularity)));
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = gx * cell;
        const py = gy * cell;
        const n = fbm(noise, px * freq + ox, py * freq + oy, octaves);
        // Map [-1,1] → [0,1] → band index.
        const v = (n + 1) * 0.5;
        const idx = Math.min(bands - 1, Math.floor(v * bands));
        ctx.fillStyle = palette[idx % palette.length];
        ctx.fillRect(px, py, cell, cell);
      }
    }
  },
};
