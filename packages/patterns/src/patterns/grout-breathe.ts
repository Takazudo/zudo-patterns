import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileSize',
    label: 'Tile Size',
    min: 8,
    max: 26,
    step: 1,
    defaultValue: 15,
  },
  {
    type: 'slider',
    key: 'breatheCycles',
    label: 'Breathe Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * grout-breathe — a square tile grid where the grout lines rhythmically widen
 * and narrow, so the tiles appear to inhale and exhale against their mortar gaps
 * without ever moving off their grid.
 *
 * Motion: the gap width oscillates as a cosine of loopPhase between a thin and a
 * thick state; each tile is drawn centered in its cell, shrinking symmetrically
 * as the grout swells. Tile centers are fixed — distinct from sliding tiles.
 */
// scheme-mode: indexed — each tile keeps its palette color while grout breathes
export const groutBreathe: PatternGenerator = {
  name: 'grout-breathe',
  displayName: 'Grout Breathe',
  description: 'A square tile grid whose mortar gaps rhythmically swell and shrink, making the tiles appear to inhale and exhale against fixed grid lines',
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
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const breatheCycles = Math.round(getParam(options, paramDefs, 'breatheCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const ts = Math.max(6, Math.round(tileSize / granularity));

    const phase = loopPhase(options.timeSec, 4, breatheCycles);
    // Gap oscillates between thin (~10% of tile) and thick (~38% of tile).
    const breath = (1 - Math.cos(phase)) / 2; // 0..1
    const gap = ts * (0.1 + 0.28 * breath);
    const inset = gap / 2;
    const drawSize = Math.max(1, ts - gap);

    const cols = Math.ceil(width / ts) + 4;
    const rows = Math.ceil(height / ts) + 4;
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        ctx.fillStyle = palette[((r * 17 + c * 7) % palette.length + palette.length) % palette.length];
        ctx.fillRect(c * ts + inset, r * ts + inset, drawSize, drawSize);
      }
    }
  },
};
