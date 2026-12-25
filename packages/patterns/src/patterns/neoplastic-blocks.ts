import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'splitBias',
    label: 'Split Bias',
    type: 'slider',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): controls partition depth.
  granularityParam(),
];

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// scheme-mode: indexed
export const neoplasticBlocks: PatternGenerator = {
  name: 'neoplastic-blocks',
  displayName: 'Neoplastic Block Field',
  description: 'A strict orthogonal field of unequal colour planes butting edge to edge with no outlines, pure flat rectangles of primary and neutral in De Stijl balance.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const splitBias = getParam(options, paramDefs, 'splitBias');

    // Depth scales with granularity: more splits = more, smaller rectangles
    const depth = Math.max(2, Math.round(3 * granularity + 1));
    const minCell = Math.max(4, Math.min(width, height) / (depth * 3));

    // Recursive subdivision — no black outlines, pure flat fills
    const rects: Rect[] = [{ x: 0, y: 0, w: width, h: height }];
    const maxSplits = Math.min(depth * depth + depth + 2, 50);

    for (let i = 0; i < maxSplits; i++) {
      if (rects.length === 0) break;
      const idx = Math.floor(rand() * rects.length);
      const r = rects[idx];
      // Bias toward horizontal vs vertical split based on aspect ratio
      const splitH = rand() < splitBias;
      const ratio = 0.2 + rand() * 0.6;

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

    // Fill every rect with a flat fgColor — no outlines (Neoplastic style)
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const colorIdx = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = fgColors[colorIdx];
      // Expand by 0.5px to close sub-pixel gaps between adjacent rects
      ctx.fillRect(r.x - 0.5, r.y - 0.5, r.w + 1, r.h + 1);
    }
  },
};
