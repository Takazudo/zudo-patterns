import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Vicsek Depth',
    min: 2,
    max: 4,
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
 * vicsek-cross-recursion-spin — the Vicsek (plus-shaped) fractal where every
 * recursion level counter-rotates against its parent, so the self-similar field
 * of crosses twists like a stack of interlocking gears at different gear ratios.
 *
 * Motion: each depth level adds a rotation of phase × (depth+1) in alternating
 * sign, applied about each sub-cross center. The integer-cycle phase makes the
 * whole gear stack return to its start at the seam, so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each recursion depth picks the next fgColor
export const vicsekCrossRecursionSpin: PatternGenerator = {
  name: 'vicsek-cross-recursion-spin',
  displayName: 'Vicsek Cross Recursion Spin',
  description: 'The Vicsek plus-fractal where each recursion level counter-rotates against its parent, twisting like a stack of interlocking gears',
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
    const depth = Math.round(getParam(options, paramDefs, 'depth'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, spinCycles);

    // Granularity scales the root cross size (≥1 dimension honoured).
    const size = Math.min(width, height) * 0.92 * granularity;

    // Draw one plus-shape (5 squares of a 3×3 grid) centered at origin.
    const drawCross = (s: number, lvl: number): void => {
      const cell = s / 3;
      ctx.fillStyle = palette[lvl % palette.length];
      const offs: Array<[number, number]> = [
        [0, 0],
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ];
      if (lvl >= depth) {
        for (const [ox, oy] of offs) {
          ctx.fillRect(ox * cell - cell / 2, oy * cell - cell / 2, cell, cell);
        }
        return;
      }
      // Counter-rotating recursion: even levels +, odd levels −.
      const dir = lvl % 2 === 0 ? 1 : -1;
      const rot = phase * (lvl + 1) * 0.5 * dir;
      for (const [ox, oy] of offs) {
        ctx.save();
        ctx.translate(ox * cell, oy * cell);
        ctx.rotate(rot);
        drawCross(cell, lvl + 1);
        ctx.restore();
      }
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    drawCross(size, 0);
    ctx.restore();
  },
};
