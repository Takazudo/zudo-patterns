import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size',
    type: 'slider',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales tile size.
  granularityParam(),
  {
    key: 'gap',
    label: 'Grout Gap',
    type: 'slider',
    min: 0.05,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    key: 'shadeVariation',
    label: 'Shade Variation',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
    advanced: true,
  },
];

/**
 * Glass Mosaic — uniform square glass mosaic tiles in a regular grid with grout
 * gaps. Each tile gets a subtle per-tile shade and a diagonal glassy sheen for a
 * translucent vitreous look.
 */
// scheme-mode: semantic — grout from darkened bg, glass tiles from fg pool
export const glassMosaic: PatternGenerator = {
  name: 'glass-mosaic',
  displayName: 'Glass Mosaic',
  description: 'Square glass mosaic tiles with per-tile shade and glassy sheen',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const gap = getParam(options, paramDefs, 'gap');
    const shadeVariation = getParam(options, paramDefs, 'shadeVariation');

    const cell = tileSize * granularity;
    const grout = darken(bg, 0.4);
    ctx.fillStyle = grout;
    ctx.fillRect(0, 0, width, height);

    const inset = cell * gap;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const colorIdx = Math.floor(rand() * fgColors.length);
        const shadeAmt = (rand() - 0.5) * shadeVariation;

        const x = col * cell + inset / 2 + ox;
        const y = row * cell + inset / 2 + oy;
        const sz = cell - inset;

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        if (sz < 0.5) continue;

        const base = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        const tile = shadeAmt >= 0 ? lighten(base, shadeAmt) : darken(base, -shadeAmt);

        ctx.fillStyle = tile;
        ctx.fillRect(x, y, sz, sz);

        // Diagonal glassy sheen
        const grad = ctx.createLinearGradient(x, y, x + sz, y + sz);
        grad.addColorStop(0, withAlpha(lighten(tile, 0.6), 0.35));
        grad.addColorStop(0.5, withAlpha(tile, 0));
        grad.addColorStop(1, withAlpha(darken(tile, 0.5), 0.2));
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, sz, sz);
      }
    }
  },
};
