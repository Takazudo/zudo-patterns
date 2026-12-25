import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sourceSpacing',
    label: 'Source Spacing',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'threshold',
    label: 'Fringe Threshold',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  // B-type granularity: controls wavelength (higher granularity = higher frequency = finer fringes)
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
export const rippleTank: PatternGenerator = {
  name: 'ripple-tank',
  displayName: 'Ripple Tank Interference',
  description: 'Two point sources sending circular ripples that overlap into bright and dark interference fringes, the textbook double-source pattern of a ripple tank.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const sourceSpacing = getParam(options, paramDefs, 'sourceSpacing');
    const threshold = getParam(options, paramDefs, 'threshold');

    // Wavelength: higher granularity = finer fringes
    const frequency = 0.05 * granularity;

    const fgColor = fgColors[0];
    const [fr, fg, fb] = hexToRgb(fgColor);
    const [br, bgG, bb] = hexToRgb(bg);

    // Place two sources symmetrically along x-axis centered in canvas
    const cx = width / 2;
    const cy = height / 2;
    const halfDist = sourceSpacing * Math.min(width, height) * 0.5;
    const s1x = cx - halfDist;
    const s1y = cy;
    const s2x = cx + halfDist;
    const s2y = cy;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const d1 = Math.sqrt((px - s1x) ** 2 + (py - s1y) ** 2);
        const d2 = Math.sqrt((px - s2x) ** 2 + (py - s2y) ** 2);

        // Sum two circular sine waves
        const w1 = Math.sin(d1 * frequency * Math.PI * 2);
        const w2 = Math.sin(d2 * frequency * Math.PI * 2);
        const sum = (w1 + w2) / 2; // normalize to [-1, 1]

        // Threshold into bright/dark fringes
        const bright = sum > (threshold * 2 - 1);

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
