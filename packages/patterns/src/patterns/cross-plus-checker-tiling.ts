import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'armRatio',
    label: 'Arm Thickness',
    min: 0.2,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.34,
  },
  granularityParam(),
];

/**
 * Cross-plus checker tiling — alternating plus signs and rotated X crosses
 * laid out in a checkerboard. Even cells get an upright plus, odd cells get
 * a 45°-rotated cross (an X), giving a woven cross/plus checker field.
 */
// scheme-mode: semantic — bg + cross fills from fg pool
export const crossPlusCheckerTiling: PatternGenerator = {
  name: 'cross-plus-checker-tiling',
  displayName: 'Cross Plus Checker Tiling',
  description: 'Checkerboard of upright plus signs alternating with rotated X crosses',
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
    const half = cell * 0.46;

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

        ctx.save();
        ctx.translate(cx, cy);
        // checkerboard parity: odd cells rotate the cross into an X
        if (((col + row) & 1) === 1) ctx.rotate(Math.PI / 4);
        ctx.fillRect(-half, -arm / 2, half * 2, arm);
        ctx.fillRect(-arm / 2, -half, arm, half * 2);
        ctx.restore();
      }
    }
  },
};
