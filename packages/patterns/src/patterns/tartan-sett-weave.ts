import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of thread bands in one repeating sett (the tartan repeat unit).
  { type: 'slider', key: 'settBands', label: 'Sett Bands', min: 3, max: 9, step: 1, defaultValue: 5 },
  // Opacity of the overlaid perpendicular threads — controls the woven blend.
  { type: 'slider', key: 'weaveBlend', label: 'Weave Blend', min: 0.3, max: 0.8, step: 0.05, defaultValue: 0.5 },
  // Granularity scales the base sett size (tiling).
  granularityParam({ label: 'Sett Size' }),
];

/**
 * Tartan Sett Weave — overlapping horizontal and vertical color bands of a
 * repeating sett, the perpendicular threads drawn semi-transparent so they
 * blend at crossings like real woven tartan.
 */
// scheme-mode: semantic — bg + multiple fg threads from palette
export const tartanSettWeave: PatternGenerator = {
  name: 'tartan-sett-weave',
  displayName: 'Tartan Sett Weave',
  description: 'Repeating tartan sett of color bands woven horizontally and vertically with blended crossings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const settBands = Math.round(getParam(options, paramDefs, 'settBands'));
    const weaveBlend = getParam(options, paramDefs, 'weaveBlend');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Base band width; granularity grows the sett.
    const band = (Math.max(width, height) / 22) * granularity;
    const settSize = band * settBands;
    const { ox, oy } = centeredGridOrigin(width, height, settSize);

    // Seeded color rotation for the sett (consume rand() unconditionally).
    const rot = Math.floor(rand() * fgColors.length);
    const colorAt = (i: number): string => fgColors[(((i % settBands) + rot) % fgColors.length + fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / band) + 4;
    const rows = Math.ceil(height / band) + 4;

    // Horizontal bands.
    for (let row = -2; row < rows; row++) {
      const y = row * band + oy;
      if (y > height + band || y < -band) continue;
      ctx.fillStyle = colorAt(((row % settBands) + settBands) % settBands);
      ctx.fillRect(0, y, width, band);
    }

    // Vertical bands, semi-transparent for woven crossings.
    for (let col = -2; col < cols; col++) {
      const x = col * band + ox;
      if (x > width + band || x < -band) continue;
      ctx.fillStyle = withAlpha(colorAt(((col % settBands) + settBands) % settBands + 1), weaveBlend);
      ctx.fillRect(x, 0, band, height);
    }
  },
};
