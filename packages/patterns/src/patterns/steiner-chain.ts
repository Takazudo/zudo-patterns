import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'chainCount',
    label: 'Chain Count',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'innerRatio',
    label: 'Inner Ratio',
    type: 'slider',
    min: 0.2,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * Steiner chain ring. Per cell, draws an outer bounding circle and an inner
 * bounding circle, then n equally-spaced tangent circles between them forming
 * a Steiner chain necklace. Circles in the chain are colored cyclically.
 */
// scheme-mode: semantic
export const steinerChain: PatternGenerator = {
  name: 'steiner-chain',
  displayName: 'Steiner Chain Ring',
  description: 'Rings of circles each tangent to its two neighbours and to an inner and outer bounding circle, the closed Steiner necklaces tiled across the canvas.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const n = Math.max(3, Math.round(getParam(options, paramDefs, 'chainCount')));
    const innerRatio = getParam(options, paramDefs, 'innerRatio');

    // Consume rand unconditionally for rotation offset
    const rotOffset = rand() * Math.PI * 2;

    // Cell size scaled by granularity
    const cellSize = Math.max(16, Math.min(width, height) * 0.5 / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 2;
    const rows = Math.ceil(height / cellSize) + 2;

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cellSize + ox + cellSize / 2;
        const cy = row * cellSize + oy + cellSize / 2;

        if (cx + cellSize < 0 || cx - cellSize > width || cy + cellSize < 0 || cy - cellSize > height) continue;

        const outerR = cellSize * 0.48;
        const innerR = outerR * innerRatio;

        // For a closed Steiner chain of n circles between inner (r1) and outer (r2):
        // The chain circles have radius r_c = (r2 - r1) / 2
        // and are placed at distance (r1 + r_c) from center
        const chainR = (outerR - innerR) / 2;
        const orbitR = innerR + chainR;

        // Draw outer bounding circle (stroke)
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.strokeStyle = fgColors[0];
        ctx.lineWidth = 1;
        ctx.stroke();

        // Draw inner bounding circle (stroke)
        ctx.beginPath();
        ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
        ctx.strokeStyle = fgColors[1 % fgColors.length];
        ctx.lineWidth = 1;
        ctx.stroke();

        // Draw the n chain circles
        for (let i = 0; i < n; i++) {
          const angle = (i / n) * Math.PI * 2 + rotOffset;
          const px = cx + Math.cos(angle) * orbitR;
          const py = cy + Math.sin(angle) * orbitR;

          ctx.beginPath();
          ctx.arc(px, py, Math.max(1, chainR), 0, Math.PI * 2);
          ctx.fillStyle = fgColors[(i + 2) % fgColors.length];
          ctx.fill();
        }
      }
    }
  },
};
