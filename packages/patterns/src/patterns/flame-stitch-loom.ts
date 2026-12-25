import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Columns',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'bandThickness',
    label: 'Band Thickness',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'peakHeight',
    label: 'Peak Height',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 28,
    advanced: true,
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

/**
 * Flame Stitch Loom — classic bargello/flame-stitch needlepoint texture.
 *
 * Vertical columns of stacked color bands, each column phase-shifted up/down by
 * a smooth peak-and-valley profile so the bands ripple into flame silhouettes.
 */
// scheme-mode: indexed — vertical color bands cycle the fg palette by row index
export const flameStitchLoom: PatternGenerator = {
  name: 'flame-stitch-loom',
  displayName: 'Flame Stitch Loom',
  description: 'Bargello flame-stitch columns of color bands rippling into peaks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const bandThickness = getParam(options, paramDefs, 'bandThickness');
    const peakHeight = getParam(options, paramDefs, 'peakHeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const colW = (width / columns) / granularity;
    const bandH = bandThickness / granularity;
    const amp = peakHeight / granularity;

    const cols = Math.ceil(width / colW) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    // Smooth triangular peak/valley phase per column.
    for (let c = -2; c < cols; c++) {
      const t = (c + cols) % cols;
      const tri = Math.abs(((t / cols) * 2) % 2 - 1); // 0..1..0
      const phase = (tri - 0.5) * 2 * amp;
      const x0 = c * colW;
      const bandsToDraw = Math.ceil(height / bandH) + 4;
      for (let b = -2; b < bandsToDraw; b++) {
        const y0 = b * bandH + phase;
        ctx.fillStyle = fgColors[wrapIndex(b + c + startColor, fgColors.length)];
        ctx.fillRect(x0, y0, colW + 1, bandH + 1);
      }
    }
  },
};
