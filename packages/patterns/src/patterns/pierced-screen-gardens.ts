import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'screenScale', label: 'Screen Scale', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'archSize', label: 'Arch Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sunlight', label: 'Sunlight', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];

/** A gallery is one short side high: cornice, arches, floor. These are heights within it. */
const SILL = 0.2;
const FLOOR = 0.226;
const HORIZON = -0.015;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    if (a[2] && b[2]) ctx.lineTo(b[0], b[1]);
    else ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

function fill(ctx: Ctx, points: readonly Pt[], color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.fill();
}

function line(ctx: Ctx, points: readonly Pt[], color: string, wide: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = wide;
  ctx.beginPath();
  trace(ctx, points, false);
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, r: number, color: string, flat = 1) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, r, r * flat, 0, 0, TAU);
  ctx.fill();
}

const petal = (x: number, y: number, angle: number, long: number, wide: number): Pt[] => {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const at = (u: number, v: number, corner?: 1): Pt => [x + c * u * long - s * v * wide, y + s * u * long + c * v * wide, corner];
  return [at(0, 0, 1), at(0.4, 0.5), at(0.75, 0.36), at(1, 0, 1), at(0.75, -0.36), at(0.4, -0.5)];
};

// ── Star lattices ──

/** The holes of one repeat of a screen, in shares of the repeat, and how the repeats are laid. */
interface Lattice {
  holes: Pt[][];
  /** Height of a row and shift of every second row. */
  rise: number;
  shift: number;
  size: number;
}

const polar = (angle: number, r: number, x = 0, y = 0): Pt => [x + Math.cos(angle) * r, y + Math.sin(angle) * r, 1];
const shrink = (points: readonly Pt[], x: number, y: number, by: number): Pt[] => points.map(([px, py, corner]) => [x + (px - x) * by, y + (py - y) * by, corner]);
const star = (n: number, outer: number, inner: number, turn = 0): Pt[] => Array.from({ length: n * 2 }, (_, i) => polar(turn + (i / (n * 2)) * TAU, i % 2 ? inner : outer));

/** What is left between four stars that touch tip to tip on a square grid. */
function crossBetween(n: number, inner: number): Pt[] {
  const points: Pt[] = [];
  for (let q = 0; q < 4; q++) {
    const [cx, cy] = [Math.cos(q * (Math.PI / 2) + Math.PI / 4) * Math.SQRT1_2, Math.sin(q * (Math.PI / 2) + Math.PI / 4) * Math.SQRT1_2];
    const quarter = n / 4;
    for (let i = 0; i < quarter * 2; i++) {
      const angle = q * (Math.PI / 2) - Math.PI / 2 - (i / (quarter * 2)) * (Math.PI / 2);
      points.push(polar(angle, i % 2 ? inner : 0.5, cx, cy));
    }
  }
  return points;
}

function rosette(n: number, core: number, from: number, to: number): Pt[][] {
  const holes: Pt[][] = [Array.from({ length: n }, (_, i) => polar((i / n) * TAU + Math.PI / n, core))];
  const wide = Math.PI / n;
  for (let i = 0; i < n; i++) {
    const angle = (i / n) * TAU;
    const waist = mix(from, to, 0.52);
    holes.push([polar(angle, from), polar(angle + wide * 0.86, waist), polar(angle + wide * 0.74, to * 0.89), polar(angle, to), polar(angle - wide * 0.74, to * 0.89), polar(angle - wide * 0.86, waist)]);
  }
  return holes;
}

const HEX_RISE = Math.sqrt(3) / 2;
const lobes = (r: number, x = 0, y = 0): Pt[] =>
  Array.from({ length: 16 }, (_, i): Pt => {
    const p = polar((i / 16) * TAU, r * [1, 0.93, 0.62, 0.93][i % 4], x, y);
    return [p[0], p[1], i % 4 === 2 ? 1 : undefined];
  });

const LATTICES: readonly Lattice[] = [
  { holes: [shrink(star(8, 0.5, 0.3827), 0, 0, 0.92), shrink(crossBetween(8, 0.3827), 0, 0, 0.84).map(([x, y, c]): Pt => [x + 0.5, y + 0.5, c])], rise: 1, shift: 0, size: 1.12 },
  {
    holes: [
      shrink(star(6, 0.5, 0.2887), 0, 0, 0.93),
      ...[1, -1].map((side) => Array.from({ length: 6 }, (_, i) => polar((i / 6) * TAU + Math.PI / 6, 0.2887 * 0.84, 0.5, (side * HEX_RISE) / 3))),
    ],
    rise: HEX_RISE,
    shift: 0.5,
    size: 1.24,
  },
  { holes: [...rosette(10, 0.15, 0.18, 0.475), shrink(crossBetween(8, 0.4), 0, 0, 0.68).map(([x, y, c]): Pt => [x + 0.5, y + 0.5, c])], rise: 1, shift: 0, size: 1.9 },
  { holes: [Array.from({ length: 8 }, (_, i) => polar((i / 8) * TAU + Math.PI / 8, 0.46)), Array.from({ length: 4 }, (_, i) => polar((i / 4) * TAU, 0.22, 0.5, 0.5))], rise: 1, shift: 0, size: 0.84 },
  { holes: rosette(6, 0.16, 0.18, 0.475), rise: HEX_RISE, shift: 0.5, size: 1.4 },
  { holes: [lobes(0.47), Array.from({ length: 4 }, (_, i) => polar((i / 4) * TAU, 0.17, 0.5, 0.5))], rise: 1, shift: 0, size: 0.98 },
  { holes: [...rosette(8, 0.17, 0.2, 0.475), shrink(crossBetween(8, 0.3827), 0, 0, 0.7).map(([x, y, c]): Pt => [x + 0.5, y + 0.5, c])], rise: 1, shift: 0, size: 1.6 },
];

function traceHoles(ctx: Ctx, lattice: Lattice, cell: number, half: number, top: number, bottom: number) {
  const { holes, rise, shift, size } = lattice;
  const s = cell * size;
  const middle = (top + bottom) / 2 + s * 0.1;
  const rows = Math.ceil((bottom - top) / 2 / (s * rise)) + 1;
  const cols = Math.ceil(half / s) + 1;
  for (let j = -rows; j <= rows; j++) {
    for (let i = -cols; i <= cols; i++) {
      const [x, y] = [(i + (j % 2 ? shift : 0)) * s, middle + j * rise * s];
      for (const hole of holes) {
        const [hx, hy] = [x + hole[0][0] * s, y + hole[0][1] * s];
        if (Math.abs(hx) > half + s * 0.6 || hy < top - s * 0.6 || hy > bottom + s * 0.6) continue;
        if (hole.every((p) => p[2])) {
          hole.forEach(([px, py], k) => (k ? ctx.lineTo(x + px * s, y + py * s) : ctx.moveTo(x + px * s, y + py * s)));
          ctx.closePath();
        } else {
          trace(ctx, hole.map(([px, py, c]): Pt => [x + px * s, y + py * s, c]));
        }
      }
    }
  }
}

/** Arch outlines: pointed, cusped, and horseshoe. The opening is `half` wide to each side. */
function archOutline(kind: number, half: number, apex: number, grow = 0): Pt[] {
  const w = half + grow;
  const top = apex - grow * 1.3;
  const spring = apex + half * 1.12;
  const side: Pt[] =
    kind === 0
      ? [[w, SILL, 1], [w, spring, 1], [w * 0.93, mix(spring, top, 0.36)], [w * 0.64, mix(spring, top, 0.66)], [w * 0.26, mix(spring, top, 0.87)]]
      : kind === 1
        ? [[w, SILL, 1], [w, spring + 0.01, 1], [w * 1.0, mix(spring, top, 0.16)], [w * 0.82, mix(spring, top, 0.3), 1], [w * 0.84, mix(spring, top, 0.46)], [w * 0.56, mix(spring, top, 0.57), 1], [w * 0.52, mix(spring, top, 0.74)], [w * 0.22, mix(spring, top, 0.8), 1], [w * 0.12, mix(spring, top, 0.94)]]
        : [[w * 0.9, SILL, 1], [w * 0.9, spring + 0.03, 1], [w * 1.03, mix(spring, top, 0.2)], [w * 0.92, mix(spring, top, 0.55)], [w * 0.5, mix(spring, top, 0.86)]];
  return [...side, [0, top, 1], ...[...side].reverse().map(([x, y, corner]): Pt => [-x, y, corner])];
}

// ── Garden ──

interface Greens {
  sky: string;
  haze: string;
  sun: string;
  lawn: string;
  leaf: string;
  deep: string;
  water: string;
  foam: string;
  path: string;
  trunk: string;
  blooms: string[];
  fruit: string;
  dark: string;
}

function cypress(ctx: Ctx, x: number, y: number, tall: number, g: Greens) {
  const w = tall * 0.13;
  line(ctx, [[x, y], [x, y - tall * 0.12]], g.trunk, tall * 0.035);
  fill(ctx, [[x, y - tall, 1], [x + w * 0.55, y - tall * 0.7], [x + w, y - tall * 0.36], [x + w * 0.72, y - tall * 0.09], [x, y - tall * 0.05], [x - w * 0.72, y - tall * 0.09], [x - w, y - tall * 0.36], [x - w * 0.55, y - tall * 0.7]], g.deep);
  fill(ctx, [[x, y - tall, 1], [x + w * 0.5, y - tall * 0.66], [x + w * 0.82, y - tall * 0.36], [x + w * 0.5, y - tall * 0.12], [x + w * 0.2, y - tall * 0.3], [x + w * 0.16, y - tall * 0.66]], g.leaf);
}

function fruitTree(ctx: Ctx, x: number, y: number, tall: number, g: Greens, fruit: string) {
  line(ctx, [[x, y], [x + tall * 0.02, y - tall * 0.5]], g.trunk, tall * 0.075);
  const r = tall * 0.3;
  for (const [dx, dy, s] of [[-0.55, 0.1, 0.72], [0.55, 0.12, 0.7], [0, -0.35, 0.86], [0, 0.18, 0.8]]) disc(ctx, x + dx * r, y - tall * 0.66 + dy * r, r * s, g.deep);
  for (const [dx, dy, s] of [[-0.42, -0.05, 0.5], [0.5, -0.02, 0.5], [0.08, -0.5, 0.6]]) disc(ctx, x + dx * r, y - tall * 0.66 + dy * r, r * s, g.leaf);
  for (const [dx, dy] of [[-0.8, 0.2], [-0.3, 0.45], [0.35, 0.4], [0.85, 0.15], [-0.35, -0.3], [0.3, -0.7], [0.15, 0]]) disc(ctx, x + dx * r, y - tall * 0.66 + dy * r, r * 0.15, fruit);
}

function palm(ctx: Ctx, x: number, y: number, tall: number, bend: number, g: Greens) {
  const [tx, ty] = [x + bend * tall, y - tall];
  line(ctx, [[x, y], [x + bend * tall * 0.3, y - tall * 0.5], [tx, ty]], g.trunk, tall * 0.055);
  for (let i = 0; i < 8; i++) {
    const angle = -Math.PI / 2 + (i - 3.5) * 0.56;
    const long = tall * 0.42;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    fill(ctx, [[tx, ty, 1], [tx + c * long * 0.5, ty + s * long * 0.55 - long * 0.12], [tx + c * long, ty + s * long * 0.6 + long * 0.26, 1], [tx + c * long * 0.5, ty + s * long * 0.45 + long * 0.1]], i % 2 ? g.leaf : g.deep);
  }
  for (const dx of [-0.03, 0.035]) disc(ctx, tx + dx * tall, ty + tall * 0.05, tall * 0.035, g.fruit);
}

function bushes(ctx: Ctx, from: number, to: number, y: number, r: number, g: Greens, own: number[]) {
  const n = Math.max(2, Math.round((to - from) / (r * 1.25)));
  for (let i = 0; i <= n; i++) {
    const x = mix(from, to, i / n);
    disc(ctx, x, y, r * (0.85 + (i % 3) * 0.12), i % 2 ? g.leaf : g.deep, 0.82);
    for (const [dx, dy] of [[-0.35, -0.2], [0.3, -0.35], [0.05, 0.12]]) disc(ctx, x + dx * r, y + dy * r, r * 0.24, g.blooms[wrapIndex(i + Math.floor(own[0] * 7), g.blooms.length)]);
  }
}

function pool(ctx: Ctx, x: number, y: number, rx: number, ry: number, g: Greens) {
  disc(ctx, x, y, rx * 1.1, g.path, (ry / rx) * 1.18);
  disc(ctx, x, y, rx, g.water, ry / rx);
  for (const [dx, dy, w] of [[-0.35, -0.25, 0.3], [0.3, 0.1, 0.36], [-0.2, 0.42, 0.3]]) line(ctx, [[x + (dx - w / 2) * rx, y + dy * ry], [x + (dx + w / 2) * rx, y + dy * ry]], g.foam, ry * 0.12);
}

function flyingBird(ctx: Ctx, x: number, y: number, size: number, color: string) {
  fill(ctx, [[x, y + size * 0.1, 1], [x - size * 0.35, y - size * 0.32], [x - size, y - size * 0.3, 1], [x - size * 0.45, y - size * 0.05], [x, y + size * 0.36, 1], [x + size * 0.45, y - size * 0.05], [x + size, y - size * 0.3, 1], [x + size * 0.35, y - size * 0.32]], color);
}

/** The sunny side: one garden view, drawn around the middle of its arch. */
function drawGarden(ctx: Ctx, kind: number, half: number, apex: number, g: Greens, own: number[]) {
  const w = half + 0.03;
  ctx.fillStyle = g.sky;
  ctx.fillRect(-w, apex - 0.03, w * 2, SILL - apex + 0.03);
  if (own[1] < 0.55) {
    const [sx, sy] = [mix(-0.5, 0.5, own[2]) * half, mix(apex, HORIZON, 0.36)];
    disc(ctx, sx, sy, 0.062, lerpColor(g.sky, g.sun, 0.4));
    disc(ctx, sx, sy, 0.042, g.sun);
  }
  for (let i = 0; i < 7; i++) disc(ctx, mix(-w, w, i / 6), HORIZON - 0.005 - ((i * 37) % 5) * 0.004, 0.04, g.haze);
  if (kind === 3 || kind === 1) {
    // A small domed house between the far trees
    fill(ctx, [[-0.065, HORIZON + 0.02, 1], [-0.065, HORIZON - 0.075, 1], [0.065, HORIZON - 0.075, 1], [0.065, HORIZON + 0.02, 1]], g.path);
    fill(ctx, [[-0.052, HORIZON - 0.075, 1], [-0.062, HORIZON - 0.112], [-0.03, HORIZON - 0.15], [0, HORIZON - 0.185, 1], [0.03, HORIZON - 0.15], [0.062, HORIZON - 0.112], [0.052, HORIZON - 0.075, 1]], g.blooms[0]);
    for (const dx of [-0.038, 0, 0.038]) fill(ctx, [[dx - 0.011, HORIZON + 0.02, 1], [dx - 0.011, HORIZON - 0.035, 1], [dx, HORIZON - 0.056, 1], [dx + 0.011, HORIZON - 0.035, 1], [dx + 0.011, HORIZON + 0.02, 1]], g.dark);
  }
  ctx.fillStyle = g.lawn;
  ctx.fillRect(-w, HORIZON + 0.015, w * 2, SILL - HORIZON);
  if (kind === 0) {
    fill(ctx, [[-0.022, HORIZON + 0.015, 1], [0.022, HORIZON + 0.015, 1], [0.13, SILL, 1], [-0.13, SILL, 1]], g.path);
    fill(ctx, [[-0.011, HORIZON + 0.015, 1], [0.011, HORIZON + 0.015, 1], [0.082, SILL, 1], [-0.082, SILL, 1]], g.water);
    for (const [y, r] of [[0.05, 0.012], [0.095, 0.021], [0.15, 0.034]]) line(ctx, [[-r, y], [r * 0.7, y]], g.foam, 0.005);
    for (const [y, x, tall] of [[0.02, 0.045, 0.13], [0.065, 0.088, 0.21], [0.135, 0.158, 0.31]]) for (const side of [-1, 1]) cypress(ctx, side * x * Math.max(1, half / 0.19), y, tall, g);
    bushes(ctx, -w, -0.125, 0.178, 0.022, g, own);
    bushes(ctx, 0.125, w, 0.178, 0.022, g, own);
  } else if (kind === 1) {
    for (const side of [-1, 1]) fruitTree(ctx, side * half * 0.68, 0.085, 0.235, g, g.fruit);
    pool(ctx, 0, 0.13, 0.12, 0.04, g);
    fill(ctx, [[-0.014, 0.135, 1], [-0.009, 0.065], [0.009, 0.065], [0.014, 0.135, 1]], g.path);
    fill(ctx, [[-0.055, 0.052, 1], [0.055, 0.052, 1], [0.03, 0.074], [-0.03, 0.074]], g.path);
    for (const [dx, high] of [[0.05, 0.06], [0.026, 0.085], [-0.026, 0.085], [-0.05, 0.06]]) line(ctx, [[0, 0.05], [dx * 0.45, 0.05 - high], [dx * 0.95, 0.05 - high * 0.35], [dx * 1.25, 0.1]], g.foam, 0.0065);
    bushes(ctx, -w, w, 0.192, 0.02, g, own);
  } else if (kind === 2) {
    pool(ctx, 0.01, 0.12, 0.15, 0.045, g);
    palm(ctx, -half * 0.55, 0.11, 0.33, 0.16, g);
    palm(ctx, half * 0.62, 0.08, 0.26, -0.13, g);
    for (const [x, y] of [[-0.05, 0.13], [0.07, 0.108]]) {
      fill(ctx, [[x - 0.036, y - 0.012, 1], [x - 0.014, y - 0.02], [x + 0.008, y - 0.016], [x + 0.012, y - 0.045], [x + 0.026, y - 0.053], [x + 0.046, y - 0.041, 1], [x + 0.026, y - 0.034], [x + 0.026, y - 0.008], [x, y + 0.008], [x - 0.024, y + 0.004]], g.foam);
      disc(ctx, x + 0.024, y - 0.044, 0.003, g.dark);
    }
    bushes(ctx, -w, w, 0.188, 0.021, g, own);
  } else {
    fill(ctx, [[-0.016, HORIZON + 0.015, 1], [0.016, HORIZON + 0.015, 1], [0.06, 0.09], [0.1, SILL, 1], [-0.1, SILL, 1], [-0.06, 0.09]], g.path);
    for (const side of [-1, 1]) {
      cypress(ctx, side * half * 0.52, 0.045, 0.25, g);
      fruitTree(ctx, side * half * 0.92, 0.095, 0.2, g, g.blooms[1]);
    }
    bushes(ctx, -w, -0.095, 0.158, 0.03, g, own);
    bushes(ctx, 0.095, w, 0.158, 0.03, g, own);
  }
  for (let i = 0; i < 3; i++) flyingBird(ctx, mix(-0.7, 0.7, own[3 + i]) * half, mix(apex + 0.1, HORIZON - 0.15, own[6 - i]), 0.018 + 0.005 * i, g.dark);
}

// ── Things on the floor ──

function peacock(ctx: Ctx, x: number, y: number, size: number, way: number, g: Greens, ink: string, thin: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size * way, size);
  const blue = g.water;
  for (const lx of [0.02, 0.1]) line(ctx, [[lx, -0.24], [lx + 0.01, 0], [lx + 0.05, 0]], ink, Math.max(0.02, thin / size));
  fill(ctx, [[0.1, -0.42], [-0.1, -0.42], [-0.5, -0.24], [-0.98, -0.02], [-1.02, 0.05], [-0.8, 0.06], [-0.4, -0.06], [-0.02, -0.18]], g.deep);
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const [ex, ey] = [mix(-0.22, -0.92, t), mix(-0.26, 0.015, t) + (i % 2 ? 0.035 : -0.035)];
    disc(ctx, ex, ey, 0.05, g.fruit, 0.75);
    disc(ctx, ex, ey, 0.026, ink, 0.75);
  }
  fill(ctx, [[0.17, -0.92], [0.22, -0.8], [0.21, -0.6], [0.29, -0.42], [0.22, -0.24], [0, -0.17], [-0.2, -0.3], [-0.05, -0.42], [0.09, -0.54], [0.1, -0.78]], blue);
  fill(ctx, [[0.08, -0.4], [-0.1, -0.44], [-0.36, -0.28, 1], [-0.12, -0.26], [0.08, -0.26]], g.blooms[0]);
  fill(ctx, [[0.2, -0.86, 1], [0.3, -0.82, 1], [0.2, -0.79, 1]], g.fruit);
  disc(ctx, 0.17, -0.85, 0.018, ink);
  for (const turn of [-2, -1.6, -1.2]) {
    const [cx, cy] = [0.14 + Math.cos(turn) * 0.14, -0.92 + Math.sin(turn) * 0.14];
    line(ctx, [[0.14, -0.9], [cx, cy]], ink, Math.max(0.012, thin / size));
    disc(ctx, cx, cy, 0.024, blue);
  }
  ctx.restore();
}

function drawThing(ctx: Ctx, kind: number, x: number, y: number, g: Greens, colors: string[], ink: string, brass: string, thin: number) {
  disc(ctx, x + 0.01, y + 0.002, 0.075, withAlpha(ink, 0.28), 0.2);
  if (kind === 0) {
    // A potted orange tree
    fruitTree(ctx, x, y - 0.045, 0.21, g, g.fruit);
    fill(ctx, [[x - 0.045, y - 0.075, 1], [x + 0.045, y - 0.075, 1], [x + 0.034, y, 1], [x - 0.034, y, 1]], colors[0]);
    fill(ctx, [[x - 0.05, y - 0.085, 1], [x + 0.05, y - 0.085, 1], [x + 0.048, y - 0.066, 1], [x - 0.048, y - 0.066, 1]], lerpColor(colors[0], ink, 0.25));
    for (const dx of [-0.02, 0, 0.02]) disc(ctx, x + dx, y - 0.035, 0.007, g.foam);
  } else if (kind === 1) {
    // A brass ewer with a long spout
    line(ctx, [[x + 0.03, y - 0.05], [x + 0.062, y - 0.07], [x + 0.068, y - 0.118]], brass, 0.011);
    line(ctx, [[x - 0.012, y - 0.13], [x - 0.06, y - 0.12], [x - 0.036, y - 0.055]], brass, 0.009);
    fill(ctx, [[x - 0.012, y - 0.15, 1], [x + 0.012, y - 0.15, 1], [x + 0.012, y - 0.105], [x + 0.046, y - 0.055], [x + 0.022, y - 0.013], [x + 0.028, y, 1], [x - 0.028, y, 1], [x - 0.022, y - 0.013], [x - 0.046, y - 0.055], [x - 0.012, y - 0.105]], brass);
    fill(ctx, [[x - 0.018, y - 0.15, 1], [x, y - 0.18, 1], [x + 0.018, y - 0.15, 1]], brass);
    line(ctx, [[x - 0.042, y - 0.056], [x, y - 0.05], [x + 0.042, y - 0.056]], ink, Math.max(0.005, thin));
    disc(ctx, x - 0.015, y - 0.075, 0.009, g.foam);
  } else if (kind === 2) {
    // Cushions beside a tray with glasses
    fill(ctx, [[x - 0.09, y - 0.008], [x - 0.095, y - 0.058, 1], [x - 0.04, y - 0.05], [x + 0.015, y - 0.058, 1], [x + 0.01, y - 0.008]], colors[0]);
    fill(ctx, [[x - 0.075, y - 0.05], [x - 0.07, y - 0.094, 1], [x - 0.03, y - 0.086], [x + 0.008, y - 0.092, 1], [x + 0.006, y - 0.05]], colors[1]);
    line(ctx, [[x - 0.085, y - 0.034], [x - 0.04, y - 0.027], [x + 0.008, y - 0.034]], g.foam, 0.007);
    disc(ctx, x + 0.075, y - 0.012, 0.05, brass, 0.3);
    disc(ctx, x + 0.075, y - 0.018, 0.04, lerpColor(brass, ink, 0.25), 0.28);
    for (const dx of [0.055, 0.08, 0.1]) fill(ctx, [[x + dx - 0.008, y - 0.045, 1], [x + dx + 0.008, y - 0.045, 1], [x + dx + 0.005, y - 0.018, 1], [x + dx - 0.005, y - 0.018, 1]], colors[1]);
  } else {
    peacock(ctx, x + 0.04, y, 0.2, 1, g, ink, thin);
  }
}

// scheme-mode: semantic — stone from the warmest colour, garden from greens and blues, bg tints the shaded gallery
export const piercedScreenGardens: PatternGenerator = {
  name: 'pierced-screen-gardens',
  displayName: 'Pierced Screen Gardens',
  description:
    'Pierced stone screens fill the arches of a cool palace gallery, each with another star lattice. Behind them lie cypresses, fountains, palms and birds in the sun, and the light falls in patterns on the floor. Jali, Mughal, Alhambra.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const screenScale = getParam(options, paramDefs, 'screenScale');
    const archSize = getParam(options, paramDefs, 'archSize');
    const sunlight = getParam(options, paramDefs, 'sunlight');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const strong = single ? [tint(0.3), tint(0.62), tint(0.45)] : withoutColor(withoutColor(pool, ink), pale);
    const [warm, green, blue, gold] = [16, 135, 205, 42].map((hue) => (single ? tint(0.5) : nearestHue(strong, hue)));
    const stone = single ? tint(night ? 0.2 : 0.26) : night ? lerpColor(bg, warm, 0.3) : lerpColor(lerpColor(bg, warm, 0.6), ink, 0.24);
    const stoneLit = single ? tint(0.5) : lerpColor(stone, pale, night ? 0.3 : 0.38);
    const stoneDark = lerpColor(stone, ink, night ? 0.55 : 0.5);
    const sunColor = lerpColor(pale, gold, single ? 0.04 : 0.2);
    const greens: Greens = {
      sky: single ? tint(0.93) : lerpColor(pale, blue, 0.32),
      haze: single ? tint(0.78) : lerpColor(lerpColor(pale, blue, 0.35), green, 0.4),
      sun: single ? tint(0.72) : gold,
      lawn: single ? tint(0.82) : lerpColor(green, pale, 0.42),
      leaf: single ? tint(0.62) : lerpColor(green, pale, 0.12),
      deep: single ? tint(0.46) : lerpColor(green, ink, 0.28),
      water: single ? tint(0.7) : lerpColor(blue, pale, 0.14),
      foam: pale,
      path: single ? tint(0.98) : lerpColor(pale, gold, 0.22),
      trunk: single ? tint(0.4) : lerpColor(warm, ink, 0.4),
      blooms: single ? [tint(0.56), pale, tint(0.36)] : [warm, ...withoutColor(withoutColor(strong, green), warm)],
      fruit: single ? tint(0.98) : gold,
      dark: lerpColor(ink, pale, 0.12),
    };
    const brass = single ? tint(0.86) : lerpColor(gold, pale, 0.12);
    const floor = single ? tint(night ? 0.28 : 0.36) : night ? lerpColor(bg, blue, 0.2) : lerpColor(lerpColor(bg, blue, 0.42), ink, 0.16);

    ctx.fillStyle = stone;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftRoll, orderRoll, openRoll, wayRoll] = rolls(place(0), 4);

    const pitch = 0.51 * archSize;
    const half = pitch * 0.385;
    const apex = SILL - Math.min(0.62, 0.58 * Math.sqrt(archSize));
    const cell = Math.max(0.082 * screenScale, 9.5 * thin * Math.sqrt(screenScale));
    const depth = Math.min(0.0065, cell * 0.085);
    const slant = (wayRoll < 0.5 ? 1 : -1) * 0.34;
    const fall = 0.42;

    const rows = Math.ceil(halfY - 0.3);
    for (let row = -rows; row <= rows; row++) {
      const own = rolls(place(1, row), 3);
      const lead = (shiftRoll - 0.5 + wrapIndex(row, 2) * 0.5) * pitch;
      const cols = Math.ceil((halfX + 0.4) / pitch) + 1;
      const bays = Array.from({ length: cols * 2 + 1 }, (_, i) => {
        const col = i - cols;
        const turn = col + row * 2 + Math.floor(openRoll * 4);
        const at = col * 3 + row * 2 + Math.floor(orderRoll * 7);
        const open = wrapIndex(turn, 4) === 1;
        return { col, x: col * pitch + lead, open, lattice: LATTICES[wrapIndex(at, 7)], garden: wrapIndex((open ? Math.floor(turn / 4) : col) + row + Math.floor(orderRoll * 4), 4), arch: wrapIndex(row + Math.floor(own[0] * 3), 3), rand: rolls(place(2, col, row), 12) };
      }).filter(({ x }) => Math.abs(x) < halfX + pitch);
      ctx.save();
      ctx.translate(0, row);

      // ── Floor in the shade with the light of the screens on it ──
      ctx.fillStyle = floor;
      ctx.fillRect(-halfX, FLOOR - 0.01, halfX * 2, 0.5 - FLOOR + 0.01 + thin);
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX, FLOOR, halfX * 2, 0.5 - FLOOR + thin);
      ctx.clip();
      const joint = lerpColor(floor, ink, 0.22);
      for (const y of [0.262, 0.31, 0.375, 0.457]) line(ctx, [[-halfX, y, 1], [halfX, y, 1]], joint, Math.max(0.003, thin));
      const tile = pitch / 3;
      for (let i = Math.floor((-halfX - lead) / tile) - 3; i * tile + lead < halfX + 0.4; i++) line(ctx, [[i * tile + lead - slant * 0.1, FLOOR, 1], [i * tile + lead + slant * 0.25, 0.5, 1]], joint, Math.max(0.003, thin));
      const glow = withAlpha(sunColor, mix(0.06, 0.14, sunlight));
      const light = withAlpha(sunColor, mix(0.34, 0.9, sunlight));
      for (const bay of bays) {
        ctx.save();
        // Height above the sill becomes distance from the wall
        ctx.transform(1, 0, -slant, -fall, bay.x + slant * SILL, FLOOR + fall * SILL);
        const outline = archOutline(bay.arch, half, apex);
        ctx.save();
        ctx.beginPath();
        trace(ctx, outline);
        ctx.clip();
        ctx.fillStyle = glow;
        ctx.fillRect(-half * 1.2, apex - 0.1, half * 2.4, 0.9);
        ctx.fillStyle = light;
        ctx.beginPath();
        if (bay.open) trace(ctx, outline);
        else traceHoles(ctx, bay.lattice, cell, half, apex, SILL);
        ctx.fill();
        ctx.strokeStyle = glow;
        ctx.lineWidth = Math.max(cell * 0.09, thin);
        ctx.stroke();
        ctx.restore();
        ctx.restore();
      }
      ctx.restore();

      // ── Wall ──
      ctx.fillStyle = stone;
      ctx.fillRect(-halfX, -0.5 - thin, halfX * 2, FLOOR + 0.5);
      for (const bay of bays) {
        if (!seen(bay.x, row, 0.75)) continue;
        ctx.save();
        ctx.translate(bay.x, 0);
        const outline = archOutline(bay.arch, half, apex);
        // Frame with inlaid flowers beside the arch
        const [fx, fy] = [pitch * 0.45, apex - 0.052];
        line(ctx, [[-fx, SILL, 1], [-fx, fy, 1], [fx, fy, 1], [fx, SILL, 1]], stoneLit, 0.007);
        for (const side of [-1, 1]) {
          const [sx, sy] = [side * (half * 0.86), apex + 0.018];
          const bloom = contrastingColor(stone, [strong[wrapIndex(bay.col + row + 1, strong.length)], pale], 1.5);
          line(ctx, [[sx, sy], [sx - side * 0.05, sy - 0.022], [sx - side * 0.09, sy - 0.032], [sx - side * 0.1, sy - 0.012]], stoneLit, 0.006);
          line(ctx, [[sx, sy], [sx + side * 0.012, sy + 0.05], [sx + side * 0.024, sy + 0.09], [sx + side * 0.006, sy + 0.1]], stoneLit, 0.006);
          for (const [dx, dy, turn] of [[-0.05, -0.02, -0.8], [-0.075, -0.03, 0.9], [0.013, 0.055, 0.4], [0.02, 0.08, 2.4]]) fill(ctx, petal(sx + side * dx, sy + dy, side > 0 ? turn : Math.PI - turn, 0.03, 0.02), stoneLit);
          for (let i = 0; i < 6; i++) fill(ctx, petal(sx, sy, (i / 6) * TAU + 0.5, 0.031, 0.026), bloom);
          disc(ctx, sx, sy, 0.009, stoneDark);
        }
        fill(ctx, archOutline(bay.arch, half, apex, 0.021), stoneLit);
        fill(ctx, archOutline(bay.arch, half, apex, 0.009), stoneDark);

        // Garden, seen through the screen or in full
        ctx.save();
        ctx.beginPath();
        trace(ctx, outline);
        ctx.clip();
        drawGarden(ctx, bay.garden, half, apex, greens, bay.rand);
        if (!bay.open) {
          const lattice = (color: string, dx: number, dy: number) => {
            ctx.save();
            ctx.translate(dx, dy);
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.rect(-half * 1.3, apex - 0.1, half * 2.6, SILL - apex + 0.2);
            traceHoles(ctx, bay.lattice, cell, half + 0.02, apex - 0.02, SILL + 0.02);
            ctx.fill('evenodd');
            ctx.restore();
          };
          const side = slant > 0 ? 1 : -1;
          lattice(stoneDark, side * depth * 1.7, depth * 1.5);
          lattice(lerpColor(stoneDark, sunColor, 0.42), side * depth * 0.85, depth * 0.75);
          lattice(lerpColor(stone, stoneLit, 0.12), 0, 0);
        } else {
          // Lit reveal, and a lamp that hangs in the open arch
          const dx = (slant > 0 ? -1 : 1) * 0.016;
          ctx.fillStyle = sunColor;
          ctx.beginPath();
          ctx.rect(-half * 1.4, apex - 0.1, half * 2.8, 0.9);
          trace(ctx, outline.map(([x, y, corner]): Pt => [x + dx, y + 0.01, corner]));
          ctx.fill('evenodd');
          const y = apex + 0.17;
          line(ctx, [[0, apex, 1], [0, y - 0.05, 1]], ink, Math.max(0.004, thin));
          fill(ctx, [[-0.016, y - 0.05, 1], [0.016, y - 0.05, 1], [0.034, y - 0.025], [0.04, y], [0.022, y + 0.032], [0, y + 0.055, 1], [-0.022, y + 0.032], [-0.04, y], [-0.034, y - 0.025]], ink);
          for (const lx of [-0.02, 0, 0.02]) fill(ctx, [[lx, y - 0.024, 1], [lx + 0.008, y], [lx, y + 0.022, 1], [lx - 0.008, y]], brass);
        }
        ctx.restore();
        if (bay.open) {
          // Doves on the sill
          for (const [dx, way] of [[-0.09, 1], [-0.045, -1]]) {
            const p = (px: number, py: number, corner?: 1): Pt => [dx + way * px, SILL + py, corner];
            fill(ctx, [p(0.03, -0.044, 1), p(0.018, -0.052), p(0.006, -0.044), p(-0.008, -0.03), p(-0.046, -0.012, 1), p(-0.012, -0.002), p(0.012, -0.008), p(0.02, -0.028)], pale);
            fill(ctx, [p(0.004, -0.028), p(-0.034, -0.014, 1), p(-0.008, -0.008)], greens.water);
            disc(ctx, dx + way * 0.017, SILL - 0.044, 0.0026, ink);
          }
        }
        ctx.restore();
      }

      // Sill, columns between the arches, cornice
      ctx.fillStyle = stoneLit;
      ctx.fillRect(-halfX, SILL, halfX * 2, 0.014);
      ctx.fillStyle = stoneDark;
      ctx.fillRect(-halfX, SILL + 0.014, halfX * 2, FLOOR - SILL - 0.014);
      const spring = apex + half * 1.12;
      for (const { x } of [...bays, { x: bays[bays.length - 1].x + pitch }]) {
        const cx = x - pitch / 2;
        for (const dx of [-0.017, 0.017]) {
          ctx.fillStyle = stoneDark;
          ctx.fillRect(cx + dx - 0.011, spring + 0.012, 0.022, SILL - spring - 0.03);
          ctx.fillStyle = stoneLit;
          ctx.fillRect(cx + dx + (slant > 0 ? -0.008 : -0.002), spring + 0.012, 0.0095, SILL - spring - 0.03);
        }
        fill(ctx, [[cx - 0.044, spring - 0.022, 1], [cx + 0.044, spring - 0.022, 1], [cx + 0.031, spring - 0.002], [cx + 0.03, spring + 0.016, 1], [cx - 0.03, spring + 0.016, 1], [cx - 0.031, spring - 0.002]], stoneLit);
        fill(ctx, [[cx - 0.034, SILL - 0.022, 1], [cx + 0.034, SILL - 0.022, 1], [cx + 0.044, SILL + 0.002, 1], [cx - 0.044, SILL + 0.002, 1]], stoneLit);
      }
      const top = -0.5;
      ctx.fillStyle = stoneDark;
      ctx.fillRect(-halfX, top - thin, halfX * 2, 0.062);
      const step = 0.062;
      for (let i = Math.floor(-halfX / step) - 1; i * step < halfX + step; i++) {
        const x = i * step;
        const color = contrastingColor(stoneDark, [strong[wrapIndex(i, strong.length)], pale], 1.5);
        fill(ctx, star(8, 0.0215, 0.0142).map(([px, py]): Pt => [x + px, top + 0.028 + py, 1]), color);
        disc(ctx, x, top + 0.028, 0.0062, stoneDark);
        fill(ctx, [[x + step / 2 - 0.006, top + 0.028, 1], [x + step / 2, top + 0.017, 1], [x + step / 2 + 0.006, top + 0.028, 1], [x + step / 2, top + 0.039, 1]], stoneLit);
        fill(ctx, [[x, top + 0.06, 1], [x + step, top + 0.06, 1], [x + step * 0.86, top + 0.073], [x + step / 2, top + 0.09, 1], [x + step * 0.14, top + 0.073]], stoneLit);
      }
      line(ctx, [[-halfX, top + 0.056, 1], [halfX, top + 0.056, 1]], stoneLit, 0.006);

      // ── Things in the gallery ──
      for (const bay of bays) {
        const roll = bay.rand;
        const wanted = bay.open || wrapIndex(bay.col * 2 + row, 5) < 2;
        if (!wanted || !seen(bay.x, row + 0.35, 0.4)) continue;
        const kind = bay.open ? 3 : Math.floor(roll[9] * 3);
        const colors = [strong[wrapIndex(bay.col, strong.length)], strong[wrapIndex(bay.col + 2, strong.length)]];
        drawThing(ctx, kind, bay.x + (roll[10] < 0.5 ? -1 : 1) * pitch * mix(0.26, 0.42, roll[11]), mix(kind === 3 ? 0.41 : 0.36, 0.46, roll[8]), greens, colors, ink, brass, thin);
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
