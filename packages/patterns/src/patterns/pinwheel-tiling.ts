import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // Recursion-subdivision depth: an element-count semantic whose key misses
    // the needle list → heuristic 'stepped'. Pin 'structural' for parity with
    // penrose 'subdivisions' (re-seeds the tiling layout).
    key: 'depth',
    label: 'Subdivision Depth',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
    modulationProfile: 'structural',
  },
  {
    key: 'outline',
    label: 'Outline',
    type: 'toggle',
    defaultValue: 1,
  },
  granularityParam(),
  // [rng-choice] Once-per-render starting color index for tile color cycling (pgen#2460).
  colorOffsetParam(),
  // [hardcoded-const] Canvas margin ratio around the two seed triangles (pgen#2460).
  { type: 'slider', key: 'marginRatio', label: 'Margin', min: 0, max: 0.15, step: 0.01, defaultValue: 0.04, advanced: true },
];

const MAX_DEPTH = 6;

type Pt = [number, number];
// A pinwheel tile is an ordered (1,2,√5) right triangle [R, L, S]:
//   R = right-angle vertex, L = far end of the long (length-2) leg,
//   S = far end of the short (length-1) leg; hypotenuse runs L→S.
type Tri = [Pt, Pt, Pt];

function mid(p: Pt, q: Pt): Pt {
  return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
}

/** Foot of the perpendicular from point P onto the line through U and V. */
function foot(p: Pt, u: Pt, v: Pt): Pt {
  const dx = v[0] - u[0];
  const dy = v[1] - u[1];
  const t = ((p[0] - u[0]) * dx + (p[1] - u[1]) * dy) / (dx * dx + dy * dy);
  return [u[0] + dx * t, u[1] + dy * t];
}

/**
 * Conway–Radin pinwheel substitution: split a (1,2,√5) right triangle into
 * 5 similar copies (each scaled by 1/√5). Construction verified to partition
 * the parent exactly (5 equal-area, 1:2:√5 children, gap- and overlap-free).
 * Subdivision points: M=mid(R,L), P=foot(R onto hyp L→S), Q=mid(L,P), G=mid(R,P).
 * Children re-ordered as [R, L, S] so the recursion is well-defined.
 */
function subdivide(tri: Tri): Tri[] {
  const [r, l, s] = tri;
  const m = mid(r, l);
  const p = foot(r, l, s);
  const q = mid(l, p);
  const g = mid(r, p);
  return [
    [q, l, m],
    [q, p, m],
    [g, m, p],
    [g, m, r],
    [p, r, s],
  ];
}

// scheme-mode: semantic — bg fill + pinwheel right-triangle tiles colored from fg pool
export const pinwheelTiling: PatternGenerator = {
  name: 'pinwheel-tiling',
  displayName: 'Pinwheel Tiling',
  description: 'Right triangles repeatedly split into five smaller copies, fanning out at endless tilted angles in a swirling pinwheel mosaic',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const marginRatio = getParam(options, paramDefs, 'marginRatio');

    const depth = Math.max(1, Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))));

    // Seed an actual (1,2,√5) right triangle scaled to fill the canvas: long
    // leg (length 2) along the wider axis. Two mirrored copies cover the
    // rectangle so the whole canvas paints.
    const margin = Math.min(width, height) * marginRatio;
    const w = width - 2 * margin;
    const h = height - 2 * margin;
    const x0 = margin;
    const y0 = margin;
    const x1 = margin + w;
    const y1 = margin + h;

    // Right angle at (x1,y0); long leg to (x0,y0); short leg to (x1,y1).
    const seedA: Tri = [
      [x1, y0],
      [x0, y0],
      [x1, y1],
    ];
    // Mirrored complementary triangle to fill the opposite corner.
    const seedB: Tri = [
      [x0, y1],
      [x1, y1],
      [x0, y0],
    ];

    let tris: Tri[] = [seedA, seedB];
    for (let d = 0; d < depth; d++) {
      const next: Tri[] = [];
      for (const tri of tris) next.push(...subdivide(tri));
      tris = next;
    }

    ctx.lineWidth = Math.max(0.3, 0.8 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    // Starting color index — driven by colorOffset param (pgen#2460: exposed as select, seedRandomize:true).
    let colorIdx = getParam(options, paramDefs, 'colorOffset');

    for (const tri of tris) {
      const color = fgColors[colorIdx % fgColors.length];
      colorIdx++;
      ctx.beginPath();
      ctx.moveTo(tri[0][0], tri[0][1]);
      ctx.lineTo(tri[1][0], tri[1][1]);
      ctx.lineTo(tri[2][0], tri[2][1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (outline) {
        ctx.strokeStyle = fgColors[(colorIdx + 1) % fgColors.length];
        ctx.stroke();
      }
    }
  },
};
