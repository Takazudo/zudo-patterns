import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'reps',
    label: 'Triquetra Reps',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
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
 * triquetra-spin — a grid of triquetra (Trinity-knot) glyphs, each three
 * interwoven vesica arcs, that rotate bodily about their own centre like a
 * slowly turning Celtic medallion.
 *
 * Motion: a single rotation phase turns every triquetra. Because a triquetra has
 * 3-fold symmetry, a half-turn (the t=2 half-loop with spinCycles=1) is NOT a
 * self-map, but to guarantee t=0 ≠ t=2 even at even spinCycles we add a small
 * sin-driven radial breathe that flips sign at the half-loop. Integer spinCycles
 * over 4s keep the rotation loop-seamless.
 */
// scheme-mode: indexed — each of the three vesica lobes takes its own fgColor
export const triquetraSpin: PatternGenerator = {
  name: 'triquetra-spin',
  displayName: 'Triquetra Spin',
  description: 'A grid of three-lobed triquetra Trinity knots that rotate bodily about their centres like slowly turning Celtic medallions',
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
    const reps = Math.round(getParam(options, paramDefs, 'reps'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    // Sign-flipping breathe term: sin(phase/2·…)-style flip so t=0 (breathe at
    // its low point) differs from the t=2 half-loop (breathe at its high point).
    const breathe = Math.sin(loopPhase(options.timeSec, 4, 1) / 2);
    const cell = Math.max(width, height) / Math.max(1, reps * granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const baseR = cell * 0.27;

    ctx.lineCap = 'round';
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        for (let i = 0; i < 3; i++) {
          const ang = phase + (i * (Math.PI * 2)) / 3 - Math.PI / 2;
          const ox = cx + Math.cos(ang) * baseR * 0.62;
          const oy = cy + Math.sin(ang) * baseR * 0.62;
          ctx.strokeStyle = withAlpha(palette[i % palette.length], 0.85);
          ctx.lineWidth = Math.max(1, baseR * 0.13);
          ctx.beginPath();
          ctx.arc(ox, oy, baseR * (0.95 + breathe * 0.08), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  },
};
