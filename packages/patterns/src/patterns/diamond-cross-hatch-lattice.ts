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
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'strokeRatio',
    label: 'Line Weight',
    min: 0.02,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam(),
];

/**
 * Diamond cross-hatch lattice — a net of overlapping diamond outlines where the
 * diamonds are drawn on two interleaved phases (offset half a cell) so their
 * edges cross, producing a woven crosshatch of small rhombi. Each cell's diamond
 * draws from the fg pool.
 */
// scheme-mode: semantic — bg + crossing diamond outlines from fg pool
export const diamondCrossHatchLattice: PatternGenerator = {
  name: 'diamond-cross-hatch-lattice',
  displayName: 'Diamond Cross-Hatch Lattice',
  description: 'Interleaved diamond outlines crossing into a woven crosshatch net',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const strokeRatio = getParam(options, paramDefs, 'strokeRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineWidth = Math.max(1, cell * strokeRatio);
    const half = cell * 0.7;

    for (let phase = 0; phase < 2; phase++) {
      const shift = phase === 1 ? cell / 2 : 0;
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          const cx = col * cell + ox + cell / 2 + shift;
          const cy = row * cell + oy + cell / 2 + shift;
          if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

          const colorIndex = Math.floor(rand() * fgColors.length);
          ctx.strokeStyle = fgColors[colorIndex % fgColors.length];

          ctx.beginPath();
          ctx.moveTo(cx, cy - half);
          ctx.lineTo(cx + half, cy);
          ctx.lineTo(cx, cy + half);
          ctx.lineTo(cx - half, cy);
          ctx.closePath();
          ctx.stroke();
        }
      }
    }
  },
};
