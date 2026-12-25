import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Depth',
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

interface Triangle {
  ax: number; ay: number;
  bx: number; by: number;
  cx: number; cy: number;
  depth: number;
}

function pinwheelSubdivide(t: Triangle): Triangle[] {
  // Conway–Radin pinwheel: right triangle (1, 2, sqrt(5)) subdivides into 5 copies
  const { ax, ay, bx, by, cx, cy, depth } = t;
  const nd = depth - 1;

  // Midpoints for the 1-2-sqrt(5) triangle subdivision
  // A is the right-angle corner, B is opposite the short leg, C is hypotenuse end
  // Sub-division: 5 sub-triangles similar to the original
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  // Point 1/5 along AB
  const p1x = ax + (bx - ax) / 5;
  const p1y = ay + (by - ay) / 5;
  // Point 2/5 along AB
  const p2x = ax + 2 * (bx - ax) / 5;
  const p2y = ay + 2 * (by - ay) / 5;
  // Point on BC
  const p3x = bx + (cx - bx) / 5;
  const p3y = by + (cy - by) / 5;

  return [
    { ax, ay, bx: p1x, by: p1y, cx: p3x, cy: p3y, depth: nd },
    { ax: p1x, ay: p1y, bx: p2x, by: p2y, cx: p3x, cy: p3y, depth: nd },
    { ax: p2x, ay: p2y, bx, by, cx: p3x, cy: p3y, depth: nd },
    { ax: p3x, ay: p3y, bx, by, cx, cy, depth: nd },
    { ax: mx, ay: my, bx: p2x, by: p2y, cx: p3x, cy: p3y, depth: nd },
  ];
}

// scheme-mode: indexed
export const pinwheelSubstitution: PatternGenerator = {
  name: 'pinwheel-substitution',
  displayName: 'Pinwheel Substitution',
  description:
    'Right triangles each carved into five smaller copies tilted by arctangent-two, so tiles appear at infinitely many irrational angles spinning around shared hypotenuses.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const depth = getParam(options, paramDefs, 'depth');

    // Initial right triangle covering the canvas
    const size = Math.max(width, height) * 1.2 / granularity;
    const offX = (width - size) / 2;
    const offY = (height - size * 0.5) / 2;

    let triangles: Triangle[] = [
      { ax: offX, ay: offY + size * 0.5, bx: offX + size, by: offY + size * 0.5, cx: offX, cy: offY, depth },
      { ax: offX + size, ay: offY, bx: offX, by: offY, cx: offX + size, cy: offY + size * 0.5, depth },
    ];

    // Subdivide
    for (let d = 0; d < depth; d++) {
      const next: Triangle[] = [];
      for (const tri of triangles) {
        if (tri.depth > 0) {
          next.push(...pinwheelSubdivide(tri));
        } else {
          next.push(tri);
        }
      }
      triangles = next;
      if (triangles.length > width * height) break;
    }

    // Draw triangles colored by initial depth
    for (const tri of triangles) {
      // Skip offscreen
      const minX = Math.min(tri.ax, tri.bx, tri.cx);
      const maxX = Math.max(tri.ax, tri.bx, tri.cx);
      const minY = Math.min(tri.ay, tri.by, tri.cy);
      const maxY = Math.max(tri.ay, tri.by, tri.cy);
      if (maxX < 0 || minX > width || maxY < 0 || minY > height) continue;

      const colorIdx = ((depth - tri.depth) * 2) % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];
      ctx.beginPath();
      ctx.moveTo(tri.ax, tri.ay);
      ctx.lineTo(tri.bx, tri.by);
      ctx.lineTo(tri.cx, tri.cy);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = fgColors[(colorIdx + 1) % fgColors.length];
      ctx.lineWidth = Math.max(0.3, 0.5);
      ctx.stroke();
    }
  },
};
