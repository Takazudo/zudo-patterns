import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slothSize', label: 'Sloth Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'vines', label: 'Vines', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'company', label: 'Company (frogs, birds, flowers)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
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

const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  ink: string;
  pale: string;
  furs: string[];
  mask: string;
  claw: string;
  green: string;
  moss: string;
  bark: string;
  petals: string[];
  leaf: string;
  gold: string;
  red: string;
}

/** Evenly spaced points on the smooth line through `points`, with the direction at each. */
function along(points: readonly Dot[], count: number): { x: number; y: number; dx: number; dy: number }[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const place = (t: number): Dot => {
    const u = t * (points.length - 1);
    const i = Math.min(points.length - 2, Math.floor(u));
    const f = u - i;
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * f ** 3);
    return [spline(0), spline(1)];
  };
  return Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const [x, y] = place(t);
    const [ax, ay] = place(Math.max(0, t - 0.02));
    const [bx, by] = place(Math.min(1, t + 0.02));
    const d = Math.hypot(bx - ax, by - ay) || 1;
    return { x, y, dx: (bx - ax) / d, dy: (by - ay) / d };
  });
}

/** Shaggy fur along a line: an outline of overlapping locks, then long strokes, a few of them mossy. */
function furry(pen: Pen, look: Look, rand: Rand, color: string, points: readonly Dot[], width: (t: number) => number, strokes: number, moss = 0) {
  const { pixel } = pen;
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  const locks = Math.max(4, Math.round(length / 0.075));
  const spine = along(points, locks);
  const [left, right]: [Dot[], Dot[]] = [[], []];
  const out = 0.022;
  spine.forEach(({ x, y, dx, dy }, i) => {
    const half = width(i / locks) / 2;
    const jag = i < locks ? 0.055 * (0.8 + rand() * 0.4) : 0.02;
    left.push([x - dy * half, y + dx * half], [x + dx * jag - dy * (half + out), y + dy * jag + dx * (half + out)]);
    right.push([x + dy * half, y - dx * half], [x + dx * jag + dy * (half + out), y + dy * jag - dx * (half + out)]);
  });
  const end = spine[locks];
  const tip: Dot = [end.x + end.dx * width(1) * 0.42, end.y + end.dy * width(1) * 0.42];
  const start = spine[0];
  const back: Dot = [start.x - start.dx * width(0) * 0.42, start.y - start.dy * width(0) * 0.42];
  pen.form(color, (ctx) => {
    const outline = [back, ...left, tip, ...right.reverse()];
    outline.forEach((point, i) => {
      const next = outline[(i + 1) % outline.length];
      if (i === 0) ctx.moveTo((point[0] + next[0]) / 2, (point[1] + next[1]) / 2);
      else ctx.quadraticCurveTo(point[0], point[1], (point[0] + next[0]) / 2, (point[1] + next[1]) / 2);
    });
    ctx.closePath();
  });
  if (pixel < 55) return;
  const fine = along(points, 24);
  for (let i = 0; i < strokes; i++) {
    const [side, from, long, tone] = rolls(rand, 4);
    const a = Math.floor(from * 17);
    const b = Math.min(24, a + 4 + Math.floor(long * 5));
    const hair: Dot[] = [a, Math.floor((a + b) / 2), b].map((k) => {
      const { x, y, dx, dy } = fine[k];
      const off = (side * 2 - 1) * 0.4 * width(k / 24);
      return [x - dy * off, y + dx * off];
    });
    const green = tone < moss;
    pen.line(green ? lerpColor(color, look.moss, 0.75) : lerpColor(color, tone < 0.62 ? look.ink : look.pale, tone < 0.62 ? 0.26 : 0.3), 0.012 + (green ? 0.006 : 0), ...hair);
  }
}

/** Three long claws hooked over a vine that runs through (0, 0). */
function hook(pen: Pen, look: Look, x: number, y: number, girth: number) {
  for (const dx of [-0.045, 0, 0.045]) {
    pen.limb(look.claw, 0.022, [x + dx, y - girth * 0.62], [x + dx - 0.012, y - girth * 0.1], [x + dx + 0.004, y + girth * 0.62]);
  }
}
/** Claws of a paw that holds nothing: they point along (dx, dy). */
function claws(pen: Pen, look: Look, x: number, y: number, angle: number) {
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  for (const side of [-0.036, 0, 0.036]) {
    const [sx, sy] = [x - dy * side, y + dx * side];
    pen.limb(look.claw, 0.02, [sx, sy], [sx + dx * 0.06 - dy * 0.008, sy + dy * 0.06 + dx * 0.008], [sx + dx * 0.105 - dy * 0.028, sy + dy * 0.105 + dx * 0.028]);
  }
}

type Mood = 'smile' | 'asleep' | 'look' | 'chew';

function drawHead(pen: Pen, look: Look, rand: Rand, fur: string, x: number, y: number, turn: number, mood: Mood, size = 1) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const dark = lerpColor(fur, look.ink, 0.62);
  // Shaggy hood
  const locks = 17;
  pen.form(fur, (c) => {
    for (let i = 0; i < locks; i++) {
      const a = (i / locks) * TAU - Math.PI / 2;
      const b = ((i + 0.62) / locks) * TAU - Math.PI / 2;
      const far = 0.2 + rand() * 0.012;
      c.lineTo(Math.cos(a) * 0.185, Math.sin(a) * 0.172);
      c.lineTo(Math.cos(b) * far, Math.sin(b) * far * 0.94);
    }
    c.closePath();
  });
  for (const a of [-2.3, -1.95, -1.57, -1.2, -0.85]) pen.line(lerpColor(fur, look.ink, 0.28), 0.011, [Math.cos(a) * 0.165, Math.sin(a) * 0.155], [Math.cos(a) * 0.12, Math.sin(a) * 0.12]);
  pen.patch(look.mask, [[0, -0.105], [0.09, -0.115], [0.15, -0.03], [0.135, 0.07], [0.06, 0.135], [0, 0.145], [-0.06, 0.135], [-0.135, 0.07], [-0.15, -0.03], [-0.09, -0.115]]);
  // Dark stripes run down and out from the eyes.
  for (const side of [-1, 1]) {
    pen.patch(dark, [[side * 0.035, -0.045], [side * 0.075, -0.058], [side * 0.13, -0.015], [side * 0.148, 0.045], [side * 0.11, 0.035], [side * 0.06, 0.015]]);
    const [ex, ey] = [side * 0.068, -0.018];
    if (mood === 'asleep') pen.line(look.mask, 0.014, [ex - 0.024, ey], [ex, ey + 0.015], [ex + 0.024, ey]);
    else {
      pen.disc(lerpColor(look.ink, dark, 0.15), ex, ey, 0.025);
      pen.disc(look.pale, ex + 0.008, ey - 0.009, 0.0095);
      if (mood === 'look') pen.line(look.mask, 0.009, [ex - 0.026, ey - 0.02], [ex, ey - 0.029], [ex + 0.026, ey - 0.02]);
    }
  }
  pen.ball(dark, 0, 0.034, 0.036, 0.026, 0, 0.003);
  pen.disc(lerpColor(look.pale, dark, 0.3), -0.01, 0.025, 0.009, 0.006);
  if (mood === 'chew') pen.disc(dark, 0.005, 0.09, 0.02, 0.014);
  else pen.line(dark, 0.012, [-0.068, 0.062], [-0.035, 0.09], [0, 0.096], [0.035, 0.09], [0.068, 0.062]);
  ctx.restore();
}

const ARM = (t: number) => mix(0.125, 0.085, t);
const LEG = (t: number) => mix(0.14, 0.09, t);
const BODY = (t: number) => 0.2 + 0.13 * Math.sin(Math.min(1, t * 1.05 + 0.04) * Math.PI) ** 0.7;

interface Sloth {
  fur: string;
  cloth: string;
  rand: Rand;
  /** Thickness of the vine it holds */
  girth: number;
}

/** A pose draws what lies behind the vine and returns the grips, whose claws come over the vine. */
type Pose = (pen: Pen, look: Look, sloth: Sloth) => readonly Dot[];

const lounging = (feeding: boolean, baby: boolean): Pose => (pen, look, { fur, rand }) => {
  const back = lerpColor(fur, look.ink, 0.22);
  furry(pen, look, rand, back, [[0.17, 0.4], [0.24, 0.22], [0.2, -0.01]], LEG, 5);
  if (!feeding) furry(pen, look, rand, back, [[-0.12, 0.36], [-0.03, 0.2], [-0.12, -0.01]], ARM, 5);
  furry(pen, look, rand, fur, [[0.38, 0.35], [0.22, 0.47], [-0.02, 0.5], [-0.24, 0.42]], BODY, 26, 0.24);
  furry(pen, look, rand, fur, [[0.32, 0.38], [0.45, 0.24], [0.4, -0.01]], LEG, 8, 0.1);
  if (baby) {
    const young = lerpColor(fur, look.pale, 0.28);
    furry(pen, look, rand, young, [[0.18, 0.3], [0.02, 0.31]], () => 0.13, 8);
    drawHead(pen, look, rand, young, -0.05, 0.27, 0.12, 'smile', 0.58);
    furry(pen, look, rand, young, [[0.04, 0.32], [0.06, 0.4]], () => 0.05, 2);
  }
  drawHead(pen, look, rand, fur, -0.36, 0.4, feeding ? -0.1 : -0.3, feeding ? 'chew' : 'smile');
  furry(pen, look, rand, fur, [[-0.26, 0.42], [-0.12, 0.24], [-0.36, -0.01]].map(([x, y], i): Dot => (i === 1 ? [x - 0.03, y] : [x, y])), ARM, 8, 0.1);
  if (feeding) {
    twig(pen, look, -0.42, 0.53, 2.5, 0.22);
    furry(pen, look, rand, fur, [[-0.12, 0.44], [-0.16, 0.6], [-0.31, 0.57]], ARM, 6);
    claws(pen, look, -0.34, 0.565, Math.PI + 0.3);
    return [[0.2, 0], [0.4, 0], [-0.36, 0]];
  }
  return [[0.2, 0], [0.4, 0], [-0.12, 0], [-0.36, 0]];
};

const stretching: Pose = (pen, look, { fur, rand }) => {
  const back = lerpColor(fur, look.ink, 0.22);
  furry(pen, look, rand, back, [[0.02, 0.84], [0.17, 0.95], [0.12, 1.1]], LEG, 5);
  claws(pen, look, 0.115, 1.12, 1.7);
  furry(pen, look, rand, fur, [[0.0, 0.44], [-0.05, 0.64], [-0.02, 0.86]], BODY, 24, 0.24);
  furry(pen, look, rand, fur, [[-0.08, 0.84], [-0.17, 0.98], [-0.1, 1.12]], LEG, 7, 0.1);
  claws(pen, look, -0.1, 1.14, 1.5);
  furry(pen, look, rand, fur, [[-0.08, 0.48], [-0.2, 0.26], [-0.14, -0.01]], ARM, 8, 0.1);
  drawHead(pen, look, rand, fur, 0.06, 0.37, 0.14, 'look');
  furry(pen, look, rand, fur, [[0.06, 0.6], [0.26, 0.62], [0.44, 0.47]], ARM, 9, 0.1);
  claws(pen, look, 0.45, 0.45, -0.75);
  return [[-0.14, 0]];
};

const dangling: Pose = (pen, look, { fur, rand }) => {
  furry(pen, look, rand, lerpColor(fur, look.ink, 0.22), [[-0.08, 0.64], [-0.2, 0.82], [-0.2, 1.02]], ARM, 5);
  claws(pen, look, -0.2, 1.04, 1.6);
  furry(pen, look, rand, fur, [[-0.05, 0.3], [-0.17, 0.18], [-0.14, -0.01]], LEG, 6, 0.1);
  furry(pen, look, rand, fur, [[0.05, 0.3], [0.17, 0.18], [0.16, -0.01]], LEG, 6, 0.1);
  furry(pen, look, rand, fur, [[0, 0.26], [0.02, 0.44], [0, 0.66]], BODY, 24, 0.24);
  furry(pen, look, rand, fur, [[0.09, 0.62], [0.2, 0.8], [0.16, 1]], ARM, 7, 0.1);
  claws(pen, look, 0.16, 1.02, 1.6);
  drawHead(pen, look, rand, fur, -0.01, 0.78, Math.PI + 0.1, 'smile');
  return [[-0.14, 0], [0.16, 0]];
};

const hugging: Pose = (pen, look, { fur, rand, girth }) => {
  const rope: Dot[] = [[0, 0], [0.02, 0.4], [-0.02, 0.8], [0.01, 1.14]];
  furry(pen, look, rand, fur, [[0.12, 0.42], [0.17, 0.6], [0.1, 0.84]], BODY, 24, 0.24);
  twig(pen, look, 0, 1.04, 1.5, 0.16);
  pen.limb(look.bark, girth * 0.6, ...rope);
  pen.line(lerpColor(look.bark, look.pale, 0.3), girth * 0.13, ...rope.map(([x, y]): Dot => [x - girth * 0.12, y]));
  drawHead(pen, look, rand, fur, 0.13, 0.32, 0.22, 'asleep');
  furry(pen, look, rand, fur, [[0.18, 0.54], [0.06, 0.6], [-0.05, 0.5]], ARM, 7, 0.1);
  claws(pen, look, -0.045, 0.49, -2.1);
  furry(pen, look, rand, fur, [[0.16, 0.86], [0.08, 0.98], [-0.05, 0.86]], LEG, 7, 0.1);
  claws(pen, look, -0.05, 0.85, -2.1);
  wraps(pen, look.bark, 0, 0, girth);
  return [];
};

const swinging: Pose = (pen, look, { fur, cloth, rand }) => {
  const [l, r] = [-0.5, 0.5];
  const rope = lerpColor(look.bark, look.pale, 0.35);
  for (const [x, inner] of [[l, -0.36], [r, 0.36]]) {
    for (const spread of [0, 0.05, 0.1]) pen.limb(rope, 0.014, [x, 0.02], [mix(x, inner, 0.55), 0.17 + spread * 0.4], [inner + Math.sign(x) * (0.06 - spread), 0.3 + spread * 0.9]);
  }
  // The far edge of the cloth, then the sleeper, then the near side over it
  pen.blob(lerpColor(cloth, look.ink, 0.35), [[-0.44, 0.29], [-0.2, 0.41], [0, 0.44], [0.2, 0.41], [0.44, 0.29], [0.3, 0.52], [0, 0.6], [-0.3, 0.52]]);
  furry(pen, look, rand, fur, [[0.26, 0.38], [0.4, 0.3], [0.48, 0.16]], LEG, 6, 0.1);
  claws(pen, look, 0.485, 0.15, -1.3);
  furry(pen, look, rand, fur, [[0.28, 0.42], [0.06, 0.4], [-0.16, 0.42]], BODY, 22, 0.24);
  drawHead(pen, look, rand, fur, -0.22, 0.33, -0.22, 'asleep');
  const front: Dot[] = [[-0.45, 0.28], [-0.3, 0.44], [0, 0.53], [0.3, 0.44], [0.45, 0.28], [0.38, 0.56], [0.14, 0.72], [-0.14, 0.72], [-0.38, 0.56]];
  pen.blob(cloth, front);
  const { ctx } = pen;
  ctx.save();
  ctx.beginPath();
  through(ctx, front, true);
  ctx.clip();
  const trim = lerpColor(cloth, contrastingColor(cloth, [look.pale, look.ink], 1.6), 0.7);
  for (const [k, w] of [[0.08, 0.035], [0.135, 0.012], [0.2, 0.012]]) pen.line(trim, w, [-0.5, 0.28 + k], [-0.3, 0.45 + k], [0, 0.54 + k], [0.3, 0.45 + k], [0.5, 0.28 + k]);
  for (let i = -5; i <= 5; i++) pen.flat(trim, (c) => {
    const [x, y] = [i * 0.075, 0.54 + 0.155 - (i / 5) ** 2 * 0.13];
    c.moveTo(x, y - 0.017);
    c.lineTo(x + 0.02, y);
    c.lineTo(x, y + 0.017);
    c.lineTo(x - 0.02, y);
  });
  ctx.restore();
  for (let i = -4; i <= 4; i++) pen.line(trim, 0.014, [i * 0.08, 0.725 - (i / 5) ** 2 * 0.15], [i * 0.08 + 0.006, 0.785 - (i / 5) ** 2 * 0.15]);
  // One arm has slipped over the edge.
  furry(pen, look, rand, fur, [[-0.04, 0.52], [-0.02, 0.7], [-0.06, 0.9]], ARM, 7, 0.1);
  claws(pen, look, -0.06, 0.92, 1.6);
  return [];
};

const POSES: readonly Pose[] = [lounging(false, false), swinging, stretching, lounging(false, true), hugging, dangling, lounging(true, false)];

// ── Plants and small animals ────────────────────────────────────────────────

/** Rope turns around a vine */
function wraps(pen: Pen, color: string, x: number, y: number, girth: number) {
  for (const dx of [-0.75, 0, 0.75]) pen.limb(color, girth * 0.42, [x + dx * girth * 0.7 - girth * 0.1, y - girth * 0.72], [x + dx * girth * 0.7 + girth * 0.06, y], [x + dx * girth * 0.7 - girth * 0.02, y + girth * 0.72]);
}

function twig(pen: Pen, look: Look, x: number, y: number, angle: number, long: number) {
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  pen.line(lerpColor(look.leaf, look.ink, 0.4), 0.018, [x, y], [x + dx * long, y + dy * long]);
  for (const [t, side] of [[0.35, 1], [0.55, -1], [0.8, 1], [1, 0]]) {
    const turn = angle + side * 0.8;
    const [bx, by] = [x + dx * long * t, y + dy * long * t];
    const [ux, uy] = [Math.cos(turn), Math.sin(turn)];
    pen.blob(look.leaf, [[bx, by], [bx + ux * 0.06 - uy * 0.035, by + uy * 0.06 + ux * 0.035], [bx + ux * 0.15, by + uy * 0.15], [bx + ux * 0.06 + uy * 0.035, by + uy * 0.06 - ux * 0.035]]);
  }
}

/** Large jungle leaves, 2 long, stem at the bottom. */
function drawBigLeaf(pen: Pen, kind: number, color: string, vein: string) {
  if (kind === 0) {
    // Split leaf with holes
    const half: Dot[] = [[0, -0.98], [0.34, -0.82], [0.5, -0.62], [0.24, -0.5], [0.66, -0.44], [0.78, -0.14], [0.34, -0.12], [0.84, 0.06], [0.8, 0.36], [0.36, 0.22], [0.66, 0.6], [0.4, 0.76], [0.1, 0.56], [0, 0.42]];
    pen.flat(color, (c) => through(c, [...half, ...[...half].reverse().map(([x, y]): Dot => [-x, y])], true));
    pen.line(vein, 0.045, [0, 1.1], [0.03, 0.4], [0, -0.86]);
    for (const [y, ex, ey] of [[-0.3, 0.42, -0.62], [0, 0.62, -0.24], [0.26, 0.66, 0.2], [0.4, 0.44, 0.56]]) for (const side of [-1, 1]) pen.line(vein, 0.03, [0, y], [side * ex, ey]);
  } else if (kind === 1) {
    // Banana leaf with a few tears
    const edge = (side: number): Dot[] => [0.9, 0.6, 0.3, 0, -0.3, -0.6, -0.86].map((y, i): Dot => [side * 0.42 * Math.sin(((0.95 - y) / 1.95) * Math.PI) ** 0.6 * (i % 2 ? 1 : 0.94), y]);
    pen.flat(color, (c) => through(c, [...edge(1), [0, -1.02], ...edge(-1).reverse()], true));
    pen.line(vein, 0.05, [0, 1.12], [0.02, 0], [0, -0.9]);
    for (let i = 0; i < 9; i++) for (const side of [-1, 1]) pen.line(vein, 0.022, [0, 0.72 - i * 0.19], [side * 0.36 * Math.sin((0.16 + i * 0.09) * Math.PI) ** 0.6, 0.5 - i * 0.19]);
  } else {
    // Palm fan
    pen.line(color, 0.06, [0, 1.1], [0.04, 0.6], [0, 0.2]);
    for (let i = 0; i < 11; i++) {
      const a = -Math.PI / 2 + (i - 5) * 0.29;
      const far = 1.1 - Math.abs(i - 5) * 0.05;
      const [dx, dy] = [Math.cos(a), Math.sin(a)];
      pen.flat(color, (c) => through(c, [[0, 0.24], [dx * far * 0.5 - dy * 0.085, 0.2 + dy * far * 0.5 + dx * 0.085], [dx * far, 0.2 + dy * far], [dx * far * 0.5 + dy * 0.085, 0.2 + dy * far * 0.5 - dx * 0.085]], true));
      pen.line(vein, 0.018, [dx * 0.1, 0.2 + dy * 0.1], [dx * far * 0.85, 0.2 + dy * far * 0.85]);
    }
  }
}

function drawFlower(pen: Pen, look: Look, color: string, kind: number) {
  if (kind < 0.5) {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU - Math.PI / 2;
      const [dx, dy] = [Math.cos(a), Math.sin(a)];
      pen.blob(color, [[0, 0], [dx * 0.5 - dy * 0.42, dy * 0.5 + dx * 0.42], [dx * 0.98 - dy * 0.16, dy * 0.98 + dx * 0.16], [dx * 0.98 + dy * 0.16, dy * 0.98 - dx * 0.16], [dx * 0.5 + dy * 0.42, dy * 0.5 - dx * 0.42]], 0.05);
      pen.line(lerpColor(color, look.ink, 0.35), 0.06, [dx * 0.2, dy * 0.2], [dx * 0.62, dy * 0.62]);
    }
    pen.line(look.gold, 0.12, [0, 0], [0.26, -0.2], [0.44, -0.46]);
    pen.ball(look.gold, 0.46, -0.5, 0.12, 0.12, 0, 0.03);
  } else {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      pen.ball(color, Math.cos(a) * 0.56, Math.sin(a) * 0.56, 0.42, 0.2, a, 0.045);
    }
    pen.ball(look.gold, 0, 0, 0.27, 0.27, 0, 0.04);
  }
}

function drawFrog(pen: Pen, look: Look, color: string) {
  const dark = lerpColor(color, look.ink, 0.3);
  for (const side of [-1, 1]) {
    pen.blob(dark, [[side * 0.4, -0.1], [side * 0.86, -0.3], [side * 0.92, 0.1], [side * 0.7, 0.26], [side * 0.4, 0.2]], 0.05);
    pen.limb(dark, 0.13, [side * 0.8, 0.14], [side * 0.62, 0.3], [side * 0.98, 0.34]);
  }
  pen.blob(color, [[0, -0.62], [0.46, -0.56], [0.68, -0.2], [0.52, 0.2], [0, 0.32], [-0.52, 0.2], [-0.68, -0.2], [-0.46, -0.56]], 0.05);
  pen.patch(lerpColor(color, look.pale, 0.62), [[0, -0.1], [0.38, -0.08], [0.36, 0.16], [0, 0.26], [-0.36, 0.16], [-0.38, -0.08]]);
  for (const side of [-1, 1]) {
    pen.ball(color, side * 0.36, -0.66, 0.24, 0.24, 0, 0.05);
    pen.disc(look.pale, side * 0.37, -0.68, 0.16);
    pen.disc(look.ink, side * 0.34, -0.66, 0.095);
    pen.limb(color, 0.12, [side * 0.3, 0.1], [side * 0.32, 0.36]);
    pen.disc(look.red, side * 0.48, -0.26, 0.09, 0.06);
  }
  pen.line(lerpColor(color, look.ink, 0.7), 0.055, [-0.36, -0.28], [0, -0.16], [0.36, -0.28]);
}

function drawButterfly(pen: Pen, look: Look, color: string, other: string) {
  for (const side of [-1, 1]) {
    pen.blob(color, [[0, -0.1], [side * 0.3, -0.72], [side * 0.86, -0.82], [side * 0.92, -0.3], [side * 0.42, 0.08]], 0.05);
    pen.blob(other, [[0, 0], [side * 0.5, 0.04], [side * 0.7, 0.4], [side * 0.42, 0.74], [side * 0.12, 0.36]], 0.05);
    pen.disc(lerpColor(color, look.pale, 0.65), side * 0.62, -0.5, 0.15, 0.17);
    pen.disc(lerpColor(other, look.pale, 0.65), side * 0.42, 0.36, 0.11);
    pen.line(look.ink, 0.05, [0, -0.36], [side * 0.14, -0.68], [side * 0.28, -0.82]);
  }
  pen.ball(lerpColor(look.ink, color, 0.15), 0, 0, 0.09, 0.42, 0, 0.02);
}

/** Sits on a vine at y = 0.72, facing right. */
function drawToucan(pen: Pen, look: Look) {
  const coat = lerpColor(look.ink, look.pale, 0.12);
  pen.blob(coat, [[-0.4, 0.4], [-0.62, 1], [-0.42, 1.3], [-0.26, 1.02], [-0.14, 0.5]], 0.04);
  pen.blob(coat, [[0.04, -0.78], [0.3, -0.62], [0.34, -0.2], [0.24, 0.3], [0, 0.66], [-0.3, 0.62], [-0.5, 0.2], [-0.4, -0.2], [-0.24, -0.6]], 0.04);
  pen.patch(lerpColor(look.gold, look.pale, 0.5), [[0.12, -0.56], [0.3, -0.42], [0.28, -0.06], [0.12, 0.06], [0, -0.16], [0, -0.42]]);
  pen.blob(lerpColor(coat, look.pale, 0.12), [[-0.36, -0.1], [-0.08, 0.02], [-0.06, 0.4], [-0.3, 0.62], [-0.48, 0.24]], 0.03);
  pen.blob(look.gold, [[0.24, -0.72], [0.62, -0.84], [0.98, -0.62], [1.04, -0.32], [0.86, -0.42], [0.6, -0.46], [0.28, -0.4]], 0.04);
  pen.patch(look.red, [[0.9, -0.66], [1.03, -0.42], [1.03, -0.32], [0.86, -0.43]]);
  pen.line(lerpColor(look.gold, look.ink, 0.55), 0.035, [0.3, -0.54], [0.62, -0.62], [0.94, -0.48]);
  pen.disc(look.pale, 0.1, -0.56, 0.12);
  pen.disc(look.ink, 0.12, -0.56, 0.065);
  for (const x of [-0.16, 0.04]) pen.limb(look.gold, 0.06, [x, 0.6], [x + 0.02, 0.76]);
}

/** A real overhand knot: the strand passes over and under itself three times. */
function drawKnot(pen: Pen, color: string, light: string, x: number, y: number, size: number, girth: number, turn: number) {
  const count = 60;
  const at = (i: number) => {
    const t = (i / count) * TAU;
    const r = (2 + Math.cos(3 * t)) / 3;
    const a = 2 * t + turn;
    return { p: [x + Math.cos(a) * r * size, y + Math.sin(a) * r * size] as Dot, z: Math.sin(3 * t) };
  };
  // Six stretches between the crossings, low ones first
  const pieces = Array.from({ length: 6 }, (_, k) => {
    const from = (k - 0.5) * (count / 6) + count / 12;
    const dots = Array.from({ length: 13 }, (_, i) => at(from - 1 + (i / 12) * (count / 6 + 2)));
    return { dots: dots.map(({ p }) => p), z: dots[6].z };
  }).sort((a, b) => a.z - b.z);
  for (const { dots } of pieces) {
    pen.limb(color, girth, ...dots);
    pen.line(light, girth * 0.2, ...dots);
  }
}

// scheme-mode: semantic — jungle from the greens, fur from the warm colours mixed with the palest, flowers and hammocks from the rest
export const slothVineHammocks: PatternGenerator = {
  name: 'sloth-vine-hammocks',
  displayName: 'Sloth Vine Hammocks',
  description:
    'Shaggy sloths hang from braided and knotted jungle vines, sleep in striped hammocks, munch leaves, hug and slowly stretch one arm, with tree frogs, toucans, butterflies and big leaves. Rainforest, lazy day.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slothSize = getParam(options, paramDefs, 'slothSize');
    const vines = getParam(options, paramDefs, 'vines');
    const company = getParam(options, paramDefs, 'company');
    // Motifs shrink more slowly than the slider grows, so faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.8 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.4, 0.62, 0.24].map((by) => lerpColor(ink, pale, by)) : strong;
    const green = single ? brights[0] : nearestHue(brights, 140);
    const showy = withoutColor(brights, green);
    const earth = nearestHue(showy, 24);
    const gold = nearestHue(showy, 45);
    const red = nearestHue(showy, 5);
    const tan = lerpColor(earth, gold, 0.55);
    const wood = lerpColor(lerpColor(earth, green, 0.25), ink, 0.45);
    const look: Look = {
      ink,
      pale,
      furs: [
        lerpColor(lerpColor(tan, ink, 0.3), pale, 0.4),
        lerpColor(lerpColor(gold, ink, 0.34), pale, 0.42),
        lerpColor(lerpColor(tan, ink, 0.5), pale, 0.34),
        lerpColor(lerpColor(ink, tan, 0.4), pale, 0.55),
      ],
      mask: lerpColor(pale, gold, 0.18),
      claw: lerpColor(pale, earth, 0.08),
      green,
      moss: green,
      bark: night ? lerpColor(wood, pale, 0.16) : wood,
      petals: showy,
      leaf: night ? lerpColor(green, ink, 0.1) : lerpColor(green, pale, 0.12),
      gold,
      red,
    };
    const air = night ? lerpColor(ink, green, 0.13) : lerpColor(bg, green, 0.24);
    ctx.fillStyle = air;
    ctx.fillRect(0, 0, width, height);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    // ── Big leaves in the haze
    for (const { x, y, r, rotation, rand: own } of tossLayout(rand, { width, height, granularity, gap: -0.09, tiers: [{ radius: 0.27, jitter: 0.2 }, { radius: 0.16, jitter: 0.2, fill: 0.9 }] })) {
      const [kind, deep, cool] = rolls(own, 3);
      const tone = lerpColor(air, lerpColor(green, nearestHue(brights, 200), cool * 0.4), mix(night ? 0.12 : 0.18, night ? 0.32 : 0.5, deep));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);
      ctx.scale(r, r);
      drawBigLeaf(new Pen(ctx, ink, r), Math.floor(kind * 3), tone, lerpColor(tone, air, 0.5));
      ctx.restore();
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const world = new Pen(ctx, ink, unit, 0.004);
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, ink, size * unit, rim));
      ctx.restore();
    };

    // ── The net of vines. Each row sways; odd rows are moved by half a step.
    const stretch = mix(1, slothSize, 0.65);
    const [stepX, stepY] = [0.5 * stretch, 0.52 * stretch];
    const girth = mix(0.02, 0.034, vines) * stretch;
    const [shiftX, shiftY, firstPose, poseStep, waveA, waveB] = rolls(place(0), 6);
    const rowY = (row: number, x: number) => (row + shiftY - 0.5) * stepY - 0.16 * stepY + (Math.sin(x * 2.6 + row * 2.1 + waveA * TAU) * 0.035 + Math.sin(x * 5.2 + row * 3.7 + waveB * TAU) * 0.012) * stretch;
    const slotX = (row: number, col: number) => (col + (mod(row, 2) ? 0.5 : 0) + shiftX - 0.5) * stepX;
    const rows = Math.ceil(halfH / stepY) + 2;
    const cols = Math.ceil(halfW / stepX) + 2;
    const seen = (x: number, y: number, reach: number) => Math.abs(x) < halfW + reach && Math.abs(y) < halfH + reach;

    interface Strand {
      points: Dot[];
      knot: boolean;
      over: boolean;
    }
    const barkTones = [look.bark, lerpColor(look.bark, green, 0.35)];
    const light = (tone: string) => lerpColor(tone, pale, 0.3);
    const strand = (points: readonly Dot[], tone: string, w: number) => {
      world.limb(tone, w, ...points);
      if (w * unit > 5) world.line(light(tone), w * 0.18, ...points.map(([x, y]): Dot => [x - w * 0.16, y - w * 0.16]));
    };
    // Lianas run down from each knot to the two knots below it.
    const strands: Strand[] = [];
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        for (const side of [0, 1]) {
          const [chance, bend, sway, knotRoll] = rolls(place(1, col, row, side), 4);
          if (chance > mix(0.35, 1, vines)) continue;
          const x0 = slotX(row, col) + stepX / 2;
          const x1 = x0 + (side ? 0.5 : -0.5) * stepX;
          const [y0, y1] = [rowY(row, x0), rowY(row + 1, x1)];
          if (!seen((x0 + x1) / 2, (y0 + y1) / 2, stepX)) continue;
          const sag = (side ? 1 : -1) * mix(0.02, 0.09, bend) * stretch;
          const wave = (sway - 0.5) * 0.05 * stretch;
          strands.push({
            points: [[x0, y0], [mix(x0, x1, 0.2) + sag * 0.7, mix(y0, y1, 0.28)], [mix(x0, x1, 0.52) + sag + wave, mix(y0, y1, 0.58)], [mix(x0, x1, 0.86) + sag * 0.35, mix(y0, y1, 0.84)], [x1, y1]],
            knot: knotRoll < 0.3,
            over: mod(row + col + side, 2) === 0,
          });
        }
      }
    }
    const thin = girth * 0.62;
    for (const { points, knot, over } of strands) {
      const tone = barkTones[over ? 0 : 1];
      strand(points, tone, thin);
      if (knot) drawKnot(world, tone, light(tone), points[2][0], points[2][1], thin * 2.6, thin, points[2][0] * 9);
    }

    const poseAt = (row: number, col: number) => mod(Math.floor(firstPose * 7) + col * (1 + Math.floor(poseStep * 5)) + row * 3, POSES.length);
    const pieces = 7;
    for (let row = -rows; row <= rows; row++) {
      const grips: { x: number; y: number; turn: number; mirror: boolean; size: number; at: readonly Dot[] }[] = [];
      for (let col = -cols; col <= cols; col++) {
        const own = place(2, col, row);
        const [flip, furRoll, clothRoll, slide] = rolls(own, 4);
        const x = slotX(row, col) + (slide - 0.5) * 0.05 * stepX;
        const y = rowY(row, x);
        if (!seen(x, y + 0.2, 0.36 * stretch)) continue;
        const pose = POSES[poseAt(row, col)];
        const size = 0.41 * slothSize;
        const turn = Math.atan2(rowY(row, x + 0.08) - rowY(row, x - 0.08), 0.16);
        const mirror = flip < 0.5;
        boxed(x, y, size, turn, mirror, (pen) => {
          const at = pose(pen, look, { fur: pick(look.furs, furRoll), cloth: pick(showy, clothRoll), rand: own, girth: (girth * 1.5) / size });
          grips.push({ x, y, turn, mirror, size, at });
        });
      }

      // Two strands plait along the row and take turns on top.
      const twist = 0.115 * stretch;
      const from = Math.floor((-halfW - 0.1) / twist);
      const to = Math.ceil((halfW + 0.1) / twist);
      if (!seen(0, rowY(row, 0), 0.2)) continue;
      const lane = (k: number, side: number) => Array.from({ length: pieces }, (_, i): Dot => {
        const x = (k + mix(-0.04, 1.04, i / (pieces - 1))) * twist;
        return [x, rowY(row, x) + side * Math.cos((x / twist) * Math.PI) * girth * 0.52];
      });
      for (let k = from; k <= to; k++) {
        for (const side of mod(k, 2) ? [1, -1] : [-1, 1]) strand(lane(k, side), barkTones[side > 0 ? 0 : 1], girth);
      }
      for (const { x, y, turn, mirror, size, at } of grips) boxed(x, y, size, turn, mirror, (pen) => at.forEach(([gx, gy]) => hook(pen, look, gx, gy, (girth * 2) / size)));

      // Lianas that lie on top are tied around the row; leaves, flowers and friends gather there.
      for (let col = -cols - 1; col <= cols; col++) {
        const own = place(3, col, row);
        const [tie, flower, colorRoll, kindRoll, friend, friendTone, turnRoll, leafRoll] = rolls(own, 8);
        const x = slotX(row, col) + stepX / 2;
        const y = rowY(row, x);
        if (!seen(x, y, 0.2 * stretch)) continue;
        if (tie < 0.6) boxed(x, y, 1, 0, false, () => wraps(world, barkTones[0], 0, 0, girth * 1.7));
        for (const side of [-1, 1]) {
          if (leafRoll * 1.6 < 0.4 && side < 0) continue;
          boxed(x + side * 0.02, y, 0.09 * stretch, side * (1.9 + turnRoll * 0.5), false, (pen) => {
            pen.blob(look.leaf, [[0, 0.1], [0.34, -0.3], [0.32, -0.8], [0, -1.25], [-0.32, -0.8], [-0.34, -0.3]], 0.05);
            pen.line(lerpColor(look.leaf, ink, 0.4), 0.05, [0, 0], [0.03, -0.6], [0, -1.05]);
          });
        }
        // A tall pose in the row above ends right over this knot.
        const above = poseAt(row - 1, mod(row, 2) ? col + 1 : col);
        const roomy = above === 0 || above === 3 || above === 6;
        if (friend < company * (roomy ? 0.85 : 0.4)) {
          const tone = pick(brights, friendTone);
          if (!roomy || kindRoll < 0.4) boxed(x, y - 0.052 * stretch - girth * 0.4, 0.075 * stretch, 0, turnRoll < 0.5, (pen) => drawFrog(pen, look, tone), 0.05);
          else boxed(x, y - 0.085 * stretch - girth * 0.5, 0.115 * stretch, 0, turnRoll < 0.5, (pen) => drawToucan(pen, look), 0.04);
        } else if (flower < 0.25 + company * 0.75) boxed(x, y - 0.01, 0.058 * stretch, turnRoll * TAU, false, (pen) => drawFlower(pen, look, pick(showy, colorRoll), kindRoll), 0.05);
        // Butterflies keep to the open air between two sloths.
        const [bx, by] = [x + (turnRoll - 0.5) * 0.06, y + stepY * mix(0.36, 0.56, flower)];
        if (own() < company * 0.75) boxed(bx, by, 0.05 * stretch, (colorRoll - 0.5) * 1.2, false, (pen) => drawButterfly(pen, look, pick(showy, colorRoll), pick(showy, (colorRoll + 0.4) % 1)), 0.05);
      }
    }
    ctx.restore();
  },
};
