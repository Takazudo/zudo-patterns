import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'zoneCount',
    label: 'Zone Count',
    type: 'slider',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales zone count.
  granularityParam(),
];

// scheme-mode: indexed
export const hardEdgeField: PatternGenerator = {
  name: 'hard-edge-field',
  displayName: 'Hard-Edge Color Field',
  description: 'Broad crisp-bordered zones of flat saturated colour meeting along clean straight seams, the optically charged abutments of post-painterly hard-edge abstraction.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const zoneCount = Math.max(2, Math.round(getParam(options, paramDefs, 'zoneCount') * granularity));

    // Build zones by accumulating vertical or horizontal cuts
    // Each cut divides the remaining space along a random axis at a random position
    interface Zone {
      x: number;
      y: number;
      w: number;
      h: number;
    }

    const zones: Zone[] = [{ x: 0, y: 0, w: width, h: height }];
    const targetZones = Math.min(zoneCount, 12);
    const maxIter = width * height;
    let iter = 0;

    while (zones.length < targetZones && iter < maxIter) {
      iter++;
      // Pick a random zone to split
      const idx = Math.floor(rand() * zones.length);
      const z = zones[idx];

      // Decide split axis: prefer the longer dimension
      const splitVertical = rand() < (z.w > z.h ? 0.6 : 0.4);
      // Split position: 20%–80% of dimension
      const ratio = 0.2 + rand() * 0.6;

      if (splitVertical && z.w >= 4) {
        const w1 = z.w * ratio;
        zones.splice(idx, 1,
          { x: z.x, y: z.y, w: w1, h: z.h },
          { x: z.x + w1, y: z.y, w: z.w - w1, h: z.h },
        );
      } else if (!splitVertical && z.h >= 4) {
        const h1 = z.h * ratio;
        zones.splice(idx, 1,
          { x: z.x, y: z.y, w: z.w, h: h1 },
          { x: z.x, y: z.y + h1, w: z.w, h: z.h - h1 },
        );
      } else {
        // Can't split this zone — pick another next iteration
        rand(); // consume rand call for parity
      }
    }

    // Fill each zone with a distinct flat color — crisp seams, no outlines
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const colorIdx = i % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];
      // Expand by 0.5px to close sub-pixel gaps at seams
      ctx.fillRect(z.x - 0.5, z.y - 0.5, z.w + 1, z.h + 1);
    }
  },
};
