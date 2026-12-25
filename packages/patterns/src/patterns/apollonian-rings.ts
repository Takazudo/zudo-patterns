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
    key: 'childCount',
    label: 'Inner Circles',
    type: 'slider',
    min: 3,
    max: 7,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Apollonian rings: an Apollonian-gasket-style nest of circles. A parent circle
 * is filled, then a ring of smaller child circles is packed inside it, each
 * recursing the same rule to a bounded depth. Tiled across a grid.
 */
// scheme-mode: semantic — bg + nested circle fills from fg pool by depth, alternating contrast
export const apollonianRings: PatternGenerator = {
  name: 'apollonian-rings',
  displayName: 'Apollonian Rings',
  description: 'A grid of medallions, each filled with rings tucked inside rings, the colour shifting as the circles shrink toward the centre of every cell.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const childCount = Math.max(3, Math.round(getParam(options, paramDefs, 'childCount')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);
    // Seed-randomized color rotation; consume rand() unconditionally.
    const rot = Math.floor(rand() * colors.length);

    // Granularity scales tile count: higher => more, smaller gaskets.
    const tiles = Math.max(1, Math.round(2 * granularity));
    const cellW = width / tiles;
    const cellH = height / tiles;
    const baseR = Math.min(cellW, cellH) * 0.48;

    // Bound depth so the smallest circle stays >= ~1px (terminates, non-empty).
    const sizeCap = Math.floor(Math.log(Math.max(2, baseR)) / Math.log(2.4));
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    const circle = (x: number, y: number, r: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };

    const draw = (x: number, y: number, r: number, depth: number): void => {
      circle(x, y, r, colors[(depth + rot) % colors.length]);

      if (depth >= maxDepth || r < 2) return;

      // Pack a ring of child circles inside, tangent-ish to the parent rim.
      const childR = r * 0.34;
      const orbit = r - childR;
      for (let i = 0; i < childCount; i++) {
        const a = (i / childCount) * Math.PI * 2 + depth * 0.5;
        const cxp = x + Math.cos(a) * orbit;
        const cyp = y + Math.sin(a) * orbit;
        draw(cxp, cyp, childR, depth + 1);
      }
    };

    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const cx = tx * cellW + cellW / 2;
        const cy = ty * cellH + cellH / 2;
        draw(cx, cy, baseR, 0);
      }
    }
  },
};
