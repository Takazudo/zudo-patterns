import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waveAmplitude',
    label: 'Wave Amplitude',
    min: 0.01,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    type: 'slider',
    key: 'waveFrequency',
    label: 'Wave Frequency',
    min: 1,
    max: 10,
    step: 0.5,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'brightness',
    label: 'Caustic Brightness',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2.0,
  },
  // B-type granularity: controls ray density (higher = finer caustics)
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
export const causticLines: PatternGenerator = {
  name: 'caustic-lines',
  displayName: 'Wavefront Caustic Lines',
  description: 'Bright caustic envelopes where rays bunch after passing a rippled surface, sharp folded light curves cusping across the field like sun on a pool bottom.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');
    const waveFrequency = getParam(options, paramDefs, 'waveFrequency');
    const brightness = getParam(options, paramDefs, 'brightness');

    // Ray density scaled by granularity
    const rayCount = Math.max(8, Math.round(width * granularity * 0.5));

    const fgColor = fgColors[0];
    const [fr, fg, fb] = hexToRgb(fgColor);
    const [br, bgG, bb] = hexToRgb(bg);

    // Density accumulation buffer
    const density = new Float32Array(width * height);
    const raySpacing = width / rayCount;

    // Trace rays from top, refracted by wavy surface
    // Bound iterations to width*height
    const maxRays = Math.min(rayCount, width * height);
    for (let i = 0; i < maxRays; i++) {
      const srcX = (i + 0.5) * raySpacing;
      // Surface ripple: wavy refraction deflects ray horizontally
      const surfacePhase = (srcX / width) * waveFrequency * Math.PI * 2;
      const deflection = Math.sin(surfacePhase) * waveAmplitude * width;
      const destX = srcX + deflection;

      // Ray travels from top (y=0) to bottom (y=height)
      // At each point along the ray, accumulate density
      const steps = Math.max(4, Math.round(height / 4));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const rayX = srcX + (destX - srcX) * t;
        const rayY = t * height;

        const px = Math.round(rayX);
        const py = Math.round(rayY);
        if (px >= 0 && px < width && py >= 0 && py < height) {
          density[py * width + px] += 1;
        }
      }
    }

    // Find max density for normalization
    let maxDensity = 0;
    for (let i = 0; i < density.length; i++) {
      if (density[i] > maxDensity) maxDensity = density[i];
    }

    if (maxDensity < 1) maxDensity = 1;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const d = density[py * width + px] / maxDensity;
        const bright = d * brightness > 0.5;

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
