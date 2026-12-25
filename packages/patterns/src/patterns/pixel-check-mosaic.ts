import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of pixel cells across the canvas at granularity 1.
  { type: 'slider', key: 'pixelCount', label: 'Pixel Count', min: 8, max: 40, step: 1, defaultValue: 20 },
  // Fraction of cells that take a foreground color (vs staying bg).
  { type: 'slider', key: 'density', label: 'Fill Density', min: 0.3, max: 0.9, step: 0.05, defaultValue: 0.6 },
  // Granularity scales the pixel size (tiling).
  granularityParam({ label: 'Pixel Size' }),
];

/**
 * Pixel Check Mosaic — a chunky low-res checker where each cell is randomly
 * filled with a foreground color or left as bg, reading like a pixel-art
 * gingham woven from blocky color tiles.
 */
// scheme-mode: indexed — each cell picks a palette index by seed
export const pixelCheckMosaic: PatternGenerator = {
  name: 'pixel-check-mosaic',
  displayName: 'Pixel Check Mosaic',
  description: 'Chunky low-res pixel checker of randomly filled color blocks over bg',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const pixelCount = Math.round(getParam(options, paramDefs, 'pixelCount'));
    const density = getParam(options, paramDefs, 'density');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / pixelCount) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        // Always draw two rand() per cell so PRNG stays stable regardless of bounds.
        const fillRoll = rand();
        const colorRoll = rand();
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        // Checker bias: "on" parity cells fill more readily than "off" cells.
        const threshold = ((row + col) % 2 === 0) ? density : density * 0.4;
        if (fillRoll > threshold) continue;
        ctx.fillStyle = fgColors[Math.floor(colorRoll * fgColors.length) % fgColors.length];
        ctx.fillRect(x, y, cell, cell);
      }
    }
  },
};
