import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 4, max: 18, step: 1, defaultValue: 8 },
  // Long-shadow length as a fraction of tile size. The hallmark of flat-design
  // long-shadow: a single solid 45° shadow stretching far past the block.
  { type: 'slider', key: 'shadowLength', label: 'Shadow Length', min: 0.5, max: 4, step: 0.1, defaultValue: 2 },
  // Light/extrusion angle in degrees — the constant direction every shadow follows.
  { type: 'slider', key: 'lightAngle', label: 'Light Angle', min: 0, max: 360, step: 5, defaultValue: 45, advanced: true },
  // Corner rounding of the block face, as a fraction of half the block size.
  { type: 'slider', key: 'rounding', label: 'Corner Rounding', min: 0, max: 0.5, step: 0.05, defaultValue: 0.3, advanced: true },
  // Darken factor applied to the shadow relative to the block color.
  { type: 'slider', key: 'shadowDarkness', label: 'Shadow Darkness', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.55, advanced: true },
];

/**
 * Long-shadow blocks — a grid of rounded blocks, each casting a SOLID long
 * shadow along one fixed 45° light vector (flat-design long-shadow). The
 * shadow is a filled quad swept from the block's silhouette out to a far point
 * in the light direction, drawn UNDER the block so blocks pop off the plane.
 * Constant shadow direction + per-block color = the depth cue.
 */
// scheme-mode: semantic — bg + block face / darkened long-shadow from fg pool
export const longshadowBlocks: PatternGenerator = {
  name: 'longshadow-blocks',
  displayName: 'Long-shadow Blocks',
  description: 'Rounded blocks each trailing a solid 45-degree long shadow, flat-design style',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const shadowLength = getParam(options, paramDefs, 'shadowLength');
    const lightAngle = (getParam(options, paramDefs, 'lightAngle') * Math.PI) / 180;
    const rounding = getParam(options, paramDefs, 'rounding');
    const shadowDarkness = getParam(options, paramDefs, 'shadowDarkness');

    const tile = Math.max(width, height) / gridDivisions;
    const block = tile * 0.62;
    const r = (block / 2) * rounding;

    // Fixed extrusion vector — every block's shadow runs this way.
    const dx = Math.cos(lightAngle);
    const dy = Math.sin(lightAngle);
    const shadowDist = block * shadowLength;

    const { ox, oy } = centeredGridOrigin(width, height, tile);
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    // Pre-roll per-cell color so draw is deterministic and stable.
    const cellColor: string[][] = [];
    for (let row = -2; row < rows; row++) {
      const cr: string[] = [];
      for (let col = -2; col < cols; col++) {
        cr.push(fgColors[Math.floor(rand() * fgColors.length)]);
      }
      cellColor.push(cr);
    }

    const half = block / 2;

    // Back-to-front: shadows extend toward (dx,dy); cells "behind" along that
    // axis must draw first so nearer blocks overlap farther shadows. Depth
    // increases with projection onto (dx,dy); iterate ascending.
    type Cell = { cx: number; cy: number; color: string; depth: number };
    const cells: Cell[] = [];
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + ox + tile / 2;
        const cy = row * tile + oy + tile / 2;
        if (cx < -tile - shadowDist || cx > width + tile + shadowDist) continue;
        if (cy < -tile - shadowDist || cy > height + tile + shadowDist) continue;
        const color = cellColor[row + 2][col + 2];
        const depth = cx * dx + cy * dy;
        cells.push({ cx, cy, color, depth });
      }
    }
    cells.sort((a, b) => a.depth - b.depth);

    for (const cell of cells) {
      // Solid long shadow: the rounded-square silhouette swept along (dx,dy).
      // Four outer corners of the block, projected forward by shadowDist.
      ctx.fillStyle = darken(cell.color, shadowDarkness);
      drawSweptShadow(ctx, cell.cx, cell.cy, half, dx * shadowDist, dy * shadowDist);

      // Block face on top.
      ctx.fillStyle = cell.color;
      roundRectPath(ctx, cell.cx - half, cell.cy - half, block, block, r);
      ctx.fill();
    }
  },
};

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

// Sweep the square silhouette (centered at cx,cy, half-size h) along (ex,ey)
// to form one solid long-shadow quad spanning both ends of the slab.
function drawSweptShadow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  h: number,
  ex: number,
  ey: number,
): void {
  const corners = [
    [cx - h, cy - h],
    [cx + h, cy - h],
    [cx + h, cy + h],
    [cx - h, cy + h],
  ];
  // Convex hull of the 4 near corners + their 4 projected far corners would be
  // ideal; a robust approximation that always covers the gap is to fill the
  // near square, the far square, and the connecting band along the diagonal.
  ctx.beginPath();
  // Near square.
  ctx.moveTo(corners[0][0], corners[0][1]);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i][0], corners[i][1]);
  ctx.closePath();
  ctx.fill();
  // Connecting band: order corners so the swept quad is convex along (ex,ey).
  // Use the two silhouette corners perpendicular to the sweep direction.
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.lineTo(b[0] + ex, b[1] + ey);
    ctx.lineTo(a[0] + ex, a[1] + ey);
    ctx.closePath();
    ctx.fill();
  }
  // Far square (cap).
  ctx.beginPath();
  ctx.moveTo(corners[0][0] + ex, corners[0][1] + ey);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i][0] + ex, corners[i][1] + ey);
  ctx.closePath();
  ctx.fill();
}
