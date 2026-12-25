import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const bathymetricTints: PatternGenerator = {
  name: 'bathymetric-tints',
  displayName: 'Bathymetric Tints',
  description:
    'Stepped depth tints of a sea-floor chart, hypsometric bands shading from pale shallows to deep blue trenches across a smoothly varying bathymetric surface.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const octaves = Math.max(2, Math.round(getParam(options, paramDefs, 'octaves')));

    const noise = createNoise2D(rand);

    // Band count driven by granularity: more bands at higher granularity
    const bandCount = Math.max(2, Math.min(fgColors.length, Math.round(fgColors.length * granularity * 0.5 + 2)));
    const freq = 1.8 * granularity;
    const shortEdge = Math.min(width, height);

    // Pre-parse colors for each band
    const bandColors: [number, number, number][] = [];
    for (let b = 0; b < bandCount; b++) {
      bandColors.push(hexToRgb(fgColors[b % fgColors.length]));
    }

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height * 0.5) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width * 0.5) / shortEdge;
        const h = fbm(noise, nx * freq, ny * freq, octaves);
        // Map fbm range [-1,1] → [0,1) → band index
        const norm = Math.min(0.9999, Math.max(0, (h + 1) * 0.5));
        const band = Math.floor(norm * bandCount);
        const [r, g, b] = bandColors[band];

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
