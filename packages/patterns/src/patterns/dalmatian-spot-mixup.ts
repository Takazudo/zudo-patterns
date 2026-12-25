import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createRandom, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dogSize', label: 'Dog Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spotSize', label: 'Spot Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hideout', label: 'Hideout (clear to hidden)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.018,
  ) {}
  /** A filled shape with a dark rim of its own colour. */
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * Math.max(rim, 0.7 / this.pixel);
    ctx.strokeStyle = lerpColor(color, this.ink, 0.74);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, trace: (ctx: Ctx) => void) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fill();
  }
  patch(color: string, points: readonly Dot[]) {
    this.flat(color, (ctx) => through(ctx, points, true));
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.flat(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim: legs, arms, tails. */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.74), width + 2 * Math.max(this.rim, 0.7 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
}

/** One coat and its ground: both have the same two colours. */
interface Coat {
  base: string;
  spot: string;
  /** Contour of the animal: strong when it is easy to find, faint when it hides */
  line: string;
  /** Only clear this much ground around the animal, do not draw it yet */
  halo?: number;
}

interface Look {
  ink: string;
  pale: string;
  tongue: string;
  collars: string[];
  gold: string;
  /** Radius of a spot in the units of the animal */
  dot: number;
}

interface Place {
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** Distance from the start */
  far: number;
}

function along(points: readonly Dot[], count: number): Place[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const place = (t: number): Dot => {
    const u = Math.max(0, Math.min(1, t)) * (points.length - 1);
    const i = Math.min(points.length - 2, Math.floor(u));
    const f = u - i;
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * f ** 3);
    return [spline(0), spline(1)];
  };
  let far = 0;
  let last = place(0);
  return Array.from({ length: count + 1 }, (_, i) => {
    const [x, y] = place(i / count);
    const [ax, ay] = place(i / count - 0.02);
    const [bx, by] = place(i / count + 0.02);
    const d = Math.hypot(bx - ax, by - ay) || 1;
    far += Math.hypot(x - last[0], y - last[1]);
    last = [x, y];
    return { x, y, dx: (bx - ax) / d, dy: (by - ay) / d, far };
  });
}

type Width = (t: number) => number;

/** Outline and ground colour for the current path. */
function contour({ ctx, pixel }: Pen, coat: Coat, size = 1) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = coat.halo === undefined ? coat.line : coat.base;
  ctx.lineWidth = Math.max(0.03, 1.4 / pixel / size) + 2 * (coat.halo ?? 0);
  ctx.stroke();
  ctx.fillStyle = coat.base;
  ctx.fill();
}

/**
 * A round part of the body along a line. Its spots sit on the round surface:
 * they turn with the line and get narrow where the surface turns away.
 */
function part(pen: Pen, look: Look, coat: Coat, rand: Rand, points: readonly Dot[], width: Width, options: { spots?: number } = {}) {
  const { ctx } = pen;
  const { spots = 0.86 } = options;
  const steps = 22;
  const spine = along(points, steps);
  const side = (sign: number) => spine.map(({ x, y, dx, dy }, i): Dot => [x - dy * sign * width(i / steps) * 0.5, y + dx * sign * width(i / steps) * 0.5]);
  const [first, last] = [spine[0], spine[steps]];
  const [w0, w1] = [width(0) * 0.5, width(1) * 0.5];
  const outline: Dot[] = [
    [first.x - first.dx * w0 * 0.9, first.y - first.dy * w0 * 0.9],
    ...side(1).filter((_, i) => i % 2 === 0),
    [last.x + last.dx * w1 * 0.9, last.y + last.dy * w1 * 0.9],
    ...side(-1).filter((_, i) => i % 2 === 0).reverse(),
  ];
  ctx.beginPath();
  through(ctx, outline, true);
  contour(pen, coat);
  if (coat.halo !== undefined) return;
  const pitch = look.dot * 3.05;
  const length = spine[steps].far;
  const rows = Math.max(1, Math.round(length / pitch));
  ctx.fillStyle = coat.spot;
  ctx.beginPath();
  for (let row = 0; row < rows; row++) {
    const s = ((row + 0.5) / rows) * length;
    const k = Math.min(steps - 1, spine.findIndex((spot) => spot.far >= s) - 1);
    const { x, y, dx, dy } = spine[Math.max(0, k)];
    const w = width(s / length) * 0.5;
    // Angles around the body, from edge to edge
    const ring = Math.max(1, Math.round((Math.PI * w) / pitch));
    for (let i = 0; i < 9; i++) {
      const [a, b, c, d] = rolls(rand, 4);
      if (i >= ring || d > spots) continue;
      const turn = ((i + 0.5 + (row % 2 ? 0.25 : -0.25) + (a - 0.5) * 0.3) / ring - 0.5) * Math.PI * 0.94;
      const reach = Math.sin(turn) * w;
      const slide = (b - 0.5) * pitch * 0.36;
      const r = look.dot * (0.82 + c * 0.36);
      const thin = Math.max(0.22, Math.cos(turn));
      const [px, py] = [x - dy * reach + dx * slide, y + dx * reach + dy * slide];
      const angle = Math.atan2(dy, dx);
      ctx.moveTo(px + Math.cos(angle) * r, py + Math.sin(angle) * r);
      ctx.ellipse(px, py, r, r * thin, angle, 0, TAU);
    }
  }
  ctx.fill();
}

const taper = (a: number, b: number): Width => (t) => mix(a, b, t);
const belly = (ends: number, middle: number): Width => (t) => ends + (middle - ends) * Math.sin(Math.PI * Math.min(1, t * 0.94 + 0.06)) ** 0.8;

interface Dog {
  coat: Coat;
  collar: string;
  rand: Rand;
  asleep: boolean;
  /** Tilt of the head, -1 to 1 */
  nod: number;
}

function leg(pen: Pen, look: Look, dog: Dog, ...points: Dot[]) {
  part(pen, look, dog.coat, dog.rand, points, (t) => mix(0.17, 0.115, Math.min(1, t * 1.5)) + (t > 0.86 ? 0.035 : 0), { spots: 0.7 });
  const [x, y] = points[points.length - 1];
  for (const dx of [-0.012, 0.03]) pen.line(dog.coat.spot, 0.016, [x + dx, y + 0.035], [x + dx + 0.006, y + 0.075]);
}
function tail(pen: Pen, look: Look, dog: Dog, ...points: Dot[]) {
  part(pen, look, dog.coat, dog.rand, points, taper(0.1, 0.03), { spots: 0.85 });
}

function collar(pen: Pen, look: Look, color: string, from: Dot, middle: Dot, to: Dot) {
  pen.limb(color, 0.075, from, middle, to);
  pen.ball(look.gold, middle[0], middle[1] + 0.075, 0.05, 0.05, 0, 0.012);
}

/** Head seen from the front, about 0.7 wide. */
function faceFront(pen: Pen, look: Look, dog: Dog, x: number, y: number, turn: number, size = 1) {
  const { ctx } = pen;
  const { coat, rand, asleep } = dog;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const skull: Dot[] = [[0, -0.27], [0.17, -0.24], [0.25, -0.08], [0.2, 0.08], [0.15, 0.24], [0, 0.3], [-0.15, 0.24], [-0.2, 0.08], [-0.25, -0.08], [-0.17, -0.24]];
  ctx.beginPath();
  through(ctx, skull, true);
  contour(pen, coat, size);
  const marks = rolls(rand, 8);
  pen.flat(coat.spot, (c) => {
    [[-0.05, -0.2], [0.07, -0.14], [-0.02, -0.08], [0.14, -0.19], [-0.15, 0.06], [0.16, 0.05], [0.02, -0.01], [-0.13, -0.17]].forEach(([mx, my], i) => {
      const r = look.dot * mix(0.4, 0.72, marks[i]);
      c.moveTo(mx + r, my);
      c.arc(mx, my, r, 0, TAU);
    });
  });
  // Soft black ears
  for (const side of [-1, 1]) {
    pen.blob(coat.spot, [[side * 0.15, -0.24], [side * 0.27, -0.27], [side * 0.37, -0.12], [side * 0.39, 0.1], [side * 0.31, 0.19], [side * 0.24, 0.06], [side * 0.2, -0.08]], 0.008);
    pen.line(lerpColor(coat.spot, coat.base, 0.3), 0.014, [side * 0.27, -0.18], [side * 0.32, -0.04], [side * 0.32, 0.1]);
    const [ex, ey] = [side * 0.105, -0.045];
    if (asleep) pen.line(coat.spot, 0.024, [ex - 0.045, ey], [ex, ey + 0.026], [ex + 0.045, ey]);
    else {
      pen.disc(coat.spot, ex, ey, 0.05, 0.056);
      pen.disc(coat.base, ex + 0.016, ey - 0.02, 0.018);
    }
  }
  // Tongue, muzzle, nose
  if (!asleep) {
    pen.blob(look.tongue, [[-0.05, 0.2], [0.05, 0.2], [0.065, 0.31], [0.02, 0.38], [-0.03, 0.37], [-0.06, 0.29]], 0.012);
    pen.line(lerpColor(look.tongue, look.ink, 0.35), 0.012, [0, 0.24], [0.004, 0.33]);
  }
  ctx.fillStyle = coat.base;
  pen.flat(coat.base, (c) => through(c, [[0, 0.02], [0.11, 0.08], [0.13, 0.17], [0.07, 0.235], [0, 0.215], [-0.07, 0.235], [-0.13, 0.17], [-0.11, 0.08]], true));
  pen.line(coat.spot, 0.018, [-0.11, 0.185], [-0.06, 0.225], [0, 0.18], [0.06, 0.225], [0.11, 0.185]);
  pen.line(coat.spot, 0.018, [0, 0.12], [0, 0.18]);
  pen.blob(coat.spot, [[-0.065, 0.045], [0, 0.03], [0.065, 0.045], [0.045, 0.1], [0, 0.125], [-0.045, 0.1]], 0.006);
  pen.disc(coat.base, -0.02, 0.058, 0.014, 0.009);
  for (const [mx, my] of [[-0.085, 0.15], [-0.06, 0.18], [0.085, 0.15], [0.06, 0.18]]) pen.disc(coat.spot, mx, my, 0.009);
  ctx.restore();
}

/** Head from the side, facing right; the neck joins at its left. */
function faceSide(pen: Pen, look: Look, dog: Dog, x: number, y: number, turn: number, earLift = 0, size = 1.18) {
  const { ctx } = pen;
  const { coat, rand, asleep } = dog;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  if (!asleep) {
    pen.blob(look.tongue, [[0.24, 0.12], [0.36, 0.13], [0.4, 0.24], [0.35, 0.32], [0.28, 0.28]], 0.012);
  }
  ctx.beginPath();
  through(ctx, [[-0.2, -0.08], [-0.1, -0.22], [0.06, -0.23], [0.17, -0.12], [0.38, -0.08], [0.47, 0], [0.45, 0.11], [0.3, 0.15], [0.12, 0.17], [-0.04, 0.2], [-0.2, 0.12]], true);
  contour(pen, coat, size);
  const marks = rolls(rand, 7);
  pen.flat(coat.spot, (c) => {
    [[0.02, -0.16], [0.18, 0.02], [0.27, -0.03], [0.12, 0.1], [0.22, 0.09], [0.34, 0.03], [-0.02, 0.1]].forEach(([mx, my], i) => {
      const r = look.dot * mix(0.36, 0.7, marks[i]);
      c.moveTo(mx + r, my);
      c.arc(mx, my, r, 0, TAU);
    });
  });
  pen.blob(coat.spot, [[-0.08, -0.2], [0.02, -0.16], [0.02, 0 - earLift * 0.3], [-0.06 - earLift * 0.3, 0.16 - earLift * 0.36], [-0.16 - earLift * 0.3, 0.2 - earLift * 0.44], [-0.21 - earLift * 0.1, 0.06 - earLift * 0.3], [-0.17, -0.12]], 0.008);
  if (asleep) pen.line(coat.spot, 0.024, [0.07, -0.08], [0.11, -0.055], [0.155, -0.08]);
  else {
    pen.disc(coat.spot, 0.11, -0.085, 0.044, 0.048);
    pen.disc(coat.base, 0.127, -0.102, 0.015);
  }
  pen.blob(coat.spot, [[0.4, -0.09], [0.47, -0.09], [0.51, -0.03], [0.47, 0.03], [0.41, -0.01]], 0.006);
  pen.line(coat.spot, 0.018, [0.45, 0.04], [0.42, 0.095], [0.3, 0.105], [0.2, 0.08]);
  ctx.restore();
}

// ── Dogs in a circle of radius 1, facing right ──────────────────────────────

type Pose = (pen: Pen, look: Look, dog: Dog) => void;

const sitting: Pose = (pen, look, dog) => {
  const { coat, rand } = dog;
  tail(pen, look, dog, [0.32, 0.68], [0.62, 0.7], [0.82, 0.5], [0.84, 0.26]);
  for (const side of [-1, 1]) part(pen, look, coat, rand, [[side * 0.3, 0.42], [side * 0.4, 0.62], [side * 0.36, 0.78]], belly(0.24, 0.38));
  part(pen, look, coat, rand, [[0, -0.26], [0.01, 0.1], [0, 0.6]], (t) => mix(0.36, 0.66, t ** 0.7));
  for (const side of [-1, 1]) {
    leg(pen, look, dog, [side * 0.13, 0.2], [side * 0.145, 0.54], [side * 0.15, 0.84]);
    part(pen, look, coat, rand, [[side * 0.36, 0.84], [side * 0.54, 0.86]], () => 0.13);
  }
  collar(pen, look, dog.collar, [-0.19, -0.2], [0, -0.13], [0.19, -0.2]);
  faceFront(pen, look, dog, 0, -0.52, dog.nod * 0.25, 1.3);
};

const lying: Pose = (pen, look, dog) => {
  const { coat, rand } = dog;
  tail(pen, look, dog, [-0.76, 0.5], [-0.96, 0.36], [-0.94, 0.12], [-0.8, 0.02]);
  leg(pen, look, dog, [0.2, 0.44], [0.5, 0.52], [0.86, 0.5]);
  part(pen, look, coat, rand, [[0.36, 0.16], [-0.1, 0.24], [-0.62, 0.38]], (t) => mix(0.52, 0.56, t));
  part(pen, look, coat, rand, [[-0.62, 0.32], [-0.46, 0.5], [-0.3, 0.6]], belly(0.3, 0.44));
  leg(pen, look, dog, [-0.42, 0.66], [-0.2, 0.68], [-0.02, 0.67]);
  leg(pen, look, dog, [0.3, 0.42], [0.52, 0.64], [0.9, 0.66]);
  part(pen, look, coat, rand, [[0.3, 0.16], [0.38, -0.12]], taper(0.42, 0.32));
  collar(pen, look, dog.collar, [0.22, -0.04], [0.4, 0.06], [0.56, -0.02]);
  faceFront(pen, look, dog, 0.42, -0.34, 0.08 + dog.nod * 0.15, 1.3);
};

const bowing: Pose = (pen, look, dog) => {
  const { coat, rand } = dog;
  tail(pen, look, dog, [-0.62, -0.3], [-0.8, -0.56], [-0.7, -0.8], [-0.52, -0.9]);
  leg(pen, look, dog, [-0.42, 0.06], [-0.36, 0.4], [-0.44, 0.74]);
  leg(pen, look, dog, [0.3, 0.36], [0.5, 0.56], [0.86, 0.56]);
  part(pen, look, coat, rand, [[-0.52, -0.14], [-0.14, 0.02], [0.32, 0.3]], (t) => 0.46 + 0.06 * Math.sin(t * Math.PI));
  part(pen, look, coat, rand, [[-0.56, -0.12], [-0.6, 0.12], [-0.54, 0.3]], taper(0.42, 0.24));
  leg(pen, look, dog, [-0.56, 0.22], [-0.5, 0.48], [-0.6, 0.8]);
  leg(pen, look, dog, [0.24, 0.44], [0.4, 0.7], [0.82, 0.76]);
  collar(pen, look, dog.collar, [0.3, 0.02], [0.52, 0.32], [0.62, 0.4]);
  faceFront(pen, look, dog, 0.56, 0.08, 0.32, 1.28);
};

const curled: Pose = (pen, look, dog) => {
  const { coat, rand } = dog;
  const sleeper = { ...dog, asleep: true };
  part(pen, look, coat, rand, [[-0.3, 0.46], [-0.6, 0.06], [-0.3, -0.42], [0.24, -0.42], [0.56, 0], [0.4, 0.4]], (t) => 0.42 + 0.24 * Math.sin(Math.PI * t) ** 0.7);
  part(pen, look, coat, rand, [[0.42, 0.06], [0.34, 0.36], [0.06, 0.52]], belly(0.3, 0.42));
  tail(pen, look, dog, [0.4, 0.56], [0.1, 0.74], [-0.3, 0.76], [-0.56, 0.62]);
  leg(pen, look, dog, [-0.02, 0.2], [0.08, 0.42], [-0.12, 0.6]);
  collar(pen, look, dog.collar, [-0.6, 0.2], [-0.5, 0.26], [-0.44, 0.44]);
  faceSide(pen, look, sleeper, -0.24, 0.26, 0.2);
};

const running: Pose = (pen, look, dog) => {
  const { coat, rand } = dog;
  tail(pen, look, dog, [-0.6, -0.08], [-0.82, -0.26], [-0.98, -0.2], [-1.06, -0.36]);
  leg(pen, look, dog, [-0.42, 0.1], [-0.62, 0.34], [-0.86, 0.52]);
  leg(pen, look, dog, [0.32, 0.14], [0.56, 0.34], [0.78, 0.26]);
  part(pen, look, coat, rand, [[-0.52, 0.04], [-0.06, 0.02], [0.36, -0.02]], (t) => 0.42 + 0.1 * t);
  part(pen, look, coat, rand, [[-0.52, 0.02], [-0.54, 0.26]], taper(0.42, 0.24));
  leg(pen, look, dog, [-0.52, 0.2], [-0.44, 0.42], [-0.66, 0.68]);
  leg(pen, look, dog, [0.36, 0.18], [0.5, 0.46], [0.84, 0.5]);
  part(pen, look, coat, rand, [[0.34, -0.08], [0.52, -0.32]], taper(0.4, 0.28));
  collar(pen, look, dog.collar, [0.36, -0.32], [0.5, -0.18], [0.64, -0.14]);
  faceSide(pen, look, dog, 0.6, -0.44, -0.08, 0.8);
};

const rolling: Pose = (pen, look, dog) => {
  const { coat, rand } = dog;
  tail(pen, look, dog, [-0.66, 0.4], [-0.9, 0.5], [-1.02, 0.34]);
  leg(pen, look, dog, [-0.36, 0.2], [-0.2, -0.12], [-0.32, -0.36]);
  leg(pen, look, dog, [0.16, 0.14], [0.02, -0.18], [0.14, -0.34]);
  part(pen, look, coat, rand, [[-0.56, 0.36], [-0.1, 0.4], [0.34, 0.36]], belly(0.42, 0.56));
  leg(pen, look, dog, [-0.52, 0.2], [-0.42, -0.14], [-0.62, -0.36]);
  leg(pen, look, dog, [0.32, 0.18], [0.24, -0.16], [0.42, -0.38]);
  collar(pen, look, dog.collar, [0.42, 0.12], [0.5, 0.34], [0.42, 0.58]);
  faceFront(pen, look, dog, 0.66, 0.34, 2.5, 1.2);
};

const sniffing: Pose = (pen, look, dog) => {
  const { coat, rand } = dog;
  tail(pen, look, dog, [-0.62, -0.22], [-0.82, -0.46], [-0.8, -0.72], [-0.64, -0.82]);
  leg(pen, look, dog, [-0.4, 0.04], [-0.34, 0.36], [-0.38, 0.72]);
  leg(pen, look, dog, [0.26, 0.06], [0.24, 0.4], [0.3, 0.7]);
  part(pen, look, coat, rand, [[-0.52, -0.1], [-0.06, -0.1], [0.32, -0.08]], (t) => 0.44 + 0.08 * t);
  part(pen, look, coat, rand, [[-0.56, -0.1], [-0.58, 0.16]], taper(0.42, 0.24));
  leg(pen, look, dog, [-0.56, 0.1], [-0.46, 0.4], [-0.56, 0.78]);
  leg(pen, look, dog, [0.14, 0.06], [0.1, 0.42], [0.14, 0.78]);
  part(pen, look, coat, rand, [[0.3, -0.04], [0.54, 0.2]], taper(0.42, 0.3));
  collar(pen, look, dog.collar, [0.34, 0.3], [0.52, 0.26], [0.6, 0.06]);
  faceSide(pen, look, dog, 0.62, 0.36, 0.72);
};

/** Only the head and two paws look out of a blanket. */
const peeking: Pose = (pen, look, dog) => {
  const { coat, rand } = dog;
  faceFront(pen, look, dog, 0, -0.1, dog.nod * 0.2, 1.7);
  for (const side of [-1, 1]) part(pen, look, coat, rand, [[side * 0.42, 0.78], [side * 0.4, 0.5]], () => 0.24, { spots: 0.6 });
};

const HEROES: readonly Pose[] = [sitting, bowing, lying, running, curled, sniffing, rolling];
const PUPS: readonly Pose[] = [sitting, peeking, curled, lying, bowing];

/** The stranger: a cat with stripes instead of spots. */
function drawCat(pen: Pen, look: Look, coat: Coat, scarf: string) {
  const { ctx } = pen;
  const fur = lerpColor(coat.base, look.gold, 0.5);
  const stripe = coat.spot;
  const shape = (points: readonly Dot[], bars: readonly (readonly Dot[])[], w = 0.055) => {
    pen.form(fur, (c) => through(c, points, true), 0.016);
    ctx.save();
    ctx.beginPath();
    through(ctx, points, true);
    ctx.clip();
    for (const bar of bars) pen.line(stripe, w, ...bar);
    ctx.restore();
  };
  pen.limb(fur, 0.15, [0.3, 0.74], [0.7, 0.72], [0.8, 0.38], [0.64, 0.12]);
  for (const [a, b] of [[[0.5, 0.67], [0.54, 0.83]], [[0.68, 0.6], [0.8, 0.68]], [[0.72, 0.44], [0.87, 0.46]], [[0.68, 0.3], [0.82, 0.24]]] as Dot[][]) pen.line(stripe, 0.055, a, b);
  shape([[0, -0.3], [0.2, -0.1], [0.36, 0.36], [0.36, 0.76], [0, 0.86], [-0.36, 0.76], [-0.36, 0.36], [-0.2, -0.1]], [-0.02, 0.16, 0.34, 0.52, 0.7].flatMap((y) => [[[-0.42, y], [-0.16, y + 0.05]], [[0.42, y], [0.16, y + 0.05]]] as Dot[][]));
  for (const side of [-1, 1]) {
    pen.limb(fur, 0.13, [side * 0.1, 0.4], [side * 0.11, 0.8]);
    for (const y of [0.5, 0.62]) pen.line(stripe, 0.035, [side * 0.05, y], [side * 0.17, y]);
  }
  const head: Dot[] = [[0, -0.8], [0.14, -0.83], [0.28, -1], [0.33, -0.7], [0.33, -0.46], [0.18, -0.28], [0, -0.24], [-0.18, -0.28], [-0.33, -0.46], [-0.33, -0.7], [-0.28, -1], [-0.14, -0.83]];
  shape(head, [[[0, -0.86], [0, -0.66]], [[-0.1, -0.84], [-0.08, -0.68]], [[0.1, -0.84], [0.08, -0.68]], [[-0.38, -0.5], [-0.22, -0.48]], [[0.38, -0.5], [0.22, -0.48]], [[-0.36, -0.38], [-0.2, -0.4]], [[0.36, -0.38], [0.2, -0.4]]], 0.045);
  for (const side of [-1, 1]) {
    pen.disc(stripe, side * 0.13, -0.54, 0.066, 0.056);
    pen.disc(look.collars[0], side * 0.13, -0.54, 0.05, 0.042);
    pen.disc(stripe, side * 0.13, -0.54, 0.014, 0.038);
    pen.line(stripe, 0.012, [side * 0.12, -0.4], [side * 0.4, -0.44]);
    pen.line(stripe, 0.012, [side * 0.12, -0.38], [side * 0.4, -0.36]);
  }
  pen.patch(look.tongue, [[-0.04, -0.45], [0.04, -0.45], [0, -0.4]]);
  pen.line(stripe, 0.016, [-0.08, -0.36], [-0.03, -0.34], [0, -0.38], [0.03, -0.34], [0.08, -0.36]);
  pen.limb(scarf, 0.075, [-0.19, -0.24], [0, -0.17], [0.19, -0.24]);
  pen.ball(look.gold, 0, -0.1, 0.05, 0.05, 0, 0.012);
}

// ── Toys ────────────────────────────────────────────────────────────────────

function drawBall(pen: Pen, color: string, light: string) {
  pen.ball(color, 0, 0, 0.86, 0.86, 0, 0.06);
  pen.line(light, 0.12, [-0.74, -0.34], [-0.2, -0.1], [-0.12, 0.42], [-0.34, 0.76]);
  pen.line(light, 0.12, [0.74, 0.34], [0.2, 0.1], [0.12, -0.42], [0.34, -0.76]);
}
function drawBone(pen: Pen, color: string) {
  pen.form(color, (c) => {
    c.moveTo(-0.52, -0.17);
    c.lineTo(0.52, -0.17);
    c.arc(0.62, -0.28, 0.2, Math.PI * 0.8, Math.PI * 0.32);
    c.arc(0.62, 0.28, 0.2, -Math.PI * 0.32, -Math.PI * 0.8);
    c.lineTo(-0.52, 0.17);
    c.arc(-0.62, 0.28, 0.2, -Math.PI * 0.2, -Math.PI * 0.68);
    c.arc(-0.62, -0.28, 0.2, Math.PI * 0.68, Math.PI * 0.2);
    c.closePath();
  }, 0.06);
}
function drawBowl(pen: Pen, color: string, look: Look) {
  pen.poly(color, [[-0.7, -0.3], [0.7, -0.3], [0.95, 0.5], [-0.95, 0.5]], 0.05);
  pen.ball(lerpColor(color, look.ink, 0.5), 0, -0.3, 0.7, 0.2, 0, 0.05);
  for (const [x, y] of [[-0.36, -0.34], [-0.05, -0.38], [0.28, -0.34], [-0.2, -0.28], [0.12, -0.27]]) pen.ball(look.gold, x, y, 0.15, 0.12, 0, 0.03);
}

// scheme-mode: semantic — background and its strongest contrast for coats, rugs and floor, all other colours only for small parts
export const dalmatianSpotMixup: PatternGenerator = {
  name: 'dalmatian-spot-mixup',
  displayName: 'Dalmatian Spot Mixup',
  description:
    'Dalmatians sit, run, roll and nap on spotted rugs and blankets until dogs and dots mix up. Look for ears, noses, collars and tails, for balls and bones, and for one striped cat. Dog breed, puppies, camouflage.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dogSize = getParam(options, paramDefs, 'dogSize');
    const spotSize = getParam(options, paramDefs, 'spotSize');
    const hideout = getParam(options, paramDefs, 'hideout');
    // Motifs shrink more slowly than the slider grows, so faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.6 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const [turnRoll, catX, catY, firstPose, poseStep] = rolls(place(0), 5);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.45, 0.65].map((by) => lerpColor(ink, pale, by)) : strong;
    const red = nearestHue(brights, 5);
    const coatOf = (base: string, spot: string): Coat => ({
      base,
      spot,
      line: lerpColor(base, spot, mix(1, 0.2, hideout)),
    });
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = [coatOf(pale, ink), coatOf(ink, pale)];
    const floor = night ? dark : light;
    const other = night ? light : dark;
    ctx.fillStyle = floor.base;
    ctx.fillRect(0, 0, width, height);

    const dot = 0.0138 * spotSize;
    /** Uneven rows of spots about (0, 0), out to the given reach. Drawn in the plane's own units. */
    const spotted = (own: Rand, color: string, reachX: number, reachY: number, inside?: (x: number, y: number) => boolean) => {
      const pitch = dot * 3.05;
      const [cols, rows] = [Math.ceil(reachX / pitch), Math.ceil(reachY / (pitch * 0.88))];
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) {
          const [a, b, c, d] = rolls(own, 4);
          if (d > 0.93) continue;
          const [x, y] = [(col + (row % 2 ? 0.5 : 0) + (a - 0.5) * 0.36) * pitch, (row + (b - 0.5) * 0.36) * pitch * 0.88];
          const r = dot * (0.82 + c * 0.36);
          if (inside && !inside(x, y)) continue;
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      }
      ctx.fill();
    };

    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // Floor: every square of the plane has its own stream, so a larger canvas shows the same spots.
    const tile = 0.6;
    ctx.save();
    ctx.rotate((turnRoll - 0.5) * 0.5);
    const far = Math.hypot(halfW, halfH) + tile;
    const [cos, sin] = [Math.cos((turnRoll - 0.5) * 0.5), Math.sin((turnRoll - 0.5) * 0.5)];
    const pitch = dot * 3.05;
    ctx.fillStyle = floor.spot;
    ctx.beginPath();
    const rowsOut = Math.ceil(far / (pitch * 0.88));
    const colsOut = Math.ceil(far / pitch);
    for (let row = -rowsOut; row <= rowsOut; row++) {
      for (let col = -colsOut; col <= colsOut; col++) {
        const [gx, gy] = [(col + (row % 2 ? 0.5 : 0)) * pitch, row * pitch * 0.88];
        if (Math.abs(gx * cos - gy * sin) > halfW + pitch || Math.abs(gx * sin + gy * cos) > halfH + pitch) continue;
        const [a, b, c, d] = rolls(place(1, col, row), 4);
        if (d > 0.93) continue;
        const [x, y] = [gx + (a - 0.5) * 0.36 * pitch, gy + (b - 0.5) * 0.32 * pitch];
        const r = dot * (0.82 + c * 0.36);
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
    }
    ctx.fill();
    ctx.restore();

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.008,
      tiers: [
        { radius: 0.268 * dogSize, jitter: 0.06 },
        { radius: 0.135 * mix(1, dogSize, 0.6), jitter: 0.1 },
        { radius: 0.045, jitter: 0.2, fill: 0.85 },
      ],
    }).map((item) => ({ ...item, x: (item.x - width / 2) / unit, y: (item.y - height / 2) / unit, r: item.r / unit, looks: rolls(item.rand, 9) }));

    // One cat only, near the middle of the picture.
    const [cx, cy] = [(catX - 0.5) * 0.9, (catY - 0.5) * 0.5];
    const cat = items.filter(({ tier }) => tier === 1).reduce<(typeof items)[number] | undefined>((best, item) => (!best || Math.hypot(item.x - cx, item.y - cy) < Math.hypot(best.x - cx, best.y - cy) ? item : best), undefined);

    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, ink, size * unit, rim));
      ctx.restore();
    };

    // ── Rugs and blankets
    const coatFor = (looks: readonly number[]) => (looks[0] < 0.42 ? other : floor);
    for (const { x, y, r, tier, rotation, looks, rand: own } of items) {
      if (tier !== 0) continue;
      const coat = coatFor(looks);
      const [w, h] = [r * mix(1.12, 1.4, looks[1]), r * mix(0.98, 1.16, looks[2])];
      const trim = pick(brights, looks[3]);
      const kind = looks[4];
      boxed(x, y, 1, Math.sin(rotation) * 0.5, false, () => {
        const outline = (grow: number) => {
          ctx.beginPath();
          if (kind < 0.62) ctx.roundRect(-w - grow, -h - grow, 2 * (w + grow), 2 * (h + grow), 0.03 + grow);
          else ctx.ellipse(0, 0, w + grow, h + grow, 0, 0, TAU);
        };
        const edge = contrastRatio(coat.base, floor.base) > 1.5 ? lerpColor(coat.base, coat.spot, 0.12) : lerpColor(coat.base, coat.spot, 0.55);
        // Fringe on the short sides, or a scalloped edge
        ctx.strokeStyle = edge;
        ctx.fillStyle = edge;
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.0055, 1 / unit);
        ctx.beginPath();
        if (kind < 0.62) {
          const count = Math.round((2 * h) / 0.026);
          for (let i = 0; i <= count; i++) {
            const fy = mix(-h, h, i / count);
            for (const side of [-1, 1]) {
              ctx.moveTo(side * w, fy);
              ctx.lineTo(side * (w + 0.032), fy + Math.sin(i * 2.4) * 0.007);
            }
          }
          ctx.stroke();
        } else {
          const count = Math.round((w + h) * Math.PI / 0.062);
          for (let i = 0; i < count; i++) {
            const a = (i / count) * TAU;
            ctx.moveTo(Math.cos(a) * w + 0.03, Math.sin(a) * h);
            ctx.arc(Math.cos(a) * w, Math.sin(a) * h, 0.03, 0, TAU);
          }
          ctx.fill();
        }
        outline(0.006);
        ctx.fillStyle = edge;
        ctx.fill();
        ctx.save();
        outline(0);
        ctx.fillStyle = coat.base;
        ctx.fill();
        outline(-0.026);
        ctx.clip();
        spotted(own, coat.spot, w, h);
        ctx.restore();
        // A thin band of colour near the edge
        outline(-0.02);
        ctx.strokeStyle = trim;
        ctx.lineWidth = Math.max(0.0085, 1.2 / unit);
        ctx.stroke();
      });
    }

    // ── Dogs, from the top of the picture down
    const step = 1 + Math.floor(poseStep * 5);
    const lookAt = (r: number): Look => ({ ink, pale, tongue: red, collars: brights, gold: single ? pale : nearestHue(brights, 46), dot: dot / r });
    const poseOf = (x: number, y: number, list: readonly Pose[]) => {
      const [col, row] = [Math.round(x / 0.55), Math.round(y / 0.55)];
      const at = Math.floor(firstPose * list.length) + col * step + row * 2;
      return list[((at % list.length) + list.length) % list.length];
    };
    const big = items.filter(({ tier }) => tier === 0);
    for (const item of [...items].sort((a, b) => a.y + a.r - b.y - b.r)) {
      const { x, y, r, tier, looks, rand: own } = item;
      const mirror = looks[5] < 0.5;
      const lean = (looks[6] - 0.5) * 0.24;
      // A small thing has the colours of the rug it lies on.
      const host = big.reduce((best, rug) => (Math.hypot(rug.x - x, rug.y - y) / rug.r < Math.hypot(best.x - x, best.y - y) / best.r ? rug : best), big[0] ?? item);
      const coat = tier === 0 || Math.hypot(host.x - x, host.y - y) < host.r * 1.12 + r * 0.2 ? coatFor(host.looks) : floor;
      if (item === cat) {
        boxed(x, y, r * 1.08, lean, mirror, (pen) => drawCat(pen, lookAt(r), coat, red), 0.014);
        continue;
      }
      if (tier === 0 || (tier === 1 && looks[7] < 0.72)) {
        const pose = poseOf(x, y, tier === 0 ? HEROES : PUPS);
        const dog: Dog = { coat, collar: pick(brights, looks[8]), rand: own, asleep: false, nod: looks[2] * 2 - 1 };
        const size = tier === 0 ? r * 1.02 : r * 1.06;
        boxed(x, y, size, lean, mirror, (pen) => {
          const clear = 0.11 * (1 - hideout);
          pose(pen, lookAt(size), { ...dog, coat: { ...coat, halo: clear }, rand: createRandom(1) });
          pose(pen, lookAt(size), dog);
        }, 0.012);
        continue;
      }
      const color = pick(brights, looks[8]);
      if (tier === 1) {
        if (looks[7] < 0.86) boxed(x, y, r * 0.62, lean, mirror, (pen) => drawBowl(pen, color, lookAt(r)), 0.03);
        else boxed(x, y, r * 0.6, looks[6] * TAU, mirror, (pen) => drawBall(pen, color, contrastingColor(color, [pale, ink], 1.6)), 0.03);
      } else if (looks[7] < 0.34) boxed(x, y, r * 0.72, looks[6] * TAU, false, (pen) => drawBall(pen, color, contrastingColor(color, [pale, ink], 1.6)), 0.05);
      else if (looks[7] < 0.62) boxed(x, y, r, looks[6] * TAU, false, (pen) => drawBone(pen, color), 0.05);
    }
    ctx.restore();
  },
};
