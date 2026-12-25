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
    key: 'crossScale',
    label: 'Cross Scale',
    min: 0.45,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.72,
  },
  granularityParam(),
];

/**
 * Swiss-cross block grid — bold Swiss-flag crosses centered in square cells.
 * Each cross uses the canonical 7:6 Swiss-flag proportions (arm length to
 * arm width). One palette color per cross block; cross scale fills the cell.
 */
// scheme-mode: semantic — bg + cross fills from fg pool
export const swissCrossBlockGrid: PatternGenerator = {
  name: 'swiss-cross-block-grid',
  displayName: 'Swiss Cross Block Grid',
  description: 'Grid of bold Swiss-flag crosses with canonical 7:6 arm proportions',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const crossScale = getParam(options, paramDefs, 'crossScale');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    // Swiss-flag geometry: square of side S, arm length 7/20·S extends from
    // center, arm thickness 6/20·S. We map S = cell * crossScale.
    const S = cell * crossScale;
    const armLen = (7 / 20) * S;
    const armW = (6 / 20) * S;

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
        ctx.fillRect(cx - armW / 2, cy - armLen, armW, armLen * 2);
        ctx.fillRect(cx - armLen, cy - armW / 2, armLen * 2, armW);
      }
    }
  },
};
