import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of vertical stitch columns across the canvas at granularity 1.
  { type: 'slider', key: 'columns', label: 'Columns', min: 12, max: 60, step: 1, defaultValue: 28 },
  // Number of color bands following the bargello flame contour.
  { type: 'slider', key: 'bandCount', label: 'Band Count', min: 2, max: 6, step: 1, defaultValue: 4 },
  // Peak height of the flame zigzag relative to a stitch column, in rows.
  { type: 'slider', key: 'peak', label: 'Flame Peak', min: 1, max: 6, step: 1, defaultValue: 3 },
  // Granularity scales the stitch size (tiling).
  granularityParam({ label: 'Stitch Size' }),
];

/**
 * Flame Stitch Bargello — classic Florentine bargello: vertical stitch columns
 * whose top edge follows a stepped flame zigzag, filled with graduated color bands.
 */
// scheme-mode: indexed — fg bands stepped by row index along the flame contour
export const flameStitchBargello: PatternGenerator = {
  name: 'flame-stitch-bargello',
  displayName: 'Flame Stitch Bargello',
  description: 'Florentine bargello flame stitch with graduated color bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const peak = Math.round(getParam(options, paramDefs, 'peak'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);

    const colW = ((Math.max(width, height) / columns) * granularity);
    const rowH = colW; // square-ish stitch
    const { ox, oy } = centeredGridOrigin(width, height, colW);

    const cols = Math.ceil(width / colW) + 4;
    const period = peak * 2; // up then down

    const bandH = rowH * 1.6; // each color band height in px

    for (let col = -2; col < cols; col++) {
      const x = col * colW + ox;
      // flame contour: triangular wave in column index, in row units
      const phase = ((col % period) + period) % period;
      const up = phase < peak ? phase : period - phase;
      const topRow = up; // higher value = lower start (flame peak)
      const yStart = topRow * rowH + oy - height; // begin well above canvas
      // stack color bands downward from the flame top
      for (let b = 0, y = yStart; y < height + bandH; b++, y += bandH) {
        ctx.fillStyle = fgColors[(pick + (b % bandCount)) % fgColors.length];
        ctx.fillRect(x, y, colW + 0.5, bandH + 0.5);
      }
    }
  },
};
