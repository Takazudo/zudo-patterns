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
    key: 'flip',
    label: 'Flip',
    type: 'toggle',
    defaultValue: 0,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Sierpinski triangle: recursive midpoint subdivision (chaos-free). Each
 * triangle splits into three corner sub-triangles, recursing to a bounded
 * depth. Surviving triangles are filled with a palette color keyed to depth.
 */
// scheme-mode: semantic — bg shows through removed centres; corner triangles filled from fg pool by depth
export const sierpinskiTriangle: PatternGenerator = {
  name: 'sierpinski-triangle',
  displayName: 'Sierpinski Triangle',
  description:
    'A triangle endlessly subdivided into smaller triangles, forming the classic Sierpinski fractal shaded by nesting depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const flip = getParam(options, paramDefs, 'flip') > 0;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    // Granularity scales the master triangle: higher => smaller (finer) triangle.
    const size = Math.min(width, height) / granularity;
    const cx = width / 2;
    const cy = height / 2;
    const h = (size * Math.sqrt(3)) / 2;

    // Apex up or down depending on flip.
    const dir = flip ? -1 : 1;
    const ax = cx;
    const ay = cy - (dir * h) / 2;
    const bx = cx - size / 2;
    const by = cy + (dir * h) / 2;
    const ccx = cx + size / 2;
    const ccy = cy + (dir * h) / 2;

    // Bound depth so the smallest triangle stays >= ~1px (terminates, non-empty).
    const sizeCap = Math.floor(Math.log(Math.max(2, size)) / Math.log(2));
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    const fillTri = (
      x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, depth: number,
    ): void => {
      ctx.fillStyle = colors[depth % colors.length];
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineTo(x3, y3);
      ctx.closePath();
      ctx.fill();
    };

    const draw = (
      x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, depth: number,
    ): void => {
      if (depth >= maxDepth) {
        fillTri(x1, y1, x2, y2, x3, y3, depth);
        return;
      }
      const m12x = (x1 + x2) / 2, m12y = (y1 + y2) / 2;
      const m23x = (x2 + x3) / 2, m23y = (y2 + y3) / 2;
      const m31x = (x3 + x1) / 2, m31y = (y3 + y1) / 2;
      draw(x1, y1, m12x, m12y, m31x, m31y, depth + 1);
      draw(m12x, m12y, x2, y2, m23x, m23y, depth + 1);
      draw(m31x, m31y, m23x, m23y, x3, y3, depth + 1);
    };

    draw(ax, ay, bx, by, ccx, ccy, 0);
  },
};
