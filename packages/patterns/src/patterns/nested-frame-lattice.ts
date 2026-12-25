import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of lattice cells across the shorter canvas axis.
  { type: 'slider', key: 'divisions', label: 'Divisions', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Number of concentric square frames nested inside each cell.
  { type: 'slider', key: 'rings', label: 'Nested Frames', min: 2, max: 6, step: 1, defaultValue: 3 },
  // Stroke weight of the frame outlines.
  { type: 'slider', key: 'weight', label: 'Frame Weight', min: 1, max: 4, step: 0.5, defaultValue: 1.5 },
  granularityParam({ label: 'Cell Scale' }),
];

/**
 * Nested Frame Lattice — a grid where each cell holds a set of concentric square
 * frames shrinking toward its center, each frame in a cycling fg color, building
 * a lattice-of-lattices with strong target-like depth per cell.
 */
// scheme-mode: semantic — bg field with per-cell concentric square frames from the fg pool
export const nestedFrameLattice: PatternGenerator = {
  name: 'nested-frame-lattice',
  displayName: 'Nested Frame Lattice',
  description: 'Grid of cells each filled with concentric shrinking square frames',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'divisions');
    const rings = getParam(options, paramDefs, 'rings');
    const weight = getParam(options, paramDefs, 'weight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / divisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const offset = Math.floor(rand() * fgColors.length);

    ctx.lineWidth = weight;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const step = (cell * 0.5) / rings;

    for (let row = -2; row < rows; row++) {
      const cy = row * cell + oy;
      if (cy < -cell || cy > height + cell) continue;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        if (cx < -cell || cx > width + cell) continue;
        const centerX = cx + cell / 2;
        const centerY = cy + cell / 2;
        for (let r = 0; r < rings; r++) {
          const half = cell / 2 - r * step;
          if (half <= weight) break;
          ctx.strokeStyle = fgColors[(offset + r) % fgColors.length];
          ctx.strokeRect(centerX - half, centerY - half, half * 2, half * 2);
        }
      }
    }
  },
};
