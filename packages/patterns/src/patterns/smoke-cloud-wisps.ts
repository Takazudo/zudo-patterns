import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 8, step: 1, defaultValue: 6 },
  { key: 'wispiness', label: 'Wispiness', type: 'slider', min: 0.5, max: 4, step: 0.1, defaultValue: 1.8 },
  { key: 'density', label: 'Density', type: 'slider', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Smoke / Cloud Wisps — high-octave turbulence (|fbm|) raised to a power gives a
 * soft, vaporous gradient from background to a smoke tone, smoothly interpolated
 * (not banded) so it reads as drifting cloud or smoke.
 */
// scheme-mode: minimal-2 — bg sky + smoke tone from the fg pool
export const smokeCloudWisps: PatternGenerator = {
  name: 'smoke-cloud-wisps',
  displayName: 'Smoke / Cloud Wisps',
  description: 'Soft turbulent vapor blending from sky to smoke',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const octaves = getParam(options, paramDefs, 'octaves');
    const wispiness = getParam(options, paramDefs, 'wispiness');
    const density = getParam(options, paramDefs, 'density');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const minDim = Math.min(width, height);
    const scale = (3 / minDim) * granularity;

    const [br, bgc, bb] = hexToRgb(bg);
    const smoke = fgColors[0];
    const [sr, sg, sb] = hexToRgb(smoke);

    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const turb = Math.abs(fbm(noise, (x - width / 2) * scale + ox, (y - height / 2) * scale + oy, octaves));
        let t = Math.pow(turb, wispiness) * (density / 0.55);
        if (t > 1) t = 1;
        const r = Math.round(br + (sr - br) * t);
        const g = Math.round(bgc + (sg - bgc) * t);
        const b = Math.round(bb + (sb - bb) * t);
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
