import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
    modulationProfile: 'structural',
  },
  {
    key: 'sides',
    label: 'Base Sides',
    type: 'slider',
    min: 3,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Koch island: a closed Koch-snowflake outline built by replacing every edge of
 * a regular polygon with the 4-segment Koch bump, recursing to a bounded depth.
 * The filled island shapes are tiled in a grid so the canvas is always covered.
 */
// scheme-mode: semantic — bg + filled Koch islands from fg pool, one color per grid cell
export const kochIsland: PatternGenerator = {
  name: 'koch-island',
  displayName: 'Koch Island',
  description: 'Grid of solid snowflake-shaped islands with crinkled, fractal coastlines that grow more jagged with each level of detail',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const sides = Math.max(3, Math.round(getParam(options, paramDefs, 'sides')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    // Granularity scales tile count: higher => more, smaller islands.
    const tiles = Math.max(1, Math.round(2 * granularity));
    const cellW = width / tiles;
    const cellH = height / tiles;
    const radius = Math.min(cellW, cellH) * 0.46;

    // Bound recursion so segment count (sides * 4^depth) stays under an
    // area-tied budget — terminates at every size, non-empty at 64x64.
    const budget = Math.floor(Math.log2(Math.max(4, width * height)) / 2);
    const depth = Math.max(1, Math.min(maxDepth, budget));

    // Replace segment (a->b) with the 4-segment Koch bump, recursing d levels.
    const koch = (
      pts: number[][], ax: number, ay: number, bx: number, by: number, d: number,
    ): void => {
      if (d <= 0) {
        pts.push([bx, by]);
        return;
      }
      const dx = (bx - ax) / 3;
      const dy = (by - ay) / 3;
      const p1x = ax + dx, p1y = ay + dy;
      const p2x = ax + 2 * dx, p2y = ay + 2 * dy;
      // Apex of the equilateral bump, outward (rotate the middle third by -60°).
      const ang = Math.atan2(by - ay, bx - ax) - Math.PI / 3;
      const segLen = Math.hypot(dx, dy);
      const apx = p1x + Math.cos(ang) * segLen;
      const apy = p1y + Math.sin(ang) * segLen;
      koch(pts, ax, ay, p1x, p1y, d - 1);
      koch(pts, p1x, p1y, apx, apy, d - 1);
      koch(pts, apx, apy, p2x, p2y, d - 1);
      koch(pts, p2x, p2y, bx, by, d - 1);
    };

    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const idx = ty * tiles + tx;
        const color = colors[idx % colors.length];
        const cx = tx * cellW + cellW / 2;
        const cy = ty * cellH + cellH / 2;

        // Build the base polygon vertices.
        const verts: number[][] = [];
        for (let i = 0; i < sides; i++) {
          const a = (i / sides) * Math.PI * 2 - Math.PI / 2;
          verts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
        }

        const outline: number[][] = [[verts[0][0], verts[0][1]]];
        for (let i = 0; i < sides; i++) {
          const a = verts[i];
          const b = verts[(i + 1) % sides];
          koch(outline, a[0], a[1], b[0], b[1], depth);
        }

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(outline[0][0], outline[0][1]);
        for (let i = 1; i < outline.length; i++) ctx.lineTo(outline[i][0], outline[i][1]);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
