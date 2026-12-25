import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 4,
    modulationProfile: 'structural',
  },
  {
    key: 'gutter',
    label: 'Gutter',
    type: 'slider',
    min: 0,
    max: 3,
    step: 1,
    defaultValue: 0,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Box fractal (Sierpinski-corner): recursively divide a square into a 3×3 grid,
 * keep the four corners plus the centre cell, recurse to a bounded depth. The
 * surviving cells are filled with a palette color keyed to recursion depth.
 */
// scheme-mode: semantic — bg shows through removed cells; survivors filled from fg pool by depth
export const boxFractal: PatternGenerator = {
  name: 'box-fractal',
  displayName: 'Box Fractal',
  description: 'A plus-shaped fractal: each square splits into a 3×3 grid keeping only its four corners and centre, repeating into ever-finer crosses with colour marking each level.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const gutter = getParam(options, paramDefs, 'gutter') / granularity;
    const colors = shuffleArray(fgColors, rand);

    const canvasSize = Math.max(width, height);
    const size = Math.min(canvasSize, canvasSize / granularity);
    const ox = (width - size) / 2;
    const oy = (height - size) / 2;

    const sizeCap = Math.floor(Math.log(Math.max(2, size)) / Math.log(3));
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    // Keep the four corners + centre (5 of 9 cells) — the classic box fractal.
    const keep: [number, number][] = [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]];

    const draw = (x: number, y: number, s: number, depth: number): void => {
      if (depth >= maxDepth || s < 1.5) {
        const g = Math.min(gutter, s * 0.3);
        ctx.fillStyle = colors[depth % colors.length];
        ctx.fillRect(x + g, y + g, s - g * 2, s - g * 2);
        return;
      }
      const third = s / 3;
      for (const [col, row] of keep) {
        draw(x + col * third, y + row * third, third, depth + 1);
      }
    };

    draw(ox, oy, size, 0);
  },
};
