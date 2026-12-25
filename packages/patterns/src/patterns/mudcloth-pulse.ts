import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Symbol Rows',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * mudcloth-pulse — a grid of bògòlanfini (mud-cloth) dot-and-dash motifs that
 * swell and shrink in place, each cell pulsing on a phase set by its grid
 * position so a soft heartbeat ripples diagonally across the cloth.
 *
 * Motion: cell scale = base * (1 + amp·sin(phase − cellOffset)) with phase a
 * single-cycle loop, so the t=0 sizes return exactly at t=4s (seamless pulse).
 */
// scheme-mode: indexed — each motif cell takes a stepped fgColor
export const mudclothPulse: PatternGenerator = {
  name: 'mudcloth-pulse',
  displayName: 'Mudcloth Pulse',
  description: 'A grid of bogolanfini dot-and-dash motifs that swell and contract in place, phase-staggered by cell so a soft heartbeat ripples diagonally across the cloth',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cell = height / rows;
    // Granularity controls how many motif columns fit per row.
    const cols = Math.max(3, Math.floor((width / cell) * granularity));

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      for (let c = 0; c < cols + 4; c++) {
        if (c >= cols) break;
        const cx = (c + 0.5) * (width / cols);
        const cy = (r + 0.5) * cell;
        // Phase offset by diagonal grid index → traveling diagonal pulse.
        const pulse = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.8);
        const base = Math.min(width / cols, cell) * 0.42;
        const radius = base * (0.45 + 0.55 * pulse);
        ctx.fillStyle = palette[(r + c) % palette.length];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        // Surrounding dash strokes — the mudcloth "ladder" accent.
        ctx.strokeStyle = palette[(r + c + 2) % palette.length];
        ctx.lineWidth = Math.max(1, base * 0.16);
        ctx.beginPath();
        ctx.moveTo(cx - base, cy - base * 0.9);
        ctx.lineTo(cx + base, cy - base * 0.9);
        ctx.moveTo(cx - base, cy + base * 0.9);
        ctx.lineTo(cx + base, cy + base * 0.9);
        ctx.stroke();
      }
    }
  },
};
