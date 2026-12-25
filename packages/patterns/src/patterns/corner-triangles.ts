import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 12,
    max: 100,
    step: 1,
    defaultValue: 40,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies tile size.
  granularityParam(),
  {
    // Triangle leg length as fraction of tile size (corner-triangles.ts:48).
    key: 'legRatio',
    label: 'Triangle Leg',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.42,
    advanced: true,
  },
  colorOffsetParam(),
];

const CORNERS = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
] as const;

/**
 * Corner triangles: a square grid where every tile gets a right-triangle in each
 * of its four corners, each corner taking its own foreground color. The result
 * is an even, geometric repeating background with a subtle per-tile color shift.
 */
// scheme-mode: semantic — bg + per-corner triangles from fg pool
export const cornerTriangles: PatternGenerator = {
  name: 'corner-triangles',
  displayName: 'Corner Triangles',
  description: 'A right triangle in each corner of every grid tile',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = getParam(options, paramDefs, 'tileSize') * granularity;
    const legRatio = getParam(options, paramDefs, 'legRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const leg = tile * legRatio;

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const tx = col * tile + ox;
        const ty = row * tile + oy;

        // Per-corner color choices — consumed unconditionally for stable scatter.
        const corner0 = Math.floor(rand() * fgColors.length);
        const corner1 = Math.floor(rand() * fgColors.length);
        const corner2 = Math.floor(rand() * fgColors.length);
        const corner3 = Math.floor(rand() * fgColors.length);
        const cornerColors = [corner0, corner1, corner2, corner3];

        if (tx > width || ty > height || tx + tile < 0 || ty + tile < 0) continue;

        for (let c = 0; c < 4; c++) {
          const [cxN, cyN] = CORNERS[c];
          const cx = tx + cxN * tile;
          const cy = ty + cyN * tile;
          // Direction from the corner into the tile.
          const sx = cxN === 0 ? 1 : -1;
          const sy = cyN === 0 ? 1 : -1;

          ctx.fillStyle = fgColors[(cornerColors[c] + colorOffset) % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + sx * leg, cy);
          ctx.lineTo(cx, cy + sy * leg);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
