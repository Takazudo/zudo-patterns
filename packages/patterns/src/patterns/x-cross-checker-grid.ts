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
    max: 28,
    step: 1,
    defaultValue: 13,
  },
  {
    type: 'slider',
    key: 'strokeRatio',
    label: 'Arm Thickness',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * X-cross checker grid — a checkerboard where only every other cell carries a
 * diagonal "X" cross (two crossed bars). Empty cells leave the background
 * showing, producing an alternating X / blank tiling.
 */
// scheme-mode: semantic — bg + X strokes from fg pool
export const xCrossCheckerGrid: PatternGenerator = {
  name: 'x-cross-checker-grid',
  displayName: 'X Cross Checker Grid',
  description: 'Checkerboard of diagonal X crosses on alternating cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const strokeRatio = getParam(options, paramDefs, 'strokeRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const arm = cell * 0.38;

    ctx.lineWidth = cell * strokeRatio;
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        if ((((row % 2) + 2) % 2) !== (((col % 2) + 2) % 2)) continue;

        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.strokeStyle = fgColors[colorIndex % fgColors.length];

        ctx.beginPath();
        ctx.moveTo(cx - arm, cy - arm);
        ctx.lineTo(cx + arm, cy + arm);
        ctx.moveTo(cx + arm, cy - arm);
        ctx.lineTo(cx - arm, cy + arm);
        ctx.stroke();
      }
    }
  },
};
