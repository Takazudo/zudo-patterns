import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'cellSize', label: 'Pixel Size', type: 'slider', min: 2, max: 16, step: 1, defaultValue: 5 },
  { key: 'matrixOrder', label: 'Bayer Order', type: 'select', options: [{ value: 2, label: '2×2' }, { value: 4, label: '4×4' }, { value: 8, label: '8×8' }], defaultValue: 4 },
  { key: 'noiseScale', label: 'Tone Scale', type: 'slider', min: 0.002, max: 0.03, step: 0.001, defaultValue: 0.01 },
  { key: 'bias', label: 'Tone Bias', type: 'slider', min: -0.4, max: 0.4, step: 0.02, defaultValue: 0, advanced: true },
  granularityParam(),
];

// 8×8 Bayer threshold matrix (recursive ordered-dither matrix). Values 0..63
// are normalized to (v+0.5)/64 at use; this is a fixed, well-known constant.
const BAYER8 = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21],
];

function bayerThreshold(x: number, y: number, order: number): number {
  // Sample the 8×8 matrix at reduced resolution for lower orders.
  const shift = order === 2 ? 2 : order === 4 ? 1 : 0;
  const mx = (x << shift) & 7;
  const my = (y << shift) & 7;
  return (BAYER8[my][mx] + 0.5) / 64;
}

/**
 * Ordered Bayer Dither — classic 2×2/4×4/8×8 ordered-dithering of a smooth tone
 * field into a two-level (ink / paper) screen. A continuous noise tone is
 * thresholded against the Bayer matrix, producing the crisp crosshatched cells
 * of a retro printed/screen halftone.
 */
// scheme-mode: minimal-2 — bg paper + single ink from fg pool
export const orderedBayerDither: PatternGenerator = {
  name: 'ordered-bayer-dither',
  displayName: 'Ordered Bayer Dither',
  description: 'Ordered Bayer-matrix dithering of a tone field into a two-level ink screen',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(1, getParam(options, paramDefs, 'cellSize') / granularity);
    const order = getParam(options, paramDefs, 'matrixOrder');
    const noiseScale = getParam(options, paramDefs, 'noiseScale') * granularity;
    const bias = getParam(options, paramDefs, 'bias');

    const ink = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    ctx.fillStyle = ink;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Unconditional non-empty guard.
    ctx.fillRect(width / 2, height / 2, Math.max(1, cell), Math.max(1, cell));

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const px = col * cell;
        const py = row * cell;
        if (px < -cell || px > width + cell || py < -cell || py > height + cell) continue;

        // Diagonal tonal sweep (clearly paper at top-left → clearly ink at
        // bottom-right) dominates the local fbm texture, so the ordered dither
        // always yields BOTH ink and paper cells at any canvas size. (Order-4
        // Bayer thresholds top out ~0.24, so a noise-only tone can read all-ink.)
        const sweep = (px / width + py / height) * 0.5; // 0..1 diagonal
        const tone = sweep * 1.2 - 0.12 + ((fbm(noise, px * noiseScale, py * noiseScale, 4) + 1) / 2 - 0.5) * 0.3 + bias;
        const threshold = bayerThreshold(col, row, order);
        if (tone > threshold) {
          ctx.fillRect(px, py, cell + 0.5, cell + 0.5);
        }
      }
    }
  },
};
