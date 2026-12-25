import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 8,
    max: 36,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'fillChance',
    label: 'Stitch Density',
    min: 0.4,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  granularityParam(),
];

/**
 * Cross-stitch X field — a dense embroidery-style field of small X stitches,
 * each rendered as two short overlapping bars (a darker base bar + a lighter
 * top bar) to mimic crossed thread. Some cells are skipped per fillChance.
 */
// scheme-mode: semantic — bg + two-tone stitch bars from fg pool
export const crossStitchXField: PatternGenerator = {
  name: 'cross-stitch-x-field',
  displayName: 'Cross Stitch X Field',
  description: 'Embroidery-style field of two-tone crossed X stitches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const fillChance = getParam(options, paramDefs, 'fillChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const arm = cell * 0.34;

    ctx.lineCap = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        const draw = rand() < fillChance;
        const baseIdx = Math.floor(rand() * fgColors.length);
        const topIdx = Math.floor(rand() * fgColors.length);
        if (!draw) continue;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // base diagonal bar (one thread laid first)
        ctx.lineWidth = cell * 0.2;
        ctx.strokeStyle = fgColors[baseIdx % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(cx - arm, cy - arm);
        ctx.lineTo(cx + arm, cy + arm);
        ctx.stroke();

        // crossing thread laid on top, thinner + different color
        ctx.lineWidth = cell * 0.14;
        ctx.strokeStyle = fgColors[topIdx % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(cx + arm, cy - arm);
        ctx.lineTo(cx - arm, cy + arm);
        ctx.stroke();
      }
    }
  },
};
