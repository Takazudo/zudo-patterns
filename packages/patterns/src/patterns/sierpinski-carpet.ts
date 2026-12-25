import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
    // Recursion depth re-seeds the whole fractal subdivision each step (more
    // depth = exponentially more cells), so treat it as structural even though
    // the key carries no count/divisions needle. (pgen#2189)
    modulationProfile: 'structural',
  },
  {
    key: 'gutter',
    label: 'Gutter',
    type: 'slider',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
  // Exposed hidden params (pgen#2461): color rotation (seedRandomize select mirrors
  // the double-shuffle that reorders depth-to-color mapping per seed).
  colorOffsetParam(),
];

/**
 * Sierpinski carpet: recursively subdivide a square into a 3×3 grid, remove the
 * centre cell, recurse into the 8 survivors to a bounded depth. The surviving
 * cells at each depth are filled with a palette color keyed to that depth.
 */
// scheme-mode: semantic — bg shows through removed centres; survivors filled from fg pool by depth
export const sierpinskiCarpet: PatternGenerator = {
  name: 'sierpinski-carpet',
  displayName: 'Sierpinski Carpet',
  description:
    'A square repeatedly split into a 3×3 grid with the middle removed, leaving a lacy fractal of nested holes shaded by depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const colors = shuffleArray(fgColors, rand);
    // colorOffset rotates the depth→color mapping; seedRandomized param shifts which
    // hue anchors each recursion depth.
    const color = (depth: number): string => colors[(depth + colorOffset) % colors.length];

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    // Granularity replaces zoom: higher → smaller carpet (more, finer cells).
    const granularity = getParam(options, paramDefs, 'granularity');
    const gutter = getParam(options, paramDefs, 'gutter') / granularity;

    // Size the carpet to fill the canvas, scaled by granularity (>1 => fewer, larger cells).
    // Clamp size to the canvas extents: at granularity < 1 the carpet would grow beyond the
    // canvas and the viewport (centred in the hole) would land entirely inside the removed
    // centre cell, producing a blank frame.  Capping at max(w,h) keeps the carpet on-canvas
    // for granularity < 1 while leaving granularity >= 1 behaviour unchanged.
    const canvasSize = Math.max(width, height);
    const size = Math.min(canvasSize, canvasSize / granularity);
    const ox = (width - size) / 2;
    const oy = (height - size) / 2;

    // Bound depth so the smallest cell stays >= ~1px (terminates, non-empty).
    const sizeCap = Math.floor(Math.log(Math.max(1, size)) / Math.log(3));
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    const draw = (x: number, y: number, s: number, depth: number): void => {
      if (depth >= maxDepth || s < 1.5) {
        // Clamp gutter to ≤30% of the leaf so the cell never collapses to 0×0.
        // Seed-randomized gutter (up to 4) can exceed a small leaf at thumbnail
        // sizes, where `s - gutter*2 <= 0` would blank every survivor.
        const g = Math.min(gutter, s * 0.3);
        ctx.fillStyle = color(depth);
        ctx.fillRect(x + g, y + g, s - g * 2, s - g * 2);
        return;
      }
      const third = s / 3;
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) {
          if (row === 1 && col === 1) continue; // remove centre
          draw(x + col * third, y + row * third, third, depth + 1);
        }
      }
    };

    draw(ox, oy, size, 0);
  },
};
