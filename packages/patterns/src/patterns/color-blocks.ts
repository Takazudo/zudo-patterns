import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'splits',
    label: 'Splits',
    type: 'slider',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales block count via splits.
  granularityParam(),
  {
    key: 'gutter',
    label: 'Gutter',
    type: 'slider',
    min: 0,
    max: 0.1,
    step: 0.005,
    defaultValue: 0.02,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — rotates which fg colors fill the blocks.
  colorOffsetParam(),
];

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * color-blocks — a recursive binary partition of the canvas into rectangular
 * color blocks, Mondrian-style. Each block is filled with a foreground color
 * with thin gutters between them.
 */
// scheme-mode: semantic — bg shows through gutters, blocks from fg pool
export const colorBlocks: PatternGenerator = {
  name: 'color-blocks',
  displayName: 'Color Blocks',
  description: 'The canvas carved into bold rectangular blocks of solid color, Mondrian-style — a clean abstract composition of nested panels in different sizes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const splits = Math.max(1, Math.round(getParam(options, paramDefs, 'splits') * granularity));
    const gutter = getParam(options, paramDefs, 'gutter');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const minDim = Math.min(width, height) / 14;

    // Start with whole canvas, recursively split the largest-ish rects.
    const rects: Rect[] = [{ x: 0, y: 0, w: width, h: height }];

    // Bound iterations defensively.
    const maxIters = Math.min(splits, Math.floor((width * height) / 64));
    for (let i = 0; i < maxIters; i++) {
      // Pick a rect to split — bias toward larger ones.
      const pick = Math.floor(rand() * rects.length);
      const horiz = rand() < 0.5;
      const ratio = 0.3 + rand() * 0.4;

      const r = rects[Math.min(pick, rects.length - 1)];
      if (r.w < minDim * 2 || r.h < minDim * 2) continue;

      rects.splice(Math.min(pick, rects.length - 1), 1);
      if (horiz) {
        const w1 = r.w * ratio;
        rects.push({ x: r.x, y: r.y, w: w1, h: r.h });
        rects.push({ x: r.x + w1, y: r.y, w: r.w - w1, h: r.h });
      } else {
        const h1 = r.h * ratio;
        rects.push({ x: r.x, y: r.y, w: r.w, h: h1 });
        rects.push({ x: r.x, y: r.y + h1, w: r.w, h: r.h - h1 });
      }
    }

    const g = Math.max(width, height) * gutter;
    for (const r of rects) {
      const colorIdx = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
      ctx.fillRect(r.x + g, r.y + g, Math.max(0, r.w - g * 2), Math.max(0, r.h - g * 2));
    }
    void bg;
  },
};
