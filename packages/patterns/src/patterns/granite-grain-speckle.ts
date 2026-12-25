import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'grainDensity', label: 'Grain Density', type: 'slider', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.55 },
  { key: 'mottle', label: 'Mottle', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.4, advanced: true },
  granularityParam(),
];

/**
 * Granite grain speckle — a dense per-pixel speckle of mineral grains over a
 * mottled noise base, like the salt-and-pepper grain of polished granite.
 */
// scheme-mode: semantic — bg + grain colors from fg pool
export const graniteGrainSpeckle: PatternGenerator = {
  name: 'granite-grain-speckle',
  displayName: 'Granite Grain Speckle',
  description: 'Dense salt-and-pepper mineral speckle over a mottled base like polished granite',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const density = getParam(options, paramDefs, 'grainDensity');
    const mottle = getParam(options, paramDefs, 'mottle');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Noise-based: multiply base mottle noise scale by granularity.
    const noiseScale = 0.03 * granularity;

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Base mottling pass + per-pixel speckle. Bounded by width*height.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const m = (fbm(noise, x * noiseScale, y * noiseScale, 4, 2, 0.5) + 1) / 2;
        const mottleIdx = Math.floor(m * parsedFg.length) % parsedFg.length;
        const [mr, mg, mb] = parsedFg[mottleIdx];
        // Mottled base: blend bg toward a mottle color.
        let r = parsedBg[0] + (mr - parsedBg[0]) * mottle * m;
        let g = parsedBg[1] + (mg - parsedBg[1]) * mottle * m;
        let b = parsedBg[2] + (mb - parsedBg[2]) * mottle * m;

        // Speckle grains: unconditional rand() draw, branch on value.
        const roll = rand();
        if (roll < density * 0.5) {
          const grain = parsedFg[Math.floor(rand() * parsedFg.length) % parsedFg.length];
          r = grain[0]; g = grain[1]; b = grain[2];
        } else {
          rand();
        }
        const idx = (y * width + x) * 4;
        data[idx] = Math.max(0, Math.min(255, r));
        data[idx + 1] = Math.max(0, Math.min(255, g));
        data[idx + 2] = Math.max(0, Math.min(255, b));
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
