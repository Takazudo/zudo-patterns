import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'speckleAmount', label: 'Speckle Amount', type: 'slider', min: 1, max: 8, step: 0.5, defaultValue: 4 },
  { key: 'speckleSize', label: 'Speckle Size', type: 'slider', min: 0.3, max: 3, step: 0.1, defaultValue: 1.2 },
  { key: 'mottle', label: 'Mottle Strength', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Concrete Speckle — concrete/stucco speckle stipple texture.
 *
 * Lays down a soft fbm mottled base, then stipples thousands of tiny dots of
 * varying brightness to mimic the grainy stucco surface. Dot count bounded to
 * width*height/k.
 */
// scheme-mode: semantic — bg + concrete speckle dots from fg pool
export const concreteSpeckle: PatternGenerator = {
  name: 'concrete-speckle',
  displayName: 'Concrete Speckle',
  description: 'A rough concrete or stucco surface — fine flecks and speckles scattered over a soft, cloudy mottled base, like a bare cement wall up close',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const speckleAmount = getParam(options, paramDefs, 'speckleAmount');
    const speckleSize = getParam(options, paramDefs, 'speckleSize');
    const mottle = getParam(options, paramDefs, 'mottle');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const offX = rand() * 1000;
    const offY = rand() * 1000;
    const basePick = Math.floor(rand() * fgColors.length);

    // Soft mottled base layer (coarse grid blit).
    const parsedBg = hexToRgb(bg);
    const baseColor = hexToRgb(fgColors[(basePick + colorOffset) % fgColors.length]);
    const baseNoiseScale = 0.01;
    const noiseScale = baseNoiseScale * granularity;
    const cx = width / 2;
    const cy = height / 2;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 300));
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Anchor granularity about the canvas center (identity at granularity=1).
        const v =
          (fbm(
            noise,
            ((x - cx) + offX) * noiseScale + cx * baseNoiseScale,
            ((y - cy) + offY) * noiseScale + cy * baseNoiseScale,
            4,
            2,
            0.5,
          ) +
            1) /
          2;
        const t = v * mottle * 0.5;
        const r = Math.round(parsedBg[0] + (baseColor[0] - parsedBg[0]) * t);
        const g = Math.round(parsedBg[1] + (baseColor[1] - parsedBg[1]) * t);
        const b = Math.round(parsedBg[2] + (baseColor[2] - parsedBg[2]) * t);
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

    // Stipple speckles on top, bounded to width*height/k.
    const k = Math.max(4, Math.round(20 / speckleAmount));
    const count = Math.min(
      Math.floor((width * height) / 3),
      Math.floor((width * height) / k),
    );
    for (let i = 0; i < count; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const colorIdx = Math.floor(rand() * fgColors.length);
      const radius = 0.5 + rand() * speckleSize * granularity;
      const alpha = 0.08 + rand() * 0.3;
      ctx.fillStyle = withAlpha(fgColors[(colorIdx + colorOffset) % fgColors.length], alpha);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
