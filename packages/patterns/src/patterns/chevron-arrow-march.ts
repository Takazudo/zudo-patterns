import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Rows',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'cols',
    label: 'Columns',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'thickness',
    label: 'Arrow Thickness',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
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
 * Chevron Arrow March — a grid of discrete chevron arrowheads pointing up.
 *
 * Each cell holds one filled chevron arrow (a V-shaped band with thickness),
 * marching in ranks and files like directional signage. Rows alternate color.
 */
// scheme-mode: semantic — bg + arrow fill colors from fg pool
export const chevronArrowMarch: PatternGenerator = {
  name: 'chevron-arrow-march',
  displayName: 'Chevron Arrow March',
  description: 'Grid of filled chevron arrowheads marching in ranks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rows'));
    const colCount = Math.round(getParam(options, paramDefs, 'cols'));
    const thicknessFrac = getParam(options, paramDefs, 'thickness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cellW = (width / colCount) / granularity;
    const cellH = (height / rowCount) / granularity;
    const thick = cellH * thicknessFrac;

    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    for (let r = -2; r < rows; r++) {
      ctx.fillStyle = fgColors[wrapIndex(r + startColor, fgColors.length)];
      for (let c = -2; c < cols; c++) {
        const x0 = c * cellW;
        const y0 = r * cellH;
        const xMid = x0 + cellW / 2;
        const topY = y0 + cellH * 0.25;
        const botY = y0 + cellH * 0.75;
        ctx.beginPath();
        ctx.moveTo(x0, botY);
        ctx.lineTo(xMid, topY);
        ctx.lineTo(x0 + cellW, botY);
        ctx.lineTo(x0 + cellW, botY + thick);
        ctx.lineTo(xMid, topY + thick);
        ctx.lineTo(x0, botY + thick);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
