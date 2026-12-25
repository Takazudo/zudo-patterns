import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'octaves', label: 'Cloud Detail', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  { key: 'bands', label: 'Color Bands', type: 'slider', min: 2, max: 8, step: 1, defaultValue: 5 },
  { key: 'softness', label: 'Softness', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam(),
];

/**
 * Perlin Clouds — soft fbm cloud field mapped into smooth palette bands.
 *
 * Samples an fbm height field on a coarse grid, then blends each pixel between
 * adjacent palette colors based on the smoothed cloud value, producing soft
 * cloud bands.
 */
// scheme-mode: semantic — bg + cloud band colors from fg pool
export const perlinClouds: PatternGenerator = {
  name: 'perlin-clouds',
  displayName: 'Perlin Clouds',
  description: 'Soft, billowing cloud-like haze with smooth gradients drifting between palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const octaves = Math.round(getParam(options, paramDefs, 'octaves'));
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const softness = getParam(options, paramDefs, 'softness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offX = rand() * 1000;
    const offY = rand() * 1000;

    const baseNoiseScale = 0.004 / softness;
    const noiseScale = baseNoiseScale * granularity;
    const cx = width / 2;
    const cy = height / 2;

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 400));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Anchor granularity about the canvas center (identity at granularity=1).
        const v = fbm(
          noise,
          ((x - cx) + offX) * noiseScale + cx * baseNoiseScale,
          ((y - cy) + offY) * noiseScale + cy * baseNoiseScale,
          octaves,
          2,
          0.5,
        );
        const t = Math.min(0.999, Math.max(0, (v + 1) / 2));
        const banded = t * bands;
        const bi = Math.floor(banded);
        const frac = banded - bi;
        const c1 = bi === 0 ? parsedBg : parsedFg[(bi - 1) % parsedFg.length];
        const c2 = parsedFg[bi % parsedFg.length];
        const r = Math.round(c1[0] + (c2[0] - c1[0]) * frac);
        const g = Math.round(c1[1] + (c2[1] - c1[1]) * frac);
        const b = Math.round(c1[2] + (c2[2] - c1[2]) * frac);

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
