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
 * 2D Cantor dust: recursively divide each square into a 3×3 grid, keep only the
 * four corner cells, recurse to a bounded depth. The surviving cells are filled
 * with a palette color keyed to recursion depth.
 */
// scheme-mode: semantic — bg shows through removed cells; corner survivors filled from fg pool by depth
export const cantorDust: PatternGenerator = {
  name: 'cantor-dust',
  displayName: 'Cantor Dust',
  description: 'A square repeatedly split into a 3×3 grid with only its corners kept, scattering into ever-smaller specks of fractal dust, each level picked out in its own colour.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const gutter = getParam(options, paramDefs, 'gutter') / granularity;
    const colors = shuffleArray(fgColors, rand);

    // Granularity scales the dust field: higher => smaller (finer) field.
    const canvasSize = Math.max(width, height);
    const size = Math.min(canvasSize, canvasSize / granularity);
    const ox = (width - size) / 2;
    const oy = (height - size) / 2;

    // Bound depth so the smallest cell stays >= ~1px (terminates, non-empty).
    const sizeCap = Math.floor(Math.log(Math.max(2, size)) / Math.log(3));
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    const draw = (x: number, y: number, s: number, depth: number): void => {
      if (depth >= maxDepth || s < 1.5) {
        const g = Math.min(gutter, s * 0.3);
        ctx.fillStyle = colors[depth % colors.length];
        ctx.fillRect(x + g, y + g, s - g * 2, s - g * 2);
        return;
      }
      const third = s / 3;
      // Keep only the four corner cells (rows/cols 0 and 2).
      for (const row of [0, 2]) {
        for (const col of [0, 2]) {
          draw(x + col * third, y + row * third, third, depth + 1);
        }
      }
    };

    draw(ox, oy, size, 0);
  },
};
