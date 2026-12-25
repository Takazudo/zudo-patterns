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
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Nested square ring lattice — at every grid node a stack of concentric square
 * outlines (rings) is drawn, each ring shrinking toward the center. Reads as a
 * lattice of square targets / nested frames.
 */
// scheme-mode: semantic — bg + per-ring stroke from fg pool
export const nestedSquareRingLattice: PatternGenerator = {
  name: 'nested-square-ring-lattice',
  displayName: 'Nested Square Ring Lattice',
  description: 'Lattice of concentric square outline rings at each grid node',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const lw = Math.max(1, cell * 0.06);
    ctx.lineWidth = lw;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.strokeStyle = fgColors[colorIndex % fgColors.length];

        const outer = cell * 0.42;
        for (let r = 0; r < ringCount; r++) {
          const half = outer * (1 - r / ringCount);
          if (half <= lw) break;
          ctx.strokeRect(cx - half, cy - half, half * 2, half * 2);
        }
      }
    }
  },
};
