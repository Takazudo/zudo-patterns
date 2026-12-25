import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 7,
    modulationProfile: 'structural',
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * H-tree: a recursive space-filling fractal. An H made of three strokes spawns
 * four smaller, perpendicular H's at its four endpoints, each scaled by 1/√2.
 * Stroke color lightens toward the leaves.
 */
// scheme-mode: semantic — bg + H strokes from fg pool, lightened toward the leaves
export const hTree: PatternGenerator = {
  name: 'h-tree',
  displayName: 'H-Tree',
  description: 'Letter-H shapes sprouting smaller Hs from each tip, branching outward into a balanced lacy fractal that fills the frame',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);
    const baseColor = colors[Math.floor(rand() * colors.length)];

    ctx.lineCap = 'round';

    // Granularity scales the initial half-length: higher => smaller (denser) tree.
    const len0 = (Math.min(width, height) * 0.42) / granularity;
    const cx = width / 2;
    const cy = height / 2;

    // horizontal=true draws a horizontal bar at (x,y) with half-length len, then
    // recurses at the two endpoints with a vertical bar.
    const draw = (x: number, y: number, len: number, horizontal: boolean, depth: number): void => {
      // Depth cap + sub-pixel guard guarantee termination and non-empty at 64x64.
      if (depth > maxDepth || len < 0.6) return;

      const t = depth / maxDepth;
      ctx.strokeStyle = lighten(baseColor, t * 0.5);
      ctx.lineWidth = Math.max(0.5, lineWidth * (1 - t * 0.6));

      let ex1: number, ey1: number, ex2: number, ey2: number;
      if (horizontal) {
        ex1 = x - len; ey1 = y; ex2 = x + len; ey2 = y;
      } else {
        ex1 = x; ey1 = y - len; ex2 = x; ey2 = y + len;
      }
      ctx.beginPath();
      ctx.moveTo(ex1, ey1);
      ctx.lineTo(ex2, ey2);
      ctx.stroke();

      const childLen = len / Math.SQRT2;
      draw(ex1, ey1, childLen, !horizontal, depth + 1);
      draw(ex2, ey2, childLen, !horizontal, depth + 1);
    };

    draw(cx, cy, len0, true, 0);
  },
};
