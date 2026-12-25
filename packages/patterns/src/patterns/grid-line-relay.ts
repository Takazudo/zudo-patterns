import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 16,
    max: 96,
    step: 2,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 1,
    max: 5,
    step: 0.5,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * grid-line-relay — a graph-paper grid whose lines "draw on" one after another:
 * each vertical line, then each horizontal line, sweeps in from its origin like
 * a plotter pen, looping endlessly.
 *
 * Motion: a single normalized progress wraps 0→1 over the loop; each line owns a
 * staggered slice of that progress, so the drawing front marches across the grid
 * and re-arrives at t=duration (seamless).
 */
// scheme-mode: indexed — successive lines cycle through fgColors
export const gridLineRelay: PatternGenerator = {
  name: 'grid-line-relay',
  displayName: 'Grid Line Relay',
  description: 'A graph-paper grid whose ruled lines stroke themselves on one after another like a plotter pen passing a baton',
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

    const cell = Math.max(8, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const totalLines = cols + rows;

    // Drawing-progress cursor in [0,1). The front sweeps the grid, fully drawing
    // it, then a brief tail-clear before it laps. A constant offset starts the
    // still-frame (t=0) mid-sweep so a fresh render is never blank.
    const raw = loopPhase(options.timeSec, 5, 1) / (Math.PI * 2);
    const progress = (raw + 0.35) % 1;

    ctx.lineCap = 'round';
    ctx.lineWidth = lineWidth;

    let lineIdx = 0;
    // Vertical lines draw top→bottom; horizontal lines draw left→right.
    for (let c = -2; c < cols - 2; c++, lineIdx++) {
      const x = c * cell + ox;
      // Each line's window of the global progress; staggered by index.
      const local = relayLocal(progress, lineIdx, totalLines);
      if (local <= 0) continue;
      ctx.strokeStyle = palette[((c % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height * local);
      ctx.stroke();
    }
    for (let r = -2; r < rows - 2; r++, lineIdx++) {
      const y = r * cell + oy;
      const local = relayLocal(progress, lineIdx, totalLines);
      if (local <= 0) continue;
      ctx.strokeStyle = palette[((r % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width * local, y);
      ctx.stroke();
    }
  },
};

/**
 * Returns this line's fill fraction (0..1) given the global progress cursor and
 * its index in the relay. Lines complete in sequence, each over a short slice,
 * but trailing lines stay fully drawn behind the front so the grid fills up.
 */
function relayLocal(progress: number, idx: number, total: number): number {
  const front = progress * total;
  const d = front - idx;
  if (d <= 0) return 0;
  if (d >= 1) return 1;
  return d;
}
