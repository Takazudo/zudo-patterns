import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
    modulationProfile: 'structural',
  },
  {
    key: 'points',
    label: 'Star Points',
    type: 'slider',
    min: 5,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * McWorter pentigree / recursive star fractal: each star arm is itself replaced
 * by a smaller star, recursing to a bounded depth. Filled star fractals are
 * tiled in a grid so the canvas is always covered, even at small sizes.
 */
// scheme-mode: semantic — bg + recursive star fills from fg pool by depth, one anchor color per cell
export const mcworterPentigree: PatternGenerator = {
  name: 'mcworter-pentigree',
  displayName: 'Pentigree Star',
  description: 'Five-armed star shapes that branch into ever-smaller copies of themselves, tiled across a grid and tinted by branching depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const points = Math.max(5, Math.round(getParam(options, paramDefs, 'points')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);
    // Seed-randomized color rotation; consume rand() unconditionally.
    const rot = Math.floor(rand() * colors.length);

    // Granularity scales tile count: higher => more, smaller stars.
    const tiles = Math.max(1, Math.round(2 * granularity));
    const cellW = width / tiles;
    const cellH = height / tiles;
    const baseR = Math.min(cellW, cellH) * 0.46;

    // Bound depth so the smallest star stays >= ~1px (terminates, non-empty).
    const sizeCap = Math.floor(Math.log(Math.max(2, baseR)) / Math.log(2.6));
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    const inner = baseR * 0.42;

    // Draw a filled star at (x,y) of outer radius r, then recurse a smaller star
    // centred at each outer point.
    const draw = (x: number, y: number, r: number, ri: number, depth: number): void => {
      ctx.fillStyle = colors[(depth + rot) % colors.length];
      ctx.beginPath();
      const tips: number[][] = [];
      for (let i = 0; i < points; i++) {
        const oa = (i / points) * Math.PI * 2 - Math.PI / 2;
        const ia = oa + Math.PI / points;
        const ox = x + Math.cos(oa) * r;
        const oy = y + Math.sin(oa) * r;
        tips.push([ox, oy]);
        if (i === 0) ctx.moveTo(ox, oy);
        else ctx.lineTo(ox, oy);
        ctx.lineTo(x + Math.cos(ia) * ri, y + Math.sin(ia) * ri);
      }
      ctx.closePath();
      ctx.fill();

      if (depth >= maxDepth || r < 2) return;

      const childR = r * 0.38;
      const childRi = ri * 0.38;
      for (const [tx, ty] of tips) {
        draw(tx, ty, childR, childRi, depth + 1);
      }
    };

    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const cx = tx * cellW + cellW / 2;
        const cy = ty * cellH + cellH / 2;
        draw(cx, cy, baseR, inner, 0);
      }
    }
  },
};
