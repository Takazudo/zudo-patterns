import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.002, max: 0.02, step: 0.001, defaultValue: 0.006 },
  { key: 'contourLevels', label: 'Contour Levels', type: 'slider', min: 6, max: 40, step: 1, defaultValue: 20 },
  { key: 'indexEvery', label: 'Index Contour Every', type: 'slider', min: 2, max: 8, step: 1, defaultValue: 5 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 4 },
  // B-type granularity (zoom-folded into noise scale, zero rand draws).
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

/**
 * Contour Survey Lines — topographic survey sheet with thin intermediate
 * contours and bolder index contours every Nth level, drawn from an fbm
 * height field. Evokes a printed elevation survey map.
 */
// scheme-mode: semantic — bg + contour line colors from fg pool
export const contourSurveyLines: PatternGenerator = {
  name: 'contour-survey-lines',
  displayName: 'Contour Survey Lines',
  description: 'Survey-sheet contours with bold index lines every Nth level',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const baseNoiseScale = getParam(options, paramDefs, 'noiseScale');
    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScale = baseNoiseScale * granularity;
    const contourLevels = getParam(options, paramDefs, 'contourLevels');
    const indexEvery = Math.max(2, Math.round(getParam(options, paramDefs, 'indexEvery')));
    const octaves = getParam(options, paramDefs, 'octaves');
    const contourStep = 2 / contourLevels;

    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;
    const colorRot = Math.floor(rand() * fgColors.length);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const heightField = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        heightField[y * width + x] = fbm(noise, (x + offsetX) * noiseScale, (y + offsetY) * noiseScale, octaves);
      }
    }

    const parsedFg = fgColors.map((c) => hexToRgb(c));
    const [bgR, bgG, bgB] = hexToRgb(bg);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const val = heightField[y * width + x];
        const valR = x < width - 1 ? heightField[y * width + x + 1] : val;
        const valD = y < height - 1 ? heightField[(y + 1) * width + x] : val;
        const lv = Math.floor((val + 1) / contourStep);
        const lvR = Math.floor((valR + 1) / contourStep);
        const lvD = Math.floor((valD + 1) / contourStep);
        const idx = (y * width + x) * 4;
        const isLine = lv !== lvR || lv !== lvD;
        const isIndex = lv % indexEvery === 0;
        if (isLine) {
          // Index contours use a hotter palette slot than intermediate lines.
          const colorIndex = wrapIndex(colorRot + (isIndex ? 0 : 3), parsedFg.length);
          const [r, g, b] = parsedFg[colorIndex];
          data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
        } else {
          data[idx] = bgR; data[idx + 1] = bgG; data[idx + 2] = bgB; data[idx + 3] = 255;
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
