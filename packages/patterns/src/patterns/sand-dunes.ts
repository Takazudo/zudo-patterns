import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'rippleFreq', label: 'Ripple Frequency', type: 'slider', min: 4, max: 40, step: 1, defaultValue: 18 },
  { key: 'windWarp', label: 'Wind Warp', type: 'slider', min: 0, max: 2, step: 0.1, defaultValue: 0.8 },
  { key: 'colorShift', label: 'Color Shift', type: 'slider', min: 0, max: 6, step: 1, defaultValue: 0, advanced: true },
  granularityParam({ label: 'Dune Scale' }),
];

/**
 * Sand Dunes — wind-rippled sand dune noise contours.
 *
 * A directional ripple field (sine across the wind direction) is warped by a
 * low-frequency fbm flow so the parallel ridges bend like wind-blown dunes.
 * The ripple phase drives a smooth lerp between palette sand tones.
 */
// scheme-mode: semantic — bg + sand ripple colors from fg pool
export const sandDunes: PatternGenerator = {
  name: 'sand-dunes',
  displayName: 'Sand Dunes',
  description:
    'Soft contour bands flowing like wind-rippled sand dunes, layering into a desert-like landscape of curved ridges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { bg, fgColors } = setupPatternColors(options);

    const rippleFreq = getParam(options, paramDefs, 'rippleFreq');
    const windWarp = getParam(options, paramDefs, 'windWarp');
    const colorShift = getParam(options, paramDefs, 'colorShift');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offX = rand() * 1000;
    const offY = rand() * 1000;
    // Wind direction angle (base-seeded).
    const angle = rand() * Math.PI;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);

    const baseWarpScale = 0.004;
    const warpScale = baseWarpScale * granularity;
    const cx = width / 2;
    const cy = height / 2;
    const rippleScale = (rippleFreq / Math.max(width, height)) / granularity;

    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200) + 1);

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Anchor granularity about the canvas center for the warp noise sample
        // (identity at granularity=1).
        const warp = fbm(
          noise,
          ((x - cx) + offX) * warpScale + cx * baseWarpScale,
          ((y - cy) + offY) * warpScale + cy * baseWarpScale,
          4,
          2,
          0.5,
        );
        const projected = (x * dirX + y * dirY) * rippleScale + warp * windWarp;
        const ripple = (Math.sin(projected * Math.PI * 2) + 1) / 2;
        const ci = (Math.floor(ripple * parsedFg.length) + colorShift) % parsedFg.length;
        const [fr, fg, fb] = parsedFg[ci];
        const t = 0.3 + ripple * 0.7;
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
