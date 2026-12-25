import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sourceVelocity',
    label: 'Source Velocity',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'lineThickness',
    label: 'Line Thickness',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.1,
  },
  // B-type granularity: controls ring spacing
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
export const dopplerRipples: PatternGenerator = {
  name: 'doppler-ripples',
  displayName: 'Doppler Ripple Field',
  description: 'Concentric wavefronts squeezed ahead and stretched behind a moving source, the bunched-then-spread rings of a Doppler shock fan across the surface.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const sourceVelocity = getParam(options, paramDefs, 'sourceVelocity');
    const lineThickness = getParam(options, paramDefs, 'lineThickness');

    // Base wavelength scaled by granularity
    const wavelength = Math.max(4, (Math.min(width, height) * 0.12) / granularity);

    const fgColor = fgColors[0];
    const [fr, fg, fb] = hexToRgb(fgColor);
    const [br, bgG, bb] = hexToRgb(bg);

    // Source position: slightly to the right of center (moving rightward)
    const sx = width * 0.4;
    const sy = height * 0.5;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const dx = px - sx;
        const dy = py - sy;
        const dist = Math.sqrt(dx * dx + dy * dy);

        if (dist < 1) {
          const idx = (py * width + px) * 4;
          data[idx] = fr;
          data[idx + 1] = fg;
          data[idx + 2] = fb;
          data[idx + 3] = 255;
          continue;
        }

        // Doppler: compressed in front (dx>0 for rightward source), expanded behind
        // Direction cosine of this point relative to source direction (rightward = +x)
        const cosTheta = dx / dist;
        // Apparent wavelength factor: (1 - v*cosTheta) for Doppler
        const dopplerFactor = Math.max(0.1, 1 - sourceVelocity * cosTheta);
        const apparentWavelength = wavelength * dopplerFactor;

        // Phase of the wavefront at this point
        const phase = (dist / apparentWavelength) % 1;

        // Render concentric rings
        const isRing = phase < lineThickness;

        const idx = (py * width + px) * 4;
        if (isRing) {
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
