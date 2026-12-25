import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'noiseScale',
    label: 'Noise Scale',
    min: 0.001,
    max: 0.015,
    step: 0.001,
    defaultValue: 0.005,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Iso-Contour Abstraction — A noise field sliced into nested closed contour islands
 * and filled in stepped tones, an abstract topographic composition of pooling organic
 * level shapes.
 */
// scheme-mode: indexed
export const isoContourAbstract: PatternGenerator = {
  name: 'iso-contour-abstract',
  displayName: 'Iso-Contour Abstraction',
  description: 'A noise field sliced into nested closed contour islands and filled in stepped tones, an abstract topographic composition of pooling organic level shapes.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { bg, fgColors } = setupPatternColors(options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Scale noise frequency with granularity — ensure minimum frequency
    // so at least 1 cycle fits in a 64px canvas (avoids flat render at small sizes)
    const minDim = Math.min(width, height);
    const minFreq = 1.5 / minDim;
    const freq = Math.max(minFreq, noiseScale * granularity);

    // Center-root the granularity zoom about the canvas center (not the top-left).
    // The minFreq clamp is granularity-independent, so we feed centeredCoord the
    // EFFECTIVE frequency ratio gEff = freq/freq1 (freq1 = the granularity=1
    // effective freq) as its granularity arg, with baseScale = freq1*minDim. Then
    // centeredCoord's recenter term is (gEff−1)-shaped and its output equals
    // px*freq centered, reducing to px*freq1 at granularity=1 (identity-at-1).
    const freq1 = Math.max(minFreq, noiseScale);
    const gEff = freq / freq1;
    const noiseBaseScale = freq1 * minDim;

    // Use ImageData for pixel-level fill
    const step = Math.max(1, Math.round(Math.min(width, height) / 128));
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Build color palette: bg + fgColors cycling
    const allColors = [bg, ...fgColors];
    const parsedColors = allColors.map((c) => hexToRgb(c));

    // Small offsets for visual variety (bounded so small canvases still show variation)
    const ox = rand() * 10;
    const oy = rand() * 10;

    for (let py = 0; py < height; py += step) {
      for (let px = 0; px < width; px += step) {
        const { wx, wy } = centeredCoord(px, py, width, height, minDim, noiseBaseScale, gEff);
        const nx = wx + ox;
        const ny = wy + oy;

        // Layered noise for organic shapes
        const val =
          noise(nx, ny) * 0.6 +
          noise(nx * 2.1, ny * 2.1) * 0.3 +
          noise(nx * 4.3, ny * 4.3) * 0.1;

        // Normalize to [0,1]
        const normalized = (val + 1) / 2;

        // Map to band index
        const bandIdx = Math.floor(normalized * bandCount);
        const colorIdx = bandIdx % allColors.length;
        const [r, g, b] = parsedColors[colorIdx];

        // Fill step block
        for (let dy = 0; dy < step && py + dy < height; dy++) {
          for (let dx = 0; dx < step && px + dx < width; dx++) {
            const idx = ((py + dy) * width + (px + dx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
