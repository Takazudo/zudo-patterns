import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 16,
    max: 120,
    step: 1,
    defaultValue: 48,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies tile size.
  granularityParam(),
  {
    // Full-circle primitive radius as a fraction of tile size (bauhaus-mix.ts:68).
    key: 'circleRadius',
    label: 'Circle Radius',
    type: 'slider',
    min: 0.2,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.4,
    advanced: true,
  },
  {
    // Bar primitive height as fraction of tile (bauhaus-mix.ts:92). Bar y-offset
    // follows as 0.35 (top of bar) to keep proportions sensible.
    key: 'barThickness',
    label: 'Bar Thickness',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
    advanced: true,
  },
];

/**
 * Bauhaus-mix: a grid of square tiles, each composed from a primitive — a full
 * circle, a half-circle, a quarter-circle, a corner triangle, or a bar — in a
 * foreground color over the base. Per-tile rotation gives the loose, composed
 * Bauhaus feel while the grid keeps it as a calm repeating background.
 */
// scheme-mode: semantic — bg + per-tile primitives from fg pool
export const bauhausMix: PatternGenerator = {
  name: 'bauhaus-mix',
  displayName: 'Bauhaus Mix',
  description: 'Grid of tiles each composing circles, triangles, and bars',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = getParam(options, paramDefs, 'tileSize') * granularity;
    const circleRadius = getParam(options, paramDefs, 'circleRadius');
    const barThickness = getParam(options, paramDefs, 'barThickness');
    // Bar y-offset centers the bar vertically in the tile for any barThickness value.
    const barYOffset = (1 - barThickness) / 2;

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const kind = Math.floor(rand() * 5); // 0..4
        const quarter = Math.floor(rand() * 4); // orientation, 0..3
        const colorIdx = Math.floor(rand() * fgColors.length);

        const tx = col * tile;
        const ty = row * tile;

        if (tx > width || ty > height || tx + tile < 0 || ty + tile < 0) continue;

        ctx.fillStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];

        ctx.save();
        // Rotate around tile center in 90° steps for the chosen orientation.
        ctx.translate(tx + tile / 2, ty + tile / 2);
        ctx.rotate((quarter * Math.PI) / 2);
        ctx.translate(-tile / 2, -tile / 2);

        switch (kind) {
          case 0: // full circle
            ctx.beginPath();
            ctx.arc(tile / 2, tile / 2, tile * circleRadius, 0, Math.PI * 2);
            ctx.fill();
            break;
          case 1: // half circle on the left edge
            ctx.beginPath();
            ctx.arc(0, tile / 2, tile * 0.5, -Math.PI / 2, Math.PI / 2);
            ctx.fill();
            break;
          case 2: // quarter circle at top-left corner
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.arc(0, 0, tile, 0, Math.PI / 2);
            ctx.closePath();
            ctx.fill();
            break;
          case 3: // corner triangle
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(tile, 0);
            ctx.lineTo(0, tile);
            ctx.closePath();
            ctx.fill();
            break;
          default: // bar across the tile
            ctx.fillRect(0, tile * barYOffset, tile, tile * barThickness);
            break;
        }
        ctx.restore();
      }
    }
  },
};
