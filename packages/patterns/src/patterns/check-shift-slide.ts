import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'slideCycles',
    label: 'Slide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'select',
    key: 'fgColorIndex',
    label: 'Check Color',
    options: [
      { value: 0, label: '1' },
      { value: 1, label: '2' },
      { value: 2, label: '3' },
      { value: 3, label: '4' },
      { value: 4, label: '5' },
      { value: 5, label: '6' },
      { value: 6, label: '7' },
    ],
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * check-shift-slide — a 2-color checkerboard that glides diagonally, advancing
 * by exactly two cells (one full light-dark period) over the 4s loop so the grid
 * returns to its starting phase seamlessly. Distinct from the static checkerboard
 * by its continuous diagonal travel; distinct from the marching/sweep variants by
 * moving the WHOLE tile field rather than an overlaid band.
 */
// scheme-mode: minimal-2 — bg + one fg check color, grid translates diagonally
export const checkShiftSlide: PatternGenerator = {
  name: 'check-shift-slide',
  displayName: 'Check Shift Slide',
  description: 'A two-color checkerboard gliding diagonally by two whole cells per loop so the grid drifts endlessly without seam',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cellSize') / granularity;
    const slideCycles = Math.round(getParam(options, paramDefs, 'slideCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // phase ∈ [0, 2π·cycles): travel `slideCycles` full 2-cell (one full light-dark)
    // periods horizontally. A pure horizontal 2-cell glide is seamless at the loop
    // boundary, and the half-loop (a 1-cell shift) visibly inverts the board, so
    // t=0 ≠ t=2. A same-magnitude DIAGONAL glide would instead be parity-invisible
    // at every integer-cell offset — hence horizontal travel here.
    const phase = loopPhase(options.timeSec, 4, slideCycles);
    const travel = (phase / (Math.PI * 2)) * (cell * 2);

    const cols = Math.ceil(width / cell) + 6;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = fg;
    for (let row = -2; row < rows; row++) {
      for (let col = -3; col < cols; col++) {
        if ((row + col) % 2 === 0) {
          ctx.fillRect(col * cell + travel - cell * 3, row * cell, cell, cell);
        }
      }
    }
  },
};
