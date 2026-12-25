import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Star Size', min: 18, max: 100, step: 1, defaultValue: 48 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Star Tessellation — six-pointed stars (hexagrams) interlocked with hexagons in
 * the classic 6.6.6 star-and-hexagon tiling. Stars sit on a hex lattice; the
 * triangular gaps between three stars are filled, forming small hexagons.
 */
// scheme-mode: semantic — bg fill + six-point stars + interstitial hexagons from fg pool
export const starTessellation: PatternGenerator = {
  name: 'star-tessellation',
  displayName: 'Star Tessellation',
  description: 'Six-point stars interlocked with hexagons (star-and-hexagon tiling)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // R = outer radius of each star.
    const R = Math.max(10, cellSize) / granularity;
    // Inner radius of the hexagram (where two triangles overlap).
    const r = R / Math.sqrt(3);
    // Star centers sit on a hex lattice spaced by the star's "diameter" so the
    // points of neighboring stars meet, leaving small hexagon gaps.
    const spacing = R * Math.sqrt(3);
    const hexW = spacing * Math.sqrt(3);
    const rowStep = spacing * 1.5;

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

    // Hexagram (6-point star) vertices: alternate outer (R) and inner (r) radii.
    const starVerts = (x: number, y: number): [number, number][] => {
      const pts: [number, number][] = [];
      for (let i = 0; i < 12; i++) {
        const rad = i % 2 === 0 ? R : r;
        const a = (Math.PI / 6) * i - Math.PI / 2;
        pts.push([x + Math.cos(a) * rad, y + Math.sin(a) * rad]);
      }
      return pts;
    };

    const cols = Math.ceil(width / hexW) + 4;
    const rows = Math.ceil(height / rowStep) + 4;
    // Center each axis independently using its own pitch.
    const { ox } = centeredGridOrigin(width, height, hexW);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    for (let row = -2; row < rows; row++) {
      const offsetX = row % 2 === 0 ? 0 : hexW / 2;
      for (let col = -2; col < cols; col++) {
        const x = col * hexW + offsetX + ox;
        const y = row * rowStep + oy;
        if (x < -R * 2 || x > width + R * 2 || y < -R * 2 || y > height + R * 2) continue;

        // Consume rand() unconditionally.
        const _u = rand();
        void _u;

        const color = fgColors[colorOffset % fgColors.length];
        poly(starVerts(x, y), color);

        // Small filler hexagon centered between this star and its right/down
        // neighbors, sitting in the triangular interstice.
        const hx = x + hexW / 2;
        const hy = y + rowStep / 2;
        const hexPts: [number, number][] = [];
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 2;
          hexPts.push([hx + Math.cos(a) * (r * 0.7), hy + Math.sin(a) * (r * 0.7)]);
        }
        poly(hexPts, fgColors[(colorOffset + 1) % fgColors.length]);
      }
    }
  },
};
