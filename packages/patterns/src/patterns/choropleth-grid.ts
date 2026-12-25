import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'regionCount',
    label: 'Region Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const choroplethGrid: PatternGenerator = {
  name: 'choropleth-grid',
  displayName: 'Choropleth Tint Grid',
  description:
    'A choropleth map of regions tinted by value, a mosaic of irregular districts each shaded a step of the sequential ramp to read like thematic census cartography.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const regionCount = Math.max(4, Math.round(getParam(options, paramDefs, 'regionCount') * granularity));

    // Create irregular regions via recursive partitioning
    interface Region { x: number; y: number; w: number; h: number; }
    const queue: Region[] = [{ x: 0, y: 0, w: width, h: height }];
    const leaves: Region[] = [];

    const minSize = Math.max(6, Math.min(width, height) / 20);
    const maxLeaves = regionCount;
    const maxIter = width * height;
    let iter = 0;

    while (leaves.length < maxLeaves && queue.length > 0 && iter < maxIter) {
      iter++;
      const region = queue.shift()!;
      const tooSmall = region.w < minSize * 2 || region.h < minSize * 2;
      const splitRoll = rand(); // always consume
      const horizRoll = rand(); // always consume

      if (tooSmall || splitRoll > 0.7 || leaves.length + queue.length >= maxLeaves) {
        leaves.push(region);
        continue;
      }

      const splitPos = 0.35 + rand() * 0.3;
      const splitHoriz = region.h > region.w ? horizRoll > 0.3 : horizRoll < 0.3;

      if (splitHoriz) {
        const cut = Math.round(region.h * splitPos);
        queue.push({ x: region.x, y: region.y, w: region.w, h: cut });
        queue.push({ x: region.x, y: region.y + cut, w: region.w, h: region.h - cut });
      } else {
        const cut = Math.round(region.w * splitPos);
        queue.push({ x: region.x, y: region.y, w: cut, h: region.h });
        queue.push({ x: region.x + cut, y: region.y, w: region.w - cut, h: region.h });
      }
    }

    // Move remaining queued items to leaves
    while (queue.length > 0) leaves.push(queue.shift()!);

    const borderW = Math.max(1, Math.min(width, height) / 80);

    // Draw regions tinted by quantized value (sequential ramp by index)
    leaves.forEach((region, i) => {
      // Quantized value — assign sequential color from palette
      const valueStep = Math.floor((i / Math.max(1, leaves.length - 1)) * (fgColors.length - 1));
      ctx.fillStyle = fgColors[valueStep % fgColors.length];
      ctx.fillRect(
        region.x + borderW,
        region.y + borderW,
        Math.max(1, region.w - borderW * 2),
        Math.max(1, region.h - borderW * 2),
      );
    });

    // Draw borders
    ctx.strokeStyle = bg;
    ctx.lineWidth = borderW * 1.5;
    leaves.forEach(region => {
      ctx.strokeRect(region.x, region.y, region.w, region.h);
    });
  },
};
