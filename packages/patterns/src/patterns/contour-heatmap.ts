import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Contour Heatmap Bands — filled iso-bands of a scalar field stepped through
 * a sequential colour ramp, the smooth peaks and basins rendered as a banded
 * scientific heat-map.
 */
// scheme-mode: indexed
export const contourHeatmap: PatternGenerator = {
  name: 'contour-heatmap',
  displayName: 'Contour Heatmap Bands',
  description: 'Filled iso-bands of a scalar field stepped through a sequential colour ramp, the smooth peaks and basins rendered as a banded scientific heat-map.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.max(2, Math.floor(getParam(options, paramDefs, 'bandCount')));
    const octaves = Math.floor(getParam(options, paramDefs, 'octaves'));
    const noiseScale = 0.004 * granularity;
    const cx = width / 2;
    const cy = height / 2;

    // Pre-parse all colors
    const parsedFg = fgColors.map((c) => hexToRgb(c));
    const [bgR, bgG, bgB] = hexToRgb(bg);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const val = fbm(
          noise,
          (x - cx) * noiseScale + cx * 0.004 + offsetX,
          (y - cy) * noiseScale + cy * 0.004 + offsetY,
          octaves,
        );
        // val in [-1, 1], map to [0, bandCount)
        const band = Math.min(bandCount - 1, Math.floor(((val + 1) / 2) * bandCount));
        const idx = (y * width + x) * 4;
        if (band < parsedFg.length) {
          const [r, g, b] = parsedFg[band % parsedFg.length];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        } else {
          data[idx] = bgR;
          data[idx + 1] = bgG;
          data[idx + 2] = bgB;
          data[idx + 3] = 255;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
