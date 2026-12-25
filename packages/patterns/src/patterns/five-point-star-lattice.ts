import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'innerRatio',
    label: 'Inner Radius',
    min: 0.25,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * Five-point star lattice — classic five-pointed stars on a regular grid.
 * Each star alternates outer/inner radius across ten vertices; inner ratio
 * controls how "fat" the star body is. One color per star, drawn unconditionally.
 */
// scheme-mode: semantic — bg + star fills from fg pool
export const fivePointStarLattice: PatternGenerator = {
  name: 'five-point-star-lattice',
  displayName: 'Five Point Star Lattice',
  description: 'Grid of classic five-pointed stars with adjustable body fullness',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const outer = cell * 0.45;
    const inner = outer * innerRatio;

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
        ctx.beginPath();
        // 5-point star: 10 vertices, point-up (start at -90°)
        for (let p = 0; p < 10; p++) {
          const r = p % 2 === 0 ? outer : inner;
          const ang = -Math.PI / 2 + (p * Math.PI) / 5;
          const px = cx + Math.cos(ang) * r;
          const py = cy + Math.sin(ang) * r;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
