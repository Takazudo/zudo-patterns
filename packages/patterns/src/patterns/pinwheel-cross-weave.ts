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
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'armThickness',
    label: 'Arm Thickness',
    min: 0.18,
    max: 0.42,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'armLength',
    label: 'Arm Length',
    min: 0.6,
    max: 0.98,
    step: 0.02,
    defaultValue: 0.86,
  },
  granularityParam(),
];

/**
 * Pinwheel cross weave — a basket-weave of plus/cross shapes. Each cell holds a
 * thick plus sign whose horizontal and vertical arms are drawn in over/under
 * alternation (like woven straps), with the over-arm flipping each cell so the
 * crosses appear interlaced across the grid.
 */
// scheme-mode: semantic — bg + arm fills from fg pool
export const pinwheelCrossWeave: PatternGenerator = {
  name: 'pinwheel-cross-weave',
  displayName: 'Pinwheel Cross Weave',
  description: 'Interlocking plus-sign crosses woven in over-under basketweave alternation across the grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const armThickness = getParam(options, paramDefs, 'armThickness');
    const armLength = getParam(options, paramDefs, 'armLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const half = cell * armThickness;
    const reach = (cell / 2) * armLength;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const ci = Math.floor(rand() * fgColors.length);
        const horizColor = fgColors[ci % fgColors.length];
        const vertColor = fgColors[(ci + 1) % fgColors.length];

        // Over/under flips by cell parity so adjacent crosses interlace.
        const horizOnTop = ((col + row) & 1) === 0;

        const drawHoriz = () => {
          ctx.fillStyle = horizColor;
          ctx.fillRect(cx - reach, cy - half, reach * 2, half * 2);
        };
        const drawVert = () => {
          ctx.fillStyle = vertColor;
          ctx.fillRect(cx - half, cy - reach, half * 2, reach * 2);
        };

        if (horizOnTop) {
          drawVert();
          drawHoriz();
        } else {
          drawHoriz();
          drawVert();
        }
      }
    }
  },
};
