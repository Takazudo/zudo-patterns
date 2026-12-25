import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'noiseScale',
    label: 'Noise Scale',
    min: 0.002,
    max: 0.02,
    step: 0.001,
    defaultValue: 0.007,
  },
  {
    type: 'slider',
    key: 'noiseOctaves',
    label: 'Noise Octaves',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const floydSteinberg: PatternGenerator = {
  name: 'floyd-steinberg',
  displayName: 'Floyd-Steinberg Dither',
  description: 'A smooth gradient error-diffused into scattered pixels, the organic salt-and-pepper stipple of Floyd-Steinberg dithering quantising tone into two inks.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScaleBase = getParam(options, paramDefs, 'noiseScale');
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');

    // Pixel size driven by granularity (larger granularity = larger pixels)
    const pixelSize = Math.max(1, Math.round(granularity));
    const noiseScale = noiseScaleBase * granularity;

    // Center-root the granularity-folded noise lattice (anchor the zoom about
    // the canvas center). centeredCoord works in normalised (x/minDim) space,
    // so the pre-granularity scale is noiseScaleBase*minDim; at granularity=1
    // its output equals x*noiseScale exactly (identity-at-1).
    const minDim = Math.min(width, height);
    const noiseBaseScale = noiseScaleBase * minDim;

    const noise = createNoise2D(rand);
    const ink = fgColors[0];

    // Grid dimensions in pixels
    const cols = Math.ceil(width / pixelSize);
    const rows = Math.ceil(height / pixelSize);

    // Build tone field
    const toneField: number[] = new Array(cols * rows);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = col * pixelSize + pixelSize / 2;
        const y = row * pixelSize + pixelSize / 2;
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, noiseBaseScale, granularity);
        const noiseVal = fbm(noise, wx, wy, noiseOctaves);
        toneField[row * cols + col] = (noiseVal + 1) / 2;
      }
    }

    // Floyd-Steinberg error diffusion
    const errors: number[] = new Float64Array(cols * rows) as unknown as number[];

    ctx.fillStyle = ink;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const idx = row * cols + col;
        const tone = Math.min(1, Math.max(0, toneField[idx] + errors[idx]));
        const quantized = tone > 0.5 ? 1 : 0;
        const err = tone - quantized;

        // Distribute error to neighbors (Floyd-Steinberg weights)
        if (col + 1 < cols) {
          errors[idx + 1] += err * 7 / 16;
        }
        if (row + 1 < rows) {
          if (col - 1 >= 0) {
            errors[(row + 1) * cols + (col - 1)] += err * 3 / 16;
          }
          errors[(row + 1) * cols + col] += err * 5 / 16;
          if (col + 1 < cols) {
            errors[(row + 1) * cols + (col + 1)] += err * 1 / 16;
          }
        }

        // Draw ink pixel
        if (quantized === 1) {
          ctx.fillRect(col * pixelSize, row * pixelSize, pixelSize, pixelSize);
        }
      }
    }
  },
};
