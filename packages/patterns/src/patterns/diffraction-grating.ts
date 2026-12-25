import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'orderCount',
    label: 'Diffraction Orders',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'slitWidth',
    label: 'Slit Width',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  // B-type granularity: controls slit spacing (higher = finer grating)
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
export const diffractionGrating: PatternGenerator = {
  name: 'diffraction-grating',
  displayName: 'Diffraction Grating',
  description: 'The spread spectrum of a diffraction grating, regularly spaced slits fanning incoming light into ranked orders of banded spectral fringes across the field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const orderCount = getParam(options, paramDefs, 'orderCount');
    const slitWidth = getParam(options, paramDefs, 'slitWidth');

    // Slit spacing scaled by granularity
    const slitSpacing = (width / (orderCount * 2)) / granularity;

    const [br, bgG, bb] = hexToRgb(bg);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Pre-parse fg colors
    const fgParsed = fgColors.map((c) => hexToRgb(c));

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        // Sinc^2 intensity profile of a diffraction grating
        // Phase difference from center
        const xNorm = (px - width / 2) / width;
        const alpha = Math.PI * slitWidth * xNorm * granularity * 20;
        // Single-slit envelope: sinc^2
        const sincVal = Math.abs(alpha) < 1e-6 ? 1.0 : Math.sin(alpha) / alpha;
        const envelope = sincVal * sincVal;

        // Multi-slit grating: interference from N slits
        const beta = Math.PI * xNorm * granularity * 20;
        const nSlits = Math.max(2, Math.round(orderCount));
        const multiSlit = Math.abs(Math.sin(beta)) < 1e-6
          ? 1.0
          : (Math.sin(nSlits * beta) / (nSlits * Math.sin(beta))) ** 2;

        const intensity = envelope * multiSlit;

        // Map intensity to color band
        const bandIndex = Math.floor(intensity * fgColors.length);
        const clampedBand = Math.max(0, Math.min(fgColors.length - 1, bandIndex));

        const idx = (py * width + px) * 4;
        if (intensity < 0.05) {
          data[idx] = br;
          data[idx + 1] = bgG;
          data[idx + 2] = bb;
        } else {
          const [r, g, b] = fgParsed[clampedBand];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
