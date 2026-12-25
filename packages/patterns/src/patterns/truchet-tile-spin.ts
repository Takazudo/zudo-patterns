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
 * truchet-tile-spin — a Truchet quarter-arc grid where every tile rotates in
 * place about its own center. As each tile turns, its two arcs continuously
 * connect and disconnect from their neighbours, so the global path network keeps
 * reweaving itself into new mazes.
 *
 * Motion: each tile rotates an integer number of quarter-turns over the 4s loop
 * (its arcs map back onto themselves), so t=0 ≡ t=4s exactly. A checkerboard
 * sign alternates spin direction for a counter-rotating shimmer. rand only fixes
 * each tile's starting orientation; the rotation is purely time-driven.
 */
// scheme-mode: indexed — alternating tiles take two distinct fgColors
export const truchetTileSpin: PatternGenerator = {
  name: 'truchet-tile-spin',
  displayName: 'Truchet Tile Spin',
  description: 'Quarter-arc Truchet tiles that each rotate in place, continuously reweaving the connected path network into new mazes',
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
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales tile count.
    const cols = Math.max(2, Math.round(6 * granularity));
    const tile = width / cols;
    const rows = Math.ceil(height / tile) + 4;
    const r = tile / 2;
    const lw = tile * lineWidth;

    // The canonical two-opposite-corner Truchet tile is symmetric under a 180°
    // rotation, so a half-turn per cycle maps the arc union back onto itself at
    // the loop boundary (seamless) while every mid-loop frame (e.g. the 90°
    // quarter-turn at the half-loop) is a genuinely different weave.
    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const spin = phase * 0.5; // π per cycle = half-turn, the tile's symmetry

    ctx.lineCap = 'round';

    // Structural-only per-tile starting orientation.
    const orient: number[] = [];
    for (let i = 0; i < cols * rows; i++) orient.push(rand() < 0.5 ? 0 : Math.PI / 2);

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const cx = col * tile + tile / 2;
        const cy = row * tile + tile / 2;
        const dir = (col + row) % 2 === 0 ? 1 : -1;
        const base = orient[(row % rows) * cols + (col % cols)];

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(base + dir * spin);
        ctx.strokeStyle = palette[(col + row) % palette.length];
        ctx.lineWidth = lw;
        // Two opposite quarter arcs of the canonical Truchet tile.
        ctx.beginPath();
        ctx.arc(-tile / 2, -tile / 2, r, 0, Math.PI / 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(tile / 2, tile / 2, r, Math.PI, Math.PI * 1.5);
        ctx.stroke();
        ctx.restore();
      }
    }
  },
};
