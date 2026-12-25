import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'frequencyRatio',
    label: 'Frequency Ratio',
    min: 0.02,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    type: 'slider',
    key: 'beatThreshold',
    label: 'Beat Threshold',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  // B-type granularity: controls carrier frequency (higher = finer stripes)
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
export const beatBands: PatternGenerator = {
  name: 'beat-bands',
  displayName: 'Beat Frequency Bands',
  description: 'Two nearly-equal frequency waves summed into a slow beating envelope, parallel bands swelling and fading along the canvas where the carriers drift in and out of phase.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const frequencyRatio = getParam(options, paramDefs, 'frequencyRatio');
    const beatThreshold = getParam(options, paramDefs, 'beatThreshold');

    // Carrier frequency scaled by granularity
    const baseFreq = granularity * 10;
    // Slightly different second frequency creates beat pattern
    const freq1 = baseFreq;
    const freq2 = baseFreq * (1 + frequencyRatio);

    const fgColor = fgColors[0];
    const [fr, fg, fb] = hexToRgb(fgColor);
    const [br, bgG, bb] = hexToRgb(bg);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const x = px / width;

        // Sum two close-frequency sine waves along x
        const wave1 = Math.sin(x * freq1 * Math.PI * 2);
        const wave2 = Math.sin(x * freq2 * Math.PI * 2);
        const sum = (wave1 + wave2) / 2;

        // Envelope is the amplitude modulation (beat pattern)
        // sum = cos(beat_freq * x) * cos(carrier_freq * x)
        // We render the full sum thresholded to light/dark stripes
        const normalized = (sum + 1) / 2;
        const bright = normalized > beatThreshold;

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
