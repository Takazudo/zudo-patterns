import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'splits', label: 'Split Depth', type: 'slider', min: 2, max: 9, step: 1, defaultValue: 6 },
  { key: 'gap', label: 'Gap', type: 'slider', min: 0, max: 8, step: 0.5, defaultValue: 3 },
  { key: 'minCell', label: 'Min Cell', type: 'slider', min: 4, max: 40, step: 1, defaultValue: 12 },
  granularityParam(),
];

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Recursive box / rectangle packing — a binary subdivision (guillotine cut)
 * that splits the canvas into a mondrian-like grid of nested rectangles with a
 * gap between cells. Granularity scales cell size (divides minCell). Bounded by
 * split depth; no per-pixel work.
 */
// scheme-mode: semantic — bg + rectangle cell colors from fg pool
export const boxPackingCells: PatternGenerator = {
  name: 'box-packing-cells',
  displayName: 'Box Packing Cells',
  description: 'Recursive guillotine subdivision into a mondrian-like rectangle grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const maxDepth = Math.round(getParam(options, paramDefs, 'splits'));
    const gap = getParam(options, paramDefs, 'gap');
    const minCell = getParam(options, paramDefs, 'minCell') / granularity;

    const cells: Box[] = [];
    const subdivide = (b: Box, depth: number): void => {
      // Always consume rand() so PRNG sequence is stable regardless of branch.
      const split = rand();
      const vertical = rand() < 0.5;
      if (depth >= maxDepth || b.w < minCell * 2 || b.h < minCell * 2) {
        cells.push(b);
        return;
      }
      const ratio = 0.3 + split * 0.4;
      if (vertical) {
        const wl = b.w * ratio;
        subdivide({ x: b.x, y: b.y, w: wl, h: b.h }, depth + 1);
        subdivide({ x: b.x + wl, y: b.y, w: b.w - wl, h: b.h }, depth + 1);
      } else {
        const ht = b.h * ratio;
        subdivide({ x: b.x, y: b.y, w: b.w, h: ht }, depth + 1);
        subdivide({ x: b.x, y: b.y + ht, w: b.w, h: b.h - ht }, depth + 1);
      }
    };
    subdivide({ x: 0, y: 0, w: width, h: height }, 0);

    const half = gap / 2;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      const x = c.x + half;
      const y = c.y + half;
      const w = c.w - gap;
      const h = c.h - gap;
      if (w <= 0 || h <= 0) continue;
      ctx.fillStyle = fgColors[i % fgColors.length];
      ctx.fillRect(x, y, w, h);
    }
  },
};
