import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import {
  setupPatternRender,
  centeredGridOrigin,
  granularityParam,
  reliefShadow,
  reliefEdgeHighlight,
} from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 4, max: 24, step: 1, defaultValue: 10 },
  // Lift jitter: how much per-tile float height varies. Higher = more depth variation
  // tile-to-tile (bigger shadow-gap spread). Min lift always > 0 so every tile floats.
  { type: 'slider', key: 'liftJitter', label: 'Lift Jitter', min: 0, max: 0.35, step: 0.01, defaultValue: 0.18 },
  // Tile gap: fraction of cell left as empty channel between floating tiles.
  { type: 'slider', key: 'tileGap', label: 'Tile Gap', min: 0.05, max: 0.45, step: 0.01, defaultValue: 0.18 },
  // Shadow softness: alpha of the drop shadow (parallax cast under each tile).
  { type: 'slider', key: 'shadowSoftness', label: 'Shadow Softness', min: 0.05, max: 0.6, step: 0.01, defaultValue: 0.3, advanced: true },
  granularityParam(),
];

/**
 * Floating Tiles — a grid of square tiles lifted off the surface by a parallax
 * drop shadow. Each tile floats at a slightly different height (per-tile depth
 * jitter), so its shadow offset and softness vary cell to cell. Bigger shadow
 * gap = higher float. Per cell the shadow is drawn first, then the tile on top,
 * selling the lift above the background plane.
 */
// scheme-mode: semantic — bg + floating square tiles from fg pool, shadow via withAlpha
export const floatingTiles: PatternGenerator = {
  name: 'floating-tiles',
  displayName: 'Floating Tiles',
  description: 'A grid of square tiles floating above the surface, each cast with an offset parallax drop shadow at its own height',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const liftJitter = getParam(options, paramDefs, 'liftJitter');
    const tileGap = getParam(options, paramDefs, 'tileGap');
    const shadowSoftness = getParam(options, paramDefs, 'shadowSoftness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const tileSize = cell * (1 - tileGap);
    const inset = (cell - tileSize) / 2;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Near-identical per-cell shadow-lift loop to hover-cards.ts; kept separate (rounded vs square) to avoid output drift.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;

        // Per-tile depth jitter — consumed UNCONDITIONALLY. 0 = resting, 1 = max float.
        const lift = rand() * liftJitter;
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Higher float = larger shadow gap (offset) + softer (more transparent) shadow.
        const offset = cell * (0.06 + lift);
        const shadowAlpha = shadowSoftness * (1 - lift * 1.2);

        // Shadow first (cast down-right onto the surface), then the tile floats on top.
        // reliefShadow keeps a minimum delta from bg so the lift reads on dark schemes.
        ctx.fillStyle = reliefShadow(bg, Math.max(0.04, shadowAlpha));
        ctx.fillRect(x + inset + offset, y + inset + offset, tileSize, tileSize);

        const color = fgColors[colorIdx % fgColors.length];
        ctx.fillStyle = color;
        ctx.fillRect(x + inset, y + inset, tileSize, tileSize);

        // Top/left edge highlight — the light-side lift cue (flat tiles don't
        // glint on their own); brighter on higher-floating tiles.
        const rim = Math.max(1, tileSize * 0.07);
        ctx.fillStyle = reliefEdgeHighlight(color, 0.4 + lift, 0.5);
        ctx.fillRect(x + inset, y + inset, tileSize, rim); // top edge
        ctx.fillRect(x + inset, y + inset, rim, tileSize); // left edge
      }
    }
  },
};
