import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, rgbToHex, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tesseraSize',
    label: 'Tessera Size',
    type: 'slider',
    min: 5,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales tessera size.
  granularityParam(),
  {
    key: 'jitter',
    label: 'Jitter',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.14,
  },
  {
    key: 'shade',
    label: 'Shade Variation',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.18,
    advanced: true,
  },
];

/**
 * Opus Tessellatum — Roman mosaic of uniform small square tesserae laid in a
 * straight grid, each tile jittered slightly in position/size and shaded for the
 * hand-set stone look, separated by thin dark mortar.
 */
// scheme-mode: semantic — mortar from darkened bg, tesserae from fg pool
export const opusTessellatum: PatternGenerator = {
  name: 'opus-tessellatum',
  displayName: 'Opus Tessellatum',
  description: 'Roman uniform square-tile mosaic grid with jitter',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tesseraSize = getParam(options, paramDefs, 'tesseraSize');
    const jitter = getParam(options, paramDefs, 'jitter');
    const shade = getParam(options, paramDefs, 'shade');

    const cell = tesseraSize * granularity;
    ctx.fillStyle = darken(bg, 0.5);
    ctx.fillRect(0, 0, width, height);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const gap = Math.max(0.5, cell * 0.12);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * jitter;
        const jy = (rand() - 0.5) * cell * jitter;
        const sz = (cell - gap) * (1 - rand() * jitter);
        const rot = (rand() - 0.5) * jitter * 0.6;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const sv = (rand() - 0.5) * shade;

        const cx = col * cell + cell / 2 + jx + ox;
        const cy = row * cell + cell / 2 + jy + oy;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        if (sz < 0.5) continue;

        const base = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        const [r, gg, b] = hexToRgb(base);
        const f = 1 + sv;
        const tile = rgbToHex(r * f, gg * f, b * f);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        ctx.fillStyle = tile;
        ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
        // Soft inner highlight edge.
        ctx.strokeStyle = withAlpha(darken(tile, 0.4), 0.3);
        ctx.lineWidth = 0.5;
        ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
        ctx.restore();
      }
    }
  },
};
