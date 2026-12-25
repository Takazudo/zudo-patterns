import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shuttlePasses',
    label: 'Shuttle Passes',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * weave-shuttle-pass — a plain over/under weave whose warp and weft cells stay
 * locked in place while a single bright weft pick (the shuttle) marches across
 * one row at a time, lighting each crossing as it threads through. The lit row
 * also creeps downward, mimicking cloth growing on a loom.
 *
 * Motion: the shuttle's horizontal column index sweeps left→right an integer
 * number of times over the 4s loop, and the active row index advances with it,
 * so t=0 and t=4s land on the same crossing (seamless). rand only fixes nothing
 * structural here beyond the shuffled palette; the shuttle position is purely
 * time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — warp/weft alternate between two fgColors; shuttle highlight lerps toward bg
export const weaveShuttlePass: PatternGenerator = {
  name: 'weave-shuttle-pass',
  displayName: 'Weave Shuttle Pass',
  description: 'A plain over-under weave where a single bright weft shuttle marches across one row at a time, lighting each thread crossing as the cloth grows downward',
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
    const shuttlePasses = Math.round(getParam(options, paramDefs, 'shuttlePasses'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const warpColor = palette[0];
    const weftColor = palette[1 % palette.length];

    // Granularity scales the thread count.
    const cols = Math.max(4, Math.round(10 * granularity));
    const rows = Math.max(4, Math.round(10 * granularity)) + 4;
    const cw = width / cols;
    const ch = height / cols;

    const phase = loopPhase(options.timeSec, 4, shuttlePasses);
    const t01 = (phase / (2 * Math.PI)) % 1;
    const shuttleCol = t01 * cols;
    const shuttleRow = Math.floor(t01 * rows);

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const overUnder = (row + col) % 2 === 0;
        const base = overUnder ? warpColor : weftColor;
        // The shuttle lights its current row up to its current column.
        let cell = base;
        if (row === shuttleRow && col <= shuttleCol) {
          const lead = 1 - Math.min(1, (shuttleCol - col) / 3);
          cell = lerpColor(base, bg, 0.55 + 0.4 * lead);
        }
        ctx.fillStyle = cell;
        ctx.fillRect(col * cw, row * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
