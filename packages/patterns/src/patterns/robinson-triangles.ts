import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'deflations',
    label: 'Deflations',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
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

// Robinson triangle types
const ACUTE = 0; // Acute golden gnomon (36-72-72)
const OBTUSE = 1; // Obtuse golden gnomon (36-36-108)

interface RobinsonTri {
  type: number;
  ax: number; ay: number;
  bx: number; by: number;
  cx: number; cy: number;
}

const PHI = (1 + Math.sqrt(5)) / 2;

function deflate(t: RobinsonTri): RobinsonTri[] {
  const { type, ax, ay, bx, by, cx, cy } = t;
  if (type === ACUTE) {
    // Acute (36-72-72): split into one acute + one obtuse
    const px = ax + (bx - ax) / PHI;
    const py = ay + (by - ay) / PHI;
    return [
      { type: ACUTE, ax: cx, ay: cy, bx: px, by: py, cx: bx, cy: by },
      { type: OBTUSE, ax: px, ay: py, bx: ax, by: ay, cx: cx, cy: cy },
    ];
  } else {
    // Obtuse (36-36-108): split into one acute + one obtuse
    const qx = bx + (ax - bx) / PHI;
    const qy = by + (ay - by) / PHI;
    return [
      { type: OBTUSE, ax: qx, ay: qy, bx: cx, by: cy, cx: ax, cy: ay },
      { type: ACUTE, ax: cx, ay: cy, bx: qx, by: qy, cx: bx, cy: by },
    ];
  }
}

// scheme-mode: indexed
export const robinsonTriangles: PatternGenerator = {
  name: 'robinson-triangles',
  displayName: 'Robinson Triangle Mosaic',
  description:
    'Acute and obtuse golden-gnomon triangles paired into a fivefold non-periodic field, the deflation skeleton underlying classic rhombic star tilings.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const deflations = getParam(options, paramDefs, 'deflations');

    const cx = width / 2;
    const cy = height / 2;
    const radius = (Math.max(width, height) * 0.8) / granularity;

    // Seed: 10 acute triangles around a decagon
    let triangles: RobinsonTri[] = [];
    for (let i = 0; i < 10; i++) {
      const a1 = (2 * Math.PI * i) / 10 - Math.PI / 2;
      const a2 = (2 * Math.PI * (i + 1)) / 10 - Math.PI / 2;
      const bx = cx + radius * Math.cos(a1);
      const by = cy + radius * Math.sin(a1);
      const ccx = cx + radius * Math.cos(a2);
      const ccy = cy + radius * Math.sin(a2);
      if (i % 2 === 0) {
        triangles.push({ type: ACUTE, ax: cx, ay: cy, bx, by, cx: ccx, cy: ccy });
      } else {
        triangles.push({ type: ACUTE, ax: cx, ay: cy, bx: ccx, by: ccy, cx: bx, cy: by });
      }
    }

    // Deflate
    for (let d = 0; d < deflations; d++) {
      const next: RobinsonTri[] = [];
      for (const tri of triangles) {
        next.push(...deflate(tri));
      }
      triangles = next;
      if (triangles.length > width * height) break;
    }

    // Draw
    for (const tri of triangles) {
      const minX = Math.min(tri.ax, tri.bx, tri.cx);
      const maxX = Math.max(tri.ax, tri.bx, tri.cx);
      const minY = Math.min(tri.ay, tri.by, tri.cy);
      const maxY = Math.max(tri.ay, tri.by, tri.cy);
      if (maxX < 0 || minX > width || maxY < 0 || minY > height) continue;

      const colorIdx = (tri.type * 3) % fgColors.length;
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
