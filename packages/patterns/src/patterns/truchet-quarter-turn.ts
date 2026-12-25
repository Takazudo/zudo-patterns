import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arcWeight',
    label: 'Arc Weight',
    min: 15,
    max: 50,
    step: 5,
    defaultValue: 30,
  },
  {
    type: 'slider',
    key: 'turnCycles',
    label: 'Turn Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * truchet-quarter-turn — a Truchet arc tiling (two quarter-circle arcs joining
 * opposite cell corners) where every tile continuously rotates its arc pair in
 * quarter-turn steps, so the connected curve network reroutes itself as a
 * rotation wave sweeps diagonally across the grid.
 *
 * Motion: each tile rotates by loopPhase plus a per-diagonal stagger, an integer
 * number of full turns over the loop. The arc endpoints stay snapped to cell
 * edges so neighbouring curves keep meeting — distinct from pinwheel rosettes
 * (open blades vs. continuous connected arcs).
 */
// scheme-mode: indexed — arc stroke color indexed by diagonal band
export const truchetQuarterTurn: PatternGenerator = {
  name: 'truchet-quarter-turn',
  displayName: 'Truchet Quarter Turn',
  description: 'A Truchet arc tiling whose tiles rotate in quarter-turn steps, rerouting the connected curve network as a rotation wave sweeps diagonally across the grid',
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
    const arcWeight = getParam(options, paramDefs, 'arcWeight') / 100;
    const turnCycles = Math.round(getParam(options, paramDefs, 'turnCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales tile size.
    const tile = Math.max(12, Math.round(34 * granularity));
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    const phase = loopPhase(options.timeSec, 4, turnCycles);
    ctx.lineWidth = Math.max(1, tile * arcWeight);
    ctx.lineCap = 'round';
    const rad = tile / 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const ox = col * tile;
        const oy = row * tile;
        // Continuous rotation about the tile center, staggered by diagonal.
        const rot = phase + (col + row) * 0.6;
        ctx.strokeStyle = palette[(((col + row) % palette.length) + palette.length) % palette.length];

        ctx.save();
        ctx.translate(ox + tile / 2, oy + tile / 2);
        ctx.rotate(rot);
        ctx.translate(-tile / 2, -tile / 2);
        // Two quarter arcs at opposite corners — the classic Truchet tile.
        ctx.beginPath();
        ctx.arc(0, 0, rad, 0, Math.PI / 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(tile, tile, rad, Math.PI, Math.PI * 1.5);
        ctx.stroke();
        ctx.restore();
      }
    }
  },
};
