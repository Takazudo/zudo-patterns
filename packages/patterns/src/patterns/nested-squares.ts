import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 100,
    step: 2,
    defaultValue: 40,
  },
  {
    key: 'rings',
    label: 'Ring Count',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
];

/**
 * Nested squares — concentric squares per tile, creating a target-like pattern.
 * Each tile contains alternating concentric square rings cycling through palette colors.
 */
// scheme-mode: semantic
export const nestedSquares: PatternGenerator = {
  name: 'nested-squares',
  displayName: 'Nested Squares',
  description: 'Concentric square rings tiled across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const rings = Math.round(getParam(options, paramDefs, 'rings'));

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 3;
    const rows = Math.ceil(height / cellSize) + 3;

    // All ring colors: bg + fgColors interleaved
    const allColors = [bg, ...fgColors];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + ox + cellSize / 2;
        const cy = row * cellSize + oy + cellSize / 2;

        // Draw from outermost ring inward
        for (let r = rings; r >= 0; r--) {
          const size = cellSize * (r / rings);
          const colorIdx = r % allColors.length;
          ctx.fillStyle = allColors[colorIdx];
          ctx.fillRect(cx - size / 2, cy - size / 2, size, size);
        }
      }
    }
  },
};
