import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'modesX',
    label: 'Modes X',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'modesY',
    label: 'Modes Y',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  // B-type granularity: scales mode numbers (higher = more cells)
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

// scheme-mode: minimal-2
export const standingWave: PatternGenerator = {
  name: 'standing-wave',
  displayName: 'Standing Wave Grid',
  description: 'A grid of standing-wave antinodes and nodes, the checkerboard of a 2D resonant mode where the surface heaves up and down in alternating stationary cells.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseMX = getParam(options, paramDefs, 'modesX');
    const baseMY = getParam(options, paramDefs, 'modesY');
    // Scale modes by granularity
    const n = Math.max(1, Math.round(baseMX * granularity));
    const m = Math.max(1, Math.round(baseMY * granularity));

    const fgColor = fgColors[0];
    const [fr, fg, fb] = hexToRgb(fgColor);
    const [br, bgG, bb] = hexToRgb(bg);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Standing wave: sin(n*pi*x)*sin(m*pi*y)
    // Positive amplitude = bright, negative = dark
    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const x = px / width;
        const y = py / height;

        const v = Math.sin(n * Math.PI * x) * Math.sin(m * Math.PI * y);
        const bright = v > 0;

        const idx = (py * width + px) * 4;
        if (bright) {
          data[idx] = fr;
          data[idx + 1] = fg;
          data[idx + 2] = fb;
        } else {
          data[idx] = br;
          data[idx + 1] = bgG;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
