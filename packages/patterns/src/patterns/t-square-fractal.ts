import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 5,
    modulationProfile: 'structural',
  },
  {
    key: 'shrink',
    label: 'Shrink',
    type: 'slider',
    min: 0.35,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.5,
    advanced: true,
  },
  granularityParam(),
];

/**
 * T-square fractal: a centre square spawns four half-size squares at its
 * corners, each recursing the same rule to a bounded depth. Squares are drawn
 * back-to-front (largest first) so smaller ones layer on top.
 */
// scheme-mode: semantic — bg + nested squares colored by recursion depth from fg pool
export const tSquareFractal: PatternGenerator = {
  name: 't-square-fractal',
  displayName: 'T-Square Fractal',
  description: 'Recursive nested squares spawning half-size corner squares, colored by depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const shrink = getParam(options, paramDefs, 'shrink');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    // Granularity scales the base square: higher => smaller (finer) figure.
    const base = Math.min(width, height) / granularity * 0.5;
    const cx = width / 2;
    const cy = height / 2;

    // Bound depth so the smallest square stays >= ~1px (terminates, non-empty).
    const sizeCap = Math.floor(Math.log(Math.max(2, base)) / Math.log(1 / shrink)) + 1;
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    // Draw a square centred at (x,y) at the given depth, then recurse at corners.
    const draw = (x: number, y: number, s: number, depth: number): void => {
      ctx.fillStyle = colors[depth % colors.length];
      ctx.fillRect(x - s / 2, y - s / 2, s, s);

      if (depth >= maxDepth || s < 1.5) return;

      const child = s * shrink;
      const h = s / 2;
      // Four corner centres.
      draw(x - h, y - h, child, depth + 1);
      draw(x + h, y - h, child, depth + 1);
      draw(x - h, y + h, child, depth + 1);
      draw(x + h, y + h, child, depth + 1);
    };

    draw(cx, cy, base, 0);
  },
};
