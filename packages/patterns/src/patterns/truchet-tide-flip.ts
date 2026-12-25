import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Arc Width',
    min: 0.06,
    max: 0.32,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'flipCycles',
    label: 'Flip Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * truchet-tide-flip — a Truchet quarter-arc grid where a diagonal "tide" of
 * orientation flips sweeps across the board. Each tile mirrors its arcs across
 * the cell diagonal as the wave passes, so the connected path network keeps
 * tearing apart and re-knitting in a travelling band rather than uniformly.
 *
 * Motion: the flip is driven by a cosine wave whose phase advances an integer
 * number of cycles over the 4s loop, so each tile completes a whole number of
 * mirror cycles and t=0 ≡ t=4s exactly (seamless). A per-cell diagonal lag
 * offsets the wave so the flip reads as a tide rolling across the grid. The
 * phase is pre-offset (+π/2) so t=0 already sits mid-motion. rand only fixes
 * each tile's resting orientation; the flip is purely time-driven.
 */
// scheme-mode: indexed — alternating tiles take two distinct fgColors
export const truchetTideFlip: PatternGenerator = {
  name: 'truchet-tide-flip',
  displayName: 'Truchet Tide Flip',
  description: 'A diagonal tide of mirror-flips rolls across a Truchet arc grid, tearing the path network apart and re-knitting it as the wave passes',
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
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const flipCycles = Math.round(getParam(options, paramDefs, 'flipCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales tile count: higher granularity → more, smaller tiles.
    const cols = Math.max(2, Math.round(6 * granularity));
    const tile = width / cols;
    const rows = Math.ceil(height / tile) + 4;
    const r = tile / 2;
    const lw = tile * lineWidth;

    // Pre-offset by +π/2 so t=0 is already mid-flip, not a still extreme.
    const phase = loopPhase(options.timeSec, 4, flipCycles) + Math.PI / 2;

    // Per-cell static resting orientation (structural rand only).
    const orient: boolean[] = [];
    for (let i = 0; i < cols * rows; i++) orient.push(rand() < 0.5);

    ctx.lineCap = 'round';
    ctx.lineWidth = lw;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const x = col * tile;
        const y = row * tile;
        // Diagonal lag makes the flip wave read as a tide rolling across.
        const lag = ((col + row) / (cols + rows)) * Math.PI * 2;
        // When the wave is in its "flipped" half the tile mirrors its arcs.
        const flipped = Math.cos(phase - lag) < 0;
        const base = orient[(row % rows) * cols + (col % cols)];
        const useA = flipped ? !base : base;

        ctx.strokeStyle = palette[(col + row) % palette.length];
        ctx.beginPath();
        if (useA) {
          ctx.arc(x, y, r, 0, Math.PI / 2);
          ctx.moveTo(x + tile, y + tile);
          ctx.arc(x + tile, y + tile, r, Math.PI, Math.PI * 1.5);
        } else {
          ctx.arc(x + tile, y, r, Math.PI / 2, Math.PI);
          ctx.moveTo(x, y + tile);
          ctx.arc(x, y + tile, r, Math.PI * 1.5, Math.PI * 2);
        }
        ctx.stroke();
      }
    }
  },
};
