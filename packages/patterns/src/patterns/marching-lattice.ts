import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tickSize',
    label: 'Marker Size',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * marching-lattice — a "marching ants" diagonal lattice: short tick marks ride
 * along the grid lines, advancing one cell per loop so the entire mesh appears
 * to march diagonally up-and-to-the-right, like an animated selection marquee
 * wrapped across the whole canvas.
 *
 * Motion: the whole tick field translates by exactly one cell over 4s along the
 * (1,−1) diagonal; one-cell wrap means t=0 ≡ t=4s (seamless).
 */
// scheme-mode: indexed — faint grid in fg[0], marching ticks in fg[1]
export const marchingLattice: PatternGenerator = {
  name: 'marching-lattice',
  displayName: 'Marching Lattice',
  description: 'A marching-ants lattice where short tick marks ride the grid lines and shuffle one cell per loop along the diagonal, the whole mesh creeping up-and-to-the-right like a marquee',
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
    const tickSize = Math.round(getParam(options, paramDefs, 'tickSize'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const gridColor = fgColors[0] ?? bg;
    const tickColor = fgColors[1] ?? gridColor;

    const cell = Math.max(10, 24 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    // Translate by exactly one cell over the loop along the (+x, −y) diagonal.
    const march = (phase / (Math.PI * 2)) * cell;

    ctx.lineWidth = 1;
    ctx.strokeStyle = withAlpha(gridColor, 0.25);
    ctx.beginPath();
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();

    ctx.fillStyle = tickColor;
    const half = tickSize / 2;
    for (let c = -2; c < cols; c++) {
      for (let r = -2; r < rows; r++) {
        const x = c * cell + ox + march;
        const y = r * cell + oy - march;
        ctx.fillRect(x - half, y - half, tickSize, tickSize);
      }
    }
  },
};
