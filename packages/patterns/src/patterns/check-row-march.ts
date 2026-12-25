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
    defaultValue: 20,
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
 * check-row-march — a checkerboard whose EVEN rows march left and ODD rows march
 * right, each row advancing exactly two cells (one full light-dark period) over
 * the loop so the board re-aligns seamlessly. The counter-marching rows produce
 * an interlocking shear the whole-grid slide (check-shift-slide) never shows, and
 * unlike the diagonal marcher each row owns an independent travel direction.
 */
// scheme-mode: minimal-2 — bg + one fg check color, alternating rows counter-march
export const checkRowMarch: PatternGenerator = {
  name: 'check-row-march',
  displayName: 'Check Row March',
  description: 'A checkerboard whose alternating rows march in opposite directions, shearing past each other two cells per loop without seam',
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
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // travel ∈ [0, 2·cell·cycles): a 2-cell shift restores each row's phase, so
    // t=0 ≡ t=4s. Even/odd rows take opposite signs → counter-marching shear.
    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const travel = (phase / (Math.PI * 2)) * (cell * 2);

    const cols = Math.ceil(width / cell) + 6;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = fg;
    for (let row = -2; row < rows; row++) {
      const dir = row % 2 === 0 ? travel : -travel;
      for (let col = -3; col < cols; col++) {
        if ((row + col) % 2 === 0) {
          ctx.fillRect(col * cell + dir - cell * 3, row * cell, cell, cell);
        }
      }
    }
  },
};
