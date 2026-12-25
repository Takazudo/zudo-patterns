import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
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

// scheme-mode: semantic
export const cassiniOvals: PatternGenerator = {
  name: 'cassini-ovals',
  displayName: 'Cassini Oval Nest',
  description:
    'Concentric loops where the product of distances to two fixed foci stays constant, pinching from twin ovals into a figure-eight lemniscate as the level rises.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    // Focus half-separation: a fraction of the smaller canvas dimension
    const a = (Math.min(width, height) * 0.18) / granularity;
    // Maximum product level: well beyond canvas corners so we always see filled bands
    const maxLevel = (cx * cx + cy * cy + a * a);

    // Evaluate Cassini field at a grid and fill bands
    const cols = Math.ceil(width) + 1;
    const rows = Math.ceil(height) + 1;

    // Build per-pixel band index using canvas ImageData for speed
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Preparse fgColors to rgb
    const rgbColors: Array<[number, number, number]> = fgColors.map((hex) => {
      const n = parseInt(hex.replace('#', ''), 16);
      return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
    });

    for (let py = 0; py < height; py++) {
      const dy1 = py - cy;
      for (let px = 0; px < width; px++) {
        const dx = px - cx;
        // Cassini: product of distances to foci (±a, 0)
        const d1sq = (dx - a) * (dx - a) + dy1 * dy1;
        const d2sq = (dx + a) * (dx + a) + dy1 * dy1;
        const level = Math.sqrt(d1sq * d2sq);
        const bandIdx = Math.floor((level / maxLevel) * bandCount * 2);
        const ci = bandIdx % fgColors.length;
        const [r, g, b] = rgbColors[ci];
        const idx = (py * width + px) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
