import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rotationOffset',
    label: 'Rotation Offset',
    min: 0.01,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'threshold',
    label: 'Threshold',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  // B-type granularity: controls radial line density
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
export const moireWeb: PatternGenerator = {
  name: 'moire-web',
  displayName: 'Moire Interference Web',
  description: 'Two fine radial line grids superimposed at a slight rotation, their beat producing sweeping moire rosettes that bloom where the rulings nearly align.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rotationOffset = getParam(options, paramDefs, 'rotationOffset');
    const threshold = getParam(options, paramDefs, 'threshold');

    // Line density scaled by granularity
    const lineDensity = 20 * granularity;

    const cx = width / 2;
    const cy = height / 2;

    const fgColor = fgColors[0];
    const [fr, fg, fb] = hexToRgb(fgColor);
    const [br, bgG, bb] = hexToRgb(bg);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Collect product values for adaptive thresholding at small canvas sizes
    const products = new Float32Array(width * height);
    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const dx = px - cx;
        const dy = py - cy;

        // Two radial line fields at slightly different angles
        const angle1 = Math.atan2(dy, dx);
        const angle2 = angle1 + rotationOffset;

        // Radial sine waves (angular frequency = lineDensity)
        const field1 = Math.sin(angle1 * lineDensity);
        const field2 = Math.sin(angle2 * lineDensity);

        // Multiply fields to get moire beat pattern
        products[py * width + px] = field1 * field2;
      }
    }

    // Find value range and use median as threshold to always split canvas
    let minProd = Infinity;
    let maxProd = -Infinity;
    for (let i = 0; i < products.length; i++) {
      if (products[i] < minProd) minProd = products[i];
      if (products[i] > maxProd) maxProd = products[i];
    }
    // Adaptive threshold: interpolate between min and max using threshold param
    const absThreshold = minProd + (maxProd - minProd) * threshold;

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const bright = products[py * width + px] > absThreshold;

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
