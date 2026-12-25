import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drawingSize', label: 'Drawing Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'powder', label: 'Powder (thin to thick)', min: 0.4, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lamps', label: 'Lamps (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (a: number, d: number): Dot => [Math.cos(a) * d, Math.sin(a) * d];

interface Paint {
  ink: string;
  pale: string;
  white: string;
  gold: string;
  floor: string;
  clay: string;
  leaf: string;
  blue: string;
  /** Powder colours that show on the floor. */
  powders: string[];
  /** The powder for outlines and guide dots. */
  chalk: string;
  skin: string;
  hair: string;
  shadow: string;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function trace(ctx: Ctx, points: readonly Dot[], close = false) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

/** A smooth closed shape through the points. */
function soft(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

/** Points of a smooth closed curve through `points`. */
function smooth(points: readonly Dot[], per: number): Dot[] {
  const n = points.length;
  return points.flatMap((p1, i) => {
    const [p0, p2, p3] = [points[(i - 1 + n) % n], points[(i + 1) % n], points[(i + 2) % n]];
    return Array.from({ length: per }, (_, k): Dot => {
      const t = k / per;
      const at = (axis: 0 | 1) =>
        0.5 * (2 * p1[axis] + (p2[axis] - p0[axis]) * t + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t + (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3);
      return [at(0), at(1)];
    });
  });
}

// ── Powder ──────────────────────────────────────────────────────────────────

/** Coloured powder let fall by hand, in a space where the drawing has the radius 1. */
class Powder {
  /** Edge of one grain. */
  private readonly grain: number;
  private readonly paint: Paint;
  readonly px: number;

  constructor(
    private readonly ctx: Ctx,
    paint: Paint,
    px: number,
    /** 1 is the usual amount. */
    private readonly amount: number,
    /** Share of the drawing that has its colours already. */
    readonly progress: number,
    private readonly rand: Rand,
  ) {
    this.paint = paint;
    this.px = px;
    this.grain = Math.max(0.0085, 1 / px);
  }

  private specks(color: string, points: readonly Dot[], size = 1) {
    const { ctx, grain } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    points.forEach(([x, y], i) => {
      const s = grain * size * (0.7 + ((i * 7) % 10) * 0.06);
      ctx.rect(x - s / 2, y - s / 2, s, s);
    });
    ctx.fill();
  }

  /** Uneven edge, with grains that fell beside it. */
  private spill(color: string, outline: readonly Dot[], spread: number) {
    const { rand, px } = this;
    const density = Math.min(34, px * 0.2) * (0.55 + 0.45 * this.amount);
    const grains: Dot[] = [];
    outline.forEach(([x, y], i) => {
      const [nx, ny] = outline[(i + 1) % outline.length];
      const long = Math.hypot(nx - x, ny - y);
      const count = long * density + rand();
      for (let k = 1; k < count; k++) {
        const [t, d, s] = rolls(rand, 3);
        const off = (s < 0.5 ? -1 : 1) * d * d * spread;
        grains.push([lerp(x, nx, t) - ((ny - y) / (long || 1)) * off, lerp(y, ny, t) + ((nx - x) / (long || 1)) * off]);
      }
    });
    this.specks(color, grains);
  }

  private rough(points: readonly Dot[], amount: number): Dot[] {
    const step = Math.max(0.03, 3 / this.px);
    return points.flatMap(([x, y], i) => {
      const [nx, ny] = points[(i + 1) % points.length];
      const n = Math.max(1, Math.min(14, Math.round(Math.hypot(nx - x, ny - y) / step)));
      return Array.from({ length: n }, (_, k): Dot => {
        const [a, b] = rolls(this.rand, 2);
        return [lerp(x, nx, k / n) + (a - 0.5) * amount, lerp(y, ny, k / n) + (b - 0.5) * amount];
      });
    });
  }

  /** A field of colour. `order` tells when it gets its colour: later than `progress` means not yet. */
  fill(points: readonly Dot[], color: string, order = 0) {
    if (order > this.progress) return;
    const { ctx, paint, rand, px } = this;
    const outline = this.rough(points, 0.016 + 0.006 * this.amount);
    // The heap throws a thin shadow.
    if (px > 20) {
      ctx.save();
      ctx.translate(0.009 * this.amount, 0.013 * this.amount);
      ctx.fillStyle = paint.shadow;
      ctx.beginPath();
      trace(ctx, outline, true);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx, outline, true);
    ctx.fill();
    if (px < 26) return;
    this.spill(color, outline, 0.05 + 0.02 * this.amount);
    // Lighter and darker grains inside
    const [cx, cy] = points.reduce(([a, b], [x, y]) => [a + x / points.length, b + y / points.length], [0, 0]);
    const size = points.reduce((most, [x, y]) => Math.max(most, Math.hypot(x - cx, y - cy)), 0);
    const count = Math.min(90, size * px * 0.9);
    for (const tone of [lerpColor(color, paint.white, 0.38), lerpColor(color, paint.ink, 0.26)]) {
      const grains: Dot[] = [];
      for (let i = 0; i < count / 2; i++) {
        const [a, d] = rolls(rand, 2);
        const [x, y] = outline[Math.floor(a * outline.length)];
        grains.push([lerp(cx, x, Math.sqrt(d) * 0.94), lerp(cy, y, Math.sqrt(d) * 0.94)]);
      }
      this.specks(tone, grains);
    }
  }

  /** A line that runs out of the hand: a little wider here, a little thinner there. */
  line(points: readonly Dot[], color: string, width = 0.028, closed = false) {
    const { rand, ctx, paint, px } = this;
    const path = closed ? [...points, points[0]] : points;
    const own = width * 0.5 * (0.3 + 0.7 * this.amount);
    const half = Math.max((0.25 + 0.4 * this.amount) / px, own);
    const [left, right]: Dot[][] = [[], []];
    path.forEach(([x, y], i) => {
      const [ax, ay] = path[Math.max(0, i - 1)];
      const [bx, by] = path[Math.min(path.length - 1, i + 1)];
      const long = Math.hypot(bx - ax, by - ay) || 1;
      const [nx, ny] = [-(by - ay) / long, (bx - ax) / long];
      const [a, b] = rolls(rand, 2);
      left.push([x + nx * half * (0.68 + a * 0.62), y + ny * half * (0.68 + a * 0.62)]);
      right.unshift([x - nx * half * (0.68 + b * 0.62), y - ny * half * (0.68 + b * 0.62)]);
    });
    const draw = (dx: number, dy: number, tone: string) => {
      ctx.fillStyle = tone;
      ctx.beginPath();
      trace(ctx, [...left, ...right].map(([x, y]): Dot => [x + dx, y + dy]), true);
      ctx.fill();
    };
    if (px > 30) draw(0.006, 0.009, paint.shadow);
    // A line thinner than a pixel gets paler, or the outlines would hide the colours of a tiny drawing.
    draw(0, 0, withAlpha(color, Math.max(0.3, Math.min(1, (own / half) * 1.3))));
    if (px > 40) this.spill(color, path, half * 2.6);
  }

  /** A pinch of powder: a small heap. */
  heap(x: number, y: number, r: number, color: string, order = 0) {
    if (order > this.progress) return;
    const { ctx, paint, rand, px } = this;
    const size = Math.max(1 / px, r * (0.72 + 0.28 * this.amount));
    if (size * px < 1.6) {
      disc(ctx, x, y, size, size, withAlpha(color, Math.max(0.3, Math.min(1, (r / size) * 1.2))));
      return;
    }
    disc(ctx, x + size * 0.22, y + size * 0.3, size, size, paint.shadow);
    const bumps = rolls(rand, 9);
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx, bumps.map((b, i): Dot => {
      const [dx, dy] = polar((i / 9) * TAU, size * (0.88 + b * 0.24));
      return [x + dx, y + dy];
    }), true);
    ctx.fill();
    if (size * px < 4) return;
    disc(ctx, x - size * 0.22, y - size * 0.25, size * 0.42, size * 0.4, lerpColor(color, paint.white, 0.32));
  }

  /** The guide: small dots that are laid out before anything else. */
  guide(points: readonly Dot[]) {
    for (const [x, y] of points) this.heap(x, y, 0.017, this.paint.chalk);
  }
}

// ── The drawings: they fit in a circle of radius 1 ──────────────────────────

interface Hues {
  a: string;
  b: string;
  c: string;
  d: string;
}

type Drawing = (powder: Powder, hues: Hues, paint: Paint, rand: Rand) => void;

const ringDots = (count: number, d: number, turn = 0) => Array.from({ length: count }, (_, i) => polar(turn + (i / count) * TAU, d));

const circle = (d: number, count = 48): Dot[] => ringDots(count, d);

/** A petal that points away from the middle. */
function petal(a: number, from: number, to: number, wide: number, tip = 0.5): Dot[] {
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  const put = ([d, s]: Dot): Dot => [cos * d - sin * s, sin * d + cos * s];
  const steps = 7;
  const side = (s: number) => Array.from({ length: steps }, (_, i): Dot => {
    const t = i / steps;
    return put([lerp(from, to, t), s * wide * Math.sin(Math.PI * t ** (0.62 + tip * 0.5)) ** (0.75 + tip * 0.4)]);
  });
  return [...side(-1), put([to, 0]), ...side(1).slice(1).reverse()];
}

const flowerHeart = (p: Powder, h: Hues, paint: Paint, r: number) => {
  p.fill(circle(r, 20), h.c);
  p.line(circle(r, 24), paint.chalk, 0.024, true);
  for (const [x, y] of ringDots(8, r * 0.58)) p.heap(x, y, r * 0.13, paint.chalk);
  p.heap(0, 0, r * 0.26, h.a);
};

const lotus: Drawing = (p, h, paint, rand) => {
  const [turn, many] = rolls(rand, 2);
  const n = many < 0.5 ? 8 : 10;
  const spin = turn * TAU;
  const wide = (Math.PI / n) * 0.62;
  p.guide(ringDots(n * 2, 1, spin + Math.PI / n / 2));
  for (let i = 0; i < n; i++) {
    const [a, order] = [spin + ((i + 0.5) / n) * TAU, (i + 0.5) / n];
    const [d1, d2] = rolls(rand, 2);
    const outer = petal(a + (d1 - 0.5) * 0.04, 0.42, 0.9 + d2 * 0.05, wide * 0.98, 0.2);
    p.fill(outer, h.d, order);
    p.line(outer, paint.chalk, 0.022, true);
  }
  for (let i = 0; i < n; i++) {
    const [a, order] = [spin + (i / n) * TAU, i / n];
    const [d1, d2] = rolls(rand, 2);
    const at = a + (d1 - 0.5) * 0.05;
    const inner = petal(at, 0.24, 0.74 + d2 * 0.05, wide * 0.92, 0.3);
    p.fill(inner, h.a, order);
    p.fill(petal(at, 0.3, 0.58, wide * 0.46, 0.4), h.b, order);
    p.line(inner, paint.chalk, 0.028, true);
    p.line([polar(at, 0.32), polar(at, 0.5)], paint.chalk, 0.018);
    p.heap(...polar(at, 0.86), 0.034, h.b, order);
  }
  flowerHeart(p, h, paint, 0.25);
};

const mangoes: Drawing = (p, h, paint, rand) => {
  const [turn, many] = rolls(rand, 2);
  const n = many < 0.5 ? 6 : 7;
  p.guide(ringDots(n * 3, 1.0, turn * TAU));
  p.line(circle(0.33, 40), h.d, 0.05, true);
  for (let i = 0; i < n; i++) {
    const order = i / n;
    const a = (turn + i / n) * TAU;
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const grow = 0.95 + rand() * 0.1;
    // A mango shape with its tip curled to one side
    const put = (s: number, dx = 0) => (list: readonly Dot[]) => smooth(list.map(([x, y]): Dot => {
      const [u, v] = [0.62 + dx + (x * s) * grow, y * s * grow];
      return [cos * u - sin * v, sin * u + cos * v];
    }), 4);
    const mango: readonly Dot[] = [[-0.28, 0], [-0.14, -0.21], [0.08, -0.19], [0.22, -0.02], [0.34, 0.14], [0.3, 0.27], [0.17, 0.24], [0.02, 0.21], [-0.16, 0.18]];
    p.fill(put(1)(mango), h.a, order);
    p.fill(put(0.62, -0.03)(mango), h.b, order);
    p.fill(put(0.3, -0.05)(mango), h.c, order);
    p.line(put(1)(mango), paint.chalk, 0.028, true);
    for (let k = 0; k < 5; k++) {
      const t = -0.8 + k * 0.42;
      const [x, y] = [0.6 + Math.cos(t - 1.5) * 0.29, Math.sin(t - 1.5) * 0.29];
      p.heap(cos * x - sin * y, sin * x + cos * y, 0.022, h.d, order);
    }
  }
  flowerHeart(p, h, paint, 0.2);
};

/** Endless lines that loop around a field of dots. */
const kolam: Drawing = (p, h, paint, rand) => {
  const [turn, kind] = rolls(rand, 2);
  const lobes = kind < 0.5 ? 4 : 6;
  const spin = turn * TAU;
  const steps = 150;
  const loop = (mid: number, swing: number, phase: number): Dot[] => Array.from({ length: steps }, (_, i) => {
    const t = (i / steps) * TAU;
    return polar(t + spin, mid + swing * Math.cos(lobes * t + phase));
  });
  const n = lobes * 2;
  for (let i = 0; i < n; i++) {
    const a = spin + (i / n) * TAU;
    const [x, y] = polar(a, 0.8);
    p.fill(circle(0.095, 14).map(([u, v]): Dot => [x + u, y + v]), i % 2 ? h.a : h.b, i / n);
    const b = a + Math.PI / n;
    p.fill(petal(b, 0.4, 0.62, 0.075, 0.5), h.d, i / n);
    p.guide([polar(b, 0.9), polar(b, 0.3)]);
  }
  p.fill(circle(0.17, 18), h.c);
  p.line(loop(0.69, 0.27, 0), paint.chalk, 0.036, true);
  p.line(loop(0.69, 0.27, Math.PI), paint.chalk, 0.036, true);
  p.line(loop(0.34, 0.14, 0), h.a, 0.034, true);
  p.line(loop(0.34, 0.14, Math.PI), h.b, 0.034, true);
  for (const [x, y] of ringDots(n, 0.8, spin)) p.heap(x, y, 0.04, paint.chalk);
  p.heap(0, 0, 0.06, paint.chalk);
};

const starField: Drawing = (p, h, paint, rand) => {
  const [turn, kind] = rolls(rand, 2);
  const n = kind < 0.5 ? 8 : 6;
  const spin = turn * TAU;
  p.guide(ringDots(n * 2, 0.96, spin));
  for (let i = 0; i < n; i++) {
    const [a, half, order] = [spin + (i / n) * TAU, Math.PI / n, i / n];
    const [tip, side, other, near] = [polar(a, 0.96), polar(a + half, 0.56), polar(a - half, 0.56), polar(a, 0.34)];
    p.fill([near, side, tip], h.a, order);
    p.fill([near, tip, other], h.b, order);
    p.fill([polar(a + half, 0.58), polar(a + half * 0.42, 0.8), polar(a + half, 0.92), polar(a + half * 1.58, 0.8)], h.d, order + 0.06);
  }
  const star = Array.from({ length: n * 2 }, (_, i) => polar(spin + (i / (n * 2)) * TAU, i % 2 ? 0.56 : 0.96));
  const dense = star.flatMap((from, i) => {
    const to = star[(i + 1) % star.length];
    return [0, 0.25, 0.5, 0.75].map((t): Dot => [lerp(from[0], to[0], t), lerp(from[1], to[1], t)]);
  });
  p.line(dense, paint.chalk, 0.03, true);
  for (let i = 0; i < n; i++) p.line([0.36, 0.55, 0.75, 0.94].map((d) => polar(spin + (i / n) * TAU, d)), paint.chalk, 0.02);
  p.fill(circle(0.35, 26), h.c);
  for (let i = 0; i < n; i++) p.fill(petal(spin + ((i + 0.5) / n) * TAU, 0.1, 0.33, 0.075, 0.4), i % 2 ? h.a : h.d);
  p.line(circle(0.35, 32), paint.chalk, 0.026, true);
  p.heap(0, 0, 0.07, paint.chalk);
};

/** A peacock that spreads its tail. */
const peacock: Drawing = (p, h, paint, rand) => {
  const [flip, many] = rolls(rand, 2);
  const s = flip < 0.5 ? 1 : -1;
  const n = many < 0.5 ? 9 : 11;
  const base: Dot = [0, 0.34];
  const from = (a: number, d: number): Dot => [base[0] + Math.cos(a) * d, base[1] + Math.sin(a) * d];
  const shift = (points: readonly Dot[], [x, y]: Dot = base) => points.map(([u, v]): Dot => [u + x, v + y]);
  p.guide(Array.from({ length: 15 }, (_, i) => from(-Math.PI * lerp(1.1, -0.1, i / 14), 1.2)).filter(([x, y]) => Math.hypot(x, y) < 1.08));
  for (let i = 0; i < n; i++) {
    const order = i / n;
    const a = -Math.PI * lerp(1.06, -0.06, i / (n - 1));
    const long = 1.02 + 0.14 * Math.sin((i / (n - 1)) * Math.PI);
    p.fill(shift(petal(a, 0.2, long, 0.155, 0.9)), i % 2 ? h.d : paint.leaf, order);
    const [x, y] = from(a, long - 0.2);
    p.fill(shift(petal(a, -0.13, 0.15, 0.1, 0.1), [x, y]), h.b, order);
    p.fill(circle(0.062, 12).map(([u, v]): Dot => [u + x, v + y]), h.a, order);
    p.heap(x, y, 0.03, paint.ink, order);
    p.line([from(a, 0.3), from(a, 0.55), from(a, long - 0.34)], paint.chalk, 0.02);
    p.line(shift(petal(a, 0.2, long, 0.155, 0.9)), paint.chalk, 0.02, true);
  }
  const body: Dot[] = ([[0.02, -0.48], [0.13, -0.4], [0.12, -0.22], [0.1, -0.06], [0.24, 0.1], [0.26, 0.3], [0.08, 0.46], [-0.14, 0.42], [-0.24, 0.24], [-0.16, 0.04], [-0.05, -0.14], [-0.07, -0.34]] as const).map(([x, y]) => [x * s, y + base[1]]);
  const shape = smooth(body, 4);
  p.fill(shape, paint.blue);
  p.line(shape, paint.chalk, 0.026, true);
  p.fill(shift([[0.12, -0.42], [0.27, -0.36], [0.12, -0.32]].map(([x, y]): Dot => [x * s, y])), paint.gold);
  p.heap(0.05 * s, base[1] - 0.38, 0.026, paint.chalk);
  for (const x of [-0.09, 0, 0.09]) {
    p.line([[0.02 * s, base[1] - 0.48], [(0.02 + x) * s, base[1] - 0.63]], paint.chalk, 0.018);
    p.heap((0.02 + x) * s, base[1] - 0.65, 0.024, h.b);
  }
  for (const [x, y] of [[-0.08, 0.14], [0.06, 0.12], [-0.02, 0.24], [0.12, 0.24], [-0.12, 0.28], [0.04, 0.34]]) p.heap(x * s, base[1] + y, 0.024, h.c);
  // Ground line with buds
  p.line(Array.from({ length: 21 }, (_, i): Dot => [lerp(-0.72, 0.72, i / 20), 0.84 + 0.03 * Math.sin(i * 0.9)]), h.a, 0.045);
  for (let i = 0; i < 7; i++) p.heap(lerp(-0.62, 0.62, i / 6), 0.92, 0.036, i % 2 ? h.b : h.c);
};

/** Two fish that chase each other. */
const fishes: Drawing = (p, h, paint, rand) => {
  const turn = rand() * TAU;
  p.guide(ringDots(20, 0.98, turn));
  p.line(circle(0.88, 60), h.d, 0.05, true);
  for (const k of [0, 1]) {
    const a = turn + k * Math.PI;
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const put = (list: readonly Dot[]) => list.map(([x, y]): Dot => [cos * x - sin * (y - 0.37), sin * x + cos * (y - 0.37)]);
    const [main, other] = k ? [h.b, h.a] : [h.a, h.b];
    const body = smooth(put([[0.62, 0.12], [0.46, -0.12], [0.16, -0.25], [-0.16, -0.17], [-0.42, 0.06], [-0.16, 0.22], [0.16, 0.27], [0.46, 0.24]]), 4);
    const tail = smooth(put([[-0.36, 0.05], [-0.58, -0.16], [-0.72, -0.1], [-0.62, 0.1], [-0.66, 0.32], [-0.5, 0.3]]), 3);
    p.fill(tail, other, k * 0.5);
    p.line(tail, paint.chalk, 0.024, true);
    p.fill(smooth(put([[0.3, -0.2], [0.1, -0.4], [-0.08, -0.34], [-0.04, -0.2]]), 3), other, k * 0.5);
    p.fill(body, main, k * 0.5);
    for (let i = 0; i < 4; i++) {
      const x = 0.22 - i * 0.14;
      p.line(put(Array.from({ length: 7 }, (_, j): Dot => [x - 0.07 * Math.cos(((j / 6) - 0.5) * Math.PI), lerp(-0.15, 0.17, j / 6) + 0.02])), paint.chalk, 0.019);
    }
    p.line(body, paint.chalk, 0.028, true);
    const [[ex, ey]] = put([[0.42, 0.02]]);
    p.heap(ex, ey, 0.05, paint.chalk);
    p.heap(ex, ey, 0.024, paint.ink);
  }
  for (const s of [-1, 1]) {
    for (const [x, y] of ringDots(5, 0.1).map(([u, v]): Dot => [u + Math.cos(turn) * 0.76 * s, v + Math.sin(turn) * 0.76 * s])) p.heap(x, y, 0.045, h.c);
  }
};

const DRAWINGS: readonly Drawing[] = [lotus, peacock, starField, mangoes, kolam, peacock, fishes];

// ── Small drawings ──────────────────────────────────────────────────────────

const blossom: Drawing = (p, h, paint, rand) => {
  const [turn, many] = rolls(rand, 2);
  const n = 5 + Math.floor(many * 4);
  for (let i = 0; i < n; i++) {
    const a = (turn + i / n) * TAU;
    const shape = petal(a, 0.2, 0.86, 1.5 / n, 0.1);
    p.fill(shape, h.a);
    p.fill(petal(a, 0.26, 0.6, 0.62 / n, 0.3), h.b);
    p.line(shape, paint.chalk, 0.06, true);
    p.heap(...polar(a + Math.PI / n, 0.88), 0.07, h.d);
  }
  p.fill(circle(0.24, 14), h.c);
};

/** Footsteps of good fortune that walk into the house. */
const footsteps: Drawing = (p, h, paint, rand) => {
  const turn = (rand() - 0.5) * 1.2;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  for (const s of [-1, 1]) {
    const put = (list: readonly Dot[]) => list.map(([x, y]): Dot => {
      const [u, v] = [s * (0.36 + x * 0.9), y + s * 0.16];
      return [cos * u - sin * v, sin * u + cos * v];
    });
    p.fill(smooth(put([[-0.12, 0.62], [0.12, 0.64], [0.17, 0.42], [0.1, 0.16], [0.24, -0.16], [0.16, -0.4], [-0.14, -0.42], [-0.24, -0.2], [-0.1, 0.12], [-0.16, 0.4]]), 3), paint.chalk);
    for (let i = 0; i < 5; i++) {
      const [[x, y]] = put([[-0.2 + i * 0.105, -0.58 - 0.09 * Math.sin((i / 4) * 2.2 + 0.2) + i * 0.02]]);
      p.heap(x, y, 0.085 - i * 0.009, paint.chalk);
    }
    const [[x, y]] = put([[0, -0.2]]);
    p.heap(x, y, 0.09, h.a);
    p.line(put([[-0.06, 0.02], [0, 0.14], [0.02, 0.3]]), h.a, 0.05);
  }
};

const starlet: Drawing = (p, h, paint, rand) => {
  const turn = rand() * TAU;
  const n = 8;
  for (let i = 0; i < n; i++) {
    const a = turn + (i / n) * TAU;
    p.fill([polar(a, 0.92), polar(a + 0.36, 0.42), polar(a - 0.36, 0.42)], i % 2 ? h.a : h.b);
  }
  p.line(Array.from({ length: n * 4 }, (_, i) => polar(turn + (i / (n * 4)) * TAU, lerp(0.92, 0.46, 1 - Math.abs(1 - (i % 4) / 2)))), paint.chalk, 0.055, true);
  p.fill(circle(0.38, 18), h.c);
  p.heap(0, 0, 0.15, paint.chalk);
};

const leafSprig: Drawing = (p, h, paint, rand) => {
  const turn = rand() * TAU;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const put = (list: readonly Dot[]) => list.map(([x, y]): Dot => [cos * x - sin * y, sin * x + cos * y]);
  p.line(put([[-0.9, 0.14], [-0.4, 0.02], [0.1, 0.02], [0.56, -0.08]]), paint.chalk, 0.06);
  for (let i = 0; i < 6; i++) {
    const s = i % 2 ? 1 : -1;
    const x = -0.62 + i * 0.19;
    p.fill(put(petal(s * 0.9, 0, 0.5, 0.13, 0.4).map(([u, v]): Dot => [u + x, v + 0.03])), i % 3 ? paint.leaf : h.d);
  }
  for (const [x, y] of ringDots(6, 0.17).map(([u, v]): Dot => [u + 0.7, v - 0.1])) p.heap(...put([[x, y]])[0], 0.1, h.a);
  p.heap(...put([[0.7, -0.1]])[0], 0.1, h.c);
};

const SMALL_DRAWINGS: readonly Drawing[] = [blossom, footsteps, starlet, leafSprig, blossom];

// ── Things that stand on the floor: they fit in a circle of radius 1 ────────

function drawLamp(ctx: Ctx, paint: Paint, px: number, rand: Rand) {
  const [turn, flick] = rolls(rand, 2);
  const { clay, ink, gold, white } = paint;
  const dark = lerpColor(clay, ink, 0.42);
  const a = Math.PI * (0.15 + turn * 0.7);
  const spout = polar(a, 0.72);
  disc(ctx, 0.12, 0.2, 0.86, 0.72, paint.shadow);
  if (px < 4) {
    disc(ctx, 0, 0, 0.84, 0.72, clay);
    disc(ctx, 0, 0.03, 0.52, 0.4, dark);
    disc(ctx, spout[0], spout[1] - 0.4, 0.24, 0.52, lerpColor(gold, white, 0.35));
    return;
  }
  const bowl = (grow: number): Dot[] => Array.from({ length: 24 }, (_, i) => {
    const t = (i / 24) * TAU;
    const lip = Math.max(0, Math.cos(t - a)) ** 9 * 0.3;
    return [Math.cos(t) * (0.74 + lip + grow), Math.sin(t) * (0.62 + lip + grow)];
  });
  soft(ctx, dark, bowl(0.05).map(([x, y]): Dot => [x, y + 0.12]));
  soft(ctx, clay, bowl(0));
  if (px > 9) {
    ctx.fillStyle = contrastingColor(clay, [white, gold, ink], 1.6);
    ctx.beginPath();
    for (let i = 0; i < 12; i++) {
      const [x, y] = [Math.cos((i / 12) * TAU) * 0.65, Math.sin((i / 12) * TAU) * 0.53];
      ctx.moveTo(x + 0.055, y);
      ctx.arc(x, y, 0.055, 0, TAU);
    }
    ctx.fill();
  }
  soft(ctx, dark, bowl(-0.17));
  soft(ctx, lerpColor(gold, ink, 0.3), bowl(-0.23).map(([x, y]): Dot => [x, y + 0.03]));
  const [fx, fy] = [spout[0], spout[1] * 0.9 - 0.02];
  line(ctx, lerpColor(paint.pale, ink, 0.15), 0.1, [[0, 0.02], [fx * 0.9, fy * 0.9]]);
  const lean = (flick - 0.5) * 0.24;
  soft(ctx, lerpColor(gold, clay, 0.45), [[fx + lean, fy - 1.12], [fx + 0.25, fy - 0.38], [fx + 0.18, fy + 0.04], [fx, fy + 0.13], [fx - 0.18, fy + 0.04], [fx - 0.25, fy - 0.38]]);
  soft(ctx, lerpColor(gold, white, 0.35), [[fx + lean * 0.7, fy - 0.84], [fx + 0.16, fy - 0.3], [fx + 0.1, fy + 0.03], [fx - 0.1, fy + 0.03], [fx - 0.16, fy - 0.3]]);
  soft(ctx, white, [[fx + lean * 0.4, fy - 0.5], [fx + 0.08, fy - 0.18], [fx, fy], [fx - 0.08, fy - 0.18]]);
}

function drawMarigold(ctx: Ctx, paint: Paint, color: string, px: number, rand: Rand) {
  const turn = rand() * TAU;
  disc(ctx, 0.1, 0.15, 0.88, 0.88, paint.shadow);
  const rings = px > 11 ? [[0.9, 15, 0], [0.7, 12, 0.22], [0.48, 9, 0.42], [0.26, 6, 0.6]] : [[0.9, 11, 0], [0.55, 8, 0.4]];
  for (const [d, n, light] of rings) {
    ctx.fillStyle = light < 0.3 ? lerpColor(color, paint.ink, 0.24 - light) : lerpColor(color, paint.white, light - 0.3);
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const [x, y] = polar(turn + ((i + light) / n) * TAU, d * 0.74);
      ctx.moveTo(x + d * 0.3, y);
      ctx.arc(x, y, d * 0.3, 0, TAU);
    }
    ctx.arc(0, 0, d * 0.7, 0, TAU);
    ctx.fill();
  }
}

/** Marigolds laid in a ring, with an empty place for a lamp in the middle. */
function drawWreath(ctx: Ctx, paint: Paint, tones: readonly string[], px: number, rand: Rand) {
  const [turn, start] = rolls(rand, 2);
  const n = 9;
  for (let i = 0; i < n; i++) {
    const [x, y] = polar((turn + i / n) * TAU, 0.72);
    const [lx, ly] = polar((turn + (i + 0.5) / n) * TAU, 0.98);
    soft(ctx, lerpColor(paint.leaf, paint.ink, 0.15), [[lx, ly], [lx * 0.8 - ly * 0.12, ly * 0.8 + lx * 0.12], [lx * 0.62, ly * 0.62], [lx * 0.8 + ly * 0.12, ly * 0.8 - lx * 0.12]]);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(0.25, 0.25);
    drawMarigold(ctx, paint, tones[(i + Math.floor(start * 2)) % tones.length], px * 0.25, rand);
    ctx.restore();
  }
}

function drawPetals(ctx: Ctx, paint: Paint, colors: readonly string[], rand: Rand) {
  for (let i = 0; i < 4; i++) {
    const [a, d, turn, tone] = rolls(rand, 4);
    const [x, y] = polar(((i + a * 0.6) / 4) * TAU, 0.25 + d * 0.55);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn * TAU);
    disc(ctx, 0.05, 0.08, 0.33, 0.17, paint.shadow);
    soft(ctx, pick(colors, tone), [[-0.34, 0], [-0.1, -0.19], [0.24, -0.15], [0.32, 0.02], [0.2, 0.17], [-0.12, 0.15]]);
    line(ctx, lerpColor(pick(colors, tone), paint.white, 0.4), 0.05, [[-0.2, 0], [0.16, 0]]);
    ctx.restore();
  }
}

/** Metal bowls with cones of powder. */
function drawBowls(ctx: Ctx, paint: Paint, px: number, amount: number, rand: Rand) {
  const { gold, ink, white, pale, powders } = paint;
  const [turn, start, tone] = rolls(rand, 3);
  const metal = tone < 0.6 ? gold : lerpColor(pale, ink, 0.25);
  for (let i = 0; i < 3; i++) {
    const [x, y] = polar((turn + i / 3) * TAU, 0.5);
    const color = powders[(Math.floor(start * powders.length) + i) % powders.length];
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(0.46, 0.46);
    const powder = new Powder(ctx, paint, px * 0.46, amount, 1, rand);
    disc(ctx, 0.16, 0.24, 1.02, 1, paint.shadow);
    if (i === 0) powder.fill(petal(turn * TAU, 0.5, 1.75, 0.34, 0), color);
    disc(ctx, 0, 0, 1, 1, lerpColor(metal, ink, 0.45));
    disc(ctx, 0, 0, 0.93, 0.93, metal);
    disc(ctx, 0, 0, 0.8, 0.8, lerpColor(metal, ink, 0.4));
    powder.fill(circle(0.74, 18), color);
    soft(ctx, lerpColor(color, white, 0.3), [[-0.56, -0.2], [-0.2, -0.56], [0.06, -0.06], [-0.06, 0.06]]);
    soft(ctx, lerpColor(color, ink, 0.25), [[0.04, 0], [0.6, 0.06], [0.3, 0.56], [-0.04, 0.5]]);
    ctx.strokeStyle = lerpColor(metal, white, 0.6);
    ctx.lineWidth = 0.07;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, 0, 0.87, 3.4, 4.6);
    ctx.stroke();
    ctx.restore();
  }
}

/** Someone who kneels on the floor and draws, seen from above. The hand ends at (1, 0). */
function drawPainter(ctx: Ctx, paint: Paint, hue: string, second: string, powder: string, rand: Rand) {
  const { ink, pale, gold, skin, hair, white } = paint;
  const [style, flip, flower] = rolls(rand, 3);
  const s = flip < 0.5 ? 1 : -1;
  const cloth = contrastingColor(skin, [hue, lerpColor(hue, white, 0.3), lerpColor(hue, white, 0.5), lerpColor(hue, white, 0.65), ink], 1.9);
  const dark = lerpColor(cloth, ink, 0.32);
  const trim = contrastingColor(cloth, [second, gold, pale, ink], 1.7);
  const skinDark = lerpColor(skin, ink, 0.28);
  const at = (list: readonly Dot[]) => list.map(([x, y]): Dot => [x, y * s]);
  ctx.save();
  ctx.translate(0.05, 0.08);
  soft(ctx, paint.shadow, at([[-1.02, -0.3], [-0.7, -0.62], [-0.2, -0.56], [0.2, -0.3], [0.3, 0.3], [-0.16, 0.58], [-0.7, 0.62], [-1.02, 0.3]]));
  ctx.restore();
  // Legs under a wide cloth, spread on the floor
  soft(ctx, dark, at([[-1, -0.3], [-0.72, -0.6], [-0.3, -0.52], [-0.02, -0.3], [0, 0.3], [-0.3, 0.52], [-0.72, 0.6], [-1, 0.32], [-0.94, 0]]));
  soft(ctx, cloth, at([[-0.94, -0.28], [-0.7, -0.54], [-0.32, -0.46], [-0.04, -0.28], [-0.02, 0.28], [-0.32, 0.46], [-0.7, 0.54], [-0.94, 0.28], [-0.88, 0]]));
  for (const [x, w] of [[-0.86, 0.05], [-0.77, 0.022]]) line(ctx, trim, w, at([[x + 0.12, -0.44], [x, -0.2], [x + 0.03, 0], [x, 0.2], [x + 0.12, 0.44]]));
  for (const [x, y] of [[-0.6, -0.28], [-0.62, 0], [-0.6, 0.28], [-0.42, -0.15], [-0.42, 0.15]]) disc(ctx, x, y, 0.035, 0.035, trim);
  // Resting arm
  line(ctx, skinDark, 0.135, at([[0.12, 0.3], [0.36, 0.44], [0.52, 0.36]]));
  line(ctx, skin, 0.105, at([[0.12, 0.3], [0.36, 0.43], [0.52, 0.35]]));
  disc(ctx, 0.56, 0.33 * s, 0.09, 0.07, skin, -0.4 * s);
  line(ctx, dark, 0.2, at([[-0.02, 0.26], [0.16, 0.33]]));
  line(ctx, cloth, 0.17, at([[-0.02, 0.25], [0.15, 0.32]]));
  // Drawing arm with bangles, powder falls from the fingers
  line(ctx, skinDark, 0.135, at([[0.12, -0.28], [0.5, -0.3], [0.84, -0.09]]));
  line(ctx, skin, 0.105, at([[0.12, -0.29], [0.5, -0.31], [0.84, -0.1]]));
  soft(ctx, skin, at([[0.78, -0.16], [0.88, -0.13], [1, -0.03], [0.97, 0.02], [0.86, -0.02], [0.78, -0.05]]));
  line(ctx, skin, 0.045, at([[0.84, -0.12], [0.93, -0.08], [1, 0]]));
  line(ctx, skinDark, 0.016, at([[0.86, -0.06], [0.95, -0.01]]));
  for (const x of [0.62, 0.67, 0.72]) line(ctx, x === 0.67 ? trim : gold, 0.03, at([[x - 0.035, -0.31 + (x - 0.62) * 0.62], [x + 0.035, -0.17 + (x - 0.62) * 0.62]]), 'butt');
  line(ctx, dark, 0.2, at([[-0.02, -0.26], [0.2, -0.29]]));
  line(ctx, cloth, 0.17, at([[-0.02, -0.26], [0.19, -0.29]]));
  line(ctx, trim, 0.03, at([[0.22, -0.38], [0.24, -0.2]]), 'butt');
  line(ctx, trim, 0.03, at([[0.2, 0.24], [0.14, 0.41]]), 'butt');
  // Back
  soft(ctx, dark, at([[-0.34, -0.26], [-0.06, -0.36], [0.16, -0.26], [0.2, 0], [0.16, 0.26], [-0.06, 0.36], [-0.34, 0.26]]));
  soft(ctx, lerpColor(cloth, white, 0.08), at([[-0.34, -0.22], [-0.08, -0.32], [0.12, -0.24], [0.16, 0], [0.12, 0.24], [-0.08, 0.32], [-0.34, 0.22]]));
  if (style < 0.7) {
    // A sash runs across the back.
    soft(ctx, trim, at([[-0.36, 0.2], [-0.1, 0.04], [0.1, -0.24], [0.17, -0.12], [-0.02, 0.16], [-0.32, 0.32]]));
  }
  // Head, seen from above
  disc(ctx, 0.27, 0.03, 0.2, 0.185, withAlpha(ink, 0.3));
  disc(ctx, 0.36, 0, 0.06, 0.06, skin);
  disc(ctx, 0.25, 0, 0.19, 0.18, hair);
  line(ctx, lerpColor(hair, white, 0.24), 0.018, at([[0.4, 0], [0.24, 0.005], [0.12, 0.01]]));
  for (const y of [-0.1, 0.1]) line(ctx, lerpColor(hair, white, 0.16), 0.014, at([[0.36, y * 0.8], [0.24, y * 1.2], [0.14, y]]));
  if (style < 0.42) {
    disc(ctx, 0.06, 0, 0.1, 0.1, lerpColor(hair, white, 0.08));
    const wreath = contrastingColor(hair, [flower < 0.5 ? white : gold, gold, pale], 1.8);
    for (let i = 0; i < 9; i++) disc(ctx, 0.06 + Math.cos(1.2 + i * 0.48) * 0.12, Math.sin(1.2 + i * 0.48) * 0.12, 0.03, 0.03, wreath);
  } else if (style < 0.72) {
    const braid: Dot[] = Array.from({ length: 7 }, (_, i) => [0.1 - i * 0.085, (0.03 + 0.05 * Math.sin(i * 0.8)) * s]);
    line(ctx, hair, 0.085, braid);
    braid.forEach(([x, y], i) => i > 0 && line(ctx, lerpColor(hair, white, 0.2), 0.014, [[x - 0.03, y - 0.035], [x + 0.02, y], [x - 0.03, y + 0.035]]));
    disc(ctx, braid[6][0], braid[6][1], 0.05, 0.05, trim);
  }
  // Falling powder
  for (let i = 0; i < 8; i++) disc(ctx, 1.02 + Math.sin(i * 2.3) * 0.035, 0.02 + i * 0.013, 0.013, 0.013, powder);
}

// ── Floor ───────────────────────────────────────────────────────────────────

function drawFloor(ctx: Ctx, halfX: number, halfY: number, paint: Paint, px: number, place: (...at: number[]) => Rand) {
  const { floor, ink, pale } = paint;
  const [tall, wide] = [0.31, 0.46];
  const seam = Math.max(0.009, 1 / px);
  ctx.fillStyle = lerpColor(floor, ink, 0.24);
  ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);
  const edge = (i: number, j: number) => (i + (j % 2 ? 0.5 : 0) + (place(71, i, j)() - 0.5) * 0.36) * wide;
  for (let j = Math.floor(-halfY / tall); j <= Math.ceil(halfY / tall); j++) {
    for (let i = Math.floor(-halfX / wide) - 1; i <= Math.ceil(halfX / wide) + 1; i++) {
      const [tone, ...marks] = rolls(place(72, i, j), 26);
      const [x0, x1, y0, y1] = [edge(i, j) + seam / 2, edge(i + 1, j) - seam / 2, j * tall + seam / 2, (j + 1) * tall - seam / 2];
      ctx.fillStyle = tone < 0.5 ? lerpColor(floor, ink, tone * 0.13) : lerpColor(floor, pale, (tone - 0.5) * 0.11);
      ctx.beginPath();
      ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 0.012);
      ctx.fill();
      if (px < 150) continue;
      ctx.fillStyle = lerpColor(floor, ink, 0.15);
      ctx.beginPath();
      for (let k = 0; k < 24; k += 3) {
        const [x, y, r] = [lerp(x0, x1, 0.04 + marks[k] * 0.92), lerp(y0, y1, 0.06 + marks[k + 1] * 0.88), 0.0016 + marks[k + 2] * 0.0026];
        ctx.moveTo(x + r, y);
        ctx.ellipse(x, y, r * 1.6, r, 0, 0, TAU);
      }
      ctx.fill();
    }
  }
}

/** Something to draw at a place, in its own space with the radius 1. */
interface Spot {
  x: number;
  y: number;
  r: number;
  turn: number;
  draw: () => void;
}

/** Dots laid out before an unfinished drawing. */
const GRID: readonly Dot[] = Array.from({ length: 81 }, (_, i): Dot => [((i % 9) - 4) * 0.25, (Math.floor(i / 9) - 4) * 0.25]).filter(([x, y]) => Math.hypot(x, y) < 1.06);

// scheme-mode: semantic — palette colours for the powders, warm clay and lamp light where the palette is warm
export const rangoliPowderCourtyard: PatternGenerator = {
  name: 'rangoli-powder-courtyard',
  displayName: 'Rangoli Powder Courtyard',
  description:
    'Festival drawings of coloured powder on a stone courtyard floor: lotus flowers, peacocks, stars and looping lines with grainy edges. Clay lamps glow around them, petals lie about, and people kneel to finish a drawing. Diwali, India.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drawingSize = getParam(options, paramDefs, 'drawingSize');
    const amount = getParam(options, paramDefs, 'powder');
    const lamps = getParam(options, paramDefs, 'lamps');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const warm = hasWarmth(colors);
    const gold = nearestHue(colors, 44);
    const white = lerpColor(pale, '#ffffff', 0.55);
    const clay = warm ? lerpColor(nearestHue(colors, 16), '#a4552f', 0.6) : lerpColor(nearestHue(colors, 16), ink, 0.3);
    const floor = night ? lerpColor(bg, pale, 0.12) : lerpColor(lerpColor(bg, ink, 0.13), clay, warm ? 0.13 : 0);
    const strong = colors.filter((color) => contrastRatio(color, floor) >= (night ? 1.45 : 1.12));
    const powders = strong.length > 1 ? strong : [...new Set([...strong, ...colors, lerpColor(colors[0], floor, 0.42)])];
    const unit = Math.min(width, height) / granularity;
    const paint: Paint = {
      ink,
      pale,
      white,
      gold,
      floor,
      clay,
      leaf: contrastingColor(floor, [nearestHue(colors, 135), ...powders], 1.4),
      blue: contrastingColor(floor, [nearestHue(colors, 215), ...powders], 1.4),
      powders,
      chalk: night ? white : lerpColor(ink, nearestHue(colors, 0), warm ? 0.3 : 0),
      skin: warm ? '#a8693f' : lerpColor(nearestHue(colors, 25), pale, 0.5),
      hair: warm ? lerpColor(ink, '#1b1210', 0.5) : ink,
      shadow: withAlpha(lerpColor(ink, '#000000', 0.3), night ? 0.42 : 0.24),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    drawFloor(ctx, width / 2 / unit, height / 2 / unit, paint, unit, place);

    const [kindStart, hueStart] = rolls(place(0), 2);
    const huesFor = (stream: Rand): Hues => {
      const from = Math.floor(((stream() + hueStart) % 1) * powders.length);
      const at = (i: number) => powders[(from + i) % powders.length];
      return { a: at(0), b: at(1), c: at(2), d: at(3) };
    };
    const marigolds = [contrastingColor(floor, [gold, ...powders], 1.12), contrastingColor(floor, [nearestHue(withoutColor(colors, gold), 14), ...powders], 1.12)];
    const lights: { x: number; y: number; r: number; rand: Rand }[] = [];
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // People look for a free place between the drawings, so the neighbours outside the picture have to be known too.
    const beyond = 1.6 * unit;
    const field = { width: width + beyond * 2, height: height + beyond * 2 };
    const tossed = tossLayout(place(2), {
      ...field,
      granularity: Math.min(field.width, field.height) / unit,
      gap: 0.014,
      tiers: [
        { radius: 0.262 * drawingSize, jitter: 0.09, fill: 0.97 },
        { radius: 0.108, jitter: 0.14 },
        { radius: 0.048, jitter: 0.16, fill: 0.9 },
      ],
    }).map((item) => ({ ...item, x: (item.x - field.width / 2) / unit, y: (item.y - field.height / 2) / unit, r: item.r / unit }));
    const heroes = tossed.filter((item) => item.tier === 0);
    const seatOf = (item: { x: number; y: number; r: number }, turn: number) => {
      const [dx, dy] = polar(turn, 1.22);
      return { x: item.x + dx * item.r, y: item.y + dy * item.r, r: item.r * 0.4 };
    };
    const touch = (a: { x: number; y: number; r: number }, b: { x: number; y: number; r: number }, gap = 0) => Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + gap;
    const plans = heroes.map((item) => {
      const [kind, state, lean, tint, there] = rolls(item.rand, 5);
      const others = heroes.filter((other) => other !== item && Math.hypot(other.x - item.x, other.y - item.y) < 1.3);
      const turn = Array.from({ length: 12 }, (_, i) => (lean + i / 12) * TAU).find((angle) => !others.some((other) => touch(other, seatOf(item, angle), other.r * -0.12)));
      return { kind, state, tint, there, turn: turn ?? 0, seat: state < 0.42 && turn !== undefined ? seatOf(item, turn) : undefined };
    });
    const open = plans.map(({ seat }, i) => seat !== undefined && !plans.some((other, k) => k !== i && other.seat && heroes[k].x < heroes[i].x && touch(other.seat, seat)));
    const seats = plans.flatMap(({ seat }, i) => (seat && open[i] ? [seat] : []));
    const crowded = (x: number, y: number, r: number) => seats.some((seat) => touch(seat, { x, y, r }));
    const flat: Spot[] = [];
    const people: Spot[] = [];
    for (const item of tossed) {
      const { x, y, r } = item;
      const reach = item.tier === 0 ? r * 1.75 : r * 1.2;
      if (Math.abs(x) > halfX + reach || Math.abs(y) > halfY + reach || (item.tier > 0 && crowded(x, y, r * 0.8))) continue;
      const px = r * unit;
      const [stream, work, crowd] = [forkRand(item.rand), forkRand(item.rand), forkRand(item.rand)];
      const put = (draw: () => void) => flat.push({ x, y, r, turn: 0, draw });
      if (item.tier === 0) {
        const hero = heroes.indexOf(item);
        const { kind, state, tint, there, turn } = plans[hero];
        const unfinished = open[hero];
        const color = pick(powders, tint);
        const drawing = pick(DRAWINGS, (kind + kindStart) % 1);
        const hues = huesFor(stream);
        const size = r * (unfinished ? 0.74 : 0.86);
        const [ox, oy] = unfinished ? polar(turn + Math.PI, r * 0.24) : [0, 0];
        flat.push({
          x: x + ox,
          y: y + oy,
          r: size,
          turn: drawing === peacock ? (there - 0.5) * 0.5 : 0,
          draw: () => {
            const powder = new Powder(ctx, paint, size * unit, amount, unfinished ? 0.35 + state * 0.9 : 1, work);
            if (unfinished) powder.guide(GRID);
            drawing(powder, hues, paint, stream);
          },
        });
        if (unfinished) {
          const [bx, by] = polar(turn, r * 0.86);
          const person = forkRand(crowd);
          people.push({
            x: x + bx,
            y: y + by,
            r: r * 0.62,
            turn: turn + Math.PI,
            draw: () => drawPainter(ctx, paint, color, pick(withoutColor(powders, color), there), hues.a, person),
          });
        }
        // Lamps in a ring around the drawing
        const places = 9;
        const spin = crowd() * TAU;
        for (let i = 0; i < places; i++) {
          const [here, dx] = rolls(crowd, 2);
          const lamp = forkRand(crowd);
          const angle = spin + (i / places) * TAU;
          const beside = unfinished && Math.cos(angle - turn) > 0.73;
          const [lx, ly] = polar(angle, r * (1 + dx * 0.05));
          if (here > lamps * 0.92 || beside || crowded(x + lx, y + ly, 0.03)) continue;
          lights.push({ x: x + lx, y: y + ly, r: 0.034, rand: lamp });
        }
        continue;
      }
      const [kind, state, tint, there] = rolls(item.rand, 4);
      if (item.tier === 1) {
        if (kind < 0.62) put(() => pick(SMALL_DRAWINGS, state)(new Powder(ctx, paint, px, amount * 0.8 + 0.2, 1, work), huesFor(stream), paint, stream));
        else if (kind < 0.84) put(() => drawBowls(ctx, paint, px, amount, stream));
        else {
          put(() => drawWreath(ctx, paint, marigolds, px, stream));
          lights.push({ x, y, r: 0.036, rand: work });
        }
      } else if (there < lamps * 0.72) lights.push({ x, y, r: r * 0.86, rand: stream });
      else if (kind < 0.55) flat.push({ x, y, r: r * 0.8, turn: 0, draw: () => drawMarigold(ctx, paint, pick(marigolds, tint), px * 0.8, stream) });
      else put(() => drawPetals(ctx, paint, powders, stream));
    }

    /** Lamp light on what is drawn so far. */
    const shine = contrastingColor('#000000', [lerpColor(gold, white, night ? 0.25 : 0.6), white], contrastRatio(floor, '#000000') * 1.02);
    const lightUp = (strength: number) => {
      const reach = night ? 0.17 : 0.21;
      for (const { x, y } of lights) {
        const glow = ctx.createRadialGradient(x, y - 0.02, 0, x, y - 0.02, reach);
        glow.addColorStop(0, withAlpha(shine, 0.75 * strength));
        glow.addColorStop(0.35, withAlpha(shine, 0.32 * strength));
        glow.addColorStop(1, withAlpha(shine, 0));
        ctx.fillStyle = glow;
        ctx.fillRect(x - reach, y - 0.02 - reach, reach * 2, reach * 2);
      }
    };
    const show = ({ x, y, r, turn, draw }: Spot) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(r, r);
      draw();
      ctx.restore();
    };
    lightUp(night ? 0.6 : 1);
    flat.forEach(show);
    people.forEach(show);
    lightUp(night ? 0.35 : 0.22);
    for (const lamp of lights) {
      ctx.save();
      ctx.translate(lamp.x, lamp.y);
      ctx.scale(lamp.r, lamp.r);
      drawLamp(ctx, paint, lamp.r * unit, lamp.rand);
      ctx.restore();
    }
    ctx.restore();
  },
};
