import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Depth',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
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

// Danzer 7-fold: three isosceles triangle prototiles
// Types A, B, C with angles that are multiples of pi/7
const A = 0, B = 1, C = 2;

interface DTri {
  type: number;
  ax: number; ay: number;
  bx: number; by: number;
  cx: number; cy: number;
}

// 7th-root-of-unity angles
const PI7 = Math.PI / 7;
// Side length ratios for Danzer 7-fold tiles (approximate)
const r1 = 2 * Math.cos(PI7);       // ≈ 1.8019
const r2 = 2 * Math.cos(2 * PI7);   // ≈ 1.2470
const r3 = 2 * Math.cos(3 * PI7);   // ≈ 0.4450

function subdivide7(t: DTri): DTri[] {
  const { type, ax, ay, bx, by, cx, cy } = t;
  // Midpoints along edges weighted by 7-fold ratios
  // Simplified inflation: each type splits into 2-3 sub-triangles
  const midABx = ax + (bx - ax) * (r3 / (r3 + r2));
  const midABy = ay + (by - ay) * (r3 / (r3 + r2));
  const midACx = ax + (cx - ax) * (r3 / (r3 + r1));
  const midACy = ay + (cy - ay) * (r3 / (r3 + r1));

  if (type === A) {
    return [
      { type: B, ax, ay, bx: midABx, by: midABy, cx: midACx, cy: midACy },
      { type: C, ax: midABx, ay: midABy, bx, by, cx: midACx, cy: midACy },
      { type: A, ax: midACx, ay: midACy, bx, by, cx, cy },
    ];
  } else if (type === B) {
    const midBCx = bx + (cx - bx) * 0.5;
    const midBCy = by + (cy - by) * 0.5;
    return [
      { type: A, ax, ay, bx: midABx, by: midABy, cx: midBCx, cy: midBCy },
      { type: B, ax: midABx, ay: midABy, bx, by, cx: midBCx, cy: midBCy },
      { type: C, ax, ay, bx: midBCx, by: midBCy, cx, cy },
    ];
  } else {
    return [
      { type: A, ax, ay, bx: midABx, by: midABy, cx, cy },
      { type: B, ax: midABx, ay: midABy, bx, by, cx, cy },
    ];
  }
}

// scheme-mode: indexed
export const danzerSevenfold: PatternGenerator = {
  name: 'danzer-sevenfold',
  displayName: 'Danzer Sevenfold Tiling',
  description:
    'A rare aperiodic arrangement of three isosceles triangles whose angles are multiples of a seventh-turn, producing a sevenfold rosette that never quite repeats.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const depth = getParam(options, paramDefs, 'depth');

    const cx = width / 2;
    const cy = height / 2;
    const radius = (Math.max(width, height) * 0.75) / granularity;

    // Seed: 7-fold rosette of type-A triangles
    let triangles: DTri[] = [];
    for (let i = 0; i < 7; i++) {
      const a1 = (2 * Math.PI * i) / 7 - Math.PI / 2;
      const a2 = (2 * Math.PI * (i + 1)) / 7 - Math.PI / 2;
      triangles.push({
        type: i % 3,
        ax: cx,
        ay: cy,
        bx: cx + radius * Math.cos(a1),
        by: cy + radius * Math.sin(a1),
        cx: cx + radius * Math.cos(a2),
        cy: cy + radius * Math.sin(a2),
      });
    }

    for (let d = 0; d < depth; d++) {
      const next: DTri[] = [];
      for (const tri of triangles) {
        next.push(...subdivide7(tri));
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

      const colorIdx = tri.type % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];
      ctx.beginPath();
      ctx.moveTo(tri.ax, tri.ay);
      ctx.lineTo(tri.bx, tri.by);
      ctx.lineTo(tri.cx, tri.cy);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = fgColors[(colorIdx + 1) % fgColors.length];
      ctx.lineWidth = 0.5;
      ctx.stroke();
    }
  },
};
