import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 22,
    max: 110,
    step: 2,
    defaultValue: 50,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 1,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * isometric-drift — a three-axis isometric grid (vertical + two 30° diagonals)
 * that drifts diagonally and endlessly. The whole lattice scrolls by exactly one
 * cell over the loop, so the periodic pattern repeats seamlessly.
 *
 * Motion: a scroll offset advances by one cell period along x and along the
 * vertical step over the loop; because the grid is periodic at that spacing the
 * end frame matches the start.
 */
// scheme-mode: indexed — the three axis families drawn from fgColors
export const isometricDrift: PatternGenerator = {
  name: 'isometric-drift',
  displayName: 'Isometric Drift',
  description: 'A three-axis isometric grid of verticals and 30-degree diagonals that scrolls endlessly across the canvas',
  paramDefs,

  animatable: {
    defaultDurationMs: 5000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(10, cellSize / granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Isometric slope: rise/run = tan(30°). Vertical spacing of the diagonal
    // family is cell, horizontal column spacing is cell.
    const slope = Math.tan(Math.PI / 6);

    // Scroll one cell per loop along both axes (periodic → seamless).
    const t = loopPhase(options.timeSec, 5, 1) / (Math.PI * 2);
    const sx = t * cell;
    const sy = t * cell;

    ctx.lineWidth = lineWidth;
    const diag = Math.hypot(width, height);

    // Family A: vertical lines.
    ctx.strokeStyle = withAlpha(palette[0], 0.85);
    for (let x = -2 * cell + (sx % cell); x < width + 2 * cell; x += cell) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // Family B: diagonals going down-right (slope +).
    ctx.strokeStyle = withAlpha(palette[palette.length > 1 ? 1 : 0], 0.85);
    drawDiagonals(ctx, width, height, cell, slope, sy, diag, +1);

    // Family C: diagonals going down-left (slope −).
    ctx.strokeStyle = withAlpha(palette[palette.length > 2 ? 2 : 0], 0.85);
    drawDiagonals(ctx, width, height, cell, slope, sy, diag, -1);
  },
};

/**
 * Draws a family of parallel diagonals with the given iso slope and direction
 * (sign = ±1), spaced one cell apart in their intercept and scrolled by `s`.
 */
function drawDiagonals(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cell: number,
  slope: number,
  s: number,
  diag: number,
  sign: number,
): void {
  // Intercept spacing so lines are `cell` apart vertically.
  const spacing = cell;
  const start = -diag;
  const end = width + diag;
  for (let b = start + (s % spacing); b < end; b += spacing) {
    ctx.beginPath();
    // y = sign*slope*(x - b); pick two far x's.
    const x0 = -cell;
    const x1 = width + cell;
    ctx.moveTo(x0, sign * slope * (x0 - b));
    ctx.lineTo(x1, sign * slope * (x1 - b));
    ctx.stroke();
  }
}
