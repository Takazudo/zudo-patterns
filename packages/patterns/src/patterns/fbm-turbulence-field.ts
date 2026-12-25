import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 1, max: 8, step: 1, defaultValue: 5 },
  { key: 'turbulence', label: 'Turbulence', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { key: 'bands', label: 'Tone Bands', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  // Cell size of the coarse sampling grid in px — bounds per-pixel cost.
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * fBm Turbulence Field — fractal Brownian motion with absolute-value (turbulence)
 * folding produces billowy, cloud-to-smoke tonal fields quantized into palette bands.
 */
// scheme-mode: indexed — bg + tonal bands pulled across the fg pool
export const fbmTurbulenceField: PatternGenerator = {
  name: 'fbm-turbulence-field',
  displayName: 'fBm Turbulence Field',
  description: 'Fractal turbulence noise quantized into soft tonal bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const octaves = getParam(options, paramDefs, 'octaves');
    const turbulence = getParam(options, paramDefs, 'turbulence');
    const bands = getParam(options, paramDefs, 'bands');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const minDim = Math.min(width, height);
    const scale = (4 / minDim) * granularity;

    const rgbs = fgColors.map((c) => hexToRgb(c));
    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const raw = fbm(noise, (x - width / 2) * scale + ox, (y - height / 2) * scale + oy, octaves);
        // Blend the smooth field with its absolute-value (turbulent) form.
        const turb = Math.abs(raw);
        const v = (1 - turbulence) * ((raw + 1) / 2) + turbulence * turb;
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
