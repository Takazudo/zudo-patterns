import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width (cells)',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'select',
    key: 'fgColorIndex',
    label: 'March Color',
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
 * check-marching-diagonal — a static checkerboard overlaid by repeating diagonal
 * bands of a second color that "march" across it: cells whose (col − row) index
 * falls inside the current band stripe are recolored, and the stripe set scrolls
 * by one full band period per cycle (marching-ants effect on a grid). Distinct
 * from check-shift-slide (the base grid never moves — only the recolor band
 * sweeps) and from check-sweep (a repeating banded comb, not a single highlight).
 */
// scheme-mode: indexed — base checker + marching diagonal recolor band
export const checkMarchingDiagonal: PatternGenerator = {
  name: 'check-marching-diagonal',
  displayName: 'Check Marching Diagonal',
  description: 'Diagonal recolor bands marching across a fixed checkerboard like ants crawling a grid',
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
    const bandWidth = Math.round(getParam(options, paramDefs, 'bandWidth'));
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const checkColor = fgColors[wrapIndex(fgColorIndex, fgColors.length)];
    const marchColor = fgColors[wrapIndex(fgColorIndex + 2, fgColors.length)];

    // Period of the diagonal band repeat, in cells. The march offset advances by
    // `marchCycles` whole periods over the loop so it is seamless.
    const period = bandWidth * 2;
    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const offset = (phase / (Math.PI * 2)) * period;

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const isCheck = (row + col) % 2 === 0;
        const diag = (((col - row - offset) % period) + period) % period;
        const inBand = diag < bandWidth;
        if (inBand) {
          ctx.fillStyle = marchColor;
        } else if (isCheck) {
          ctx.fillStyle = checkColor;
        } else {
          continue;
        }
        ctx.fillRect(col * cell + ox, row * cell + oy, cell, cell);
      }
    }
  },
};
