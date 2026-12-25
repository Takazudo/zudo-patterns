import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Band Rows',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * Triangle-and-diamond band — horizontal bands alternating between a row of
 * up/down triangles and a row of diamonds, a classic borderware ribbon.
 * Triangles and diamonds pull from the foreground pool.
 */
// scheme-mode: semantic — bg + triangle/diamond band fills from fg pool
export const triangleDiamondBand: PatternGenerator = {
  name: 'triangle-diamond-band',
  displayName: 'Triangle & Diamond Band',
  description: 'Alternating bands of triangles and diamonds, a borderware ribbon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const rowsParam = Math.round(getParam(options, paramDefs, 'rows'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const bandH = (height / rowsParam) / granularity;
    const unit = bandH; // square cell width for both triangles and diamonds

    const { ox, oy } = centeredGridOrigin(width, height, bandH);

    const rows = Math.ceil(height / bandH) + 4;
    const cols = Math.ceil(width / unit) + 4;

    for (let row = -2; row < rows; row++) {
      const y0 = row * bandH + oy;
      const y1 = y0 + bandH;
      const isTriBand = ((row % 2) + 2) % 2 === 0;

      for (let col = -2; col < cols; col++) {
        const x0 = col * unit + ox;
        const x1 = x0 + unit;
        const xm = (x0 + x1) / 2;
        const ym = (y0 + y1) / 2;

        const idx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[idx % fgColors.length];
        ctx.beginPath();
        if (isTriBand) {
          // Up-pointing triangle.
          ctx.moveTo(x0, y1);
          ctx.lineTo(xm, y0);
          ctx.lineTo(x1, y1);
        } else {
          // Diamond.
          ctx.moveTo(xm, y0);
          ctx.lineTo(x1, ym);
          ctx.lineTo(xm, y1);
          ctx.lineTo(x0, ym);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
