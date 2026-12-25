import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 6,
    modulationProfile: 'structural',
  },
  {
    key: 'leanAngle',
    label: 'Lean Angle',
    type: 'slider',
    min: 25,
    max: 65,
    step: 1,
    defaultValue: 45,
  },
  granularityParam(),
];

/**
 * Pythagoras tree: a recursive square fractal where each square spawns two
 * child squares on its top edge, scaled by a right-triangle whose apex angle
 * is set by leanAngle. Several trees are tiled across the canvas bottom.
 */
// scheme-mode: semantic — bg sky + square faces colored by recursion depth from fg pool
export const pythagorasTree: PatternGenerator = {
  name: 'pythagoras-tree',
  displayName: 'Pythagoras Tree',
  description: 'Branching fractal tree built from squares, each sprouting two smaller tilted squares, tiled across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const leanRad = (getParam(options, paramDefs, 'leanAngle') * Math.PI) / 180;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    // Granularity scales the number of tiled trees: higher => more, smaller trees.
    const trees = Math.max(1, Math.round(2 * granularity));
    const slot = width / trees;
    const base = slot * 0.32;

    const colorAt = (depth: number): string => colors[depth % colors.length];

    // Recursive square: (x,y) bottom-left, side s, rotation angle (radians).
    const draw = (x: number, y: number, s: number, angle: number, depth: number): void => {
      // Depth cap + sub-pixel guard guarantee termination and non-empty at 64x64.
      if (depth > maxDepth || s < 0.6) return;

      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      // Square corners (CCW) starting bottom-left.
      const blx = x;
      const bly = y;
      const brx = x + cos * s;
      const bry = y - sin * s;
      const trx = brx - sin * s;
      const tryy = bry - cos * s;
      const tlx = x - sin * s;
      const tly = y - cos * s;

      ctx.fillStyle = colorAt(depth);
      ctx.beginPath();
      ctx.moveTo(blx, bly);
      ctx.lineTo(brx, bry);
      ctx.lineTo(trx, tryy);
      ctx.lineTo(tlx, tly);
      ctx.closePath();
      ctx.fill();

      // Left child: scaled by cos(lean), rotated +lean; sits on the top-left corner.
      const leftS = s * Math.cos(leanRad);
      const leftAngle = angle + leanRad;
      draw(tlx, tly, leftS, leftAngle, depth + 1);

      // Right child: scaled by sin(lean), rotated -(90-lean); apex between them.
      const rightS = s * Math.sin(leanRad);
      const apexAngle = angle + leanRad;
      // Right child bottom-left = apex point on the top edge.
      const apexX = tlx + Math.cos(apexAngle) * leftS;
      const apexY = tly - Math.sin(apexAngle) * leftS;
      const rightAngle = angle - (Math.PI / 2 - leanRad);
      draw(apexX, apexY, rightS, rightAngle, depth + 1);
    };

    for (let i = 0; i < trees; i++) {
      const cx = slot * (i + 0.5);
      draw(cx - base / 2, height - 1, base, 0, 0);
    }
  },
};
