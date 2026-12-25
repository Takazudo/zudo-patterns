import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.003, max: 0.02, step: 0.001, defaultValue: 0.008 },
  { key: 'crestSharpness', label: 'Crest Sharpness', type: 'slider', min: 1, max: 10, step: 0.5, defaultValue: 5 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
];

/**
 * Ridgeline Crest Net — extracts ridge crests from a height field using the
 * ridged-noise transform (1 - |fbm|). Pixels near the ridge maxima light up as
 * a branching crest network of mountain spines.
 */
// scheme-mode: semantic — bg = valleys, crest lines from fg pool
export const ridgelineCrestNet: PatternGenerator = {
  name: 'ridgeline-crest-net',
  displayName: 'Ridgeline Crest Net',
  description: 'Branching mountain ridge crests from ridged noise',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    const sharp = getParam(options, paramDefs, 'crestSharpness');
    const octaves = getParam(options, paramDefs, 'octaves');

    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;
    const colorBase = Math.floor(rand() * fgColors.length);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const parsed = fgColors.map((c) => hexToRgb(c));
    const [bgR, bgG, bgB] = hexToRgb(bg);

    // Ridge value: 1 - |noise| peaks along sign changes (ridge crests).
    const ridge = (x: number, y: number) => 1 - Math.abs(fbm(noise, (x + offsetX) * noiseScale, (y + offsetY) * noiseScale, octaves));

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const r0 = Math.pow(ridge(x, y), sharp);
        const idx = (y * width + x) * 4;
        if (r0 > 0.5) {
          const tier = Math.min(parsed.length - 1, Math.floor((r0 - 0.5) * 2 * parsed.length));
          const [r, g, b] = parsed[wrapIndex(colorBase + tier, parsed.length)];
          data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
        } else {
          data[idx] = bgR; data[idx + 1] = bgG; data[idx + 2] = bgB; data[idx + 3] = 255;
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
