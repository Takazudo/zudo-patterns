import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, lerpColor, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // A-type granularity (Pattern Granularity Refactor pgen#2110): this existing
    // seed-randomized slider IS the granularity control (was multiplied by the
    // former global `zoom`). No granularity flag — A-type keeps randomization.
    // A-type granularity slider (no granularity:true flag); key 'cellSize' is a
    // dimension, not a count, and misses the needle list → heuristic 'stepped'.
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 12,
    max: 64,
    step: 2,
    defaultValue: 28,
  },
  {
    key: 'jitter',
    label: 'Jitter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    key: 'edges',
    label: 'Edge Lines',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.15,
  },
  // Exposed hidden constants (pgen#2459, hardcoded-const → seedRandomize:false so default preserves current look):
  // Color field zoom: controls how fast the fg-pool gradient sweeps across the canvas.
  // Default 2.5 preserves current look (low-poly-delaunay.ts:176).
  {
    key: 'colorFieldScale',
    label: 'Color Field Scale',
    type: 'slider',
    min: 0.5,
    max: 8,
    step: 0.1,
    defaultValue: 2.5,
    advanced: true,
  },
  // fbm octave count for the centroid color field (field detail).
  // Default 4 preserves current look (low-poly-delaunay.ts:186).
  {
    key: 'fieldOctaves',
    label: 'Color Field Detail',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
];

interface Pt {
  x: number;
  y: number;
}
interface Tri {
  a: number;
  b: number;
  c: number;
}

/**
 * Low-poly: a jittered grid point set is triangulated with Bowyer–Watson
 * (incremental Delaunay), and each triangle is flat-filled by sampling a
 * smooth fbm color field at its centroid, gradient-mapped across the fg pool.
 */
// scheme-mode: semantic — bg base; flat-shaded triangles colored by a smooth fg-pool field
export const lowPolyDelaunay: PatternGenerator = {
  name: 'low-poly-delaunay',
  displayName: 'Low Poly',
  description: 'A mosaic of flat-shaded triangles in gently shifting colors, like faceted low-poly geometric artwork',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSizeParam = getParam(options, paramDefs, 'cellSize');
    const jitter = getParam(options, paramDefs, 'jitter');
    const edges = getParam(options, paramDefs, 'edges');
    const colorFieldScale = getParam(options, paramDefs, 'colorFieldScale');
    const fieldOctaves = Math.round(getParam(options, paramDefs, 'fieldOctaves'));

    // Cell Size IS the granularity control: larger cells → fewer, bigger polys.
    const cell = Math.max(6, cellSizeParam);
    const palette = fgColors.length > 0 ? fgColors : ['#888888'];

    // Center the point grid so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Build a jittered grid of points (one extra ring beyond the edges so the
    // whole canvas is covered by triangles).
    const cols = Math.max(1, Math.ceil(width / cell)) + 2;
    const rows = Math.max(1, Math.ceil(height / cell)) + 2;
    const pts: Pt[] = [];
    for (let gy = 0; gy <= rows; gy++) {
      for (let gx = 0; gx <= cols; gx++) {
        const jx = (rand() * 2 - 1) * jitter * cell * 0.5;
        const jy = (rand() * 2 - 1) * jitter * cell * 0.5;
        pts.push({
          x: (gx - 1) * cell + ox + jx,
          y: (gy - 1) * cell + oy + jy,
        });
      }
    }

    // --- Bowyer–Watson incremental Delaunay ---
    // Super-triangle large enough to contain all points.
    const minX = -cell * 2;
    const minY = -cell * 2;
    const maxX = width + cell * 2;
    const maxY = height + cell * 2;
    const dx = maxX - minX;
    const dy = maxY - minY;
    const dmax = Math.max(dx, dy) * 3;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;

    // Append super-triangle vertices to the point list.
    const verts: Pt[] = pts.slice();
    const s0 = verts.length;
    verts.push({ x: midX - dmax, y: midY - dmax });
    verts.push({ x: midX + dmax, y: midY - dmax });
    verts.push({ x: midX, y: midY + dmax });

    function circum(t: Tri): { x: number; y: number; r2: number } | null {
      const ax = verts[t.a].x, ay = verts[t.a].y;
      const bx = verts[t.b].x, by = verts[t.b].y;
      const cx = verts[t.c].x, cy = verts[t.c].y;
      const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
      if (Math.abs(d) < 1e-9) return null;
      const ux =
        ((ax * ax + ay * ay) * (by - cy) +
          (bx * bx + by * by) * (cy - ay) +
          (cx * cx + cy * cy) * (ay - by)) / d;
      const uy =
        ((ax * ax + ay * ay) * (cx - bx) +
          (bx * bx + by * by) * (ax - cx) +
          (cx * cx + cy * cy) * (bx - ax)) / d;
      const r2 = (ax - ux) * (ax - ux) + (ay - uy) * (ay - uy);
      return { x: ux, y: uy, r2 };
    }

    let triangles: Tri[] = [{ a: s0, b: s0 + 1, c: s0 + 2 }];

    for (let i = 0; i < s0; i++) {
      const px = verts[i].x;
      const py = verts[i].y;
      const bad: Tri[] = [];
      const good: Tri[] = [];
      for (const t of triangles) {
        const cc = circum(t);
        if (cc && (px - cc.x) * (px - cc.x) + (py - cc.y) * (py - cc.y) <= cc.r2) {
          bad.push(t);
        } else {
          good.push(t);
        }
      }
      // Collect boundary edges of the bad-triangle polygon hole.
      const edgeKey = (u: number, v: number) => (u < v ? `${u}_${v}` : `${v}_${u}`);
      const edgeCount = new Map<string, { u: number; v: number; n: number }>();
      for (const t of bad) {
        const e = [
          [t.a, t.b],
          [t.b, t.c],
          [t.c, t.a],
        ];
        for (const [u, v] of e) {
          const k = edgeKey(u, v);
          const cur = edgeCount.get(k);
          if (cur) cur.n += 1;
          else edgeCount.set(k, { u, v, n: 1 });
        }
      }
      triangles = good;
      for (const { u, v, n } of edgeCount.values()) {
        if (n === 1) {
          triangles.push({ a: u, b: v, c: i });
        }
      }
    }

    // Drop triangles touching the super-triangle vertices.
    triangles = triangles.filter((t) => t.a < s0 && t.b < s0 && t.c < s0);

    // Smooth color field for centroid sampling.
    const noise = createNoise2D(rand);
    const fieldScale = colorFieldScale / Math.max(width, height);

    ctx.lineJoin = 'round';
    for (const t of triangles) {
      const ax = verts[t.a].x, ay = verts[t.a].y;
      const bx = verts[t.b].x, by = verts[t.b].y;
      const cx = verts[t.c].x, cy = verts[t.c].y;
      const ccx = (ax + bx + cx) / 3;
      const ccy = (ay + by + cy) / 3;

      const n = (fbm(noise, ccx * fieldScale, ccy * fieldScale, fieldOctaves) + 1) / 2;
      const tNorm = Math.max(0, Math.min(0.999, n));
      const idx = Math.floor(tNorm * palette.length);
      const next = Math.min(palette.length - 1, idx + 1);
      const localT = tNorm * palette.length - idx;
      const color = lerpColor(palette[idx % palette.length], palette[next], localT);

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.lineTo(cx, cy);
      ctx.closePath();
      ctx.fill();
      if (edges > 0) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = lerpColor(color, '#000000', edges);
        ctx.stroke();
      }
    }

    // Stable extra rand() draw.
    shuffleArray(palette, rand);
  },
};
