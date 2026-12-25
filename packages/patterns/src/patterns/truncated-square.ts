import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Tile Size', min: 24, max: 110, step: 1, defaultValue: 56 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Truncated square tiling (4.8.8) — regular octagons with small squares filling
 * the diagonal gaps. The canonical "octagon and square" floor tile. Octagons sit
 * on a square lattice; squares are rotated 45° in the interstices.
 */
// scheme-mode: semantic — bg fill + octagons + diagonal squares colored from fg pool
export const truncatedSquare: PatternGenerator = {
  name: 'truncated-square',
  displayName: 'Truncated Square',
  description: 'A tiling of octagons with small tilted squares filling the gaps between them, a classic regular geometric mosaic',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // step = octagon center-to-center spacing = octagon "width".
    const step = Math.max(16, cellSize) / granularity;
    // Octagon with flat sides: a regular octagon inscribed so its bounding box
    // is step×step. Edge length e = step/(1+√2); corner cut c = e/√2.
    const e = step / (1 + Math.SQRT2);
    const c = e / Math.SQRT2;
    const half = step / 2;

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    const octColor = fgColors[colorOffset % fgColors.length];
    const sqColor = fgColors[(colorOffset + 1) % fgColors.length];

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

    // Regular octagon centered at (cx,cy), bounding step×step.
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

    const cols = Math.ceil(width / step) + 4;
    const rows = Math.ceil(height / step) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, step);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * step + ox;
        const cy = row * step + oy;
        if (cx < -step || cx > width + step || cy < -step || cy > height + step) continue;

        // Consume rand() unconditionally.
        const _u = rand();
        void _u;

        poly(octVerts(cx, cy), octColor);

        // Diagonal square sits at the shared corner (cx+half, cy+half) between
        // four octagons. Its side equals the octagon edge length e.
        const dx = cx + half;
        const dy = cy + half;
        poly(
          [
            [dx, dy - c],
            [dx + c, dy],
            [dx, dy + c],
            [dx - c, dy],
          ],
          sqColor,
        );
      }
    }
  },
};
