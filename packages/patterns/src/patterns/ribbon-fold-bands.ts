import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Height (px, pre-granularity) of one full ribbon fold band.
  { type: 'slider', key: 'bandHeight', label: 'Band Height', min: 16, max: 80, step: 2, defaultValue: 36 },
  // Number of zig-zag folds the ribbon makes across the canvas width.
  { type: 'slider', key: 'folds', label: 'Folds', min: 2, max: 12, step: 1, defaultValue: 5 },
  // How much the underside of each fold is darkened to read as shadow.
  { type: 'slider', key: 'shade', label: 'Fold Shade', min: 0, max: 0.5, step: 0.05, defaultValue: 0.28 },
  granularityParam({ label: 'Band Scale' }),
];

/**
 * Ribbon Fold Bands — horizontal ribbon strips that fold in a zig-zag, with the
 * underside of each fold shaded darker to suggest depth, like pleated tape.
 * Granularity divides the band height so higher values give fewer, taller folds.
 */
// scheme-mode: semantic — bg base with shaded folded ribbon bands from the fg pool
export const ribbonFoldBands: PatternGenerator = {
  name: 'ribbon-fold-bands',
  displayName: 'Ribbon Fold Bands',
  description: 'Horizontal ribbon strips folding in a zig-zag with shaded undersides',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandHeight = getParam(options, paramDefs, 'bandHeight');
    const folds = getParam(options, paramDefs, 'folds');
    const shade = getParam(options, paramDefs, 'shade');
    const granularity = getParam(options, paramDefs, 'granularity');

    const bh = bandHeight / granularity;
    const foldW = width / folds;
    const amp = bh * 0.35;
    const rows = Math.ceil(height / bh) + 4;
    const cols = Math.ceil(width / foldW) + 4;

    for (let r = -2; r < rows; r++) {
      const baseY = r * bh;
      if (baseY > height + bh || baseY + bh < -bh) {
        rand();
        continue;
      }
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      for (let c = -2; c < cols; c++) {
        const x0 = c * foldW;
        if (x0 > width + foldW || x0 + foldW < -foldW) continue;
        // Alternate fold facets up/down; shade the down-facing one.
        const up = c % 2 === 0;
        const yTop0 = baseY + (up ? 0 : amp);
        const yTop1 = baseY + (up ? amp : 0);
        ctx.fillStyle = up ? color : darken(color, shade);
        ctx.beginPath();
        ctx.moveTo(x0, yTop0);
        ctx.lineTo(x0 + foldW, yTop1);
        ctx.lineTo(x0 + foldW, yTop1 + bh);
        ctx.lineTo(x0, yTop0 + bh);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
