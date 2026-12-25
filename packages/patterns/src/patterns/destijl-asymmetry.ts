import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 4,
  },
  {
    key: 'colorDensity',
    label: 'Color Density',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.25,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): controls recursion depth.
  granularityParam(),
];

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// scheme-mode: indexed
export const destijlAsymmetry: PatternGenerator = {
  name: 'destijl-asymmetry',
  displayName: 'De Stijl Asymmetry',
  description: 'Black rules dividing the plane into unequal white rectangles with a few weighted in pure primary colour, the off-balance Neoplastic composition of Mondrian.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorDensity = getParam(options, paramDefs, 'colorDensity');

    // Recursion depth scales with granularity; more splits = smaller cells
    const depth = Math.max(2, Math.round(4 * granularity));
    const minCell = Math.max(8, Math.min(width, height) / (depth * 2));

    // Recursive subdivision
    const rects: Rect[] = [{ x: 0, y: 0, w: width, h: height }];
    const maxSplits = Math.min(depth * depth + depth, 40);

    for (let i = 0; i < maxSplits; i++) {
      if (rects.length === 0) break;
      const idx = Math.floor(rand() * rects.length);
      const r = rects[idx];
      const splitH = rand() < 0.5;
      const ratio = 0.25 + rand() * 0.5; // asymmetric: 25%–75%

      if (splitH && r.w >= minCell * 2) {
        const w1 = r.w * ratio;
        rects.splice(idx, 1,
          { x: r.x, y: r.y, w: w1, h: r.h },
          { x: r.x + w1, y: r.y, w: r.w - w1, h: r.h },
        );
      } else if (!splitH && r.h >= minCell * 2) {
        const h1 = r.h * ratio;
        rects.splice(idx, 1,
          { x: r.x, y: r.y, w: r.w, h: h1 },
          { x: r.x, y: r.y + h1, w: r.w, h: r.h - h1 },
        );
      }
    }

    // Fill rects — most with bg (white), a few with primary fgColors
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const useColor = rand() < colorDensity;
      if (useColor) {
        const ci = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[ci];
      } else {
        ctx.fillStyle = bg;
        rand(); // consume rand call unconditionally for parity
      }
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }

    // Draw thick black lines on all rect borders
    ctx.strokeStyle = fgColors[0]; // use first fg color for lines (typically dark)
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'square';
    for (const r of rects) {
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
  },
};
