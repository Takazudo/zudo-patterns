import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

// Clustered-dot Bayer-style ordered dither matrix (4x4)
const BAYER_4X4 = [
   0,  8,  2, 10,
  12,  4, 14,  6,
   3, 11,  1,  9,
  15,  7, 13,  5,
];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'noiseScale',
    label: 'Noise Scale',
    min: 0.002,
    max: 0.02,
    step: 0.001,
    defaultValue: 0.006,
  },
  {
    type: 'slider',
    key: 'noiseOctaves',
    label: 'Noise Octaves',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const orderedDither: PatternGenerator = {
  name: 'ordered-dither',
  displayName: 'Ordered Dot Dither',
  description: 'A clustered-dot ordered dither where a fixed threshold matrix grows little ink clots from light to dark, the tidy mechanical screen of classic offset print.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScaleBase = getParam(options, paramDefs, 'noiseScale');
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');

    // Matrix cell size driven by granularity
    const matrixScale = Math.max(1, Math.round(granularity * 3));

    // Pixel-space noise frequency as a per-minDim baseScale so the
    // granularity-folded tone sample can be re-rooted about the canvas center
    // via centeredCoord (baseScale = noiseScaleBase * minDim). At granularity=1
    // the recenter term vanishes and the sample reduces to x*noiseScale.
    const minDim = Math.min(width, height);
    const noiseBaseScale = noiseScaleBase * minDim;

    const noise = createNoise2D(rand);
    const ink = fgColors[0];

    ctx.fillStyle = ink;

    // Render each cell of the dither matrix
    for (let py = 0; py < height; py += matrixScale) {
      for (let px = 0; px < width; px += matrixScale) {
        // Sample tone at this position
        const x = px + matrixScale / 2;
        const y = py + matrixScale / 2;
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, noiseBaseScale, granularity);
        const noiseVal = fbm(noise, wx, wy, noiseOctaves);
        const tone = (noiseVal + 1) / 2;

        // Get matrix threshold at this cell position
        const mx = Math.floor(px / matrixScale) % 4;
        const my = Math.floor(py / matrixScale) % 4;
        const threshold = BAYER_4X4[my * 4 + mx] / 16;

        // Draw ink if tone exceeds threshold
        if (tone > threshold) {
          ctx.fillRect(px, py, matrixScale, matrixScale);
        }
      }
    }
  },
};
