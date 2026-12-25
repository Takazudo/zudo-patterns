import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

// 4x4 ordered dither thresholds for 4-level quantization
const DITHER_4LEVEL = [
   0,  8,  2, 10,
  12,  4, 14,  6,
   3, 11,  1,  9,
  15,  7, 13,  5,
];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'noiseScale',
    label: 'Noise Scale',
    min: 0.003,
    max: 0.02,
    step: 0.001,
    defaultValue: 0.008,
  },
  {
    type: 'slider',
    key: 'noiseOctaves',
    label: 'Noise Octaves',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const gameboyDither: PatternGenerator = {
  name: 'gameboy-dither',
  displayName: 'Gameboy Tile Dither',
  description: 'A four-shade handheld-console palette rendering a gradient through 8-by-8 tile dithering, the chunky green-grey ramp of a vintage portable game screen.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScaleBase = getParam(options, paramDefs, 'noiseScale');
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');

    // Tile size = 8 pixels at granularity=1 (classic GB tile size)
    const tileSize = Math.max(1, Math.round(8 / granularity));
    const noiseScale = noiseScaleBase * granularity;

    // Center-root the granularity-folded noise lattice (anchor the zoom about
    // the canvas center). centeredCoord works in normalised (x/minDim) space,
    // so the pre-granularity scale is noiseScaleBase*minDim; at granularity=1
    // its output equals x*noiseScale exactly (identity-at-1).
    const minDim = Math.min(width, height);
    const noiseBaseScale = noiseScaleBase * minDim;

    const noise = createNoise2D(rand);

    // 4 palette levels, mapped to 4 colors
    const level0Color = bg; // lightest (background)
    const level1Color = fgColors[0];
    const level2Color = fgColors[1 % fgColors.length];
    const level3Color = fgColors[2 % fgColors.length]; // darkest

    for (let py = 0; py < height; py += tileSize) {
      for (let px = 0; px < width; px += tileSize) {
        const x = px + tileSize / 2;
        const y = py + tileSize / 2;
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, noiseBaseScale, granularity);
        const noiseVal = fbm(noise, wx, wy, noiseOctaves);
        const tone = (noiseVal + 1) / 2;

        // Ordered dither threshold within the tile (4x4 matrix repeated)
        const mx = Math.floor(px / tileSize) % 4;
        const my = Math.floor(py / tileSize) % 4;
        const threshold = DITHER_4LEVEL[my * 4 + mx] / 16;

        // Quantize to 4 levels with dither
        const ditheredTone = tone + (threshold - 0.5) * 0.25;
        let level: number;
        if (ditheredTone < 0.25) {
          level = 0;
        } else if (ditheredTone < 0.5) {
          level = 1;
        } else if (ditheredTone < 0.75) {
          level = 2;
        } else {
          level = 3;
        }

        // Map level to color
        let color: string;
        if (level === 0) {
          color = level0Color;
        } else if (level === 1) {
          color = level1Color;
        } else if (level === 2) {
          color = level2Color;
        } else {
          color = level3Color;
        }

        ctx.fillStyle = color;
        ctx.fillRect(px, py, tileSize, tileSize);
      }
    }
  },
};
