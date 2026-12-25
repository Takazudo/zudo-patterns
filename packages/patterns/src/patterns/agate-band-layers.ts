import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'bandFrequency', label: 'Band Frequency', type: 'slider', min: 0.01, max: 0.15, step: 0.005, defaultValue: 0.05 },
  { key: 'warp', label: 'Band Warp', type: 'slider', min: 0, max: 30, step: 1, defaultValue: 12 },
  { key: 'contrast', label: 'Band Contrast', type: 'slider', min: 0.3, max: 2.5, step: 0.05, defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Agate band layers — concentric noise-warped color bands that follow a
 * displaced distance field, mimicking the wavy layered banding of an agate slice.
 */
// scheme-mode: semantic — bg + band colors from fg pool
export const agateBandLayers: PatternGenerator = {
  name: 'agate-band-layers',
  displayName: 'Agate Band Layers',
  description: 'Wavy concentric color bands warped by noise like a sliced agate stone',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const bandFreq = getParam(options, paramDefs, 'bandFrequency');
    const warp = getParam(options, paramDefs, 'warp');
    const contrast = getParam(options, paramDefs, 'contrast');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Noise-based: multiply noise scale by granularity.
    const noiseScale = 0.012 * granularity;

    // Off-canvas focal point for the banding distance field — consume rand().
    const fx = (0.2 + rand() * 0.6) * width;
    const fy = (0.2 + rand() * 0.6) * height;

    const parsedFg = fgColors.map((c) => hexToRgb(c));
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const disp = fbm(noise, x * noiseScale, y * noiseScale, 5, 2, 0.5) * warp;
        const dist = Math.hypot(x - fx, y - fy) + disp;
        const phase = dist * bandFreq;
        const bandPos = (Math.sin(phase) + 1) / 2;
        const shaped = Math.pow(bandPos, contrast);
        const fIdx = Math.floor(phase / Math.PI);
        const a = parsedFg[((fIdx % parsedFg.length) + parsedFg.length) % parsedFg.length];
        const b = parsedFg[(((fIdx + 1) % parsedFg.length) + parsedFg.length) % parsedFg.length];
        const r = Math.round(a[0] + (b[0] - a[0]) * shaped);
        const g = Math.round(a[1] + (b[1] - a[1]) * shaped);
        const bl = Math.round(a[2] + (b[2] - a[2]) * shaped);
        for (let dy = 0; dy < step && y + dy < height; dy++) {
          for (let dx = 0; dx < step && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            data[idx] = r; data[idx + 1] = g; data[idx + 2] = bl; data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
