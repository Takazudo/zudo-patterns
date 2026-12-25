import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'colorBands',
    label: 'Color Bands',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'phaseShift',
    label: 'Phase Shift',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.25,
  },
  // B-type granularity: controls wave frequency (higher = finer plaid)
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

// scheme-mode: indexed
export const sinePlaid: PatternGenerator = {
  name: 'sine-plaid',
  displayName: 'Sine Plaid Interference',
  description: 'Crossed horizontal and vertical sine gratings multiplied into a plaid of swelling and shrinking blobs, the beat texture of two perpendicular wave trains.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const colorBands = getParam(options, paramDefs, 'colorBands');
    const phaseShift = getParam(options, paramDefs, 'phaseShift');

    // Wave frequency scaled by granularity
    const freqX = granularity * 6;
    const freqY = granularity * 6;

    const [br, bgG, bb] = hexToRgb(bg);
    const fgParsed = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const x = px / width;
        const y = py / height;

        // Horizontal and vertical sine gratings
        const hSine = Math.sin(x * freqX * Math.PI * 2 + phaseShift * Math.PI * 2);
        const vSine = Math.sin(y * freqY * Math.PI * 2);

        // Product gives plaid interference
        const product = hSine * vSine;

        // Normalize product to [0, 1]
        const normalized = (product + 1) / 2;

        // Quantize to color bands
        const bandIndex = Math.floor(normalized * colorBands);
        const clampedBand = Math.max(0, Math.min(colorBands - 1, bandIndex));

        const idx = (py * width + px) * 4;
        if (clampedBand < fgParsed.length) {
          const [r, g, b] = fgParsed[clampedBand % fgParsed.length];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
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
