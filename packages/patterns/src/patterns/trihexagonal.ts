import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Tile Size', min: 18, max: 90, step: 1, defaultValue: 46 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Trihexagonal tiling (3.6.3.6) — regular hexagons separated by upward and
 * downward triangles. Drawn as a hex grid with a triangle filling each of the
 * triangular interstices, producing the classic "star of David" lattice look.
 */
// scheme-mode: semantic — bg fill + hexagons + triangles colored from fg pool
export const trihexagonal: PatternGenerator = {
  name: 'trihexagonal',
  displayName: 'Trihexagonal',
  description: 'Hexagons interlaced with upward and downward triangles, forming a star-lattice tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // s = hexagon edge length = triangle edge length.
    const s = Math.max(9, cellSize) / granularity;
    // Flat-top hexagon: width = 2s, height = √3 s. Hex centers sit on a lattice
    // with column step 1.5s and row step √3 s (offset every other column).
    const colStep = 1.5 * s;
    const rowStep = Math.sqrt(3) * s;

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    const hexColor = fgColors[colorOffset % fgColors.length];
    const triUp = fgColors[(colorOffset + 1) % fgColors.length];
    const triDn = fgColors[(colorOffset + 2) % fgColors.length];

    // Flat-top hexagon vertices (angle 0,60,...).
    const hexVerts = (cx: number, cy: number): [number, number][] => {
      const pts: [number, number][] = [];
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        pts.push([cx + Math.cos(a) * s, cy + Math.sin(a) * s]);
      }
      return pts;
    };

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

    // Anchor the flat-top hex lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". X-pitch (colStep) ≠ Y-pitch (rowStep) → per-axis call.
    // The per-column half-row interlace offset is preserved on top of the centered origin
    // (never doubled); the triangle interstices are computed relative to cx/cy/colStep so
    // a uniform shift keeps the 3.6.3.6 tessellation seamless. At granularity=1 they vanish.
    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    for (let col = -2; col < cols; col++) {
      const offsetY = col % 2 === 0 ? 0 : rowStep / 2;
      for (let row = -2; row < rows; row++) {
        const cx = col * colStep + ox;
        const cy = row * rowStep + offsetY + oy;
        if (cx < -2 * s || cx > width + 2 * s || cy < -2 * s || cy > height + 2 * s) continue;

        // Consume rand() unconditionally.
        const _u = rand();
        void _u;

        const v = hexVerts(cx, cy);
        poly(v, hexColor);

        // Two triangles point right between this hex and its right neighbor.
        // They share the right edge of this hexagon (verts 0 and 5 / 0 and 1).
        const rightNeighborX = cx + colStep;
        const upTip: [number, number] = [rightNeighborX - colStep + 1.5 * s, cy - rowStep / 2 + (col % 2 === 0 ? 0 : 0)];
        void upTip;
        // Up-pointing triangle: between v[5], v[0] and the apex up-right.
        const apexUp: [number, number] = [(v[0][0] + cx + colStep) / 2, v[0][1] - rowStep / 2];
        poly([v[5], v[0], apexUp], triUp);
        // Down-pointing triangle: between v[0], v[1] and apex down-right.
        const apexDn: [number, number] = [(v[0][0] + cx + colStep) / 2, v[1][1] + rowStep / 2];
        poly([v[0], v[1], apexDn], triDn);
      }
    }
  },
};
