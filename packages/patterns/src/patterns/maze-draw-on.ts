import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'wallWidth',
    label: 'Wall Width',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  granularityParam(),
];

/**
 * maze-draw-on — an orthogonal maze whose wall segments paint themselves on in a
 * diagonal sweep, like a plotter inking the labyrinth from corner to corner, then
 * resetting to redraw.
 *
 * Motion: a single reveal front advances across the grid's diagonal once per loop.
 * Each wall's draw-progress is keyed to its diagonal rank vs the moving front, so
 * t=0 (front at start) and t=4s (front wrapped back to start) match exactly. rand
 * only carves the fixed maze (which segments exist); the reveal front is time-only.
 */
// scheme-mode: indexed — wall ink and the bright drawing tip take separate fgColors
export const mazeDrawOn: PatternGenerator = {
  name: 'maze-draw-on',
  displayName: 'Maze Draw-On',
  description: 'A grid maze whose wall segments ink themselves on in a diagonal sweep then reset, like a plotter tracing the labyrinth',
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

    const { width, height, rand } = options;
    const wallWidth = getParam(options, paramDefs, 'wallWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ink = palette[0];
    const tip = palette[palette.length > 1 ? 1 : 0];

    // Granularity scales cell count: higher granularity → finer maze.
    const cols = Math.max(2, Math.round(7 * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 4;

    const lw = Math.max(1, cell * wallWidth);
    ctx.lineCap = 'round';

    // Static per-edge presence — rand only (structural). Each cell may carry a
    // wall on its right and/or bottom edge.
    type Wall = { x0: number; y0: number; x1: number; y1: number; rank: number };
    const walls: Wall[] = [];
    const diagMax = cols + rows;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const x = col * cell;
        const y = row * cell;
        const rank = (col + row) / diagMax;
        if (rand() < 0.55) walls.push({ x0: x + cell, y0: y, x1: x + cell, y1: y + cell, rank });
        if (rand() < 0.55) walls.push({ x0: x, y0: y + cell, x1: x + cell, y1: y + cell, rank });
      }
    }

    // Inking front travels one full pass over the diagonal rank range per loop
    // and wraps. A wall AHEAD of the front (by < band) is mid-ink (partial,
    // bright tip); everywhere else the maze is already fully inked. So the
    // still-frame (front = 0) shows the whole maze, and only the band moves.
    const phase = loopPhase(options.timeSec, 4, 1);
    const front = phase / (2 * Math.PI);
    const band = 0.18;

    for (const w of walls) {
      // Wrapped distance the front sits ahead of this wall's diagonal rank.
      let d = front - w.rank;
      d = ((d % 1) + 1) % 1;
      // prog: 0 just as the front reaches the wall, 1 once it has fully passed.
      const prog = d >= band ? 1 : d / band;
      const mx = w.x0 + (w.x1 - w.x0) * prog;
      const my = w.y0 + (w.y1 - w.y0) * prog;
      ctx.strokeStyle = ink;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(w.x0, w.y0);
      ctx.lineTo(mx, my);
      ctx.stroke();
      // Bright drawing tip rides the segments currently being inked.
      if (prog < 1) {
        ctx.fillStyle = tip;
        ctx.beginPath();
        ctx.arc(mx, my, lw * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
