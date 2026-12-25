import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'minRadius',
    label: 'Min Radius',
    type: 'slider',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 3,
  },
  {
    key: 'seeds',
    label: 'Seed Circles',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Tangent circle froth. Greedy insertion of circles tangent to existing discs:
 * each new circle fills the nearest void, sized to fit exactly tangent to the
 * nearest obstacle. Bounded by width*height iterations to ensure termination.
 */
// scheme-mode: semantic
export const tangentFroth: PatternGenerator = {
  name: 'tangent-froth',
  displayName: 'Tangent Circle Froth',
  description: 'A froth of internally tangent circles filling every void with a smaller kissing disc, packed greedily into open space until only thin curved seams remain.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const minR = Math.max(1, getParam(options, paramDefs, 'minRadius') * granularity);
    const numSeeds = Math.max(2, Math.round(getParam(options, paramDefs, 'seeds')));

    const circles: { cx: number; cy: number; r: number }[] = [];

    // Calculate max radius a circle can have at (cx,cy) without overlapping existing circles
    const maxRadiusAt = (cx: number, cy: number): number => {
      // Distance to each wall
      let maxR = Math.min(cx, width - cx, cy, height - cy);
      // Distance to nearest existing circle (minus its radius)
      for (const c of circles) {
        const dx = cx - c.cx;
        const dy = cy - c.cy;
        const dist = Math.sqrt(dx * dx + dy * dy) - c.r;
        maxR = Math.min(maxR, dist);
      }
      return maxR;
    };

    const addCircle = (cx: number, cy: number, r: number, colorIdx: number): void => {
      circles.push({ cx, cy, r });
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(0.5, r), 0, Math.PI * 2);
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];
      ctx.fill();
    };

    // Place seed circles
    for (let i = 0; i < numSeeds; i++) {
      const seedR = rand() * Math.min(width, height) * 0.15 + minR * 2;
      const seedX = rand() * (width - seedR * 2) + seedR;
      const seedY = rand() * (height - seedR * 2) + seedR;
      // Check if it overlaps existing circles
      let valid = true;
      for (const c of circles) {
        const dx = seedX - c.cx;
        const dy = seedY - c.cy;
        if (Math.sqrt(dx * dx + dy * dy) < seedR + c.r) { valid = false; break; }
      }
      if (valid) {
        addCircle(seedX, seedY, seedR, i);
      }
    }

    // Ensure at least one seed was placed
    if (circles.length === 0) {
      const r0 = Math.min(width, height) * 0.2;
      addCircle(width / 2, height / 2, r0, 0);
    }

    // Greedy insertion: random candidate points, pick the one with most space
    const maxIter = width * height;
    let iter = 0;
    let colorIdx = circles.length;

    while (iter < maxIter) {
      iter++;
      const cx = rand() * width;
      const cy = rand() * height;
      const r = maxRadiusAt(cx, cy);
      if (r >= minR) {
        addCircle(cx, cy, r, colorIdx);
        colorIdx++;
      }
    }
  },
};
