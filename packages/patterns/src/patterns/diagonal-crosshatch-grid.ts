import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spacing',
    label: 'Line Spacing',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Diagonal crosshatch grid — two families of parallel lines running at +45° and
 * −45°, forming a rotated diamond lattice. Each diagonal line takes its own
 * color from the fg pool so the crosshatch shimmers between hues.
 */
// scheme-mode: semantic — bg + per-line stroke from fg pool
export const diagonalCrosshatchGrid: PatternGenerator = {
  name: 'diagonal-crosshatch-grid',
  displayName: 'Diagonal Crosshatch Grid',
  description: 'Rotated diamond lattice from +45 and -45 degree parallel line families',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const spacing = getParam(options, paramDefs, 'spacing');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const gap = spacing / granularity;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'butt';

    const diag = width + height;
    // intercept c = y - x for the +45° family; c = y + x for the -45° family.
    // +45° lines (slope +1): y = x + c, c from -width to height.
    for (let c = -width; c <= height; c += gap) {
      const colorIndex = Math.floor(rand() * fgColors.length);
      ctx.strokeStyle = fgColors[colorIndex % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(0, c);
      ctx.lineTo(width, c + width);
      ctx.stroke();
    }
    // -45° lines (slope -1): y = -x + c, c from 0 to diag.
    for (let c = 0; c <= diag; c += gap) {
      const colorIndex = Math.floor(rand() * fgColors.length);
      ctx.strokeStyle = fgColors[colorIndex % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(0, c);
      ctx.lineTo(width, c - width);
      ctx.stroke();
    }
  },
};
