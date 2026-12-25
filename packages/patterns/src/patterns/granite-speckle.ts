import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'density', label: 'Grain Density', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { key: 'mottle', label: 'Base Mottle', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  granularityParam({ label: 'Grain Scale' }),
];

/**
 * Granite Speckle — granite multi-color speckle grains.
 *
 * Lays down a faint mottled base from low-frequency noise, then stipples many
 * tiny multi-color grains across it — the dense polychrome fleck of polished
 * granite. Grain count is bounded to width*height/k for performance.
 */
// scheme-mode: semantic — bg + granite grain colors from fg pool
export const graniteSpeckle: PatternGenerator = {
  name: 'granite-speckle',
  displayName: 'Granite Speckle',
  description: 'Granite multi-color speckle grains over a mottled base',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { bg, fgColors } = setupPatternColors(options);

    const density = getParam(options, paramDefs, 'density');
    const mottle = getParam(options, paramDefs, 'mottle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offX = rand() * 1000;
    const offY = rand() * 1000;
    const baseNoiseScale = 0.02;
    const noiseScale = baseNoiseScale / granularity;
    const cx = width / 2;
    const cy = height / 2;

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    // Faint mottled base via coarse noise grid.
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 800) + 1);
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Anchor granularity about the canvas center (identity at granularity=1).
        const v =
          (noise(
            ((x - cx) + offX) * noiseScale + cx * baseNoiseScale,
            ((y - cy) + offY) * noiseScale + cy * baseNoiseScale,
          ) +
            1) /
          2;
        const fi = Math.floor(v * parsedFg.length) % parsedFg.length;
        const [fr, fg, fb] = parsedFg[fi];
        const m = mottle * 0.25;
        const r = Math.round(parsedBg[0] + (fr - parsedBg[0]) * m);
        const g = Math.round(parsedBg[1] + (fg - parsedBg[1]) * m);
        const b = Math.round(parsedBg[2] + (fb - parsedBg[2]) * m);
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

    // Stipple grains — bound count to width*height/8 scaled by density.
    const grainCount = Math.floor((width * height / 8) * density);
    for (let i = 0; i < grainCount; i++) {
      const gx = rand() * width;
      const gy = rand() * height;
      const ci = Math.floor(rand() * fgColors.length) % fgColors.length;
      const radius = (0.4 + rand() * 1.3) * granularity;
      ctx.fillStyle = fgColors[ci];
      ctx.beginPath();
      ctx.arc(gx, gy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
