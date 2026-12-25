import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lighten, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'bevel',
    label: 'Bevel Depth',
    min: 0,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
];

/**
 * Subway tile with bevel — glossy half-offset wall tiles (classic NYC subway
 * brick layout) with a beveled edge: a lightened top/left chamfer and a
 * darkened bottom/right chamfer give each tile a ceramic, raised appearance.
 */
// scheme-mode: semantic — bg = grout, fgColors = tile glaze tints
export const subwayTileBevel: PatternGenerator = {
  name: 'subway-tile-bevel',
  displayName: 'Subway Tile Bevel',
  description: 'Glossy offset wall tiles with beveled ceramic edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');
    const bevel = getParam(options, paramDefs, 'bevel');

    const tileH = Math.max(8, height / 10 / granularity);
    const tileW = tileH * 2;

    const { ox, oy } = centeredGridOrigin(width, height, tileH);
    const rows = Math.ceil(height / tileH) + 4;
    const cols = Math.ceil(width / tileW) + 4;

    const g = groutWidth / 2;
    for (let row = -2; row < rows; row++) {
      const y = row * tileH + oy;
      const rowOffset = row % 2 === 0 ? 0 : tileW / 2;
      for (let col = -2; col < cols; col++) {
        const x = col * tileW + ox - rowOffset;
        const tint = rand();
        if (x > width + tileW || y > height + tileH) continue;

        const base = fgColors[Math.floor(tint * fgColors.length) % fgColors.length];
        const tx = x + g;
        const ty = y + g;
        const tw = tileW - groutWidth;
        const th = tileH - groutWidth;

        // Bevel: lit edges, then dark edges, then flat face on top.
        ctx.fillStyle = lighten(base, 0.35);
        ctx.fillRect(tx, ty, tw, th);
        ctx.fillStyle = darken(base, 0.7);
        ctx.beginPath();
        ctx.moveTo(tx + tw, ty);
        ctx.lineTo(tx + tw, ty + th);
        ctx.lineTo(tx, ty + th);
        ctx.lineTo(tx + Math.min(bevel, tw / 2), ty + th - Math.min(bevel, th / 2));
        ctx.lineTo(tx + tw - Math.min(bevel, tw / 2), ty + th - Math.min(bevel, th / 2));
        ctx.lineTo(tx + tw - Math.min(bevel, tw / 2), ty + Math.min(bevel, th / 2));
        ctx.closePath();
        ctx.fill();
        // Flat glazed face.
        ctx.fillStyle = base;
        ctx.fillRect(
          tx + Math.min(bevel, tw / 2),
          ty + Math.min(bevel, th / 2),
          Math.max(0, tw - 2 * Math.min(bevel, tw / 2)),
          Math.max(0, th - 2 * Math.min(bevel, th / 2)),
        );
      }
    }
  },
};
