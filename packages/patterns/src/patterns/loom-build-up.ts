import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'buildCycles',
    label: 'Build Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * loom-build-up — a plain weave that draws itself row by row from the top down,
 * as if cloth is accumulating on a loom: completed rows show full over/under
 * thread colour, the active row is half-formed (its weft only partly woven), and
 * rows below the loom line show only the bare warp threads waiting to be filled.
 * When the cloth reaches the bottom it wraps and rebuilds from the top.
 *
 * Motion: the loom line's vertical position advances an integer number of full
 * passes over the 4s loop, so the build state at t=0 equals t=4s (seamless). The
 * warp grid is static; rand only shuffles the palette. The loom line is
 * time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — woven cells alternate two fgColors; unwoven warp shows a third lerped toward bg
export const loomBuildUp: PatternGenerator = {
  name: 'loom-build-up',
  displayName: 'Loom Build Up',
  description: 'A plain weave that draws itself row by row from the top down like cloth accumulating on a loom, with bare warp threads waiting below the active weaving line',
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
    const buildCycles = Math.round(getParam(options, paramDefs, 'buildCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const weftA = palette[0];
    const weftB = palette[1 % palette.length];
    const warpRaw = lerpColor(palette[2 % palette.length], bg, 0.5);

    // Granularity scales the thread count.
    const cols = Math.max(4, Math.round(12 * granularity));
    const rows = Math.max(4, Math.round(12 * granularity)) + 4;
    const cw = width / cols;
    const ch = height / Math.max(4, Math.round(12 * granularity));

    const phase = loopPhase(options.timeSec, 4, buildCycles);
    const loomLine = ((phase / (2 * Math.PI)) % 1) * rows;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const x = col * cw;
        const y = row * ch;
        let cell: string;
        if (row < Math.floor(loomLine)) {
          // Fully woven row.
          cell = (row + col) % 2 === 0 ? weftA : weftB;
        } else if (row === Math.floor(loomLine)) {
          // Active row: only the left fraction is woven, the rest is bare warp.
          const frac = loomLine - Math.floor(loomLine);
          const woven = col / (cols + 4) < frac;
          cell = woven ? ((row + col) % 2 === 0 ? weftA : weftB) : warpRaw;
        } else {
          // Bare warp thread (vertical stripe), not yet woven.
          cell = col % 2 === 0 ? warpRaw : lerpColor(warpRaw, bg, 0.3);
        }
        ctx.fillStyle = cell;
        ctx.fillRect(x, y, cw + 0.5, ch + 0.5);
      }
    }
  },
};
