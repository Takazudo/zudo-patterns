import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Tower Columns',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'maxStack',
    label: 'Max Stack Height',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Stacked Box Towers — columns of crates stacked to random heights, drawn in
 * oblique (cabinet) projection: a flat front face plus a top cap and a right
 * side face skewed up-right, so the boxes read as solid 3-D blocks piled into
 * towers of varying height across the canvas.
 */
// scheme-mode: semantic — bg + per-box color from fg pool, front/top/side shaded
export const stackedBoxTowers: PatternGenerator = {
  name: 'stacked-box-towers',
  displayName: 'Stacked Box Towers',
  description: 'Columns of oblique-projected crates stacked to random heights, each box showing front, top and side faces',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const columns = getParam(options, paramDefs, 'columns') as number;
    const maxStack = getParam(options, paramDefs, 'maxStack') as number;
    const granularity = getParam(options, paramDefs, 'granularity') as number;

    const boxW = Math.max(width, height) / columns / granularity;
    const boxH = boxW; // square front face
    const dep = boxW * 0.4; // oblique depth offset (up-right)
    const cols = Math.ceil(width / boxW) + 4;

    const drawBox = (x: number, yTop: number, base: string): void => {
      const front = base;
      const top = lighten(base, 0.34);
      const side = darken(base, 0.6);
      const xr = x + boxW;
      const yb = yTop + boxH;

      // top face (parallelogram skewed up-right)
      ctx.fillStyle = top;
      ctx.beginPath();
      ctx.moveTo(x, yTop);
      ctx.lineTo(xr, yTop);
      ctx.lineTo(xr + dep, yTop - dep);
      ctx.lineTo(x + dep, yTop - dep);
      ctx.closePath();
      ctx.fill();

      // right side face
      ctx.fillStyle = side;
      ctx.beginPath();
      ctx.moveTo(xr, yTop);
      ctx.lineTo(xr + dep, yTop - dep);
      ctx.lineTo(xr + dep, yb - dep);
      ctx.lineTo(xr, yb);
      ctx.closePath();
      ctx.fill();

      // front face
      ctx.fillStyle = front;
      ctx.fillRect(x, yTop, boxW, boxH);
    };

    // Baseline near the bottom of the canvas; towers grow upward.
    const baseline = height + boxH; // start below the frame so stacks fill it

    for (let c = -2; c < cols; c++) {
      const x = c * boxW;
      const stack = 1 + Math.floor(rand() * maxStack);
      for (let level = 0; level < stack; level++) {
        const yTop = baseline - (level + 1) * boxH;
        const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
        if (x + boxW + dep < 0 || x > width || yTop > height || yTop + boxH < -dep) continue;
        drawBox(x, yTop, base);
      }
    }
  },
};
