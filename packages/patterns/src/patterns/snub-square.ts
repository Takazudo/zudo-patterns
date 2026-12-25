import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Tile Size', min: 20, max: 90, step: 1, defaultValue: 44 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Snub square tiling (3.3.4.3.4) — squares surrounded by triangles in a chiral
 * arrangement. Each unit cell tilts a square and pads it with four triangles,
 * repeating to fill the plane.
 */
// scheme-mode: semantic — bg fill + squares + triangles colored from fg pool
export const snubSquare: PatternGenerator = {
  name: 'snub-square',
  displayName: 'Snub Square',
  description:
    'A tessellation of tilted squares woven together with triangles, giving a lively pinwheel-like geometric mosaic',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const s = Math.max(10, cellSize) / granularity;
    // Unit-cell side: square + the triangle band; period ~= s*(1+sin/cos combos).
    // Approximate the snub square period as s*(1 + 1/√3*... ); use the standard
    // value: the lattice translation is s*(1+√3)/√2-ish. For a crisp tiling we
    // use a square super-cell of side P that holds 2 squares + 4 triangles.
    const P = s * 1.9319; // (1 + √3)/√2 ≈ 1.9319 — snub square lattice constant for side s.

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    const squareColor = fgColors[colorOffset % fgColors.length];
    const triColorA = fgColors[(colorOffset + 1) % fgColors.length];
    const triColorB = fgColors[(colorOffset + 2) % fgColors.length];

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

    // Rotation angle of a tilted square inside the cell (15° gives the snub look).
    const ang = Math.PI / 12; // 15°
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const half = s / 2;

    const cols = Math.ceil(width / P) + 4;
    const rows = Math.ceil(height / P) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, P);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * P + ox;
        const cy = row * P + oy;
        if (cx < -P || cx > width + P || cy < -P || cy > height + P) continue;

        // Consume rand() unconditionally.
        const flip = rand() < 0.5 ? 1 : -1;

        // Tilted square centered in the cell. flip alternates chirality subtly.
        const sgn = flip;
        const sq: [number, number][] = [
          [cx - half * ca - half * sa * sgn, cy - half * sa * sgn + half * ca],
          [cx + half * ca - half * sa * sgn, cy - half * sa * sgn - half * ca],
          [cx + half * ca + half * sa * sgn, cy + half * sa * sgn - half * ca],
          [cx - half * ca + half * sa * sgn, cy + half * sa * sgn + half * ca],
        ];
        poly(sq, squareColor);

        // Four triangles fill the gaps between this square and the cell corners.
        poly([sq[0], sq[1], [cx, cy - P / 2]], triColorA);
        poly([sq[1], sq[2], [cx + P / 2, cy]], triColorB);
        poly([sq[2], sq[3], [cx, cy + P / 2]], triColorA);
        poly([sq[3], sq[0], [cx - P / 2, cy]], triColorB);
      }
    }
  },
};
