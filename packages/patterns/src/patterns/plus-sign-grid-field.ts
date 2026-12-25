import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'armRatio',
    label: 'Arm Thickness',
    min: 0.15,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Plus-sign grid — a regular lattice of filled plus (+) signs.
 * Each cell holds one centered plus whose arm thickness is controlled,
 * with a per-cell color drawn unconditionally from the palette.
 */
// scheme-mode: semantic — bg + plus fills from fg pool
export const plusSignGridField: PatternGenerator = {
  name: 'plus-sign-grid-field',
  displayName: 'Plus Sign Grid Field',
  description: 'Regular lattice of filled plus signs with adjustable arm thickness',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const armRatio = getParam(options, paramDefs, 'armRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const arm = cell * armRatio;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        const colorIndex = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.fillStyle = fgColors[colorIndex % fgColors.length];
        const half = cell * 0.45;
        // horizontal bar of the plus
        ctx.fillRect(cx - half, cy - arm / 2, half * 2, arm);
        // vertical bar of the plus
        ctx.fillRect(cx - arm / 2, cy - half, arm, half * 2);
      }
    }
  },
};
