import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale', type: 'slider', min: 0.002, max: 0.018, step: 0.001, defaultValue: 0.006 },
  { key: 'bandCount', label: 'Band Count', type: 'slider', min: 4, max: 18, step: 1, defaultValue: 10 },
  { key: 'lineEvery', label: 'Bold Line Every', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 3 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

/**
 * Contour Fill Bands — filled hypsometric ribbons: the fbm height field is
 * quantised into bands, each filled with a graded palette tint, and a crisp
 * contour line is stamped at every band boundary (bold every Nth) — the
 * filled-contour look of a layer-tinted topo map.
 */
// scheme-mode: indexed — bands map to graded palette slots, boundaries drawn as lines
export const contourFillBands: PatternGenerator = {
  name: 'contour-fill-bands',
  displayName: 'Contour Fill Bands',
  description: 'Layer-tinted filled contour ribbons with stamped boundary lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternColors(options);

    const baseNoiseScale = getParam(options, paramDefs, 'noiseScale');
    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScale = baseNoiseScale * granularity;
    const bandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'bandCount')));
    const lineEvery = Math.max(2, Math.round(getParam(options, paramDefs, 'lineEvery')));
    const octaves = getParam(options, paramDefs, 'octaves');

    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;
    const colorBase = Math.floor(rand() * fgColors.length);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const parsed = fgColors.map((c) => hexToRgb(c));

    const bandAt = (x: number, y: number): number => {
      const v = fbm(noise, (x + offsetX) * noiseScale, (y + offsetY) * noiseScale, octaves);
      const norm = (v + 1) / 2; // 0..1
      return Math.min(bandCount - 1, Math.floor(norm * bandCount));
    };

    // Precompute band index per pixel — bounded by width*height.
    const bands = new Int32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        bands[y * width + x] = bandAt(x, y);
      }
    }

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const b = bands[y * width + x];
        const bR = x < width - 1 ? bands[y * width + x + 1] : b;
        const bD = y < height - 1 ? bands[(y + 1) * width + x] : b;
        const idx = (y * width + x) * 4;
        const isBoundary = b !== bR || b !== bD;
        if (isBoundary) {
          // Bold index lines reuse a hotter slot than intermediate boundaries.
          const isIndex = b % lineEvery === 0;
          const [r, g, b2] = parsed[wrapIndex(colorBase + (isIndex ? 0 : 1), parsed.length)];
          data[idx] = r; data[idx + 1] = g; data[idx + 2] = b2; data[idx + 3] = 255;
        } else {
          // Filled ribbon — band index walks the graded palette.
          const [r, g, b2] = parsed[wrapIndex(colorBase + 2 + b, parsed.length)];
          data[idx] = r; data[idx + 1] = g; data[idx + 2] = b2; data[idx + 3] = 255;
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
