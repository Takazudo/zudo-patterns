import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of nested-square tiles across the canvas at granularity 1.
  { type: 'slider', key: 'tileCount', label: 'Tile Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Number of concentric square rings drawn inside each tile.
  { type: 'slider', key: 'rings', label: 'Ring Count', min: 2, max: 6, step: 1, defaultValue: 4 },
  // Granularity scales the tile size (tiling).
  granularityParam({ label: 'Tile Size' }),
];

/**
 * Nested Square Rings — each grid cell holds a set of concentric squares in
 * cycling palette colors, a target-like nested-check tiling.
 */
// scheme-mode: semantic — concentric rings cycle through palette colors
export const nestedSquareRings: PatternGenerator = {
  name: 'nested-square-rings',
  displayName: 'Nested Square Rings',
  description: 'Grid of concentric square rings cycling palette colors, a nested-check tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const tileCount = Math.round(getParam(options, paramDefs, 'tileCount'));
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Seeded color rotation (consume rand() unconditionally).
    const rot = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / tileCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const step = cell / 2 / rings;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        // Outer ring first so inner rings paint over (back-to-front).
        for (let r = 0; r < rings; r++) {
          const inset = r * step;
          ctx.fillStyle = fgColors[(rot + r) % fgColors.length];
          ctx.fillRect(x + inset, y + inset, cell - 2 * inset, cell - 2 * inset);
        }
      }
    }
  },
};
