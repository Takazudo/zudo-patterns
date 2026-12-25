import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'veinFrequency', label: 'Vein Frequency', type: 'slider', min: 0.005, max: 0.08, step: 0.005, defaultValue: 0.025 },
  { key: 'turbulence', label: 'Turbulence', type: 'slider', min: 1, max: 18, step: 0.5, defaultValue: 7 },
  { key: 'veinSharpness', label: 'Vein Sharpness', type: 'slider', min: 0.3, max: 2.5, step: 0.05, defaultValue: 0.8, advanced: true },
  granularityParam(),
];

/**
 * Marble vein swirl — turbulent noise warps a directional sine field into
 * rippling, branching mineral veins running through a polished stone surface.
 */
// scheme-mode: semantic — bg + vein colors from fg pool
export const marbleVeinSwirl: PatternGenerator = {
  name: 'marble-vein-swirl',
  displayName: 'Marble Vein Swirl',
  description: 'Swirling polished marble with rippling branching veins of mineral color',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const frequency = getParam(options, paramDefs, 'veinFrequency');
    const turbulence = getParam(options, paramDefs, 'turbulence');
    const sharpness = getParam(options, paramDefs, 'veinSharpness');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Noise-based: multiply noise scale by granularity.
    const noiseScale = 0.01 * granularity;

    // Base-seeded vein direction — consume rand() unconditionally.
    const angle = rand() * Math.PI;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const nx = x * noiseScale;
        const ny = y * noiseScale;
        const turb1 = fbm(noise, nx, ny, 6, 2, 0.5);
        const turb2 = fbm(noise, nx + 4.3, ny + 8.7, 4, 2, 0.5);
        const projected = (x * dirX + y * dirY) * frequency;
        const veinValue = Math.sin(projected + turb1 * turbulence + turb2 * turbulence * 0.5);
        const normalized = (veinValue + 1) / 2;
        const intensity = Math.pow(normalized, sharpness);
        const colorIdx = Math.abs(Math.floor(turb2 * parsedFg.length)) % parsedFg.length;
        const [fr, fg, fb] = parsedFg[colorIdx];
        const r = Math.round(parsedBg[0] + (fr - parsedBg[0]) * intensity);
        const g = Math.round(parsedBg[1] + (fg - parsedBg[1]) * intensity);
        const b = Math.round(parsedBg[2] + (fb - parsedBg[2]) * intensity);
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
