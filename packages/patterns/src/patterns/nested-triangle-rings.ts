import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'layers',
    label: 'Nested Layers',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Nested triangles — each cell holds a set of concentric equilateral
 * triangles, each shrinking ring in a different foreground color, giving
 * a nested-triangle target per tile.
 */
// scheme-mode: semantic — bg + concentric triangle rings from fg pool
export const nestedTriangleRings: PatternGenerator = {
  name: 'nested-triangle-rings',
  displayName: 'Nested Triangle Rings',
  description: 'Cells of concentric shrinking triangles in cycling colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / divisions) / granularity;

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        // Per-cell starting color + flip direction — rand() unconditional.
        const startIdx = Math.floor(rand() * fgColors.length);
        const flip = rand() < 0.5 ? 1 : -1;

        for (let l = 0; l < layers; l++) {
          const t = 1 - l / layers; // shrink factor
          const r = (cell / 2) * t;
          ctx.fillStyle = fgColors[(startIdx + l) % fgColors.length];
          ctx.beginPath();
          // Equilateral triangle centered at (cx, cy), flip flips vertical orientation.
          ctx.moveTo(cx, cy - r * flip);
          ctx.lineTo(cx + r * 0.866, cy + (r / 2) * flip);
          ctx.lineTo(cx - r * 0.866, cy + (r / 2) * flip);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
