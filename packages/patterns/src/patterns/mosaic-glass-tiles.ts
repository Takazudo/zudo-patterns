import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // A-type granularity: tile size slider IS the granularity control.
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 18,
  },
  { key: 'grout', label: 'Grout Width', type: 'slider', min: 0, max: 6, step: 0.5, defaultValue: 2 },
  { key: 'sheen', label: 'Glass Sheen', type: 'slider', min: 0, max: 0.5, step: 0.05, defaultValue: 0.2, advanced: true },
];

/**
 * Mosaic glass tiles — a grid of small square glass tiles separated by grout,
 * each with a corner sheen highlight like backlit mosaic glass.
 */
// scheme-mode: semantic — bg (grout) + tile colors from fg pool
export const mosaicGlassTiles: PatternGenerator = {
  name: 'mosaic-glass-tiles',
  displayName: 'Mosaic Glass Tiles',
  description: 'A grid of small grouted glass tiles each catching a corner sheen like backlit mosaic',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'tileSize');
    const grout = getParam(options, paramDefs, 'grout');
    const sheen = getParam(options, paramDefs, 'sheen');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const tileW = Math.max(1, cell - grout);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        // Unconditional rand() draws.
        const colorIdx = Math.floor(rand() * fgColors.length);
        const sheenRoll = rand();
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const base = fgColors[colorIdx % fgColors.length];
        ctx.fillStyle = base;
        ctx.fillRect(x, y, tileW, tileW);

        // Corner sheen triangle — strength varies per tile.
        ctx.fillStyle = lighten(base, sheen * (0.5 + sheenRoll * 0.5));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + tileW * 0.5, y);
        ctx.lineTo(x, y + tileW * 0.5);
        ctx.closePath();
        ctx.fill();

        // Bottom-right shadow for depth.
        ctx.fillStyle = darken(base, sheen * 0.6);
        ctx.beginPath();
        ctx.moveTo(x + tileW, y + tileW);
        ctx.lineTo(x + tileW * 0.5, y + tileW);
        ctx.lineTo(x + tileW, y + tileW * 0.5);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
