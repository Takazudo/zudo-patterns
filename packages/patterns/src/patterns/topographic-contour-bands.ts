import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'bands', label: 'Elevation Bands', type: 'slider', min: 3, max: 12, step: 1, defaultValue: 7 },
  { key: 'outline', label: 'Band Outline', type: 'slider', min: 0, max: 0.2, step: 0.01, defaultValue: 0.05 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 4 },
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Topographic Contour Bands — a noise elevation field stepped into filled
 * elevation layers (like a hypsometric map), each band a distinct palette tone
 * with optional darker outline at the band edge.
 */
// scheme-mode: indexed — bg + filled elevation bands from the fg pool
export const topographicContourBands: PatternGenerator = {
  name: 'topographic-contour-bands',
  displayName: 'Topographic Contour Bands',
  description: 'Stepped elevation layers with edge outlines, hypsometric map',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const bands = getParam(options, paramDefs, 'bands');
    const outline = getParam(options, paramDefs, 'outline');
    const octaves = getParam(options, paramDefs, 'octaves');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const minDim = Math.min(width, height);
    const scale = (2.5 / minDim) * granularity;

    const rgbs = fgColors.map((c) => hexToRgb(c));

    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const v = (fbm(noise, (x - width / 2) * scale + ox, (y - height / 2) * scale + oy, octaves) + 1) / 2;
        const f = v * bands;
        const band = Math.min(bands - 1, Math.max(0, Math.floor(f)));
        const frac = f - Math.floor(f);
        let [r, g, b] = rgbs[band % rgbs.length];
        // Darken the lower edge of each band to outline the contour step.
        if (frac < outline) {
          r = Math.round(r * 0.6);
          g = Math.round(g * 0.6);
          b = Math.round(b * 0.6);
        }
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
