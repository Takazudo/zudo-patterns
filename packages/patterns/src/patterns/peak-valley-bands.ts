import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'peakCount',
    label: 'Peak Count',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'flatFrac',
    label: 'Plateau Width',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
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
 * Peak and Valley Bands — trapezoidal chevrons with flattened peaks/valleys.
 *
 * Instead of sharp apexes, each band crests to a short plateau then descends to
 * a flat trough, giving a mesa/peak-and-valley silhouette stacked in color bands.
 */
// scheme-mode: semantic — bg + peak/valley band colors from fg pool
export const peakValleyBands: PatternGenerator = {
  name: 'peak-valley-bands',
  displayName: 'Peak and Valley Bands',
  description: 'Trapezoidal chevron bands with flat-topped peaks and valleys',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const peakCount = Math.max(1, Math.round(getParam(options, paramDefs, 'peakCount')));
    const flatFrac = getParam(options, paramDefs, 'flatFrac');
    const granularity = getParam(options, paramDefs, 'granularity');

    const bandH = (height / bandCount) / granularity;
    const segW = width / peakCount;
    const amp = bandH;
    const flat = (segW * flatFrac) / 2;

    const rows = Math.ceil(height / bandH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    // Build the repeating peak/valley top edge for a band at vertical offset y0.
    const traceTop = (y0: number): void => {
      ctx.moveTo(-segW, y0 + amp);
      for (let a = -1; a <= peakCount; a++) {
        const peakX = (a + 0.5) * segW;
        ctx.lineTo(peakX - flat, y0);
        ctx.lineTo(peakX + flat, y0);
        ctx.lineTo((a + 1) * segW, y0 + amp);
      }
    };

    for (let row = -2; row < rows; row++) {
      const y0 = row * bandH;
      ctx.fillStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      ctx.beginPath();
      traceTop(y0);
      // Bottom edge: same profile shifted down one band, traversed back.
      for (let a = peakCount; a >= -1; a--) {
        const peakX = (a + 0.5) * segW;
        ctx.lineTo((a + 1) * segW, y0 + bandH + amp);
        ctx.lineTo(peakX + flat, y0 + bandH);
        ctx.lineTo(peakX - flat, y0 + bandH);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
