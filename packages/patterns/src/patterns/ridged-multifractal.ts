import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 8, step: 1, defaultValue: 6 },
  { key: 'sharpness', label: 'Ridge Sharpness', type: 'slider', min: 1, max: 6, step: 0.25, defaultValue: 2.5 },
  { key: 'bands', label: 'Tone Bands', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Ridged Multifractal — inverted absolute-value noise (1 - |n|) raised to a power
 * and accumulated across octaves, giving sharp mountain-ridge / erosion-channel
 * relief quantized into tonal bands.
 */
// scheme-mode: indexed — bg + ridge elevation bands from the fg pool
export const ridgedMultifractal: PatternGenerator = {
  name: 'ridged-multifractal',
  displayName: 'Ridged Multifractal',
  description: 'Sharp ridged-noise relief bands, mountain erosion look',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const octaves = getParam(options, paramDefs, 'octaves');
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const bands = getParam(options, paramDefs, 'bands');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const minDim = Math.min(width, height);
    const scale = (3 / minDim) * granularity;

    const rgbs = fgColors.map((c) => hexToRgb(c));

    const ridged = (px: number, py: number): number => {
      let value = 0;
      let amp = 0.5;
      let freq = 1;
      let max = 0;
      for (let o = 0; o < octaves; o++) {
        let n = 1 - Math.abs(noise(px * freq, py * freq));
        n = Math.pow(n, sharpness);
        value += n * amp;
        max += amp;
        amp *= 0.5;
        freq *= 2;
      }
      return max > 0 ? value / max : 0;
    };

    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const v = ridged((x - width / 2) * scale + ox, (y - height / 2) * scale + oy);
        const band = Math.min(bands - 1, Math.max(0, Math.floor(v * bands)));
        const [r, g, b] = rgbs[band % rgbs.length];
        for (let dy = 0; dy < cell && y + dy < height; dy++) {
          let p = ((y + dy) * width + x) * 4;
          for (let dx = 0; dx < cell && x + dx < width; dx++) {
            data[p] = r;
            data[p + 1] = g;
            data[p + 2] = b;
            data[p + 3] = 255;
            p += 4;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};
