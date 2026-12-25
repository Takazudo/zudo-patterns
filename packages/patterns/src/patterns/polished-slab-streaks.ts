import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'streakFrequency', label: 'Streak Frequency', type: 'slider', min: 0.005, max: 0.06, step: 0.005, defaultValue: 0.02 },
  { key: 'flow', label: 'Streak Flow', type: 'slider', min: 0, max: 25, step: 1, defaultValue: 10 },
  { key: 'polish', label: 'Polish Sheen', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.4, advanced: true },
  granularityParam(),
];

/**
 * Polished slab streaks — long directional color streaks warped by gentle noise
 * with a broad diagonal sheen sweep, like the surface of a polished stone slab.
 */
// scheme-mode: semantic — bg + streak colors from fg pool
export const polishedSlabStreaks: PatternGenerator = {
  name: 'polished-slab-streaks',
  displayName: 'Polished Slab Streaks',
  description: 'Long directional mineral streaks under a broad sheen like a polished stone slab',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const streakFreq = getParam(options, paramDefs, 'streakFrequency');
    const flow = getParam(options, paramDefs, 'flow');
    const polish = getParam(options, paramDefs, 'polish');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Noise-based: multiply the warp noise scale by granularity.
    const noiseScale = 0.01 * granularity;

    // Base-seeded streak direction — consume rand() unconditionally.
    const angle = rand() * Math.PI;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    // Sheen sweep direction (perpendicular-ish), seeded.
    const sheenPhase = rand() * Math.PI * 2;

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200));
    const diag = Math.hypot(width, height) || 1;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const warp = fbm(noise, x * noiseScale, y * noiseScale, 5, 2, 0.5) * flow;
        const projected = (x * dirX + y * dirY) * streakFreq + warp * streakFreq;
        const streak = (Math.sin(projected) + 1) / 2;
        const fIdx = Math.floor(projected / Math.PI);
        const fg = parsedFg[(((fIdx % parsedFg.length) + parsedFg.length) % parsedFg.length)];

        let r = parsedBg[0] + (fg[0] - parsedBg[0]) * streak;
        let g = parsedBg[1] + (fg[1] - parsedBg[1]) * streak;
        let b = parsedBg[2] + (fg[2] - parsedBg[2]) * streak;

        // Broad diagonal polish sheen.
        const sheen = Math.max(0, Math.sin(((x + y) / diag) * Math.PI * 2 + sheenPhase)) * polish * 80;
        r = Math.min(255, r + sheen);
        g = Math.min(255, g + sheen);
        b = Math.min(255, b + sheen);

        for (let dy = 0; dy < step && y + dy < height; dy++) {
          for (let dx = 0; dx < step && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
