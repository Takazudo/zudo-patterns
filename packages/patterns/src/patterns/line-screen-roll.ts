import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineGap',
    label: 'Line Pitch',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'rollCycles',
    label: 'Roll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * line-screen-roll — a single straight-line halftone screen whose ruling angle
 * rotates continuously, so the parallel ink lines sweep around the canvas center
 * like the hand of a clock laying down a rotating engraving screen. Distinct from
 * `engraving-lines` (static rule) and `moire-screen-beat` (two beating screens):
 * one screen, pure continuous rotation.
 *
 * Motion: the screen's ruling angle = phase; an integer number of full π-turns over
 * 4s (a line screen repeats every π) makes t=0 ≡ t=4s.
 */
// scheme-mode: indexed — alternate rulings tint through fgColors
export const lineScreenRoll: PatternGenerator = {
  name: 'line-screen-roll',
  displayName: 'Line Screen Roll',
  description: 'A single ruled halftone line screen whose angle rotates continuously, sweeping the parallel ink lines around the center like a turning engraving screen',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const gap = Math.max(3, getParam(options, paramDefs, 'lineGap') / granularity);
    const rollCycles = Math.round(getParam(options, paramDefs, 'rollCycles'));

    // A line screen repeats every π, so loop over a π-period for seamlessness.
    const phaseFull = loopPhase(options.timeSec, 4, rollCycles);
    const angle = phaseFull / 2; // half-rate so an integer cycle count = whole π-turns
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const diag = Math.hypot(width, height);
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);

    ctx.lineWidth = gap * 0.5;
    const lines = Math.ceil(diag / gap) + 4;
    for (let i = -lines; i < lines; i++) {
      const off = i * gap;
      const dx = -sa * off;
      const dy = ca * off;
      ctx.strokeStyle = palette[((i % palette.length) + palette.length) % palette.length];
      ctx.beginPath();
      ctx.moveTo(cx + dx - ca * diag, cy + dy - sa * diag);
      ctx.lineTo(cx + dx + ca * diag, cy + dy + sa * diag);
      ctx.stroke();
    }
  },
};
