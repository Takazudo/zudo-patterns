import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'minParcel', label: 'Min Parcel (Granularity)', type: 'slider', min: 12, max: 70, step: 2, defaultValue: 30 },
  { key: 'splitDepth', label: 'Subdivision Depth', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  { key: 'lineWidth', label: 'Lot Line Width', type: 'slider', min: 0.5, max: 4, step: 0.5, defaultValue: 1.5 },
  { key: 'fillChance', label: 'Built Lot Chance', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
];

interface Rect { x: number; y: number; w: number; h: number; }

/**
 * Parcel Plat Map — recursive land-subdivision plat: a region is split into ever
 * smaller rectangular parcels (binary splits along the longer side) until they
 * reach a minimum lot size; lots are outlined and some filled as built parcels.
 */
// scheme-mode: semantic — bg = open land, lot fills/lines from fg pool
export const parcelPlatMap: PatternGenerator = {
  name: 'parcel-plat-map',
  displayName: 'Parcel Plat Map',
  description: 'Recursive land subdivision into outlined and built parcels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const minParcel = getParam(options, paramDefs, 'minParcel');
    const splitDepth = Math.max(1, Math.round(getParam(options, paramDefs, 'splitDepth')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const fillChance = getParam(options, paramDefs, 'fillChance');

    const parcels: Rect[] = [];
    // Iterative subdivision queue, bounded so total work stays under width*height.
    let queue: { r: Rect; d: number }[] = [{ r: { x: 0, y: 0, w: width, h: height }, d: 0 }];
    const maxNodes = width * height;
    let processed = 0;
    while (queue.length > 0 && processed < maxNodes) {
      const { r, d } = queue.shift()!;
      processed++;
      const splitAlongW = r.w >= r.h;
      const longSide = splitAlongW ? r.w : r.h;
      const cut = rand();
      if (d >= splitDepth || longSide < minParcel * 2) {
        parcels.push(r);
        continue;
      }
      const t = 0.35 + cut * 0.3; // split fraction 0.35..0.65
      if (splitAlongW) {
        const w1 = r.w * t;
        queue.push({ r: { x: r.x, y: r.y, w: w1, h: r.h }, d: d + 1 });
        queue.push({ r: { x: r.x + w1, y: r.y, w: r.w - w1, h: r.h }, d: d + 1 });
      } else {
        const h1 = r.h * t;
        queue.push({ r: { x: r.x, y: r.y, w: r.w, h: h1 }, d: d + 1 });
        queue.push({ r: { x: r.x, y: r.y + h1, w: r.w, h: r.h - h1 }, d: d + 1 });
      }
    }
    // Flush any remaining queued rects as parcels.
    for (const q of queue) parcels.push(q.r);

    ctx.lineWidth = lineWidth;
    for (const p of parcels) {
      const built = rand() < fillChance;
      const ci = Math.floor(rand() * fgColors.length);
      if (built) {
        ctx.fillStyle = fgColors[ci];
        ctx.fillRect(p.x, p.y, p.w, p.h);
      }
      ctx.strokeStyle = fgColors[(ci + 3) % fgColors.length];
      ctx.strokeRect(p.x + lineWidth / 2, p.y + lineWidth / 2, p.w - lineWidth, p.h - lineWidth);
    }
  },
};
