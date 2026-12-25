import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Contrast of the cloud-like noise wash — higher = bolder light/dark blotches.
  { type: 'slider', key: 'contrast', label: 'Contrast', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.28 },
  // Number of fbm octaves layered into the noise (more = finer mottling).
  { type: 'slider', key: 'octaves', label: 'Octaves', min: 1, max: 5, step: 1, defaultValue: 3, advanced: true },
  // Granularity scales the noise sampling frequency (noise-based: scale * g).
  granularityParam({ label: 'Noise Scale' }),
];

/**
 * Speckled Noise Field — a calm base mottled with a soft cloud of fbm noise
 * sampled over a coarse cell grid, tinting toward a palette color where the
 * noise rises. A subtle organic texture wash — clouds, paper, or sand.
 */
// scheme-mode: minimal-2 — flat bg base mottled toward one fg tint by noise
export const speckledNoiseField: PatternGenerator = {
  name: 'speckled-noise-field',
  displayName: 'Speckled Noise Field',
  description: 'Calm base mottled with a soft cloud of fbm noise tinting toward a palette color',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const contrast = getParam(options, paramDefs, 'contrast');
    const octaves = getParam(options, paramDefs, 'octaves');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    // Seeded tint the noise blotches lean toward (consume rand() unconditionally).
    const tintIdx = Math.floor(rand() * fgColors.length);
    const tint = fgColors[tintIdx % fgColors.length];

    const minDim = Math.min(width, height);
    // Noise-based pattern: sampling frequency scales with granularity.
    const baseFreq = 4 / minDim;
    const freq = baseFreq * granularity;
    // Coarse cell grid keeps the sweep bounded (no per-pixel O(n²) work).
    const cell = Math.max(2, Math.round(minDim / 80));
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);

    for (let ry = 0; ry < rows; ry++) {
      for (let rx = 0; rx < cols; rx++) {
        const x = rx * cell;
        const y = ry * cell;
        // fbm in [-1,1] → [0,1], then map through contrast around the midpoint.
        const n = (fbm(noise, x * freq, y * freq, octaves) + 1) / 2;
        const a = Math.max(0, Math.min(1, (n - 0.5) * 2)) * contrast;
        ctx.fillStyle = withAlpha(tint, a);
        ctx.fillRect(x, y, cell, cell);
      }
    }
  },
};
