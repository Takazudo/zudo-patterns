import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 4, max: 28, step: 1, defaultValue: 12 },
  // Bevel size as a fraction of half the tile — the width of the chamfered
  // raised edge that gives each tile its button relief.
  { type: 'slider', key: 'bevelSize', label: 'Bevel Size', min: 0.05, max: 0.45, step: 0.05, defaultValue: 0.25 },
  // Light direction in degrees — which two bevel edges are lit vs. shaded.
  { type: 'slider', key: 'lightAngle', label: 'Light Angle', min: 0, max: 360, step: 15, defaultValue: 315, advanced: true },
  // Highlight strength (lit bevels lighten toward white).
  { type: 'slider', key: 'highlight', label: 'Highlight', min: 0, max: 0.6, step: 0.05, defaultValue: 0.3, advanced: true },
  // Shadow strength (shaded bevels darken).
  { type: 'slider', key: 'shadow', label: 'Shadow', min: 0.1, max: 0.7, step: 0.05, defaultValue: 0.4, advanced: true },
];

/**
 * Beveled mosaic — a tight grid of mosaic tiles, each rendered with a beveled
 * (chamfered) raised edge so it reads as a physical button in relief. The four
 * trapezoidal bevel faces are shaded by a single fixed light direction: the
 * two faces toward the light are highlighted, the two away are in shadow,
 * while a flat top sits in the center. The consistent light vector makes the
 * whole field pop as embossed buttons.
 */
// scheme-mode: semantic — bg + tile top / lit + shaded bevels from fg pool
export const beveledMosaic: PatternGenerator = {
  name: 'beveled-mosaic',
  displayName: 'Beveled Mosaic',
  description: 'Mosaic tiles with beveled extruded edges, lit like embossed buttons',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const bevelSize = getParam(options, paramDefs, 'bevelSize');
    const lightAngle = (getParam(options, paramDefs, 'lightAngle') * Math.PI) / 180;
    const highlight = getParam(options, paramDefs, 'highlight');
    const shadow = getParam(options, paramDefs, 'shadow');

    const tile = Math.max(width, height) / gridDivisions;
    const bevel = (tile / 2) * bevelSize;

    // Light vector — dot with each face's outward normal picks lit vs shaded.
    const lx = Math.cos(lightAngle);
    const ly = Math.sin(lightAngle);

    const { ox, oy } = centeredGridOrigin(width, height, tile);
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tile + ox;
        const y = row * tile + oy;
        // Consume rand() unconditionally.
        const color = fgColors[Math.floor(rand() * fgColors.length)];
        if (x < -tile || x > width + tile || y < -tile || y > height + tile) continue;

        drawBeveledTile(ctx, x, y, tile, bevel, color, lx, ly, highlight, shadow);
      }
    }
  },
};

// Outward face normals for the four bevel faces (top, right, bottom, left).
const FACE_NORMALS: [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

function drawBeveledTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  bevel: number,
  color: string,
  lx: number,
  ly: number,
  highlight: number,
  shadow: number,
): void {
  const x0 = x;
  const y0 = y;
  const x1 = x + size;
  const y1 = y + size;
  // Inner (flat top) rectangle corners.
  const ix0 = x0 + bevel;
  const iy0 = y0 + bevel;
  const ix1 = x1 - bevel;
  const iy1 = y1 - bevel;

  // Outer corners.
  const outer = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const inner = [
    [ix0, iy0],
    [ix1, iy0],
    [ix1, iy1],
    [ix0, iy1],
  ];

  // Four trapezoidal bevel faces: face i connects outer[i]..outer[i+1] to
  // inner[i+1]..inner[i]. Shade by dotting the face normal with the light.
  for (let i = 0; i < 4; i++) {
    const o0 = outer[i];
    const o1 = outer[(i + 1) % 4];
    const n0 = inner[(i + 1) % 4];
    const n1 = inner[i];
    const [nx, ny] = FACE_NORMALS[i];
    const dot = nx * lx + ny * ly;
    // dot > 0 → face toward light → highlight; else shadow.
    ctx.fillStyle = dot >= 0 ? lighten(color, highlight * dot) : darken(color, 1 - shadow * -dot);
    ctx.beginPath();
    ctx.moveTo(o0[0], o0[1]);
    ctx.lineTo(o1[0], o1[1]);
    ctx.lineTo(n0[0], n0[1]);
    ctx.lineTo(n1[0], n1[1]);
    ctx.closePath();
    ctx.fill();
  }

  // Flat top face (base color) in the middle.
  ctx.fillStyle = color;
  ctx.fillRect(ix0, iy0, ix1 - ix0, iy1 - iy0);
}
