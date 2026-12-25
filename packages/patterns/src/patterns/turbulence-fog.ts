import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'octaves', label: 'Fog Layers', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  { key: 'wispiness', label: 'Wispiness', type: 'slider', min: 0.5, max: 3, step: 0.1, defaultValue: 1.4 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Turbulence Fog — turbulent (abs-noise) foggy wisps.
 *
 * Sums absolute-value noise octaves (classic turbulence) into a foggy density
 * field, then blends each pixel between bg and a fg fog color by density.
 */
// scheme-mode: semantic — bg + fog wisp colors from fg pool
export const turbulenceFog: PatternGenerator = {
  name: 'turbulence-fog',
  displayName: 'Turbulence Fog',
  description: 'Soft, billowing wisps of fog and haze drifting and curling across the canvas in smoky, cloud-like swirls',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const octaves = Math.round(getParam(options, paramDefs, 'octaves'));
    const wispiness = getParam(options, paramDefs, 'wispiness');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offX = rand() * 1000;
    const offY = rand() * 1000;

    const baseNoiseScale = 0.005;
    const noiseScale = baseNoiseScale * granularity;
    const cx = width / 2;
    const cy = height / 2;

    const parsedBg = hexToRgb(bg);
    const fogColor = hexToRgb(fgColors[Math.round(colorOffset) % fgColors.length]);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 400));

    // turbulence: sum |noise| over octaves
    const turb = (x: number, y: number): number => {
      let value = 0;
      let amp = 1;
      let freq = 1;
      let max = 0;
      for (let o = 0; o < octaves; o++) {
        value += Math.abs(noise(x * freq, y * freq)) * amp;
        max += amp;
        amp *= 0.5;
        freq *= 2;
      }
      return max > 0 ? value / max : 0;
    };

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Anchor granularity about the canvas center (identity at granularity=1).
        let d = turb(
          ((x - cx) + offX) * noiseScale + cx * baseNoiseScale,
          ((y - cy) + offY) * noiseScale + cy * baseNoiseScale,
        );
        d = Math.min(1, Math.max(0, Math.pow(d, 1 / wispiness)));
        const r = Math.round(parsedBg[0] + (fogColor[0] - parsedBg[0]) * d);
        const g = Math.round(parsedBg[1] + (fogColor[1] - parsedBg[1]) * d);
        const b = Math.round(parsedBg[2] + (fogColor[2] - parsedBg[2]) * d);

        for (let dy = 0; dy < step && y + dy < height; dy++) {
          for (let dx = 0; dx < step && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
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
