import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'levels', label: 'Contour Levels', type: 'slider', min: 3, max: 16, step: 1, defaultValue: 8 },
  { key: 'octaves', label: 'Noise Detail', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 4 },
  { key: 'colorShift', label: 'Color Shift', type: 'slider', min: 0, max: 6, step: 1, defaultValue: 0, advanced: true },
  granularityParam({ label: 'Noise Scale' }),
];

/**
 * Gradient Noise Bands — noise quantized into stepped contour bands.
 *
 * An fbm field is hard-quantized into N discrete levels, each level filled
 * with a flat foreground color. The result is a stepped, posterized contour
 * map of stacked color bands.
 */
// scheme-mode: semantic — bg + stepped band colors from fg pool
export const gradientNoiseBands: PatternGenerator = {
  name: 'gradient-noise-bands',
  displayName: 'Gradient Noise Bands',
  description: 'Flowing organic shapes flattened into stepped colour bands, like the contour layers of a topographic map',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { bg, fgColors } = setupPatternColors(options);

    const levels = getParam(options, paramDefs, 'levels');
    const octaves = getParam(options, paramDefs, 'octaves');
    const colorShift = getParam(options, paramDefs, 'colorShift');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseScale = 0.004;
    const scale = baseScale * granularity;
    const offX = rand() * 1000;
    const offY = rand() * 1000;
    const cx = width / 2;
    const cy = height / 2;

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200) + 1);

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Anchor granularity about the canvas center (identity at granularity=1).
        const v =
          (fbm(
            noise,
            ((x - cx) + offX) * scale + cx * baseScale,
            ((y - cy) + offY) * scale + cy * baseScale,
            octaves,
            2,
            0.5,
          ) +
            1) /
          2;
        const level = Math.min(levels - 1, Math.floor(v * levels));
        let r: number, g: number, b: number;
        if (level === 0) {
          [r, g, b] = parsedBg;
        } else {
          const ci = wrapIndex(level - 1 + colorShift, parsedFg.length);
          [r, g, b] = parsedFg[ci];
        }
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
