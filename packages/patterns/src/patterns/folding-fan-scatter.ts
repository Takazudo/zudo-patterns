import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fanSize', label: 'Fan Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'openness', label: 'Openness', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'painting', label: 'Painting', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = () => void;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function paint(ctx: Ctx, color: string, draw: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

function clipped(ctx: Ctx, outline: Trace, draw: Trace) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

/** Filled shape with a gap line around it, so neighbours of one colour stay apart. */
function cut(ctx: Ctx, color: string, gap: string, draw: Trace, width = 0.045) {
  stroke(ctx, gap, width, draw);
  paint(ctx, color, draw);
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => ctx.arc(x, y, r, 0, TAU));
}

/** [x, y], or [x, y, 1] for a sharp corner. */
type Knot = readonly [number, number, 1?];

/** Closed curve through the knots. Curves break at corners. */
function spline(ctx: Ctx, knots: readonly Knot[]) {
  const count = knots.length;
  ctx.moveTo(knots[0][0], knots[0][1]);
  for (let i = 0; i < count; i++) {
    const [a, b] = [knots[i], knots[(i + 1) % count]];
    const [before, after] = [knots[(i - 1 + count) % count], knots[(i + 2) % count]];
    const [ax, ay] = a[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(b[0] - before[0]) / 6, (b[1] - before[1]) / 6];
    const [bx, by] = b[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(after[0] - a[0]) / 6, (after[1] - a[1]) / 6];
    ctx.bezierCurveTo(a[0] + ax, a[1] + ay, b[0] - bx, b[1] - by, b[0], b[1]);
  }
  ctx.closePath();
}
/**
 * One of `kinds` numbers for every motif, so that close neighbours differ. A motif
 * looks only at its neighbours, so the layout has to reach past the canvas.
 */
function spreadKinds(items: readonly { x: number; y: number; r: number; roll: number; order: number }[], kinds: number): number[] {
  const wish = items.map(({ roll }) => Math.min(kinds - 1, Math.floor(roll * kinds)));
  return items.map((item, i) => {
    const near = items.flatMap((other, j) =>
      j !== i && Math.hypot(other.x - item.x, other.y - item.y) < (item.r + other.r) * 1.75 ? [j] : [],
    );
    if (!near.some((j) => wish[j] === wish[i] && items[j].order < item.order)) return wish[i];
    const taken = new Set(near.map((j) => wish[j]));
    for (let step = 1; step < kinds; step++) {
      const next = (wish[i] + step) % kinds;
      if (!taken.has(next)) return next;
    }
    return wish[i];
  });
}

// ── A leaf of paper in folds ────────────────────────────────────────────────

const INNER = 0.43;

interface Leaf {
  ctx: Ctx;
  /** Pixels in one fan radius. */
  px: number;
  spread: number;
  folds: number;
  ground: Tone;
  a: Tone;
  b: Tone;
  c: Tone;
  green: Tone;
  light: string;
  dark: string;
}

/** Where a point of the flat picture lands once the paper is folded: every other crease is nearer. */
function bend({ spread, folds }: Leaf, x: number, y: number): [number, number] {
  const place = (Math.atan2(x, -y) / spread + 0.5) * folds;
  const zig = Math.abs((((place % 2) + 2) % 2) - 1);
  const pull = 1 - 0.042 * zig;
  return [x * pull, y * pull];
}

/** Smooth curve through the knots, as points. Curves break at corners. */
function curvePoints(knots: readonly Knot[], closed: boolean, steps: number): [number, number][] {
  const count = knots.length;
  const at = (i: number) => (closed ? knots[(i + count) % count] : knots[Math.max(0, Math.min(count - 1, i))]);
  const points: [number, number][] = [];
  for (let i = 0; i < (closed ? count : count - 1); i++) {
    const [a, b, before, after] = [at(i), at(i + 1), at(i - 1), at(i + 2)];
    const slope = (p: Knot, q: Knot, share: number) => [(q[0] - p[0]) * share, (q[1] - p[1]) * share];
    const [ax, ay] = a[2] ? slope(a, b, 1) : slope(before, b, 0.5);
    const [bx, by] = b[2] ? slope(a, b, 1) : slope(a, after, 0.5);
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const [h0, h1, h2, h3] = [2 * t ** 3 - 3 * t * t + 1, t ** 3 - 2 * t * t + t, 3 * t * t - 2 * t ** 3, t ** 3 - t * t];
      points.push([h0 * a[0] + h1 * ax + h2 * b[0] + h3 * bx, h0 * a[1] + h1 * ay + h2 * b[1] + h3 * by]);
    }
  }
  if (!closed) points.push([at(count - 1)[0], at(count - 1)[1]]);
  return points;
}

const stepsOf = (leaf: Leaf) => (leaf.px > 100 ? 7 : leaf.px > 50 ? 5 : 3);

function traceBent(leaf: Leaf, points: readonly (readonly [number, number])[], closed: boolean) {
  points.forEach(([x, y], i) => {
    const [bx, by] = bend(leaf, x, y);
    if (i) leaf.ctx.lineTo(bx, by);
    else leaf.ctx.moveTo(bx, by);
  });
  if (closed) leaf.ctx.closePath();
}

const shape = (leaf: Leaf, color: string, knots: readonly Knot[]) =>
  paint(leaf.ctx, color, () => traceBent(leaf, curvePoints(knots, true, stepsOf(leaf)), true));

const line = (leaf: Leaf, color: string, width: number, knots: readonly Knot[]) => {
  if (width * leaf.px < 0.45) return;
  stroke(leaf.ctx, color, Math.max(width, 1 / leaf.px), () => traceBent(leaf, curvePoints(knots, false, stepsOf(leaf)), false));
};

const spot = (leaf: Leaf, color: string, x: number, y: number, r: number, ry = r) => {
  if (r * leaf.px < 0.6) return;
  const count = r > 0.12 ? 40 : r > 0.03 ? 14 : 7;
  const ring = Array.from({ length: count }, (_, i): [number, number] => [x + Math.cos((i / count) * TAU) * r, y + Math.sin((i / count) * TAU) * ry]);
  paint(leaf.ctx, color, () => traceBent(leaf, ring, true));
};

/** The same knots moved, turned and scaled. */
const placed = (knots: readonly Knot[], x: number, y: number, scale: number, turn = 0, flip = false): Knot[] => {
  const [cos, sin] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
  return knots.map(([kx, ky, corner]): Knot => {
    const mx = flip ? -kx : kx;
    return corner ? [x + mx * cos - ky * sin, y + mx * sin + ky * cos, 1] : [x + mx * cos - ky * sin, y + mx * sin + ky * cos];
  });
};

/** Bands of mist with round ends, stepped like stairs. */
function mist(leaf: Leaf, color: string, bars: readonly (readonly [number, number, number])[], height: number) {
  for (const [from, to, y] of bars) line(leaf, color, height, [[from, y], [(from + to) / 2, y], [to, y]]);
}

type Painting = (leaf: Leaf, side: number) => void;

// One breaker: a hollow body, its curling lip, and claws of foam along the lip
const BREAKER: readonly Knot[] = [[-0.95, 0.5, 1], [-0.72, 0.12], [-0.42, -0.24], [-0.02, -0.46], [0.36, -0.42], [0.56, -0.2], [0.54, 0.02, 1], [0.4, -0.12], [0.2, -0.14], [0.06, 0.02], [0.08, 0.24], [0.3, 0.4], [0.7, 0.5, 1]];

const waves: Painting = (leaf, side) => {
  spot(leaf, leaf.b.mid, side * 0.62, -0.7, 0.14);
  for (const [x, y, scale, tint] of [[0.56, -0.24, 0.5, leaf.c], [-0.34, -0.52, 0.86, leaf.a], [0.3, -0.2, 0.56, leaf.a]] as const) {
    const put = (knots: readonly Knot[]) => placed(knots, x * side, y, scale, 0, side < 0);
    const body = put(BREAKER);
    stroke(leaf.ctx, leaf.light, Math.max(0.045 * scale, 1.4 / leaf.px), () => traceBent(leaf, curvePoints(body, true, stepsOf(leaf)), true));
    shape(leaf, tint.mid, body);
    for (const k of [0.12, 0.24, 0.36]) {
      line(leaf, leaf.light, 0.02 * scale, put([[-0.86 + k * 1.5, 0.48], [-0.6 + k * 1.1, 0.12 + k * 0.1], [-0.34 + k * 0.7, -0.16 + k * 0.4], [0.0, -0.4 + k * 0.75], [0.28 - k * 0.3, -0.36 + k * 0.7]]));
    }
    for (const [fx, fy, r] of [[0.56, 0.05, 0.075], [0.6, -0.12, 0.085], [0.53, -0.3, 0.085], [0.38, -0.44, 0.08], [0.2, -0.48, 0.065], [0.42, -0.06, 0.06], [0.74, 0.0, 0.035], [0.72, -0.24, 0.04], [0.6, -0.46, 0.035], [0.66, 0.16, 0.03]]) {
      const [spotX, spotY] = put([[fx, fy]])[0];
      spot(leaf, leaf.light, spotX, spotY, r * scale);
    }
  }
  for (const [x, y, r] of [[-0.02, -0.86, 0.018], [0.1, -0.78, 0.024], [0.2, -0.88, 0.016]]) spot(leaf, leaf.light, x * side, y, r);
};

const PINE: readonly Knot[] = [[-0.5, 0.05], [-0.46, -0.1], [-0.33, -0.13], [-0.26, -0.24], [-0.1, -0.24], [0, -0.33], [0.13, -0.25], [0.28, -0.25], [0.35, -0.13], [0.48, -0.09], [0.5, 0.05], [0.3, 0.08], [0.1, 0.05], [-0.1, 0.09], [-0.3, 0.06]];

const pines: Painting = (leaf, side) => {
  spot(leaf, leaf.b.mid, side * 0.42, -0.78, 0.13);
  const flip = side < 0;
  const trunk: readonly Knot[] = [[-0.62, -0.1, 1], [-0.52, -0.34], [-0.28, -0.44], [-0.2, -0.6], [0.02, -0.7], [0.02, -0.82, 1], [0.08, -0.82, 1], [0.1, -0.66], [-0.1, -0.54], [-0.14, -0.4], [-0.36, -0.3], [-0.42, -0.1, 1]];
  shape(leaf, leaf.a.mid, placed(trunk, 0, 0, 1, 0, flip));
  for (const knots of [[[-0.2, -0.5], [0.2, -0.46], [0.5, -0.52]], [[-0.36, -0.42], [-0.6, -0.56], [-0.66, -0.62]]] as const) line(leaf, leaf.a.mid, 0.045, placed(knots, 0, 0, 1, 0, flip));
  for (const [x, y, scale, tint] of [[-0.64, -0.62, 0.52, 0], [0.52, -0.5, 0.56, 1], [0.12, -0.42, 0.36, 0], [-0.26, -0.78, 0.4, 1], [0.08, -0.84, 0.56, 0]] as const) {
    const crown = placed(PINE, x * side, y, scale, x * side * 0.5);
    const color = tint ? leaf.green.mid : leaf.green.deep;
    stroke(leaf.ctx, leaf.ground.mid, Math.max(0.026, 1.6 / leaf.px), () => traceBent(leaf, curvePoints(crown, true, stepsOf(leaf)), true));
    shape(leaf, color, crown);
    if (leaf.px > 60) {
      for (const nx of [-0.32, -0.11, 0.1, 0.32]) {
        for (const lean of [-0.12, 0, 0.12]) line(leaf, leaf.green.light, 0.009, placed([[nx, 0.02], [nx + lean, -0.15 + Math.abs(lean) * 0.5]], x * side, y, scale, x * side * 0.5));
      }
    }
  }
};

function crane(leaf: Leaf, x: number, y: number, scale: number, turn: number, flip: boolean) {
  const put = (knots: readonly Knot[]) => placed(knots, x, y, scale, turn, flip);
  const edge = contrastRatio(leaf.light, leaf.ground.mid) < 1.6 ? leaf.dark : leaf.ground.mid;
  const wing: readonly Knot[] = [[0.12, 0.02, 1], [0.12, -0.26], [0.0, -0.56], [-0.26, -0.86, 1], [-0.24, -0.66], [-0.4, -0.7, 1], [-0.34, -0.5], [-0.46, -0.46, 1], [-0.34, -0.3], [-0.38, -0.2, 1], [-0.22, 0.02, 1]];
  const farWing: readonly Knot[] = [[0.02, 0.0, 1], [0.2, -0.36], [0.54, -0.72, 1], [0.48, -0.5], [0.62, -0.5, 1], [0.5, -0.32], [0.56, -0.24, 1], [0.24, 0.02, 1]];
  const body: readonly Knot[] = [[-0.36, 0.1, 1], [-0.1, -0.05], [0.2, -0.04], [0.42, -0.06], [0.62, -0.16], [0.7, -0.17], [0.94, -0.12, 1], [0.7, -0.08], [0.58, -0.05], [0.34, 0.08], [0.06, 0.14]];
  const rim = (knots: readonly Knot[]) => stroke(leaf.ctx, edge, Math.max(0.05 * scale, 1.4 / leaf.px), () => traceBent(leaf, curvePoints(put(knots), true, stepsOf(leaf)), true));
  for (const legs of [0.03, 0.08]) line(leaf, leaf.dark, 0.024 * scale, put([[-0.26, legs], [-0.8, legs + 0.06]]));
  for (const part of [farWing, wing, body]) {
    rim(part);
    shape(leaf, leaf.light, put(part));
  }
  for (const [ax, ay, bx, by] of [[-0.05, -0.55, -0.24, -0.84], [-0.18, -0.48, -0.38, -0.69], [-0.2, -0.34, -0.44, -0.46], [-0.18, -0.2, -0.36, -0.21], [0.38, -0.5, 0.52, -0.7], [0.42, -0.4, 0.6, -0.5]]) line(leaf, leaf.dark, 0.07 * scale, put([[ax, ay], [bx, by]]));
  line(leaf, leaf.dark, 0.05 * scale, put([[0.36, 0.0], [0.56, -0.1]]));
  spot(leaf, leaf.b.mid, ...(put([[0.69, -0.17]])[0].slice(0, 2) as [number, number]), 0.05 * scale);
}

const cranes: Painting = (leaf, side) => {
  spot(leaf, leaf.a.mid, side * 0.3, -0.72, 0.2);
  mist(leaf, leaf.c.mid, [[-0.9 * side, -0.35 * side, -0.4], [-0.62 * side, -0.2 * side, -0.49], [0.24 * side, 0.86 * side, -0.36], [0.4 * side, 0.7 * side, -0.27]], 0.085);
  crane(leaf, side * -0.36, -0.66, 0.46, side * -0.18, side < 0);
  crane(leaf, side * 0.3, -0.6, 0.54, side * 0.06, side < 0);
};

const redSun: Painting = (leaf, side) => {
  spot(leaf, leaf.a.mid, side * 0.14, -0.7, 0.235);
  const bars = (list: readonly (readonly [number, number, number])[]) => list.map(([p, q, y]) => [p * side, q * side, y] as const);
  mist(leaf, leaf.c.mid, bars([[-0.9, -0.36, -0.42], [-0.66, -0.14, -0.51], [0.36, 0.94, -0.44], [0.5, 0.8, -0.36]]), 0.088);
  mist(leaf, leaf.light, bars([[-0.12, 0.42, -0.57], [0.02, 0.26, -0.49]]), 0.07);
  for (const [x, y] of [[-0.42, -0.8], [-0.3, -0.86], [-0.54, -0.72], [-0.26, -0.75]]) line(leaf, leaf.dark, 0.02, [[(x - 0.045) * side, y - 0.03], [(x - 0.015) * side, y - 0.03], [x * side, y + 0.005], [(x + 0.015) * side, y - 0.03], [(x + 0.045) * side, y - 0.03]]);
};

/** Five petals with a notch, seen from above. */
function blossom(leaf: Leaf, petal: string, heart: string, x: number, y: number, r: number, turn: number) {
  for (let i = 0; i < 5; i++) {
    const knots: readonly Knot[] = [[0, -0.05, 1], [-0.42, -0.5], [-0.3, -0.92], [0, -0.8, 1], [0.3, -0.92], [0.42, -0.5]];
    const put = placed(knots, x, y, r, turn + (i / 5) * TAU);
    shape(leaf, petal, put);
    if (r * leaf.px > 11) line(leaf, leaf.ground.mid, 0.007, [[x, y], put[1]]);
  }
  spot(leaf, heart, x, y, r * 0.2);
}

const cherryBranch: Painting = (leaf, side) => {
  const flip = side < 0;
  shape(leaf, leaf.dark, placed([[-0.98, -0.4, 1], [-0.6, -0.55], [-0.2, -0.56], [0.2, -0.72], [0.66, -0.7, 1], [0.24, -0.66], [-0.14, -0.49], [-0.56, -0.46], [-0.94, -0.28, 1]], 0, 0, 1, 0, flip));
  for (const twig of [[[-0.5, -0.5], [-0.36, -0.72], [-0.3, -0.88]], [[-0.1, -0.53], [0.12, -0.42], [0.36, -0.42]], [[0.2, -0.7], [0.3, -0.84], [0.34, -0.92]]] as const) line(leaf, leaf.dark, 0.026, placed(twig, 0, 0, 1, 0, flip));
  const petal = contrastRatio(leaf.light, leaf.ground.mid) >= 1.5 ? leaf.light : leaf.a.mid;
  for (const [x, y, r, other] of [[-0.68, -0.6, 0.14, 0], [-0.34, -0.8, 0.13, 1], [-0.42, -0.42, 0.12, 0], [-0.08, -0.62, 0.16, 1], [0.16, -0.42, 0.13, 0], [0.3, -0.8, 0.14, 0], [0.46, -0.6, 0.14, 1], [0.68, -0.68, 0.11, 0]]) {
    blossom(leaf, other ? leaf.a.mid : petal, other ? leaf.c.mid : leaf.b.mid, x * side, y, r, x * 5);
  }
  for (const [x, y] of [[-0.2, -0.36], [0.02, -0.86], [0.62, -0.46], [0.44, -0.36], [-0.56, -0.32]]) shape(leaf, leaf.a.light, placed([[0, 0.05, 1], [-0.03, -0.01], [0, -0.05], [0.03, -0.01]], x * side, y, 1, x * 7));
};

const MAPLE: readonly Knot[] = Array.from({ length: 14 }, (_, i): Knot => {
  const angle = (i / 14) * TAU;
  const reach = i % 2 ? 0.36 : [1, 0.92, 0.8, 0.5, 0.5, 0.8, 0.92][i / 2];
  return [Math.sin(angle) * reach, -Math.cos(angle) * reach, 1];
});

const mapleStream: Painting = (leaf, side) => {
  const flow = (offset: number, color: string, width: number) =>
    line(leaf, color, width, [[-1.0, -0.62 + offset], [-0.6, -0.72 + offset], [-0.24, -0.5 + offset], [0.14, -0.4 + offset], [0.46, -0.6 + offset], [0.94, -0.5 + offset]].map(([x, y]): Knot => [x * side, y]));
  flow(0.02, leaf.c.mid, 0.3);
  for (const offset of [-0.09, -0.03, 0.03, 0.09, 0.15]) flow(offset, leaf.light, 0.014);
  const tints = [leaf.a, leaf.b, leaf.a, leaf.b, leaf.a, leaf.b, leaf.a];
  [[-0.66, -0.56, 0.14], [-0.4, -0.78, 0.17], [-0.12, -0.5, 0.19], [0.16, -0.82, 0.15], [0.32, -0.46, 0.15], [0.56, -0.7, 0.18], [0.02, -0.3, 0.1]].forEach(([x, y, r], i) => {
    const turn = i * 1.7;
    line(leaf, tints[i].deep, 0.016, placed([[0, 0.3], [0.08, 0.95]], x * side, y, r, turn));
    const outline = placed(MAPLE, x * side, y, r, turn);
    stroke(leaf.ctx, leaf.ground.mid, Math.max(0.018, 1.2 / leaf.px), () => traceBent(leaf, curvePoints(outline, true, 2), true));
    paint(leaf.ctx, tints[i].mid, () => traceBent(leaf, curvePoints(outline, true, 2), true));
    if (leaf.px > 70) for (const k of [0, 2, 4, 10, 12]) line(leaf, tints[i].deep, 0.008, [[x * side, y], [mix(x * side, outline[k][0], 0.7), mix(y, outline[k][1], 0.7)]]);
  });
};

const mountain: Painting = (leaf, side) => {
  spot(leaf, leaf.b.mid, side * -0.5, -0.74, 0.12);
  const m = (knots: readonly Knot[]) => knots.map(([x, y, corner]): Knot => (corner ? [x * side + 0.08 * side, y, 1] : [x * side + 0.08 * side, y]));
  shape(leaf, leaf.a.mid, m([[-0.86, -0.3, 1], [-0.44, -0.52], [-0.1, -0.88, 1], [0.0, -0.85, 1], [0.1, -0.88, 1], [0.42, -0.54], [0.86, -0.3, 1]]));
  shape(leaf, leaf.light, m([[-0.27, -0.7], [-0.1, -0.88, 1], [0.0, -0.85, 1], [0.1, -0.88, 1], [0.27, -0.7], [0.3, -0.6, 1], [0.18, -0.66, 1], [0.11, -0.54, 1], [0.02, -0.66, 1], [-0.08, -0.52, 1], [-0.15, -0.66, 1], [-0.31, -0.58, 1]]));
  mist(leaf, leaf.c.mid, ([[-0.98, -0.32, -0.46], [-0.7, 0.04, -0.37], [0.2, 0.9, -0.42], [0.44, 0.94, -0.51], [-0.1, 0.62, -0.33]] as const).map(([p, q, y]) => [p * side, q * side, y] as const), 0.09);
  for (const [x, y, r] of [[-0.42, -0.24, 0.3], [-0.24, -0.28, 0.24], [0.34, -0.24, 0.32], [0.14, -0.26, 0.2]]) shape(leaf, leaf.green.mid, placed(PINE, x * side, y, r));
};

const chrysanthemums: Painting = (leaf, side) => {
  for (const [x, y, r, turn] of [[-0.24, -0.44, 0.2, 2.2], [0.24, -0.92, 0.18, 0.4], [0.72, -0.38, 0.2, 1.7], [-0.78, -0.42, 0.18, 2.8], [0.2, -0.36, 0.16, 3]]) {
    const frond: readonly Knot[] = [[0, 0.9, 1], [-0.3, 0.5], [-0.62, 0.34, 1], [-0.3, 0.1], [-0.52, -0.32, 1], [-0.14, -0.3], [0, -0.95, 1], [0.14, -0.3], [0.52, -0.32, 1], [0.3, 0.1], [0.62, 0.34, 1], [0.3, 0.5]];
    shape(leaf, leaf.green.mid, placed(frond, x * side, y, r, turn * side));
  }
  for (const [x, y, r, which] of [[-0.52, -0.68, 0.26, 0], [0.08, -0.62, 0.3, 1], [0.6, -0.66, 0.24, 0], [-0.12, -0.92, 0.13, 2], [0.42, -0.38, 0.14, 2], [-0.5, -0.32, 0.13, 1]]) {
    const tint = [leaf.a, leaf.b, leaf.c][which];
    for (const [ring, count, color] of [[1, 16, tint.mid], [0.66, 12, tint.light], [0.36, 8, tint.mid]] as const) {
      for (let i = 0; i < count; i++) {
        const petal = placed([[0, -0.2, 1], [-0.17, -0.7], [0, -1], [0.17, -0.7]], x * side, y, r * ring, ((i + ring) / count) * TAU);
        if (ring === 1 || leaf.px > 60) {
          stroke(leaf.ctx, tint.deep, Math.max(0.008, 0.7 / leaf.px), () => traceBent(leaf, curvePoints(petal, true, 3), true));
          paint(leaf.ctx, color, () => traceBent(leaf, curvePoints(petal, true, 3), true));
        }
      }
    }
    spot(leaf, leaf.light, x * side, y, r * 0.15);
  }
};

const bamboo: Painting = (leaf, side) => {
  spot(leaf, leaf.b.mid, side * 0.34, -0.72, 0.18);
  for (const [x, width, tint] of [[-0.62, 0.085, 1], [-0.34, 0.12, 0], [0.12, 0.09, 1], [0.7, 0.1, 0]] as const) {
    const lean = x * 0.55;
    const [foot, head] = [[x * 0.4 * side, -0.2], [(x + lean * 0.35) * side, -1.04]];
    const color = tint ? leaf.green.mid : leaf.green.deep;
    line(leaf, color, width, [[foot[0], foot[1]], [head[0], head[1]]]);
    for (const t of [0.3, 0.56, 0.82]) {
      const [cx, cy] = [mix(foot[0], head[0], t), mix(foot[1], head[1], t)];
      line(leaf, leaf.ground.mid, 0.018, [[cx - width * 0.62, cy], [cx + width * 0.62, cy]]);
      line(leaf, leaf.green.light, 0.012, [[cx - width * 0.5, cy + 0.024], [cx + width * 0.5, cy + 0.024]]);
    }
  }
  for (const [x, y, turn] of [[-0.5, -0.76, 0.5], [-0.12, -0.6, -0.4], [0.3, -0.5, 0.3], [0.44, -0.84, -0.3], [-0.76, -0.52, 0.2], [0.62, -0.56, 0.8]]) {
    for (const [fan, size] of [[-0.75, 0.2], [-0.2, 0.25], [0.4, 0.22], [0.95, 0.16]]) {
      const blade = placed([[0, 0, 1], [-0.13, 0.42], [0, 1, 1], [0.13, 0.42]], x * side, y, size, (turn + fan) * side);
      stroke(leaf.ctx, leaf.ground.mid, Math.max(0.014, 1 / leaf.px), () => traceBent(leaf, curvePoints(blade, true, 3), true));
      shape(leaf, leaf.a.mid, blade);
    }
  }
};

const goldfish: Painting = (leaf, side) => {
  for (const [x, y, r] of [[-0.44, -0.62, 0.3], [0.44, -0.6, 0.34], [0.02, -0.92, 0.2]]) {
    for (const k of [0.62, 0.8, 1]) {
      line(leaf, leaf.c.mid, 0.02, Array.from({ length: 13 }, (_, i): Knot => [(x + Math.cos((i / 12) * TAU) * r * k * 1.25) * side, y + Math.sin((i / 12) * TAU) * r * k * 0.7]));
    }
  }
  for (const [x, y, scale, turn, which] of [[-0.42, -0.66, 0.42, 0.35, 0], [0.4, -0.6, 0.5, -0.3, 1], [-0.02, -0.4, 0.26, 0.1, 0]]) {
    const tint = which ? leaf.b : leaf.a;
    const put = (knots: readonly Knot[]) => placed(knots, x * side, y, scale, turn * side, side < 0);
    shape(leaf, tint.light, put([[-0.2, 0.0, 1], [-0.44, -0.3], [-0.8, -0.46, 1], [-0.72, -0.16], [-0.94, -0.06, 1], [-0.74, 0.12], [-0.84, 0.42, 1], [-0.46, 0.28]]));
    shape(leaf, tint.light, put([[-0.08, -0.16, 1], [-0.16, -0.42], [0.08, -0.4], [0.2, -0.16, 1]]));
    shape(leaf, tint.mid, put([[-0.34, 0.0], [-0.06, -0.21], [0.24, -0.21], [0.46, 0.0], [0.24, 0.2], [-0.06, 0.2]]));
    shape(leaf, leaf.light, put([[-0.12, 0.13], [0.1, 0.07], [0.3, 0.1], [0.22, 0.2], [-0.04, 0.2]]));
    shape(leaf, tint.light, put([[0.08, 0.14, 1], [-0.1, 0.4], [0.02, 0.44], [0.18, 0.18, 1]]));
    for (const k of [-0.1, 0, 0.1]) line(leaf, tint.deep, 0.01, put([[-0.36, k * 0.6], [-0.72, k * 2.6]]));
    spot(leaf, leaf.dark, ...(put([[0.33, -0.06]])[0].slice(0, 2) as [number, number]), 0.045 * scale);
  }
  for (const [x, y] of [[0.74, -0.42], [-0.76, -0.44], [0.1, -0.7]]) {
    spot(leaf, leaf.green.mid, x * side, y, 0.09, 0.07);
    shape(leaf, leaf.ground.mid, [[x * side, y, 1], [x * side + 0.12, y - 0.03, 1], [x * side + 0.11, y + 0.04, 1]]);
  }
};

const moonGrass: Painting = (leaf, side) => {
  spot(leaf, leaf.light, side * 0.26, -0.7, 0.21);
  mist(leaf, leaf.c.mid, ([[0.0, 0.42, -0.55], [0.16, 0.74, -0.47]] as const).map(([p, q, y]) => [p * side, q * side, y] as const), 0.06);
  // Pampas grass: thin stems, and feathers that all hang to one side
  for (const [foot, tipX, tipY] of [[-0.42, -0.84, -0.5], [-0.3, -0.5, -0.86], [-0.2, -0.22, -0.92], [-0.12, 0.02, -0.74], [-0.02, 0.34, -0.42]]) {
    const [bowX, bowY] = [mix(foot, tipX, 0.3), mix(-0.14, tipY, 0.62)];
    line(leaf, leaf.green.mid, 0.016, [[foot * side, -0.14], [bowX * side, bowY], [tipX * side, tipY]]);
    for (let k = 0; k < 6; k++) {
      const t = 0.42 + k * 0.115;
      const [x, y] = [mix(bowX, tipX, t), mix(bowY, tipY, t)];
      const plume = placed([[0, 0, 1], [0.05, 0.02], [0.16, 0.12, 1], [0.03, 0.06]], x * side, y, 1.2 - k * 0.12, (0.2 - tipX * 0.7) * side, side < 0);
      shape(leaf, k % 2 ? leaf.b.light : leaf.b.mid, plume);
    }
  }
  for (const [from, bow] of [[-0.42, -0.3], [-0.26, 0.24], [-0.1, -0.18], [0.0, 0.3]]) shape(leaf, leaf.green.mid, placed([[0, 0, 1], [bow * 0.3 - 0.016, -0.24], [bow, -0.38, 1], [bow * 0.3 + 0.02, -0.2]], from * side, -0.14, 1, 0, side < 0));
};

const PAINTINGS: readonly Painting[] = [waves, cranes, chrysanthemums, pines, redSun, cherryBranch, mapleStream, mountain, bamboo, goldfish, moonGrass];
/** Pictures with white foam, birds, snow or a moon, which need a coloured paper. */
const WHITE_ON_DYE = new Set<Painting>([waves, cranes, mountain, moonGrass]);

/** Paper dyed in rings, sprinkled with cut gold. */
function dyedPaper(leaf: Leaf, roll: number, rolls: () => number) {
  const { ctx, a, b, c, light } = leaf;
  const band = (from: number, to: number, color: string) =>
    paint(ctx, color, () => {
      ctx.arc(0, 0, to, -Math.PI / 2 - leaf.spread / 2 - 0.1, -Math.PI / 2 + leaf.spread / 2 + 0.1);
      ctx.arc(0, 0, from, -Math.PI / 2 + leaf.spread / 2 + 0.1, -Math.PI / 2 - leaf.spread / 2 - 0.1, true);
    });
  if (roll < 0.5) {
    band(0.84, 1.02, a.mid);
    band(0.79, 0.815, b.mid);
    band(INNER, 0.52, c.mid);
  } else {
    band(0.7, 1.02, a.mid);
    band(0.66, 0.685, light);
    band(0.9, 0.92, b.mid);
  }
  for (let i = 0; i < 34; i++) {
    const [turn, reach, size, tilt] = [rolls() - 0.5, rolls(), rolls(), rolls() * 3];
    const angle = turn * leaf.spread;
    const rho = mix(0.5, 0.95, reach);
    const r = 0.014 + size * 0.018;
    if (r * leaf.px < 0.8) continue;
    shape(leaf, i % 4 ? light : b.mid, placed([[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], Math.sin(angle) * rho, -Math.cos(angle) * rho, r, tilt));
  }
}

interface Fan {
  leaf: Leaf;
  stick: Tone;
  guard: Tone;
  cord: Tone;
  corded: boolean;
  rim: Tone;
  shade: string;
  gap: string;
  picture: () => void;
}

/** A fan with its pivot at (0, 0) and its paper one unit away. */
function drawFan({ leaf, stick, guard, cord, corded, rim, shade, gap, picture }: Fan) {
  const { ctx, px, spread, folds } = leaf;
  const hair = 1 / px;
  const angleAt = (i: number) => -Math.PI / 2 - spread / 2 + (spread * i) / folds;
  const at = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];
  const outline = () => {
    for (let i = 0; i <= folds; i++) {
      const [x, y] = at(angleAt(i), i % 2 ? 0.958 : 1);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    for (let i = folds; i >= 0; i--) ctx.lineTo(...at(angleAt(i), i % 2 ? INNER * 0.958 : INNER));
    ctx.closePath();
  };
  const whole = () => {
    ctx.moveTo(0, 0.07);
    for (let i = 0; i <= folds; i++) ctx.lineTo(...at(angleAt(i), i % 2 ? 0.958 : 1));
    ctx.closePath();
  };

  ctx.save();
  ctx.globalAlpha = 0.24;
  ctx.translate(0.025, 0.045);
  paint(ctx, shade, whole);
  ctx.restore();
  stroke(ctx, gap, Math.max(0.05, 2.4 * hair), whole);

  if (corded) {
    // Cord from the pivot, with a bow and a tassel
    const width = Math.max(0.02, 1.2 * hair);
    stroke(ctx, cord.mid, width, () => {
      ctx.moveTo(0, 0.03);
      ctx.bezierCurveTo(0.03, 0.2, 0.2, 0.16, 0.19, 0.3);
      ctx.bezierCurveTo(0.18, 0.4, 0.05, 0.32, 0.1, 0.24);
      ctx.bezierCurveTo(0.16, 0.16, 0.3, 0.24, 0.27, 0.38);
    });
    const tassel = () => spline(ctx, [[0.24, 0.43, 1], [0.21, 0.55], [0.2, 0.7, 1], [0.36, 0.7, 1], [0.33, 0.55], [0.3, 0.43, 1]]);
    cut(ctx, cord.mid, gap, tassel, Math.max(0.03, 2 * hair));
    if (px > 60) stroke(ctx, cord.deep, Math.max(0.008, 0.7 * hair), () => [0.24, 0.28, 0.32].forEach((x) => { ctx.moveTo(mix(x, 0.27, 0.3), 0.5); ctx.lineTo(x, 0.68); }));
    disc(ctx, cord.light, 0.27, 0.41, 0.042);
  }

  // Sticks fan out from the pivot, with openwork
  const sticks = px < 15 ? 3 : Math.max(3, folds / 2);
  const half = Math.min(0.026, (spread / sticks) * INNER * 0.42);
  for (let i = 0; i < sticks; i++) {
    const angle = angleAt(((i + 0.5) / sticks) * folds);
    ctx.save();
    ctx.rotate(angle + Math.PI / 2);
    const blade = () => {
      ctx.moveTo(-0.014, 0.04);
      ctx.lineTo(-half, -INNER);
      ctx.lineTo(half, -INNER);
      ctx.lineTo(0.014, 0.04);
      ctx.closePath();
    };
    stroke(ctx, stick.deep, Math.max(0.014, hair), blade);
    paint(ctx, stick.mid, blade);
    if (px > 90 && half > 0.016) {
      paint(ctx, stick.deep, () => {
        for (const y of [-0.17, -0.25, -0.33]) {
          ctx.moveTo(half * 0.4, y);
          ctx.ellipse(0, y, half * 0.4, 0.022, 0, 0, TAU);
        }
      });
    }
    ctx.restore();
  }

  paint(ctx, leaf.ground.mid, outline);
  if (px < 15) {
    // Too small for a picture: a band of colour and the rim
    const arc = (r: number) => () => ctx.arc(0, 0, r, -Math.PI / 2 - spread / 2, -Math.PI / 2 + spread / 2);
    stroke(ctx, leaf.a.mid, 0.2, arc(0.7));
    stroke(ctx, rim.mid, 0.08, arc(0.95));
    stroke(ctx, guard.mid, 0.08, () => {
      for (const side of [-1, 1]) {
        ctx.moveTo(0, 0);
        ctx.lineTo(...at(-Math.PI / 2 + (side * spread) / 2, 1));
      }
    });
    return;
  }
  clipped(ctx, outline, () => {
    picture();
    // Rims of the paper
    for (const [r, width] of [[0.985, 0.05], [INNER + 0.012, 0.036]]) {
      stroke(ctx, rim.mid, Math.max(width, 1.4 * hair), () => {
        for (let i = 0; i <= folds; i++) {
          const [x, y] = at(angleAt(i), (i % 2 ? 0.958 : 1) * r);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
      });
    }
    const sides = (first: number) => () => {
      for (let i = first; i < folds; i += 2) {
        ctx.moveTo(...at(angleAt(i), 0.4));
        ctx.lineTo(...at(angleAt(i), 1.02));
        ctx.lineTo(...at(angleAt(i + 1), 1.02));
        ctx.lineTo(...at(angleAt(i + 1), 0.4));
      }
    };
    ctx.globalAlpha = 0.15;
    paint(ctx, shade, sides(1));
    ctx.globalAlpha = 0.09;
    paint(ctx, leaf.light, sides(0));
    ctx.globalAlpha = 0.4;
    stroke(ctx, shade, Math.max(0.006, 0.6 * hair), () => {
      for (let i = 2; i < folds; i += 2) {
        ctx.moveTo(...at(angleAt(i), 0.4));
        ctx.lineTo(...at(angleAt(i), 1.02));
      }
    });
    ctx.globalAlpha = 1;
  });

  // Guards on both sides
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.rotate((side * spread) / 2);
    const blade = () => spline(ctx, [[-0.02, 0.05, 1], [-0.034, -0.4], [-0.03, -1.01, 1], [0.03, -1.01, 1], [0.034, -0.4], [0.02, 0.05, 1]]);
    cut(ctx, guard.mid, gap, blade, Math.max(0.022, 1.6 * hair));
    if (px > 60) stroke(ctx, guard.light, Math.max(0.01, 0.8 * hair), () => { ctx.moveTo(-0.012, -0.1); ctx.lineTo(-0.012, -0.94); });
    ctx.restore();
  }
  disc(ctx, gap, 0, 0, 0.056);
  disc(ctx, rim.mid, 0, 0, 0.04);
  disc(ctx, rim.light, -0.01, -0.012, 0.015);
}

// scheme-mode: semantic — bg behind the fans, the palest and darkest palette colours as paper and ink, dyes from fgColors
export const foldingFanScatter: PatternGenerator = {
  name: 'folding-fan-scatter',
  displayName: 'Folding Fan Scatter',
  description:
    'Japanese folding fans, open, half open and closed, scattered like cards: pleated paper painted with waves, pines, cranes, blossoms, goldfish and moonlit grass, with sticks, silk cords and gold flakes.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fanSize = getParam(options, paramDefs, 'fanSize');
    const openness = getParam(options, paramDefs, 'openness');
    const painting = getParam(options, paramDefs, 'painting');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const mistRand = forkRand(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = [...new Set(withoutColor(visible.length ? visible : fgColors, bg))];
    const tone = (color: string): Tone => {
      const dark = contrastRatio(color, ink) < 1.6;
      const mid = dark ? lerpColor(color, pale, 0.12) : color;
      return { mid, light: lerpColor(mid, pale, 0.4), deep: lerpColor(mid, ink, dark ? 0.6 : 0.36) };
    };
    const dyes = pool.length < 4 ? pool.flatMap((color) => [color, lerpColor(color, bg, 0.34), lerpColor(color, bg, 0.62)]) : pool;
    const tones = dyes.map(tone);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const shade = night ? lerpColor(ink, '#000000', 0.55) : ink;
    const paper: Tone = { mid: pale, light: pale, deep: lerpColor(pale, ink, 0.28) };
    const night2 = lerpColor(ink, tones[0].mid, 0.14);
    const inkTone: Tone = { mid: night2, light: lerpColor(night2, pale, 0.4), deep: lerpColor(night2, '#000000', 0.4) };
    const papers = [paper, ...tones, ...(contrastRatio(inkTone.mid, bg) >= 1.35 ? [inkTone] : []), { mid: lerpColor(pale, tones[0].mid, 0.3), light: pale, deep: tones[0].mid }].filter(
      ({ mid }) => contrastRatio(mid, bg) >= 1.3,
    );
    const against = (list: readonly Tone[], base: string, ratio: number) => {
      const found = list.filter(({ mid }) => contrastRatio(mid, base) >= ratio);
      return found.length ? found : [tone(contrastingColor(base, [pale, ink, bg], 2))];
    };

    // ── Mist behind the fans
    const haze = lerpColor(bg, tones[Math.floor(mistRand() * tones.length)].mid, night ? 0.2 : 0.17);
    const bank = tossLayout(mistRand, { width, height, granularity, tiers: [{ radius: 0.3, jitter: 0.2 }], gap: -0.1 });
    for (const { x, y, r, rand: own } of bank) {
      const flip = own() < 0.5 ? -1 : 1;
      stroke(ctx, haze, r * 0.27, () => {
        for (const [from, to, row] of [[-0.9, 0.5, -0.26], [-0.5, 0.95, 0], [-1.1, 0.2, 0.26]]) {
          ctx.moveTo(x + from * r * flip, y + row * r);
          ctx.lineTo(x + to * r * flip, y + row * r);
        }
      });
    }

    // ── Fans, laid out past the canvas too: a painting depends on its neighbours
    const margin = 0.7 * unit;
    const [spanX, spanY] = [width + margin * 2, height + margin * 2];
    const laid = tossLayout(rand, {
      width: spanX,
      height: spanY,
      granularity: Math.min(spanX, spanY) / unit,
      gap: -0.165,
      tiers: [
        { radius: 0.275 * fanSize, jitter: 0.1 },
        { radius: 0.17 * fanSize, jitter: 0.12 },
      ],
    }).map((item) => ({ ...item, x: item.x - margin, y: item.y - margin, rolls: Array.from({ length: 11 }, item.rand) }));
    const kinds = spreadKinds(
      laid.map(({ x, y, r, rolls }) => ({ x, y, r, roll: rolls[0], order: rolls[10] })),
      PAINTINGS.length,
    );
    const visibleHere = ({ x, y, r }: { x: number; y: number; r: number }) => x > -r * 1.5 && x < width + r * 1.5 && y > -r * 1.5 && y < height + r * 1.5;

    // ── Petals and cut gold in the gaps
    const flecks = tones.filter(({ mid }) => contrastRatio(mid, bg) >= 1.4);
    const strewn = tossLayout(mistRand, { width, height, granularity, tiers: [{ radius: 0.052, jitter: 0.25, fill: 0.62 }], gap: 0.03 });
    for (const { x, y, r, rotation, rand: own } of strewn) {
      const rolls = [own(), own(), own()];
      if (r < 4) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);
      ctx.scale(r, r);
      const tint = pick(flecks.length ? flecks : tones, rolls[1]);
      if (rolls[2] < 0.5) {
        for (const [px, py, turn, size] of [[-0.35, -0.2, 0.3, 0.4], [0.4, 0.1, 1.9, 0.34], [-0.05, 0.55, 3.6, 0.3]]) {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(turn);
          ctx.scale(size, size);
          paint(ctx, tint.mid, () => spline(ctx, [[0, 0.9, 1], [-0.6, 0.1], [-0.42, -0.72], [0, -0.5, 1], [0.42, -0.72], [0.6, 0.1]]));
          ctx.restore();
        }
      } else {
        for (const [px, py, turn, size] of [[-0.4, -0.3, 0.2, 0.2], [0.3, -0.4, 0.9, 0.14], [0.05, 0.2, 1.3, 0.23], [0.6, 0.4, 0.5, 0.11], [-0.5, 0.5, 0.7, 0.12]]) {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(turn);
          paint(ctx, tint.mid, () => ctx.rect(-size, -size, size * 2, size * 2));
          ctx.restore();
        }
      }
      ctx.restore();
    }

    const drawn = laid.map((fan, i) => ({ ...fan, kind: kinds[i] })).filter(visibleHere);
    drawn.sort((p, q) => p.rolls[9] - q.rolls[9]);
    for (const { x, y, r, tier, rotation, rolls, kind, rand: own } of drawn) {
      const [, state, sheet, a, b, c, handle, tied, plain] = rolls;
      // How far this fan is unfolded: most large ones are open, small ones often half open or shut
      const wish = tier === 0 ? mix(0.62, 1.12, state) : state < 0.4 ? 0.05 : mix(0.3, 0.95, state);
      const open = Math.min(1, wish * mix(0.42, 1.06, openness));
      const spread = mix(0.1, 2.76, open);
      const shut = spread < 0.55;
      const size = r * (shut ? 1.5 : tier ? 1.12 : 1.04);
      const folds = Math.max(4, 2 * Math.round(((size > 90 ? 22 : size > 45 ? 16 : 12) * spread) / 2.76 / 2));
      const painted = plain < painting;
      const strong = papers.filter(({ mid }) => contrastRatio(mid, pale) >= 1.9);
      const ground = painted && strong.length && WHITE_ON_DYE.has(PAINTINGS[kind]) ? pick(strong, sheet) : pick(papers.length ? papers : [paper], sheet);
      const dyesHere = against(tones, ground.mid, 1.45);
      const from = Math.floor(a * dyesHere.length);
      const inks = [...dyesHere.slice(from), ...dyesHere.slice(0, from)];
      while (inks.length < 3) {
        const mixed = lerpColor(inks[0].mid, ground.mid, 0.22 + inks.length * 0.14);
        inks.push({ mid: mixed, light: lerpColor(mixed, pale, 0.4), deep: lerpColor(mixed, ink, 0.3) });
      }
      const leafColor = nearestHue(dyesHere.map(({ mid }) => mid), 130);
      const green = dyesHere.find(({ mid }) => mid === leafColor) ?? inks[0];
      const others = inks.filter((candidate) => candidate !== green);
      const [first, second, third] = others.length >= 3 ? others : inks;
      const leaf: Leaf = {
        ctx, px: size, spread, folds, ground, green,
        a: first,
        b: second,
        c: third === ground ? first : { ...third, mid: lerpColor(third.mid, ground.mid, 0.42) },
        light: contrastRatio(pale, ground.mid) >= 1.25 ? pale : lerpColor(ground.mid, first.mid, 0.34),
        dark: contrastingColor(ground.mid, [ink, pale], 2.2),
      };
      const rims = against(tones, ground.mid, 1.35);
      const rim = pick(rims, b);
      const lacquer = [paper, inkTone, ...tones].filter(({ mid }) => contrastRatio(mid, bg) >= 1.35);
      const guard = pick(lacquer.length ? lacquer : tones, c);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((rotation / TAU - 0.5) * 4.2);
      ctx.scale(size, size);
      ctx.translate(0, shut ? 0.46 : mix(0.52, 0.44, open));
      drawFan({
        leaf, guard, rim, shade,
        stick: pick(lacquer.length ? lacquer : tones, handle),
        cord: pick(against(tones, bg, 1.4), handle),
        corded: tied < (shut ? 0.85 : 0.45),
        gap: bg,
        picture: () => (painted ? PAINTINGS[kind](leaf, state * 97 % 1 < 0.5 ? -1 : 1) : dyedPaper(leaf, a, own)),
      });
      ctx.restore();
    }
  },
};
