import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'frequency',
    label: 'Wave Frequency',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    // Number of superimposed plane waves — 4 gives octagonal symmetry, others vary.
    type: 'slider',
    key: 'waves',
    label: 'Wave Count',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 4,
  },
  {
    // Quantization bands — buckets the continuous field into flat tile-like cells.
    type: 'slider',
    key: 'bands',
    label: 'Quantize Bands',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Quasicrystal octagonal grid — interference of N equally-spaced plane waves
 * (N=4 → eightfold/octagonal quasicrystal symmetry). The summed field is
 * quantized into bands and mapped to palette colors, yielding the classic
 * quasicrystalline tiling-like texture with no translational periodicity.
 */
// scheme-mode: indexed
export const quasicrystalOctagonalGrid: PatternGenerator = {
  name: 'quasicrystal-octagonal-grid',
  displayName: 'Quasicrystal Octagonal Grid',
  description: 'Octagonal quasicrystal from interfering plane waves, banded',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const frequency = getParam(options, paramDefs, 'frequency');
    const waves = Math.round(getParam(options, paramDefs, 'waves'));
    const bands = Math.round(getParam(options, paramDefs, 'bands'));

    // Random phase offset per seed — consume rand() unconditionally.
    const phase = rand() * Math.PI * 2;

    const minDim = Math.min(width, height);
    // Cell step keeps the per-pixel loop bounded by width*height regardless of size.
    const step = Math.max(1, Math.round(2 / 1));
    const angles: number[] = [];
    for (let k = 0; k < waves; k++) angles.push((Math.PI * k) / waves);

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, frequency, granularity);
        let sum = 0;
        for (let k = 0; k < waves; k++) {
          const a = angles[k];
          sum += Math.cos(wx * Math.cos(a) * Math.PI * 2 + wy * Math.sin(a) * Math.PI * 2 + phase);
        }
        // Normalize to 0..1 then quantize into bands.
        const norm = (sum / waves + 1) / 2;
        const band = Math.min(bands - 1, Math.floor(norm * bands));
        ctx.fillStyle = fgColors[band % fgColors.length];
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
