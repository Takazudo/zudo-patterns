import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Tile Size', min: 24, max: 120, step: 1, defaultValue: 58 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Octagon Star — regular octagons on a square lattice with eight-point stars
 * filling the diagonal interstices (the Islamic "khatam" octagon-and-star motif).
 * Octagons sit cell-centered; an 8-point star occupies each shared corner.
 */
// scheme-mode: semantic — bg fill + octagons + 8-point stars colored from fg pool
export const octagonStar: PatternGenerator = {
  name: 'octagon-star',
  displayName: 'Octagon Star',
  description: 'Octagons with eight-point star interstitials (khatam motif)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // step = octagon center-to-center spacing = octagon bounding width.
    const step = Math.max(16, cellSize) / granularity;
    const half = step / 2;
    const e = step / (1 + Math.SQRT2); // octagon edge length
    const c = e / Math.SQRT2; // corner cut

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    const poly = (pts: [number, number][], color: string): void => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (outline) {
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    };

    const octVerts = (cx: number, cy: number): [number, number][] => [
      [cx - half + c, cy - half],
      [cx + half - c, cy - half],
      [cx + half, cy - half + c],
      [cx + half, cy + half - c],
      [cx + half - c, cy + half],
      [cx - half + c, cy + half],
      [cx - half, cy + half - c],
      [cx - half, cy - half + c],
    ];

    // 8-point star centered at a shared octagon corner; outer points reach toward
    // the four adjacent octagon edges, inner points pull in to e/2.
    const outerR = (step - e) / 2 + c; // reaches the octagon corner-cut line
    const innerR = outerR * 0.42;
    const starVerts = (sx: number, sy: number): [number, number][] => {
      const pts: [number, number][] = [];
      for (let i = 0; i < 16; i++) {
        const rad = i % 2 === 0 ? outerR : innerR;
        const a = (Math.PI / 8) * i; // 8 points, axis-aligned
        pts.push([sx + Math.cos(a) * rad, sy + Math.sin(a) * rad]);
      }
      return pts;
    };

    const cols = Math.ceil(width / step) + 4;
    const rows = Math.ceil(height / step) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, step);

    const octColor = fgColors[colorOffset % fgColors.length];
    const starColor = fgColors[(colorOffset + 1) % fgColors.length];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * step + ox;
        const cy = row * step + oy;
        if (cx < -step || cx > width + step || cy < -step || cy > height + step) continue;

        // Consume rand() unconditionally.
        const _u = rand();
        void _u;

        poly(octVerts(cx, cy), octColor);
        // Star at the shared corner down-right of this octagon.
        poly(starVerts(cx + half, cy + half), starColor);
      }
    }
  },
};
