import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Tree Depth',
    min: 4,
    max: 9,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'lean',
    label: 'Lean Angle',
    min: 30,
    max: 55,
    step: 1,
    defaultValue: 45,
  },
  {
    type: 'slider',
    key: 'growCycles',
    label: 'Grow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * pythagoras-tree-grow-on — the Pythagoras tree built from squares, growing one
 * generation at a time: deeper squares fade and scale in as the growth front
 * advances up the branches, then the whole tree recedes back to its trunk.
 *
 * Motion: a growth front 0→depth (and back, via a triangle wave) sets how many
 * square-generations are drawn and the fractional alpha of the leading edge, so
 * the tree sprouts and retracts seamlessly; t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each square-generation takes the next fgColor
export const pythagorasTreeGrowOn: PatternGenerator = {
  name: 'pythagoras-tree-grow-on',
  displayName: 'Pythagoras Tree Grow-On',
  description: 'The Pythagoras square-tree sprouting one generation at a time as a growth front climbs the branches, then receding back to its trunk',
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
    const leanDeg = getParam(options, paramDefs, 'lean');
    const growCycles = Math.round(getParam(options, paramDefs, 'growCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, growCycles);
    // Triangle wave 0→1→0 over the loop → growth front climbs then retracts.
    // Floor at 1 so the trunk square is always present (non-empty still-frame).
    const tri = 1 - Math.abs((((phase / (2 * Math.PI)) % 1) * 2) - 1);
    const front = 1 + tri * (maxDepth - 1);

    const lean = (leanDeg * Math.PI) / 180;
    // Granularity scales the trunk square size (≥1 dimension honoured).
    const baseSize = Math.min(width, height) * 0.16 * granularity;

    // Draw a square given its bottom-left corner and the bottom edge angle.
    const drawSquare = (
      bx: number,
      by: number,
      size: number,
      angle: number,
      depth: number,
    ): void => {
      if (depth > maxDepth || size < 0.8) return;
      const reveal = front - depth;
      if (reveal <= 0) return;
      const alpha = Math.min(1, reveal);

      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      // Up vector is the bottom edge rotated -90°.
      const ux = sa;
      const uy = -ca;
      const p0x = bx;
      const p0y = by;
      const p1x = bx + ca * size;
      const p1y = by + sa * size;
      const p2x = p1x + ux * size;
      const p2y = p1y + uy * size;
      const p3x = p0x + ux * size;
      const p3y = p0y + uy * size;

      ctx.globalAlpha = alpha;
      ctx.fillStyle = palette[depth % palette.length];
      ctx.beginPath();
      ctx.moveTo(p0x, p0y);
      ctx.lineTo(p1x, p1y);
      ctx.lineTo(p2x, p2y);
      ctx.lineTo(p3x, p3y);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;

      // Two children sit on the top edge, scaled by cos/sin of the lean.
      const childL = size * Math.cos(lean);
      const childR = size * Math.sin(lean);
      // Left child: top-left corner p3, rotated by +lean.
      const aL = angle - lean;
      drawSquare(p3x, p3y, childL, aL, depth + 1);
      // Right child: starts at the apex of the triangle atop the square.
      const apexX = p3x + Math.cos(aL) * childL;
      const apexY = p3y + Math.sin(aL) * childL;
      const aR = angle + (Math.PI / 2 - lean);
      drawSquare(apexX, apexY, childR, aR, depth + 1);
    };

    drawSquare(width / 2 - baseSize / 2, height * 0.96, baseSize, 0, 0);
  },
};
