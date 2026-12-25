import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Branch Depth',
    min: 3,
    max: 7,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'splitAngle',
    label: 'Split Angle',
    min: 15,
    max: 55,
    step: 1,
    defaultValue: 32,
  },
  {
    type: 'slider',
    key: 'swayCycles',
    label: 'Sway Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * fractal-tree-branch-sway — a recursive binary tree whose every branch tilts
 * back and forth, as if a steady wind were combing through the canopy.
 *
 * Motion: a single sway offset (an integer number of full sine cycles over the
 * 4s loop) is added to each branch's split angle, scaled by recursion depth so
 * outer twigs swing more than the trunk. t=0 and t=4s share the same angle.
 */
// scheme-mode: indexed — each recursion depth picks the next fgColor
export const fractalTreeBranchSway: PatternGenerator = {
  name: 'fractal-tree-branch-sway',
  displayName: 'Fractal Tree Branch Sway',
  description: 'A recursive binary tree whose branches lean back and forth in a steady wind, outer twigs swinging wider than the trunk',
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
    const splitDeg = getParam(options, paramDefs, 'splitAngle');
    const swayCycles = Math.round(getParam(options, paramDefs, 'swayCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, swayCycles);
    const split = (splitDeg * Math.PI) / 180;
    // Granularity stretches the trunk so a denser knob fills more of the frame.
    // granularity now seed-randomizes (pgen#3474) up to 5×; without a cap a large value
    // stretches the trunk past the canvas so only the static lower trunk stays in
    // frame while every swaying branch shoots off-screen → the tree looks frozen.
    // Clamp the framing zoom so the animated canopy stays within the canvas.
    const framedGranularity = Math.min(granularity, 1.6);
    const trunkLen = Math.min(width, height) * 0.3 * framedGranularity;

    const draw = (
      x: number,
      y: number,
      angle: number,
      len: number,
      depth: number,
    ): void => {
      if (depth > maxDepth || len < 0.6) return;
      const ex = x + Math.cos(angle) * len;
      const ey = y + Math.sin(angle) * len;
      ctx.strokeStyle = palette[depth % palette.length];
      ctx.lineWidth = Math.max(0.4, (maxDepth - depth) * 0.6 + 0.4);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      // Outer branches sway more (amplitude grows with depth) and the per-depth
      // phase offset makes the wind ripple up the tree rather than tilt in unison
      // — it also keeps motion non-trivial at every loop sample point.
      const sway = Math.sin(phase + depth * 0.8) * (0.12 + depth * 0.05);
      draw(ex, ey, angle - split + sway, len * 0.7, depth + 1);
      draw(ex, ey, angle + split + sway, len * 0.7, depth + 1);
    };

    draw(width / 2, height, -Math.PI / 2, trunkLen, 0);
  },
};
