import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Plaid Cell Size',
    type: 'slider',
    min: 16,
    max: 96,
    step: 4,
    defaultValue: 40,
  },
  {
    // Width of the bold over-stripe relative to the cell, as a fraction.
    key: 'bandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 0.15,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    // Strength of the thin guard-lines that flank each bold band.
    key: 'guardOpacity',
    label: 'Guard Line Strength',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    // Opacity of the warp×weft overlap squares where bands cross — darker knots.
    key: 'crossDarken',
    label: 'Cross Darken',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Maasai Shúkà Plaid — the bold tartan-like cloth worn by Maasai herders of
 * Kenya and Tanzania. Thick warp and weft bands in saturated palette colors
 * cross at right angles, each flanked by thin guard lines, with darkened knots
 * where the two band directions overlap.
 */
// scheme-mode: semantic — bg + bold plaid bands from fg pool
export const maasaiShukaPlaid: PatternGenerator = {
  name: 'maasai-shuka-plaid',
  displayName: 'Maasai Shúkà Plaid',
  description:
    'Bold Maasai shuka cloth: thick warp and weft bands cross at right angles with thin guard lines and darkened overlap knots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cellSize') / granularity;
    const bandFrac = getParam(options, paramDefs, 'bandWidth');
    const guardOpacity = getParam(options, paramDefs, 'guardOpacity');
    const crossDarken = getParam(options, paramDefs, 'crossDarken');

    const band = cell * bandFrac;
    const guard = Math.max(1, cell * 0.06);

    // Per-line color assignment, cycled through the fg pool with a seed offset.
    const colOffset = Math.floor(rand() * fgColors.length);
    const rowOffset = Math.floor(rand() * fgColors.length);
    const guardColor = fgColors[Math.floor(rand() * fgColors.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Vertical (warp) bands.
    for (let c = -2; c < cols; c++) {
      const cx = c * cell + ox + cell / 2;
      const x0 = cx - band / 2;
      if (x0 > width || x0 + band < 0) continue;
      ctx.fillStyle = fgColors[wrapIndex(c + colOffset, fgColors.length)];
      ctx.fillRect(x0, 0, band, height);
      // Flanking guard lines.
      ctx.fillStyle = withAlpha(guardColor, guardOpacity);
      ctx.fillRect(x0 - guard, 0, guard, height);
      ctx.fillRect(x0 + band, 0, guard, height);
    }

    // Horizontal (weft) bands, semi-transparent so warp shows through (woven look).
    for (let r = -2; r < rows; r++) {
      const cy = r * cell + oy + cell / 2;
      const y0 = cy - band / 2;
      if (y0 > height || y0 + band < 0) continue;
      ctx.fillStyle = withAlpha(fgColors[wrapIndex(r + rowOffset, fgColors.length)], 0.78);
      ctx.fillRect(0, y0, width, band);
      ctx.fillStyle = withAlpha(guardColor, guardOpacity);
      ctx.fillRect(0, y0 - guard, width, guard);
      ctx.fillRect(0, y0 + band, width, guard);
    }

    // Darkened knots where warp and weft bands cross.
    if (crossDarken > 0) {
      ctx.fillStyle = withAlpha('#000000', crossDarken);
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + ox + cell / 2;
        const x0 = cx - band / 2;
        if (x0 > width || x0 + band < 0) continue;
        for (let r = -2; r < rows; r++) {
          const cy = r * cell + oy + cell / 2;
          const y0 = cy - band / 2;
          if (y0 > height || y0 + band < 0) continue;
          ctx.fillRect(x0, y0, band, band);
        }
      }
    }
  },
};
