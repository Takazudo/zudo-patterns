import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'checkCount',
    label: 'Check Count',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'warpStrength',
    label: 'Warp Strength',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.7,
  },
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
export const bulgingChecker: PatternGenerator = {
  name: 'bulging-checker',
  displayName: 'Bulging Checkerboard',
  description: 'A flat check warped so the centre balloons toward you, square edges bowing outward in a dome illusion though every tile is the same printed black and white.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const checkCount = Math.max(2, Math.round(getParam(options, paramDefs, 'checkCount') * granularity));
    const warpStrength = getParam(options, paramDefs, 'warpStrength');

    const fg = fgColors[0];

    const pixelSize = 2; // Sample at reduced resolution for performance
    for (let py = 0; py < height; py += pixelSize) {
      for (let px = 0; px < width; px += pixelSize) {
        // Normalize to [-1, 1]
        const nx = (px / width) * 2 - 1;
        const ny = (py / height) * 2 - 1;

        // Pincushion/barrel warp: distort UV toward center
        const r2 = nx * nx + ny * ny;
        const warp = 1 + warpStrength * r2;
        const wu = nx * warp;
        const wv = ny * warp;

        // Map back to [0, checkCount]
        const cu = ((wu + 1) * 0.5) * checkCount;
        const cv = ((wv + 1) * 0.5) * checkCount;

        const isCheck = (Math.floor(cu) + Math.floor(cv)) % 2 === 0;

        ctx.fillStyle = isCheck ? fg : bg;
        ctx.fillRect(px, py, pixelSize, pixelSize);
      }
    }
  },
};
