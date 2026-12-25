import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

/**
 * Legal Schläfli pairs {p,q}: p-gons, q meeting at each vertex. The tiling is
 * hyperbolic (rather than Euclidean or spherical) exactly when 1/p + 1/q < 1/2,
 * which is also the condition making CIRCUMRADIUS_NUM below positive.
 */
const TILINGS: readonly (readonly [number, number])[] = [
  [4, 5],
  [4, 6],
  [5, 4],
  [6, 4],
  [3, 7],
  [5, 5],
];

/** Cell centres closer than this to the rim are dropped — they are sub-pixel and unbounded in count. */
const RIM_REJECT = 0.995;
/** Hard workload ceiling; the |z| > RIM_REJECT cutoff normally binds first (~400–1000 cells). */
const MAX_CELLS = 4000;
/**
 * BFS ring ceiling — a safety belt only. The binding workload limits are RIM_REJECT and
 * MAX_CELLS, which cut the search off for every tiling long before this: measured, five of
 * the six exhaust (the whole frontier rejected past the rim) by depth 9, and the slowest,
 * {3,7}, reaches the rim at depth 15 with 2821 cells — still under MAX_CELLS and rendering
 * in tens of ms. Deliberately above the planning estimate of 9 (which the sub-issue quoted
 * as a cell-count bound, "keeps cell count in the low thousands"): capping at 9 leaves
 * {3,7} at |z| ~= 0.977 with a full ring still incoming, a scalloped frontier short of the
 * rim rather than the intended circle limit. Not a user param — its only good value is
 * "high enough that the rim, not an arbitrary ring count, ends the figure."
 */
const MAX_DEPTH = 18;
/** Edge width is quoted at this disk radius so visual weight holds across canvas sizes. */
const REFERENCE_RADIUS = 300;
/** Below this the geodesic through z1,z2 passes through the origin — its "circle" is a diameter. */
const COLLINEAR_EPS = 1e-9;

type Cx = { re: number; im: number };

/** A disk Möbius map as an SU(1,1) matrix [[a, b], [conj(b), conj(a)]] with |a|^2 - |b|^2 = 1. */
type Su11 = { a: Cx; b: Cx };

const cAdd = (u: Cx, v: Cx): Cx => ({ re: u.re + v.re, im: u.im + v.im });
const cMul = (u: Cx, v: Cx): Cx => ({
  re: u.re * v.re - u.im * v.im,
  im: u.re * v.im + u.im * v.re,
});
const cConj = (u: Cx): Cx => ({ re: u.re, im: -u.im });
const cAbs2 = (u: Cx): number => u.re * u.re + u.im * u.im;

function cDiv(u: Cx, v: Cx): Cx {
  const d = cAbs2(v);
  return { re: (u.re * v.re + u.im * v.im) / d, im: (u.im * v.re - u.re * v.im) / d };
}

function acosh(x: number): number {
  return Math.log(x + Math.sqrt(x * x - 1));
}

/** Matrix product — composition of the two Möbius maps. */
function mMul(m: Su11, n: Su11): Su11 {
  return {
    a: cAdd(cMul(m.a, n.a), cMul(m.b, cConj(n.b))),
    b: cAdd(cMul(m.a, n.b), cMul(m.b, cConj(n.a))),
  };
}

/**
 * Rescale back onto |a|^2 - |b|^2 = 1. Words in the group reach entries of order
 * e^(depth*d/2), so without this the determinant drifts and deep cells detach from
 * the lattice.
 */
function mNorm(m: Su11): Su11 {
  const s = Math.sqrt(cAbs2(m.a) - cAbs2(m.b));
  return { a: { re: m.a.re / s, im: m.a.im / s }, b: { re: m.b.re / s, im: m.b.im / s } };
}

/** z -> (a*z + b) / (conj(b)*z + conj(a)) */
function mApply(m: Su11, z: Cx): Cx {
  return cDiv(cAdd(cMul(m.a, z), m.b), cAdd(cMul(cConj(m.b), z), cConj(m.a)));
}

const IDENTITY: Su11 = { a: { re: 1, im: 0 }, b: { re: 0, im: 0 } };

/** Rotation by t about the disk centre. */
const mRot = (t: number): Su11 => ({ a: { re: Math.cos(t / 2), im: Math.sin(t / 2) }, b: { re: 0, im: 0 } });

/** Hyperbolic translation along the real axis by distance d. */
const mTrans = (d: number): Su11 => ({
  a: { re: Math.cosh(d / 2), im: 0 },
  b: { re: Math.sinh(d / 2), im: 0 },
});

const paramDefs: ParamDef[] = [
  {
    type: 'select',
    key: 'tiling',
    label: 'Schläfli {p,q}',
    options: [
      { value: 0, label: '{4,5} squares, 5/vertex' },
      { value: 1, label: '{4,6} squares, 6/vertex' },
      { value: 2, label: '{5,4} pentagons, 4/vertex' },
      { value: 3, label: '{6,4} hexagons, 4/vertex' },
      { value: 4, label: '{3,7} triangles, 7/vertex' },
      { value: 5, label: '{5,5} pentagons, 5/vertex' },
    ],
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'edgeWidth',
    label: 'Geodesic Width',
    min: 0,
    max: 6,
    step: 0.25,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'cellFill',
    label: 'Cell Tint',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
  },
  {
    type: 'slider',
    key: 'rotation',
    label: 'Disk Rotation',
    min: 0,
    max: 360,
    step: 1,
    defaultValue: 0,
  },
  {
    // Nudges the disk off the canvas centre — mostly of interest at granularity > 1,
    // where the rim leaves the frame and the visible slice becomes selectable.
    type: 'slider',
    key: 'diskOffset',
    label: 'Disk Offset',
    min: 0,
    max: 0.25,
    step: 0.01,
    defaultValue: 0,
    advanced: true,
  },
  colorOffsetParam(),
  // Deliberately narrower than the canonical 0.2–5 range. Granularity scales the disk
  // radius, which is the ONLY scale knob this geometry has — hyperbolic space admits no
  // similarity transformation, so cells cannot be resized within a fixed disk. The rim
  // accumulation must stay on-canvas or the pattern degenerates into an ordinary curved
  // lattice: measured, the rim leaves the frame past ~1.5, and by 5 the whole canvas sits
  // inside the single central cell and renders blank. 0.7–1.4 spans medallion-with-margin
  // to fills-the-frame, and every value in it keeps the rim visible.
  granularityParam({ label: 'Disk Scale', min: 0.7, max: 1.4, step: 0.05 }),
];

/**
 * Hyperbolic Disk Lattice — a regular {p,q} tiling drawn in the Poincaré disk.
 *
 * Every cell is congruent in the hyperbolic metric, so as a Euclidean picture the
 * cells shrink without limit toward the rim and nest into an infinite accumulation
 * there. q cells meet at each vertex (q != 4 for most of the table), which is a
 * combinatorial property no warp of a square grid can reproduce. Edges are true
 * geodesics: circular arcs meeting the boundary circle at right angles.
 *
 * Construction: the tiling's symmetry group is generated by the p half-turns about
 * the fundamental cell's edge midpoints, carried as SU(1,1) matrices; a BFS over
 * words in those generators enumerates the cells, keyed by the image of the origin.
 */
// scheme-mode: semantic — bg + depth-indexed cell tints and geodesic rulings from fg pool
export const hyperbolicDiskLattice: PatternGenerator = {
  name: 'hyperbolic-disk-lattice',
  displayName: 'Hyperbolic Disk Lattice',
  description: 'Regular {p,q} tiling in the Poincaré disk — geodesic arcs nesting to the rim',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tilingIdx = getParam(options, paramDefs, 'tiling');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const cellFill = getParam(options, paramDefs, 'cellFill');
    const rotation = (getParam(options, paramDefs, 'rotation') * Math.PI) / 180;
    const diskOffset = getParam(options, paramDefs, 'diskOffset');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const [p, q] = TILINGS[Math.round(tilingIdx) % TILINGS.length];

    // Disk placement. Granularity scales the disk radius: > 1 pushes the rim off-canvas
    // and zooms into the lattice, < 1 floats the whole disk inside the frame.
    const radius = 0.5 * Math.min(width, height) * 1.02 * granularity;
    const jitterAngle = rand() * Math.PI * 2;
    const jitterMag = rand() * diskOffset;
    const originX = width / 2 + Math.cos(jitterAngle) * jitterMag * radius;
    const originY = height / 2 + Math.sin(jitterAngle) * jitterMag * radius;

    // Euclidean circumradius of the fundamental p-gon, = tanh(r_c/2) for
    // cosh(r_c) = cot(PI/p)*cot(PI/q). Positive exactly when 1/p + 1/q < 1/2.
    const circumradius = Math.sqrt(
      Math.cos(Math.PI / p + Math.PI / q) / Math.cos(Math.PI / p - Math.PI / q),
    );

    // Fundamental cell vertices, oriented so each edge midpoint lies on a generator
    // axis (angle 2*PI*k/p) — that alignment is what makes the generators below
    // carry the cell onto its edge-neighbours.
    const cellVerts: Cx[] = [];
    for (let k = 0; k < p; k++) {
      const t = Math.PI / p + (2 * Math.PI * k) / p;
      cellVerts.push({ re: circumradius * Math.cos(t), im: circumradius * Math.sin(t) });
    }

    // Face-adjacency generators. The element carrying a cell across an edge is the
    // HALF-TURN about that edge's midpoint, T(2*inradius) . rot(PI) — not the bare
    // translation T(2*inradius), which is only a symmetry of the tiling when p is
    // even (for odd p it generates a free group and the tiling never closes up).
    const inradius = acosh(Math.cos(Math.PI / q) / Math.sin(Math.PI / p));
    const halfTurn = mMul(mTrans(2 * inradius), mRot(Math.PI));
    const gens: Su11[] = [];
    for (let k = 0; k < p; k++) {
      const t = (2 * Math.PI * k) / p;
      gens.push(mNorm(mMul(mMul(mRot(t), halfTurn), mRot(-t))));
    }

    // BFS over the group, one ring of cells per level, keyed by the quantized image
    // of the origin. Levels are completed rather than cut mid-ring, so the figure
    // never ends on a ragged partial ring.
    const cells: { g: Su11; depth: number }[] = [{ g: IDENTITY, depth: 0 }];
    const seen = new Set<string>(['0,0']);
    let frontier: Su11[] = [IDENTITY];
    for (let depth = 1; depth <= MAX_DEPTH && cells.length < MAX_CELLS; depth++) {
      const next: Su11[] = [];
      for (const g of frontier) {
        for (const gen of gens) {
          const h = mNorm(mMul(g, gen));
          const centre = mApply(h, { re: 0, im: 0 });
          if (Math.hypot(centre.re, centre.im) > RIM_REJECT) continue;
          const key = `${Math.round(centre.re * 1e4)},${Math.round(centre.im * 1e4)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          next.push(h);
          cells.push({ g: h, depth });
        }
      }
      if (next.length === 0) break;
      frontier = next;
    }

    // Disk -> screen. Rotation + uniform scale + translation is conformal, so circles
    // stay circles and the geodesic centres/radii computed in disk space map through
    // unchanged (centre through the same map, radius scaled by `radius`).
    const cosT = Math.cos(rotation);
    const sinT = Math.sin(rotation);
    const screenX = (z: Cx): number => originX + (z.re * cosT - z.im * sinT) * radius;
    const screenY = (z: Cx): number => originY + (z.re * sinT + z.im * cosT) * radius;

    /** Append the geodesic z1 -> z2 to the current path, assuming z1 is the current point. */
    const traceGeodesic = (z1: Cx, z2: Cx): void => {
      // Circle through z1,z2 orthogonal to the unit circle: solving
      // 2*Re(conj(c)*z) = 1 + |z|^2 at both points gives
      //   c = (z2*(1+|z1|^2) - z1*(1+|z2|^2)) / (conj(z1)*z2 - z1*conj(z2))
      // whose denominator 2i*Im(conj(z1)*z2) vanishes iff z1,z2,0 are collinear.
      const cross = z1.re * z2.im - z1.im * z2.re;
      if (Math.abs(cross) < COLLINEAR_EPS) {
        ctx.lineTo(screenX(z2), screenY(z2));
        return;
      }
      const s1 = 1 + cAbs2(z1);
      const s2 = 1 + cAbs2(z2);
      const centre: Cx = {
        re: (z1.im * s2 - z2.im * s1) / (-2 * cross),
        im: (z2.re * s1 - z1.re * s2) / (-2 * cross),
      };
      const rho2 = cAbs2(centre) - 1;
      if (rho2 <= 0) {
        ctx.lineTo(screenX(z2), screenY(z2));
        return;
      }
      const cxs = screenX(centre);
      const cys = screenY(centre);
      const a1 = Math.atan2(screenY(z1) - cys, screenX(z1) - cxs);
      const a2 = Math.atan2(screenY(z2) - cys, screenX(z2) - cxs);
      // Both endpoints are inside the disk, so the arc that stays inside is the minor one.
      let sweep = a2 - a1;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      while (sweep < -Math.PI) sweep += 2 * Math.PI;
      ctx.arc(cxs, cys, Math.sqrt(rho2) * radius, a1, a2, sweep < 0);
    };

    ctx.save();
    ctx.beginPath();
    ctx.arc(originX, originY, radius, 0, Math.PI * 2);
    ctx.clip();

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // With no cell tint the geodesics ARE the drawing, so they must be stroked in a
    // foreground colour (a pure line-art circle limit) rather than the invisible bg —
    // and always drawn, so a seed that lands cellFill and edgeWidth both near zero can
    // never paint a blank disk. With tint on, the rulings stay bg so they read as gaps
    // between the coloured faces.
    const lineArt = cellFill <= 0;
    const effEdgeWidth = lineArt ? Math.max(edgeWidth, 1) : edgeWidth;
    const widthScale = (effEdgeWidth * radius) / REFERENCE_RADIUS;

    for (const { g, depth } of cells) {
      const verts = cellVerts.map((v) => mApply(g, v));

      if (cellFill > 0) {
        ctx.beginPath();
        ctx.moveTo(screenX(verts[0]), screenY(verts[0]));
        for (let i = 0; i < p; i++) traceGeodesic(verts[i], verts[(i + 1) % p]);
        ctx.closePath();
        ctx.fillStyle = withAlpha(fgColors[(depth + colorOffset) % fgColors.length], cellFill);
        ctx.fill();
      }

      if (widthScale <= 0) continue;
      ctx.strokeStyle = lineArt ? fgColors[(depth + colorOffset) % fgColors.length] : bg;
      for (let i = 0; i < p; i++) {
        const z1 = verts[i];
        const z2 = verts[(i + 1) % p];
        // Conformal factor at the edge midpoint: hyperbolically-equal rulings appear
        // thinner the nearer the rim, which is what sells the cells as congruent.
        const mid: Cx = { re: (z1.re + z2.re) / 2, im: (z1.im + z2.im) / 2 };
        const w = widthScale * (1 - cAbs2(mid));
        ctx.lineWidth = Math.max(0.4, w);
        ctx.beginPath();
        ctx.moveTo(screenX(z1), screenY(z1));
        traceGeodesic(z1, z2);
        ctx.stroke();
      }
    }

    ctx.restore();
  },
};
