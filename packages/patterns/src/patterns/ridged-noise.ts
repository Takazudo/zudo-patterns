import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'octaves', label: 'Crest Detail', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  { key: 'sharpness', label: 'Crest Sharpness', type: 'slider', min: 1, max: 4, step: 0.1, defaultValue: 2 },
  { key: 'colorShift', label: 'Color Shift', type: 'slider', min: 0, max: 6, step: 1, defaultValue: 0, advanced: true },
  granularityParam({ label: 'Ridge Scale' }),
];

/**
 * Ridged Noise — ridged-multifractal sharp-crest noise texture.
 *
 * Builds a ridged-multifractal field: each octave is `1 - |noise|`, squared
 * and weighted by the previous octave, producing sharp bright ridges in a
 * dark valley network. Ridge intensity drives the band color.
 */
// scheme-mode: semantic — bg + ridge crest colors from fg pool
export const ridgedNoise: PatternGenerator = {
  name: 'ridged-noise',
  displayName: 'Ridged Noise',
  description: 'Rugged terrain-like texture of sharp ridges and creased valleys, like wind-carved rock or crumpled foil',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { bg, fgColors } = setupPatternColors(options);

    const octaves = getParam(options, paramDefs, 'octaves');
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const colorShift = getParam(options, paramDefs, 'colorShift');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseScale = 0.005;
    const scale = baseScale * granularity;
    const offX = rand() * 1000;
    const offY = rand() * 1000;
    const cx = width / 2;
    const cy = height / 2;

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200) + 1);

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Ridged multifractal accumulation.
        let sum = 0;
        let amp = 0.5;
        let freq = 1;
        let weight = 1;
        let maxAmp = 0;
        for (let o = 0; o < octaves; o++) {
          // Anchor granularity about the canvas center, per-octave effective
          // scale (scale*freq). Identity at granularity=1.
          const effScale = scale * freq;
          const baseEffScale = baseScale * freq;
          let signal =
            1 -
            Math.abs(
              noise(
                ((x - cx) + offX) * effScale + cx * baseEffScale,
                ((y - cy) + offY) * effScale + cy * baseEffScale,
              ),
            );
          signal = Math.pow(signal, sharpness);
          signal *= weight;
          weight = Math.min(1, signal * 2);
          sum += signal * amp;
          maxAmp += amp;
          amp *= 0.5;
          freq *= 2;
        }
        const t = Math.min(1, sum / maxAmp);
        const ci = (Math.floor(t * parsedFg.length) + colorShift) % parsedFg.length;
        const [fr, fg, fb] = parsedFg[ci];
        const r = Math.round(parsedBg[0] + (fr - parsedBg[0]) * t);
        const g = Math.round(parsedBg[1] + (fg - parsedBg[1]) * t);
        const b = Math.round(parsedBg[2] + (fb - parsedBg[2]) * t);
        for (let dy = 0; dy < step && y + dy < height; dy++) {
          for (let dx = 0; dx < step && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
