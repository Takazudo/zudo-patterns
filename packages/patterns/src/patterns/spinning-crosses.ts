import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Cross Columns',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * spinning-crosses — a regular grid of thick plus/cross marks, each rotating
 * continuously about its own center. Alternating cells spin in opposite
 * directions (a checkerboard parity), giving the field a counter-rotating
 * gear-like motion rather than a single uniform sweep.
 *
 * Motion: each cross's angle = ±loopPhase; an integer cycle count over 4s means
 * each cross completes whole turns, so t=0 ≡ t=4s (seamless loop).
 */
// scheme-mode: indexed — crosses cycle through foreground colors by cell index
export const spinningCrosses: PatternGenerator = {
  name: 'spinning-crosses',
  displayName: 'Spinning Crosses',
  description: 'A grid of thick plus marks each rotating about its own center, with checkerboard cells spinning in opposite directions for a counter-rotating gear field',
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
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const cycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(2, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    const arm = cell * 0.4;
    const thick = cell * 0.16;

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < effCols + 2; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        const dir = (gx + gy) % 2 === 0 ? 1 : -1;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(phase * dir);
        ctx.fillStyle = palette[(gx + gy * 2 + 50) % palette.length];
        ctx.fillRect(-arm, -thick / 2, arm * 2, thick);
        ctx.fillRect(-thick / 2, -arm, thick, arm * 2);
        ctx.restore();
      }
    }
  },
};
