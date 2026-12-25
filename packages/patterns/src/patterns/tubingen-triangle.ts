import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'steps',
    label: 'Inflation Steps',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// Tübingen golden triangles (decagonal quasilattice)
// Two flavors: L (large, 36-72-72) and S (small, 36-36-108)
const L = 0, S = 1;

interface TubTri {
  flavor: number;
  ax: number; ay: number;
  bx: number; by: number;
  cx: number; cy: number;
}

const PHI = (1 + Math.sqrt(5)) / 2;

function inflate(t: TubTri): TubTri[] {
  const { flavor, ax, ay, bx, by, cx, cy } = t;
  if (flavor === L) {
    // Large triangle (36-72-72) subdivides into 1 large + 1 small
    const px = ax + (bx - ax) / PHI;
    const py = ay + (by - ay) / PHI;
    return [
      { flavor: L, ax: cx, ay: cy, bx: px, by: py, cx: bx, cy: by },
      { flavor: S, ax: px, ay: py, bx: ax, by: ay, cx: cx, cy: cy },
    ];
  } else {
    // Small triangle (36-36-108) subdivides into 1 large + 1 small
    const qx = bx + (ax - bx) / PHI;
    const qy = by + (ay - by) / PHI;
    return [
      { flavor: S, ax: qx, ay: qy, bx: cx, by: cy, cx: ax, cy: ay },
      { flavor: L, ax: cx, ay: cy, bx: qx, by: qy, cx: bx, cy: by },
    ];
  }
}

// scheme-mode: indexed
export const tubingenTriangle: PatternGenerator = {
  name: 'tubingen-triangle',
  displayName: 'Tübingen Triangle Field',
  description:
    'Golden isosceles triangles inflated into a decagonal quasilattice, their long and short flavors alternating into ten-petalled star clusters across the plane.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const steps = getParam(options, paramDefs, 'steps');

    const cx = width / 2;
    const cy = height / 2;
    const radius = (Math.max(width, height) * 0.8) / granularity;

    // Seed: 10-triangle decagonal fan
    let triangles: TubTri[] = [];
    for (let i = 0; i < 10; i++) {
      const a1 = (2 * Math.PI * i) / 10 - Math.PI / 2;
      const a2 = (2 * Math.PI * (i + 1)) / 10 - Math.PI / 2;
      const flavor = i % 2 === 0 ? L : S;
      if (i % 2 === 0) {
        triangles.push({
          flavor,
          ax: cx, ay: cy,
          bx: cx + radius * Math.cos(a1),
          by: cy + radius * Math.sin(a1),
          cx: cx + radius * Math.cos(a2),
          cy: cy + radius * Math.sin(a2),
        });
      } else {
        triangles.push({
          flavor,
          ax: cx, ay: cy,
          bx: cx + radius * Math.cos(a2),
          by: cy + radius * Math.sin(a2),
          cx: cx + radius * Math.cos(a1),
          cy: cy + radius * Math.sin(a1),
        });
      }
    }

    for (let s = 0; s < steps; s++) {
      const next: TubTri[] = [];
      for (const tri of triangles) {
        next.push(...inflate(tri));
      }
      triangles = next;
      if (triangles.length > width * height) break;
    }

    for (const tri of triangles) {
      const minX = Math.min(tri.ax, tri.bx, tri.cx);
      const maxX = Math.max(tri.ax, tri.bx, tri.cx);
      const minY = Math.min(tri.ay, tri.by, tri.cy);
      const maxY = Math.max(tri.ay, tri.by, tri.cy);
      if (maxX < 0 || minX > width || maxY < 0 || minY > height) continue;

      const colorIdx = (tri.flavor * 3 + 1) % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];
      ctx.beginPath();
      ctx.moveTo(tri.ax, tri.ay);
      ctx.lineTo(tri.bx, tri.by);
      ctx.lineTo(tri.cx, tri.cy);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = fgColors[(colorIdx + 2) % fgColors.length];
      ctx.lineWidth = 0.5;
      ctx.stroke();
    }
  },
};
