import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
];

// scheme-mode: indexed
export const cadastralParcels: PatternGenerator = {
  name: 'cadastral-parcels',
  displayName: 'Cadastral Parcel Map',
  description:
    'A land-survey plat of irregular property parcels, lots of varied size butting along survey lines with the patchwork zoning of a cadastral cartography sheet.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');

    // Subdivision depth driven by granularity
    const maxDepth = Math.max(2, Math.min(6, Math.round(2 + granularity * 1.5)));
    const minSize = Math.max(6, Math.min(width, height) / 16);

    // Iterative subdivision using a queue
    interface Rect { x: number; y: number; w: number; h: number; depth: number; }
    const queue: Rect[] = [{ x: 0, y: 0, w: width, h: height, depth: 0 }];
    const leaves: Rect[] = [];

    // Consume all rand() for subdivision decisions upfront
    const maxRects = width * height;
    let rectCount = 0;

    while (queue.length > 0 && rectCount < maxRects) {
      const rect = queue.shift()!;
      rectCount++;

      const tooSmall = rect.w < minSize * 2 || rect.h < minSize * 2;
      const splitRoll = rand(); // always consume

      if (rect.depth >= maxDepth || tooSmall || splitRoll > 0.85) {
        leaves.push(rect);
        continue;
      }

      const splitHoriz = rect.h > rect.w ? rand() > 0.3 : rand() < 0.3;
      const splitPos = rand();

      if (splitHoriz) {
        const cut = Math.round(rect.h * (0.3 + splitPos * 0.4));
        queue.push({ x: rect.x, y: rect.y, w: rect.w, h: cut, depth: rect.depth + 1 });
        queue.push({ x: rect.x, y: rect.y + cut, w: rect.w, h: rect.h - cut, depth: rect.depth + 1 });
      } else {
        const cut = Math.round(rect.w * (0.3 + splitPos * 0.4));
        queue.push({ x: rect.x, y: rect.y, w: cut, h: rect.h, depth: rect.depth + 1 });
        queue.push({ x: rect.x + cut, y: rect.y, w: rect.w - cut, h: rect.h, depth: rect.depth + 1 });
      }
    }

    // Move any remaining queued items to leaves
    while (queue.length > 0) {
      leaves.push(queue.shift()!);
    }

    // Draw filled parcels
    const borderWidth = Math.max(1, Math.min(width, height) / 80);
    leaves.forEach((rect, i) => {
      ctx.fillStyle = fgColors[i % fgColors.length];
      ctx.fillRect(
        rect.x + borderWidth,
        rect.y + borderWidth,
        Math.max(1, rect.w - borderWidth * 2),
        Math.max(1, rect.h - borderWidth * 2),
      );
    });

    // Draw borders over everything
    ctx.strokeStyle = bg;
    ctx.lineWidth = borderWidth;
    leaves.forEach(rect => {
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    });
  },
};
