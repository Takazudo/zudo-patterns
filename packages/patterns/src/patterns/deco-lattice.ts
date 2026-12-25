import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'octRatio',
    label: 'Octagon Size',
    type: 'slider',
    min: 0.5,
    max: 0.92,
    step: 0.01,
    defaultValue: 0.74,
  },
  colorOffsetParam(),
];

const BASE_TILE = 64;

/**
 * deco-lattice — interlocking octagon-and-diamond Deco lattice.
 * The classic octagon tiling: each cell holds a regular octagon, and the square
 * gaps where four octagons meet are filled by small diamonds, in cycling colours.
 */
// scheme-mode: semantic — bg from palette[0]; octagons + diamonds from fg pool
export const decoLattice: PatternGenerator = {
  name: 'deco-lattice',
  displayName: 'Deco Lattice',
  description: 'Interlocking octagon-and-diamond Art-Deco lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(14, BASE_TILE * granularity);
    const octRatio = getParam(options, paramDefs, 'octRatio');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    const half = tile / 2;
    const octR = half * octRatio;
    // Octagon vertex inset (distance from edge midpoint cut corners).
    const cut = octR * 0.4142; // tan(22.5°)

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    // Pass 1: octagons centered on each cell.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + half + ox;
        const cy = row * tile + half + oy;
        if (cx + half < 0 || cx - half > width || cy + half < 0 || cy - half > height) continue;
        const ci = wrapIndex(row + col + colorOffset + baseShift, fgColors.length);
        ctx.fillStyle = fgColors[ci];
        octagonPath(ctx, cx, cy, octR, cut);
        ctx.fill();
      }
    }

    // Pass 2: diamonds in the square gaps at cell corners.
    const diamR = (half - octR) + cut;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const gx = col * tile + tile + ox; // corner where four octagons meet
        const gy = row * tile + tile + oy;
        if (gx + diamR < 0 || gx - diamR > width || gy + diamR < 0 || gy - diamR > height) continue;
        const ci = wrapIndex(row + col + colorOffset + baseShift + 3, fgColors.length);
        ctx.fillStyle = fgColors[ci];
        ctx.beginPath();
        ctx.moveTo(gx, gy - diamR);
        ctx.lineTo(gx + diamR, gy);
        ctx.lineTo(gx, gy + diamR);
        ctx.lineTo(gx - diamR, gy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};

// Trace a regular octagon centred at (cx, cy) with circumradius-ish r and
// corner cut size `cut`.
function octagonPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  cut: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx - cut, cy - r);
  ctx.lineTo(cx + cut, cy - r);
  ctx.lineTo(cx + r, cy - cut);
  ctx.lineTo(cx + r, cy + cut);
  ctx.lineTo(cx + cut, cy + r);
  ctx.lineTo(cx - cut, cy + r);
  ctx.lineTo(cx - r, cy + cut);
  ctx.lineTo(cx - r, cy - cut);
  ctx.closePath();
}
