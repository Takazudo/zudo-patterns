import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'contourCount', label: 'Contour Lines', type: 'slider', min: 4, max: 30, step: 1, defaultValue: 14 },
  { key: 'lineSharp', label: 'Line Sharpness', type: 'slider', min: 0.02, max: 0.3, step: 0.01, defaultValue: 0.08 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 4 },
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Value-Noise Contours — iso-lines drawn where an fbm field crosses evenly spaced
 * levels, giving a topographic-line drawing (thin contour strokes over a flat fill).
 */
// scheme-mode: minimal-2 — flat ground + contour line color from the fg pool
export const valueNoiseContours: PatternGenerator = {
  name: 'value-noise-contours',
  displayName: 'Value-Noise Contours',
  description: 'Iso-contour lines of a value-noise field, topographic drawing',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const contourCount = getParam(options, paramDefs, 'contourCount');
    const lineSharp = getParam(options, paramDefs, 'lineSharp');
    const octaves = getParam(options, paramDefs, 'octaves');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const minDim = Math.min(width, height);
    const scale = (3 / minDim) * granularity;

    const ground = fgColors[0];
    const line = fgColors[1 % fgColors.length];
    const [gr, gg, gb] = hexToRgb(ground);
    const [lr, lg, lb] = hexToRgb(line);

    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const v = (fbm(noise, (x - width / 2) * scale + ox, (y - height / 2) * scale + oy, octaves) + 1) / 2;
        // Fractional distance to the nearest contour level.
        const f = v * contourCount;
        const d = Math.abs(f - Math.round(f));
        const t = d < lineSharp ? 1 - d / lineSharp : 0;
        const r = Math.round(gr + (lr - gr) * t);
        const g = Math.round(gg + (lg - gg) * t);
        const b = Math.round(gb + (lb - gb) * t);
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
