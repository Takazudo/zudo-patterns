import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 4 },
  { key: 'warpStrength', label: 'Warp Strength', type: 'slider', min: 0, max: 2, step: 0.05, defaultValue: 0.8 },
  { key: 'bands', label: 'Tone Bands', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Domain-Warp Field — noise coordinates are recursively offset by other noise
 * fields (fbm domain warping), producing organic swirled, marbled tonal regions.
 */
// scheme-mode: indexed — bg + warped tonal bands across the fg pool
export const domainWarpField: PatternGenerator = {
  name: 'domain-warp-field',
  displayName: 'Domain-Warp Field',
  description: 'Recursively domain-warped noise swirling into marbled bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const octaves = getParam(options, paramDefs, 'octaves');
    const warpStrength = getParam(options, paramDefs, 'warpStrength');
    const bands = getParam(options, paramDefs, 'bands');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const minDim = Math.min(width, height);
    const scale = (3 / minDim) * granularity;

    const rgbs = fgColors.map((c) => hexToRgb(c));
    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const sx = (x - width / 2) * scale + ox;
        const sy = (y - height / 2) * scale + oy;
        const qx = fbm(noise, sx, sy, octaves);
        const qy = fbm(noise, sx + 5.2, sy + 1.3, octaves);
        const v = fbm(noise, sx + warpStrength * qx * 4, sy + warpStrength * qy * 4, octaves);
        const t = (v + 1) / 2;
        const band = Math.min(bands - 1, Math.max(0, Math.floor(t * bands)));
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
