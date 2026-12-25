import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 3, max: 14, step: 1, defaultValue: 6 },
  // Extrusion depth as a fraction of glyph size — how far the solid 3D body
  // reaches along the fixed extrusion vector.
  { type: 'slider', key: 'extrudeDepth', label: 'Extrude Depth', min: 0.1, max: 1.2, step: 0.05, defaultValue: 0.5 },
  // Extrusion direction in degrees (constant for the whole field).
  { type: 'slider', key: 'extrudeAngle', label: 'Extrude Angle', min: 0, max: 360, step: 5, defaultValue: 50, advanced: true },
  // Side-face darkening factor for shaded 3D solidity.
  { type: 'slider', key: 'sideDarkness', label: 'Side Darkness', min: 0.2, max: 0.85, step: 0.05, defaultValue: 0.5, advanced: true },
  // Top-face lightening factor (lit front face).
  { type: 'slider', key: 'faceBrightness', label: 'Face Brightness', min: 0, max: 0.5, step: 0.05, defaultValue: 0.15, advanced: true },
];

// A small library of glyph silhouettes drawn as unit polygons in [-0.5,0.5].
// Each returns a path on ctx (already translated/scaled by caller).
type GlyphFn = (ctx: CanvasRenderingContext2D, s: number) => void;

const GLYPHS: GlyphFn[] = [
  // Plus / cross.
  (ctx, s) => {
    const a = s * 0.18;
    const b = s * 0.5;
    ctx.beginPath();
    ctx.moveTo(-a, -b); ctx.lineTo(a, -b); ctx.lineTo(a, -a); ctx.lineTo(b, -a);
    ctx.lineTo(b, a); ctx.lineTo(a, a); ctx.lineTo(a, b); ctx.lineTo(-a, b);
    ctx.lineTo(-a, a); ctx.lineTo(-b, a); ctx.lineTo(-b, -a); ctx.lineTo(-a, -a);
    ctx.closePath();
  },
  // Triangle (pointing up).
  (ctx, s) => {
    const b = s * 0.5;
    ctx.beginPath();
    ctx.moveTo(0, -b); ctx.lineTo(b, b); ctx.lineTo(-b, b);
    ctx.closePath();
  },
  // Diamond.
  (ctx, s) => {
    const b = s * 0.5;
    ctx.beginPath();
    ctx.moveTo(0, -b); ctx.lineTo(b, 0); ctx.lineTo(0, b); ctx.lineTo(-b, 0);
    ctx.closePath();
  },
  // Star (5-point).
  (ctx, s) => {
    const outer = s * 0.5;
    const inner = s * 0.21;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 === 0 ? outer : inner;
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      const px = Math.cos(ang) * rr;
      const py = Math.sin(ang) * rr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  },
  // Arrow (right).
  (ctx, s) => {
    const b = s * 0.5;
    const t = s * 0.16;
    ctx.beginPath();
    ctx.moveTo(-b, -t); ctx.lineTo(0, -t); ctx.lineTo(0, -b * 0.7);
    ctx.lineTo(b, 0); ctx.lineTo(0, b * 0.7); ctx.lineTo(0, t); ctx.lineTo(-b, t);
    ctx.closePath();
  },
  // Heptagon-ish blob (hexagon).
  (ctx, s) => {
    const rr = s * 0.5;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = (i * Math.PI) / 3;
      const px = Math.cos(ang) * rr;
      const py = Math.sin(ang) * rr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  },
];

/**
 * Extruded glyphs — simple icon/glyph silhouettes (plus, triangle, diamond,
 * star, arrow, hexagon) each extruded into a shaded 3D solid along a single
 * fixed extrusion vector. The extruded body is built by sweeping the
 * silhouette edges into side quads (darkened), capped by a lit front face,
 * so every glyph pops off the plane. Drawn back-to-front along the vector.
 */
// scheme-mode: semantic — bg + lit face / darkened extrusion sides from fg pool
export const extrudedGlyphs: PatternGenerator = {
  name: 'extruded-glyphs',
  displayName: 'Extruded Glyphs',
  description: 'Icon silhouettes extruded into shaded 3D solids along one light direction',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const extrudeDepth = getParam(options, paramDefs, 'extrudeDepth');
    const extrudeAngle = (getParam(options, paramDefs, 'extrudeAngle') * Math.PI) / 180;
    const sideDarkness = getParam(options, paramDefs, 'sideDarkness');
    const faceBrightness = getParam(options, paramDefs, 'faceBrightness');

    const tile = Math.max(width, height) / gridDivisions;
    const glyphSize = tile * 0.7;
    const ex = Math.cos(extrudeAngle) * glyphSize * extrudeDepth;
    const ey = Math.sin(extrudeAngle) * glyphSize * extrudeDepth;

    const { ox, oy } = centeredGridOrigin(width, height, tile);
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    type Cell = { cx: number; cy: number; color: string; glyph: GlyphFn; depth: number };
    const cells: Cell[] = [];
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + ox + tile / 2;
        const cy = row * tile + oy + tile / 2;
        // Consume rand() unconditionally for color + glyph choice.
        const color = fgColors[Math.floor(rand() * fgColors.length)];
        const glyph = GLYPHS[Math.floor(rand() * GLYPHS.length)];
        if (cx < -tile || cx > width + tile || cy < -tile || cy > height + tile) continue;
        const depth = cx * Math.cos(extrudeAngle) + cy * Math.sin(extrudeAngle);
        cells.push({ cx, cy, color, glyph, depth });
      }
    }
    cells.sort((a, b) => a.depth - b.depth);

    for (const cell of cells) {
      // Build the silhouette polygon vertices by sampling the glyph path into
      // an array. We re-run the glyph fn against a recording shim.
      const verts = collectGlyphVerts(cell.glyph, glyphSize);

      // Side faces: extrude each silhouette edge into a quad (darkened).
      ctx.fillStyle = darken(cell.color, sideDarkness);
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        ctx.beginPath();
        ctx.moveTo(cell.cx + a[0], cell.cy + a[1]);
        ctx.lineTo(cell.cx + b[0], cell.cy + b[1]);
        ctx.lineTo(cell.cx + b[0] + ex, cell.cy + b[1] + ey);
        ctx.lineTo(cell.cx + a[0] + ex, cell.cy + a[1] + ey);
        ctx.closePath();
        ctx.fill();
      }

      // Lit front face on top, offset along the extrusion vector.
      ctx.fillStyle = lighten(cell.color, faceBrightness);
      ctx.save();
      ctx.translate(cell.cx + ex, cell.cy + ey);
      cell.glyph(ctx, glyphSize);
      ctx.fill();
      ctx.restore();
    }
  },
};

// Re-run a glyph path against a recording context to capture polygon vertices.
function collectGlyphVerts(glyph: GlyphFn, s: number): [number, number][] {
  const verts: [number, number][] = [];
  const rec = {
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) { verts.push([x, y]); },
    lineTo(x: number, y: number) { verts.push([x, y]); },
  } as unknown as CanvasRenderingContext2D;
  glyph(rec, s);
  return verts;
}
