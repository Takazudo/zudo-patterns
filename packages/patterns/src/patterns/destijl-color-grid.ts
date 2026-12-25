import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'divisions',
    label: 'Line Divisions',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'lineWeight',
    label: 'Line Weight',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'fillChance',
    label: 'Fill Density',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * De Stijl color grid — Mondrian-style asymmetric rectangles bounded by thick
 * black grid lines, with a sparse few cells filled in primary colors. Grid
 * lines are placed at irregular seed-driven positions on both axes.
 */
// scheme-mode: semantic — line color + block fills from fg pool
export const destijlColorGrid: PatternGenerator = {
  name: 'destijl-color-grid',
  displayName: 'De Stijl Color Grid',
  description: 'Mondrian-style asymmetric blocks with thick lines and primary fills',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const lineWeight = getParam(options, paramDefs, 'lineWeight') * 1;
    const fillChance = getParam(options, paramDefs, 'fillChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cellsX = Math.max(2, Math.round(divisions * granularity));
    const cellsY = Math.max(2, Math.round(divisions * granularity));

    // Irregular grid line positions from the seed.
    const xs: number[] = [0];
    const ys: number[] = [0];
    let accX = 0;
    for (let i = 0; i < cellsX; i++) {
      accX += 0.4 + rand();
      xs.push(accX);
    }
    let accY = 0;
    for (let i = 0; i < cellsY; i++) {
      accY += 0.4 + rand();
      ys.push(accY);
    }
    const sxX = width / accX;
    const sxY = height / accY;
    for (let i = 0; i < xs.length; i++) xs[i] *= sxX;
    for (let i = 0; i < ys.length; i++) ys[i] *= sxY;

    const lineColor = fgColors[0];

    // Fill some cells.
    for (let r = 0; r < cellsY; r++) {
      for (let c = 0; c < cellsX; c++) {
        const doFill = rand();
        const colorIdx = 1 + Math.floor(rand() * (fgColors.length - 1));
        if (doFill < fillChance) {
          ctx.fillStyle = fgColors[colorIdx % fgColors.length];
          ctx.fillRect(xs[c], ys[r], xs[c + 1] - xs[c], ys[r + 1] - ys[r]);
        }
      }
    }

    // Draw grid lines on top.
    ctx.fillStyle = lineColor;
    for (let i = 0; i < xs.length; i++) {
      ctx.fillRect(xs[i] - lineWeight / 2, 0, lineWeight, height);
    }
    for (let i = 0; i < ys.length; i++) {
      ctx.fillRect(0, ys[i] - lineWeight / 2, width, lineWeight);
    }
  },
};
