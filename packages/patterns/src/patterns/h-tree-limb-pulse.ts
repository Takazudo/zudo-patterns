import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'H-Tree Depth',
    min: 3,
    max: 7,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * h-tree-limb-pulse — the H-tree space-filling fractal whose limbs throb: a wave
 * of stroke-thickness travels outward from the central bar to the finest twigs,
 * so the rectilinear lattice seems to breathe along its branching depth.
 *
 * Motion: a phase offset proportional to limb depth feeds a sine that sets each
 * segment's line width. The wave (integer cycles over 4s) sweeps depth-by-depth
 * and re-enters seamlessly, so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each H-tree depth picks the next fgColor
export const hTreeLimbPulse: PatternGenerator = {
  name: 'h-tree-limb-pulse',
  displayName: 'H-Tree Limb Pulse',
  description: 'The H-tree space-filling fractal whose limbs throb, a wave of stroke-thickness travelling outward from the central bar to the finest twigs',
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
    const maxDepth = Math.round(getParam(options, paramDefs, 'depth'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    ctx.lineCap = 'round';

    const seg = (x1: number, y1: number, x2: number, y2: number, depth: number): void => {
      // Thickness wave travels outward along depth.
      const t = (Math.sin(phase - depth * 0.9) + 1) / 2;
      ctx.lineWidth = 0.4 + t * (1.4 + (maxDepth - depth) * 0.4);
      ctx.strokeStyle = palette[depth % palette.length];
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };

    // Granularity scales the starting half-length (≥1 dimension honoured).
    const draw = (cx: number, cy: number, half: number, depth: number): void => {
      const hx = half;
      const hy = half / Math.SQRT2;
      // Vertical bars at each end of the horizontal bar form the "H".
      seg(cx - hx, cy - hy, cx - hx, cy + hy, depth);
      seg(cx + hx, cy - hy, cx + hx, cy + hy, depth);
      seg(cx - hx, cy, cx + hx, cy, depth);
      if (depth >= maxDepth || half < 1.5) return;
      const nh = half / Math.SQRT2;
      draw(cx - hx, cy - hy, nh / Math.SQRT2, depth + 1);
      draw(cx - hx, cy + hy, nh / Math.SQRT2, depth + 1);
      draw(cx + hx, cy - hy, nh / Math.SQRT2, depth + 1);
      draw(cx + hx, cy + hy, nh / Math.SQRT2, depth + 1);
    };

    const start = Math.min(width, height) * 0.24 * granularity;
    draw(width / 2, height / 2, start, 0);
  },
};
