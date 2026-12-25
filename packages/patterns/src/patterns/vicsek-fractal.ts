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
    key: 'saltire',
    label: 'X-Mode',
    type: 'toggle',
    defaultValue: 0,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Vicsek fractal: recursively divide a square into a 3×3 grid, keep the centre
 * plus the four edge-midpoint cells (a plus shape), recurse to a bounded depth.
 * X-Mode keeps the four corner cells instead (saltire variant).
 */
// scheme-mode: semantic — bg shows through removed cells; plus-cells filled from fg pool by depth
export const vicsekFractal: PatternGenerator = {
  name: 'vicsek-fractal',
  displayName: 'Vicsek Fractal',
  description: 'A plus-sign shape built from smaller plus signs, repeating down through ever-finer levels, with each level tinted a different color',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const saltire = getParam(options, paramDefs, 'saltire') > 0;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    const canvasSize = Math.max(width, height);
    const size = Math.min(canvasSize, canvasSize / granularity);
    const ox = (width - size) / 2;
    const oy = (height - size) / 2;

    const sizeCap = Math.floor(Math.log(Math.max(2, size)) / Math.log(3));
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    // Plus shape: centre + 4 edge midpoints. Saltire: centre + 4 corners.
    const keep: [number, number][] = saltire
      ? [[1, 1], [0, 0], [0, 2], [2, 0], [2, 2]]
      : [[1, 1], [0, 1], [1, 0], [1, 2], [2, 1]];

    const draw = (x: number, y: number, s: number, depth: number): void => {
      if (depth >= maxDepth || s < 1.5) {
        ctx.fillStyle = colors[depth % colors.length];
        ctx.fillRect(x, y, s, s);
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
