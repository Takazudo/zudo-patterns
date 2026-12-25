import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.002, max: 0.018, step: 0.001, defaultValue: 0.005 },
  { key: 'depthBands', label: 'Depth Bands', type: 'slider', min: 4, max: 14, step: 1, defaultValue: 7 },
  { key: 'soundingDensity', label: 'Sounding Density', type: 'slider', min: 10, max: 60, step: 2, defaultValue: 28 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

/**
 * Bathy Depth Sounding — nautical chart of tinted depth bands overlaid with a
 * scatter of numeric-style spot soundings (dots) reading the local depth value.
 * Shallower bands lighter, deeper bands darker.
 */
// scheme-mode: semantic — bg + depth band tints from fg pool
export const bathyDepthSounding: PatternGenerator = {
  name: 'bathy-depth-sounding',
  displayName: 'Bathy Depth Sounding',
  description: 'Tinted depth bands with scattered spot soundings, nautical chart',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const noise = createNoise2D(rand);
    const baseNoiseScale = getParam(options, paramDefs, 'noiseScale');
    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScale = baseNoiseScale * granularity;
    const depthBands = Math.max(2, Math.round(getParam(options, paramDefs, 'depthBands')));
    const soundingDensity = Math.round(getParam(options, paramDefs, 'soundingDensity'));
    const octaves = getParam(options, paramDefs, 'octaves');

    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;

    const depthAt = (x: number, y: number): number => {
      const v = fbm(noise, (x + offsetX) * noiseScale, (y + offsetY) * noiseScale, octaves);
      return (v + 1) / 2; // 0..1
    };

    // Band fill — sample a coarse grid and fill rects so we never exceed width*height work.
    const cell = Math.max(2, Math.floor(Math.min(width, height) / 90));
    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const d = depthAt(x + cell / 2, y + cell / 2);
        const band = Math.min(depthBands - 1, Math.floor(d * depthBands));
        // Deeper (higher band) → later, darker fg slot.
        ctx.fillStyle = fgColors[band % fgColors.length];
        ctx.globalAlpha = 0.25 + (band / depthBands) * 0.55;
        ctx.fillRect(x, y, cell + 1, cell + 1);
      }
    }
    ctx.globalAlpha = 1;

    // Spot soundings — scatter dots, bound count to width*height.
    const spotCount = Math.min(width * height, soundingDensity * Math.round(granularity > 0 ? granularity * 4 + 6 : 10));
    const dotR = Math.max(1, Math.min(width, height) / 220);
    for (let i = 0; i < spotCount; i++) {
      const px = rand() * width;
      const py = rand() * height;
      const d = depthAt(px, py);
      const band = Math.min(depthBands - 1, Math.floor(d * depthBands));
      ctx.fillStyle = fgColors[(band + 4) % fgColors.length];
      ctx.beginPath();
      ctx.arc(px, py, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
