import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sheenWidth',
    label: 'Sheen Width',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * weave-shimmer-sweep — a static plain-weave grid of thread cells over which a
 * soft diagonal band of light travels, brightening each crossing it passes and
 * leaving it again, like sun glancing across silk as the bolt is turned.
 *
 * Motion: the diagonal sheen offset advances an integer number of full traversals
 * over the 4s loop so the highlight wraps seamlessly back to its start (t=0 ≡
 * t=4s). The weave geometry never moves; rand only shuffles the palette. The
 * shimmer offset is time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — cells take alternating fgColors; the moving sheen lerps each toward bg
export const weaveShimmerSweep: PatternGenerator = {
  name: 'weave-shimmer-sweep',
  displayName: 'Weave Shimmer Sweep',
  description: 'A still plain-weave grid with a soft diagonal band of light gliding across it, brightening each thread crossing as the sheen passes like sun on silk',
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
    const sheenWidth = getParam(options, paramDefs, 'sheenWidth');
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const a = palette[0];
    const b = palette[1 % palette.length];

    // Granularity scales the grid resolution.
    const cells = Math.max(6, Math.round(14 * granularity));
    const cw = width / cells;
    const ch = height / cells;

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const sweep = (phase / (2 * Math.PI)) % 1;

    for (let row = 0; row < cells + 4; row++) {
      for (let col = 0; col < cells + 4; col++) {
        const overUnder = (row + col) % 2 === 0;
        const base = overUnder ? a : b;
        // Diagonal coordinate normalised to [0,1), distance to the sheen band.
        const diag = ((col + row) / (cells * 2)) % 1;
        let d = Math.abs(diag - sweep);
        d = Math.min(d, 1 - d);
        const glow = Math.max(0, 1 - d / sheenWidth);
        ctx.fillStyle = glow > 0 ? lerpColor(base, bg, 0.7 * glow * glow) : base;
        ctx.fillRect(col * cw, row * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
