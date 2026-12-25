import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pangolinSize', label: 'Pangolin Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scales', label: 'Scales (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'rolled', label: 'Rolled Up', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = lerpColor(color, this.ink, 0.76);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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
}

interface Look {
  ink: string;
  pale: string;
  night: boolean;
  skin: string;
  belly: string;
  claw: string;
  blush: string;
  gold: string;
  green: string;
  earth: string;
  coats: string[][];
}

// ── Scales ──────────────────────────────────────────────────────────────────

interface Rib {
  x: number;
  y: number;
  /** Unit tangent, from the head towards the tail */
  tx: number;
  ty: number;
  /** Half the width of the body */
  w: number;
  s: number;
}

/** Evenly walked samples of a spine that passes through `[x, y, halfWidth]` stops, head first. */
function sweep(stops: readonly (readonly [number, number, number])[], perSpan = 14): Rib[] {
  const ribs: Rib[] = [];
  const at = (i: number) => stops[clamp(i, 0, stops.length - 1)];
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = i === 0 ? 0 : 1; k <= perSpan; k++) {
      const t = k / perSpan;
      const curve = (j: 0 | 1 | 2) =>
        0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      ribs.push({ x: curve(0), y: curve(1), tx: 1, ty: 0, w: Math.max(0.004, curve(2)), s: 0 });
    }
  }
  ribs.forEach((rib, i) => {
    const [before, after] = [ribs[Math.max(0, i - 1)], ribs[Math.min(ribs.length - 1, i + 1)]];
    const long = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    rib.tx = (after.x - before.x) / long;
    rib.ty = (after.y - before.y) / long;
    if (i > 0) rib.s = before.s + Math.hypot(rib.x - before.x, rib.y - before.y);
  });
  return ribs;
}

function ribAt(ribs: readonly Rib[], s: number): Rib {
  let i = 1;
  while (i < ribs.length - 1 && ribs[i].s < s) i++;
  const [a, b] = [ribs[i - 1], ribs[i]];
  const t = clamp((s - a.s) / (b.s - a.s || 1));
  return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), tx: mix(a.tx, b.tx, t), ty: mix(a.ty, b.ty, t), w: mix(a.w, b.w, t), s };
}

function traceHull(ctx: Ctx, ribs: readonly Rib[], grow = 1) {
  ribs.forEach(({ x, y, tx, ty, w }) => ctx.lineTo(x - ty * w * grow, y + tx * w * grow));
  [...ribs].reverse().forEach(({ x, y, tx, ty, w }) => ctx.lineTo(x + ty * w * grow, y - tx * w * grow));
  ctx.closePath();
}

interface Coat {
  colors: readonly string[];
  /** 0 stripes, 1 mosaic, 2 fades from the head to the tail */
  style: number;
  /** Length of a scale on the back */
  size: number;
  rand: Rand;
}

/**
 * Rows of overlapping scales on a spine. The row at the tail goes down first, so
 * every scale lies on the ones behind it. `outside` is the side that shows the
 * tips of the scales: 1 or -1, or 0 for both.
 */
function drawCoat(pen: Pen, look: Look, ribs: readonly Rib[], coat: Coat, outside = 0, small = 0.45, rim = pen.rim) {
  const { ctx, pixel } = pen;
  const total = ribs[ribs.length - 1].s;
  const base = lerpColor(coat.colors[0], look.ink, 0.55);
  pen.form(base, (c) => traceHull(c, ribs, 0.96), rim);
  const rows: { rib: Rib; pitch: number }[] = [];
  for (let s = total - coat.size * 0.2; s > 0; ) {
    const rib = ribAt(ribs, s);
    const grown = mix(small, 1, clamp(s / total / 0.32));
    const pitch = Math.max(coat.size * 0.34, Math.min(coat.size * grown, rib.w * 1.5));
    rows.push({ rib, pitch });
    s -= pitch * 0.62;
  }
  rows.forEach(({ rib, pitch }, row) => {
    const { x, y, tx, ty, w } = rib;
    const count = Math.max(1, Math.round((2 * w) / (pitch * 0.82)));
    const odd = row % 2;
    const wide = ((2 * w) / count) * 0.66;
    for (let i = 0; i < count + odd; i++) {
      const v = (i + (odd ? 0 : 0.5)) / count * 2 - 1;
      const [tone, shade] = rolls(coat.rand, 2);
      const t = rib.s / total;
      const n = coat.colors.length;
      const hue =
        coat.style === 0 ? coat.colors[Math.floor(row / 2) % n] : coat.style === 1 ? pick(coat.colors, tone) : coat.colors[Math.min(n - 1, Math.floor(clamp(t + (tone - 0.5) * 0.28, 0, 0.999) * n))];
      // The side that turns away from the light is a little darker.
      const color = lerpColor(hue, look.ink, 0.04 + shade * 0.12 + (outside === 0 ? clamp(v) * 0.2 : clamp(-v * outside) * 0.24));
      const flare = v * (outside === 0 ? 0.42 : v * outside > 0 ? 0.42 : 0.05);
      const [dx, dy] = [tx * Math.cos(flare) - ty * Math.sin(flare), ty * Math.cos(flare) + tx * Math.sin(flare)];
      const [bx, by] = [x - ty * w * v * 0.94, y + tx * w * v * 0.94];
      const long = pitch * 0.98;
      const to = (along: number, side: number): Dot => [bx + dx * along * long - dy * side * wide, by + dy * along * long + dx * side * wide];
      const shape = (c: Ctx, k = 1) => {
        c.moveTo(...to(-0.35, -0.9 * k));
        c.bezierCurveTo(...to(0.2, -1.12 * k), ...to(0.62 * k, -0.72 * k), ...to(0.86 * k, 0));
        c.bezierCurveTo(...to(0.62 * k, 0.72 * k), ...to(0.2, 1.12 * k), ...to(-0.35, 0.9 * k));
      };
      ctx.beginPath();
      shape(ctx);
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(0.011, 1.1 / pixel);
      ctx.strokeStyle = lerpColor(hue, look.ink, 0.74);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.fill();
      if (pitch * pixel < 9) continue;
      const lit = lerpColor(color, look.pale, 0.48);
      // Worn edge, then the ridge
      ctx.strokeStyle = lit;
      ctx.lineWidth = pitch * 0.085;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(...to(0.5, -0.56));
      ctx.quadraticCurveTo(...to(0.68, -0.3), ...to(0.74, 0));
      ctx.quadraticCurveTo(...to(0.68, 0.3), ...to(0.5, 0.56));
      ctx.stroke();
      if (pitch * pixel < 15) continue;
      ctx.strokeStyle = lerpColor(color, look.ink, 0.34);
      ctx.lineWidth = pitch * 0.06;
      ctx.beginPath();
      ctx.moveTo(...to(0.12, 0));
      ctx.lineTo(...to(0.54, 0));
      ctx.stroke();
    }
  });
}

// ── The animal. One unit is about the length of its body, feet at y = 0. ────

type Stop = readonly [number, number, number];

function drawLeg(pen: Pen, look: Look, color: string, path: readonly Stop[], claws: number) {
  const ribs = sweep(path, 8);
  pen.form(color, (c) => traceHull(c, ribs));
  const foot = path[path.length - 1];
  const heel = path[path.length - 2];
  const way = Math.atan2(foot[1] - heel[1], foot[0] - heel[0]);
  pen.ball(color, foot[0], foot[1], foot[2] * 1.12, foot[2]);
  for (const k of [-1, 0, 1]) {
    const angle = way + k * 0.42;
    const [ax, ay] = [Math.cos(angle), Math.sin(angle)];
    const [x, y] = [foot[0] + ax * foot[2] * 0.7, foot[1] + ay * foot[2] * 0.7];
    pen.form(look.claw, (c) => {
      c.moveTo(x - ay * 0.014, y + ax * 0.014);
      c.quadraticCurveTo(x + ax * claws * 0.8 - ay * 0.012, y + ay * claws * 0.8 + ax * 0.012, x + ax * claws, y + ay * claws);
      c.lineTo(x + ay * 0.014, y - ax * 0.014);
      c.closePath();
    }, pen.rim * 0.6);
  }
}

type Mood = 'awake' | 'asleep' | 'licking';

/** The neck joins at (0, 0); the snout points right. */
function drawHead(pen: Pen, look: Look, coat: Coat, mood: Mood) {
  const { skin } = look;
  if (mood === 'licking') pen.line(lerpColor(look.blush, look.ink, 0.1), 0.016, [0.31, 0.1], [0.4, 0.13], [0.46, 0.2], [0.53, 0.18], [0.55, 0.12]);
  pen.blob(skin, [[-0.1, -0.1], [0.06, -0.11], [0.2, -0.05], [0.32, 0.05], [0.345, 0.095], [0.3, 0.12], [0.18, 0.115], [0.04, 0.12], [-0.1, 0.1]]);
  pen.form(lerpColor(skin, look.pale, 0.45), (c) => through(c, [[0.29, 0.105], [0.18, 0.1], [0.04, 0.108], [-0.06, 0.09], [0.06, 0.06], [0.2, 0.07]], true), 0);
  const cap = sweep([[0.2, -0.035, 0.018], [0.1, -0.062, 0.045], [-0.02, -0.062, 0.07], [-0.14, -0.04, 0.09]], 8);
  drawCoat(pen, look, cap, { ...coat, size: coat.size * 0.62 }, 0, 0.8);
  pen.ball(lerpColor(skin, look.ink, 0.08), -0.035, 0.02, 0.034, 0.044, 0.2);
  pen.disc(look.blush, -0.033, 0.024, 0.017, 0.025, 0.2);
  const [ex, ey, r] = [0.105, 0.018, 0.027];
  if (mood === 'asleep') pen.line(look.ink, 0.014, [ex - r, ey], [ex, ey + r * 0.7], [ex + r, ey]);
  else {
    pen.disc(look.pale, ex, ey, r * 1.3, r * 1.35);
    pen.disc(look.ink, ex + r * 0.12, ey, r, r * 1.08);
    pen.disc(look.pale, ex + r * 0.4, ey - r * 0.42, r * 0.36);
  }
  pen.disc(look.blush, 0.08, 0.075, 0.026, 0.016);
  pen.disc(look.ink, 0.332, 0.08, 0.018, 0.014, 0.8);
  pen.line(lerpColor(skin, look.ink, 0.65), 0.01, [0.3, 0.108], [0.24, 0.094], [0.185, 0.098]);
}

interface Pose {
  spine: readonly Stop[];
  belly: readonly Dot[];
  /** Hip or shoulder first, foot last */
  far: readonly (readonly Stop[])[];
  near: readonly (readonly Stop[])[];
  head: readonly [x: number, y: number, turn: number];
  mood: Mood;
  /** Where a young one rides: x, y, turn */
  rider?: readonly [number, number, number];
}

const WALKING: Pose = {
  spine: [[0.33, -0.31, 0.085], [0.22, -0.345, 0.135], [0.02, -0.38, 0.185], [-0.2, -0.33, 0.18], [-0.4, -0.225, 0.125], [-0.62, -0.12, 0.085], [-0.84, -0.075, 0.05], [-1.02, -0.1, 0.012]],
  belly: [[0.34, -0.26], [0.2, -0.16], [0, -0.13], [-0.22, -0.13], [-0.36, -0.2], [-0.2, -0.36], [0.2, -0.36]],
  far: [[[0.3, -0.24, 0.06], [0.38, -0.13, 0.05], [0.42, -0.045, 0.042]], [[-0.2, -0.24, 0.085], [-0.14, -0.13, 0.062], [-0.08, -0.05, 0.05]]],
  near: [[[0.18, -0.24, 0.075], [0.16, -0.13, 0.056], [0.21, -0.045, 0.045]], [[-0.3, -0.24, 0.1], [-0.37, -0.13, 0.072], [-0.3, -0.05, 0.054]]],
  head: [0.4, -0.3, 0.18],
  mood: 'awake',
};
const CARRYING: Pose = { ...WALKING, rider: [-0.34, -0.42, 0.36] };
/** On the hind legs, the front paws held together, the tail stretched out for balance. */
const UPRIGHT: Pose = {
  spine: [[0.2, -0.66, 0.085], [0.13, -0.58, 0.13], [0.0, -0.42, 0.175], [-0.17, -0.28, 0.16], [-0.38, -0.2, 0.115], [-0.62, -0.19, 0.08], [-0.84, -0.26, 0.05], [-1.0, -0.36, 0.012]],
  belly: [[0.27, -0.6], [0.24, -0.42], [0.14, -0.22], [-0.02, -0.14], [-0.2, -0.16], [-0.1, -0.4], [0.1, -0.62]],
  far: [[[0.18, -0.5, 0.055], [0.3, -0.44, 0.042], [0.36, -0.5, 0.034]], [[-0.02, -0.24, 0.08], [0.1, -0.13, 0.06], [0.14, -0.045, 0.048]]],
  near: [[[0.12, -0.5, 0.062], [0.24, -0.37, 0.046], [0.34, -0.42, 0.036]], [[-0.12, -0.24, 0.1], [-0.1, -0.12, 0.068], [-0.03, -0.05, 0.052]]],
  head: [0.27, -0.7, 0.22],
  mood: 'awake',
};
const EATING: Pose = { ...WALKING, spine: [[0.36, -0.24, 0.085], [0.24, -0.31, 0.135], ...WALKING.spine.slice(2)], head: [0.42, -0.2, 0.36], mood: 'licking' };
const SLEEPING: Pose = {
  spine: [[0.3, -0.16, 0.085], [0.22, -0.22, 0.14], [0.04, -0.25, 0.2], [-0.18, -0.22, 0.19], [-0.4, -0.14, 0.12], [-0.56, -0.07, 0.075], [-0.4, -0.045, 0.055], [-0.2, -0.04, 0.012]],
  belly: [[0.34, -0.16], [0.3, -0.03], [0, -0.01], [-0.3, -0.03], [-0.36, -0.14], [0, -0.3]],
  far: [],
  near: [[[0.2, -0.12, 0.06], [0.3, -0.05, 0.048], [0.38, -0.04, 0.04]]],
  head: [0.38, -0.13, 0.12],
  mood: 'asleep',
};

function drawPangolin(pen: Pen, look: Look, coat: Coat, pose: Pose) {
  const shade = lerpColor(look.skin, look.ink, 0.34);
  for (const leg of pose.far) drawLeg(pen, look, shade, leg, 0.07);
  pen.blob(look.belly, pose.belly);
  drawCoat(pen, look, sweep(pose.spine), coat);
  for (const leg of pose.near) {
    drawLeg(pen, look, look.skin, leg, 0.07);
    const [hip, knee] = leg;
    drawCoat(pen, look, sweep([[hip[0], hip[1] - hip[2] * 0.7, hip[2] * 0.7], hip, [knee[0], knee[1], knee[2] * 1.05]], 8), { ...coat, size: coat.size * 0.72 }, 0, 0.9, 0);
  }
  if (pose.rider) {
    const [x, y, turn] = pose.rider;
    pen.at(x, y, 0.44, (p) => drawPangolin(p, look, { ...coat, size: coat.size * 1.35 }, { ...SLEEPING, mood: 'awake' }), turn, false, pen.rim * 1.8);
  }
  pen.at(pose.head[0], pose.head[1], 1, (p) => drawHead(p, look, coat, pose.mood), pose.head[2]);
}

/** Turns, distance from the middle and half width of a rolled body, from the hidden head to the tip of the tail. */
const COIL: readonly Stop[] = [
  [0, 0.08, 0.085],
  [0.25, 0.125, 0.13],
  [0.5, 0.17, 0.17],
  [0.75, 0.205, 0.185],
  [0.92, 0.245, 0.17],
  [1.08, 0.29, 0.135],
  [1.24, 0.325, 0.1],
  [1.4, 0.35, 0.072],
  [1.54, 0.385, 0.042],
  [1.66, 0.425, 0.01],
];

/** Only scales and a tail: the body winds around the hidden head and the tail closes the ball. */
function drawBall(pen: Pen, look: Look, coat: Coat) {
  const stops = COIL.map(([turn, far, half]): Stop => [Math.cos(turn * TAU) * far, Math.sin(turn * TAU) * far, half]);
  drawCoat(pen, look, sweep(stops, 9), { ...coat, size: coat.size * 1.05 }, 1, 0.55);
}

// ── What stands around ──────────────────────────────────────────────────────

/** Clay towers of a termite hill, about one unit tall. */
function drawTermiteHill(pen: Pen, look: Look, rand: Rand, color: string) {
  const [a, b, c, d] = rolls(rand, 4);
  const towers: [number, number, number][] = [
    [-0.22, 0.66 + a * 0.2, 0.2],
    [0.25, 0.5 + b * 0.2, 0.18],
    [0.02, 0.96, 0.24],
    [-0.4, 0.3 + c * 0.14, 0.17],
    [0.42, 0.24 + d * 0.14, 0.15],
  ];
  towers.forEach(([x, tall, wide], i) => {
    const tone = lerpColor(color, look.ink, i < 2 ? 0.16 : 0.04);
    pen.blob(tone, [[x - wide, 0.02], [x - wide * 0.82, -tall * 0.4], [x - wide * 0.5, -tall * 0.78], [x - wide * 0.1, -tall], [x + wide * 0.36, -tall * 0.84], [x + wide * 0.66, -tall * 0.42], [x + wide, 0.02]]);
    if (pen.pixel < 40) return;
    const mark = lerpColor(tone, look.ink, 0.3);
    const lit = lerpColor(tone, look.pale, 0.34);
    pen.line(lit, 0.022, [x - wide * 0.66, -tall * 0.34], [x - wide * 0.4, -tall * 0.72], [x - wide * 0.12, -tall * 0.9]);
    pen.line(mark, 0.018, [x + wide * 0.2, -tall * 0.72], [x + wide * 0.34, -tall * 0.46], [x + wide * 0.3, -tall * 0.2]);
    pen.disc(lerpColor(tone, look.ink, 0.66), x - wide * 0.05, -tall * 0.5, wide * 0.15, wide * 0.2);
  });
  const small = lerpColor(look.pale, color, 0.15);
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    pen.disc(small, mix(0.03, -0.5, t) + Math.sin(i * 2.4) * 0.03, mix(-0.5, -0.02, t), 0.022, 0.014, 0.8);
  }
}

/** A fallen trunk, lying from left to right, 1.3 long. */
function drawLog(pen: Pen, look: Look, rand: Rand, bark: string, moss: string, cap: string) {
  const [a, b] = rolls(rand, 2);
  const wood = lerpColor(bark, look.pale, 0.5);
  pen.line(lerpColor(bark, look.ink, 0.76), 0.11, [0.2, -0.26], [0.3, -0.42]);
  pen.line(bark, 0.085, [0.2, -0.26], [0.3, -0.42]);
  pen.form(bark, (c) => {
    c.moveTo(-0.6, -0.31);
    c.lineTo(0.56, -0.29);
    c.quadraticCurveTo(0.68, -0.15, 0.57, 0);
    c.lineTo(-0.6, 0.01);
    c.closePath();
  });
  for (const [y, from, to] of [[-0.22, -0.42, 0.1], [-0.15, -0.1, 0.5], [-0.08, -0.44, -0.04], [-0.05, 0.1, 0.42], [-0.25, 0.26, 0.5]]) {
    pen.line(lerpColor(bark, look.ink, 0.36), 0.014, [from, y], [(from + to) / 2, y + 0.012], [to, y - 0.004]);
  }
  pen.ball(wood, -0.6, -0.15, 0.085, 0.16);
  for (const r of [0.72, 0.44, 0.18]) {
    pen.ctx.beginPath();
    pen.ctx.ellipse(-0.6, -0.15, 0.085 * r, 0.16 * r, 0, 0, TAU);
    pen.ctx.lineWidth = Math.max(0.012, 0.8 / pen.pixel);
    pen.ctx.strokeStyle = lerpColor(wood, look.ink, 0.36);
    pen.ctx.stroke();
  }
  const from = -0.36 + a * 0.2;
  pen.blob(moss, [[from, -0.3], [from + 0.1, -0.345], [from + 0.24, -0.34], [from + 0.38, -0.3], [from + 0.32, -0.24], [from + 0.24, -0.27], [from + 0.16, -0.21], [from + 0.08, -0.26]], 0.008);
  for (const [x, size] of [[0.42 - b * 0.1, 1], [0.52 - b * 0.1, 0.66]]) {
    pen.at(x, -0.29, size * 0.16, (p) => drawToadstool(p, look, cap), 0, false, 0.05);
  }
}

function drawToadstool(pen: Pen, look: Look, cap: string) {
  pen.blob(lerpColor(look.pale, look.earth, 0.16), [[-0.14, -0.5], [-0.17, -0.1], [-0.2, 0.02], [0.2, 0.02], [0.17, -0.1], [0.14, -0.5]]);
  pen.form(cap, (c) => {
    c.moveTo(-0.6, -0.5);
    c.bezierCurveTo(-0.55, -1.25, 0.55, -1.25, 0.6, -0.5);
    c.quadraticCurveTo(0, -0.32, -0.6, -0.5);
  });
  const dot = contrastingColor(cap, [look.pale, look.ink], 1.4);
  for (const [x, y, r] of [[-0.28, -0.68, 0.1], [0.06, -0.86, 0.12], [0.33, -0.64, 0.08]]) pen.disc(dot, x, y, r, r * 0.8);
}

function drawFlower(pen: Pen, stem: string, petal: string, heart: string) {
  pen.line(stem, 0.09, [0, 0], [0.08, -0.5], [0, -0.95]);
  pen.blob(stem, [[0.04, -0.3], [0.3, -0.56], [0.46, -0.52], [0.26, -0.32]], 0);
  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * TAU - Math.PI / 2;
    pen.ball(petal, Math.cos(angle) * 0.2, -1.05 + Math.sin(angle) * 0.2, 0.17, 0.13, angle, 0.03);
  }
  pen.disc(heart, 0, -1.05, 0.12);
}

/** Up the side of a termite hill, tongue first */
function drawClimber(pen: Pen, look: Look, coat: Coat, clay: string) {
  pen.at(0.3, 0.04, 1.12, (p) => drawTermiteHill(p, look, coat.rand, clay));
  pen.at(-0.14, -0.4, 0.82, (p) => drawPangolin(p, look, coat, { ...EATING, head: [0.41, -0.25, 0.1] }), -1.02);
}

const POSES: readonly (Pose | 'climbing')[] = [WALKING, UPRIGHT, CARRYING, 'climbing', EATING, UPRIGHT, SLEEPING, CARRYING];

// scheme-mode: semantic — sky from the background, hills tinted towards green, coats from the strong colours
export const pangolinScaleBalls: PatternGenerator = {
  name: 'pangolin-scale-balls',
  displayName: 'Pangolin Scale Balls',
  description:
    'Pangolins walk upright, carry their young, lick up termites and roll into balls on moonlit hills, with rows of overlapping scales like colourful roof tiles, among termite hills, logs and toadstools. Armadillo, animal, night.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pangolinSize = getParam(options, paramDefs, 'pangolinSize');
    const scales = getParam(options, paramDefs, 'scales');
    const rolled = getParam(options, paramDefs, 'rolled');
    // Animals shrink more slowly than the slider grows, so faces and scales stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.8;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? (night ? [0.92, 0.5, 0.7] : [0.1, 0.52, 0.3]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const earth = nearestHue(brights, 24);
    const gold = nearestHue(brights, 44);
    const green = nearestHue(brights, 130);
    const blue = nearestHue(brights, 220);
    const [firstCoat, firstPose, mx, my, hillA, hillB] = rolls(place(0), 6);
    const deep = (color: string, by: number) => lerpColor(color, ink, by);
    const n = brights.length;
    const look: Look = {
      ink,
      pale,
      night,
      skin: lerpColor(lerpColor(earth, gold, 0.4), pale, 0.62),
      belly: lerpColor(lerpColor(earth, gold, 0.4), pale, 0.4),
      claw: lerpColor(pale, gold, 0.18),
      blush: lerpColor(nearestHue(brights, 5), pale, 0.3),
      gold,
      green,
      earth,
      coats: Array.from({ length: Math.max(5, n) }, (_, i) => {
        const [a, b, c] = [brights[i % n], brights[(i + 1 + (i >> 1)) % n], brights[(i + 3) % n]];
        return [a, lerpColor(a, b, 0.5), b, lerpColor(c, pale, 0.25)];
      }),
    };

    // ── Sky ──
    const sky = night ? lerpColor(bg, blue, 0.16) : lerpColor(bg, blue, 0.1);
    const horizon = height * 0.27;
    const short = Math.min(width, height);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    const moon = { x: width * (0.14 + mx * 0.72), y: horizon * (0.5 + my * 0.3), r: short * 0.13 };
    const glow = night ? lerpColor(gold, pale, 0.55) : gold;
    [2.5, 1.8, 1.35].forEach((grow, i) => {
      ctx.fillStyle = lerpColor(sky, glow, 0.07 + i * 0.07);
      ctx.beginPath();
      ctx.arc(moon.x, moon.y, moon.r * grow, 0, TAU);
      ctx.fill();
    });
    const sky0 = new Pen(ctx, ink, short, 0);
    sky0.at(moon.x, moon.y, moon.r, (p) => {
      p.disc(lerpColor(sky, glow, 0.9), 0, 0, 1);
      for (const [x, y, r] of [[-0.35, -0.3, 0.2], [0.3, 0.1, 0.26], [-0.2, 0.42, 0.14], [0.42, -0.5, 0.11], [-0.62, 0.15, 0.09]]) p.disc(lerpColor(sky, glow, 0.74), x, y, r);
    });
    const starCell = short * 0.13;
    for (let i = 0; i * starCell < width; i++) {
      for (let k = 0; k * starCell < horizon; k++) {
        const [u, v, size, keep] = rolls(place(1, i, k), 4);
        const [x, y] = [(i + u) * starCell, (k + v) * starCell];
        if (keep < 0.3 || Math.hypot(x - moon.x, y - moon.y) < moon.r * 1.5) continue;
        const r = short * (0.0022 + size * 0.0042);
        ctx.fillStyle = lerpColor(sky, night ? glow : blue, night ? 0.85 : 0.35);
        ctx.beginPath();
        ctx.moveTo(x, y - r * 1.9);
        ctx.quadraticCurveTo(x, y, x + r * 1.9, y);
        ctx.quadraticCurveTo(x, y, x, y + r * 1.9);
        ctx.quadraticCurveTo(x, y, x - r * 1.9, y);
        ctx.quadraticCurveTo(x, y, x, y - r * 1.9);
        ctx.fill();
      }
    }

    // ── Hills, one behind the other. Everything is placed about the middle of the picture. ──
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const halfX = width / 2 / unit;
    const halfY = height / 2 / unit;
    const top = -halfY + horizon / unit;
    const pen = new Pen(ctx, ink, unit, 0.0055);
    const pitch = 0.36;
    const last = Math.ceil((halfY + 0.25) / pitch);
    const first = Math.ceil((top + 0.02) / pitch);
    const wave = 1.15;
    const soil = lerpColor(bg, green, single ? 0.2 : night ? 0.3 : 0.42);
    const small = unit < 200;

    const hill = (row: number, base: number, color: string) => {
      const shift = place(2, row)();
      const line = (x: number) => {
        const t = mod(x / wave + shift + (row % 2) * 0.5, 1);
        return base - 0.1 * Math.sin(t * Math.PI) ** 0.8;
      };
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-halfX - 0.1, halfY + 0.2);
      for (let x = -halfX - 0.1; x < halfX + 0.12; x += 0.02) ctx.lineTo(x, line(x));
      ctx.lineTo(halfX + 0.1, halfY + 0.2);
      ctx.fill();
      return line;
    };

    // Two far ridges without animals close the gap to the sky.
    hill(-901, top + 0.03 - 0.02 * hillA, lerpColor(sky, soil, 0.5));
    hill(-902, top + 0.09 + 0.02 * hillB, lerpColor(sky, soil, 0.78));

    for (let row = first; row <= last; row++) {
      const base = row * pitch + 0.02;
      const depth = clamp((base - top) / (halfY - top + 0.2));
      const ground = lerpColor(lerpColor(soil, mod(row, 2) ? blue : gold, single ? 0.03 : night ? 0.08 : 0.12), ink, night ? depth * 0.12 : 0.02 + depth * 0.1);
      const line = hill(row, base, ground);
      // Grass on the ridge catches the moonlight.
      const lit = lerpColor(ground, night ? glow : pale, night ? 0.34 : 0.45);
      const dark = deep(ground, night ? 0.4 : 0.26);
      const step = small ? 0.05 : 0.026;
      for (const [color, dip] of [[ground, 0.012], [lit, 0]] as const) {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = Math.floor(-halfX / step) - 1; i * step < halfX + step; i++) {
          const [u, tall, lean, keep] = rolls(place(3, row, i, dip ? 1 : 0), 4);
          if (!dip && keep < 0.55) continue;
          const x = (i + u) * step;
          const y = line(x) + 0.006;
          const h = 0.016 + tall * 0.026;
          const w = Math.max(0.0042, 0.8 / unit);
          ctx.moveTo(x - w, y);
          ctx.quadraticCurveTo(x, y - h * 0.6, x + (lean - 0.35) * 0.03, y - h);
          ctx.quadraticCurveTo(x + w, y - h * 0.5, x + w, y);
        }
        ctx.fill();
      }
      // Tufts on the slope
      if (!small) {
        ctx.strokeStyle = dark;
        ctx.lineWidth = Math.max(0.0036, 0.8 / unit);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = Math.floor(-halfX / 0.11) - 1; i * 0.11 < halfX; i++) {
          const [u, v] = rolls(place(4, row, i), 2);
          const [x, y] = [(i + u) * 0.11, line((i + u) * 0.11) + 0.05 + v * 0.26];
          for (const lean of [-1, 0, 1]) {
            ctx.moveTo(x + lean * 0.003, y);
            ctx.lineTo(x + lean * 0.011, y - 0.018);
          }
        }
        ctx.stroke();
      }

      // ── Who is on this hill ──
      const cell = 0.8;
      const slide = place(5, row)();
      const cols = Math.ceil(halfX / cell) + 2;
      const props: (() => void)[] = [];
      const beasts: (() => void)[] = [];
      for (let col = -cols; col <= cols; col++) {
        const [u, sizeRoll, coatRoll, styleRoll, rollRoll, flip, prop, propX, tone, extra] = rolls(place(6, row, col), 10);
        const x = (col + slide + mod(row, 2) * 0.5 + (u - 0.5) * 0.16) * cell;
        if (Math.abs(x) > halfX + 0.75) continue;
        const size = (0.45 + sizeRoll * 0.1) * pangolinSize * mix(0.86, 1.08, depth);
        const y = line(x) + 0.05;
        const at = place(7, row, col);
        const colors = look.coats[mod(Math.floor(firstCoat * 7) + col * 2 + row * 3 + (coatRoll < 0.3 ? 1 : 0), look.coats.length)];
        const coat: Coat = { colors, style: Math.floor(styleRoll * 3), size: mix(0.17, 0.085, scales) * (size * unit < 80 ? 1.5 : 1), rand: at };
        const pose = POSES[mod(Math.floor(firstPose * POSES.length) + col * 3 + row * 2, POSES.length)];
        const ball = rollRoll < rolled;
        const mirror = flip < 0.5;
        const clay = lerpColor(lerpColor(earth, gold, 0.35), ground, 0.25);
        const slope = Math.atan2(line(x + 0.08) - line(x - 0.08), 0.16);
        beasts.push(() => {
          ctx.fillStyle = dark;
          ctx.beginPath();
          ctx.ellipse(x, y + 0.004, size * (ball ? 0.4 : 0.6), size * 0.06, slope, 0, TAU);
          ctx.fill();
          if (ball) pen.at(x, y - size * 0.355, size * 0.98, (p) => drawBall(p, look, coat), (extra - 0.5) * 2.4 + slope, mirror, 0.0055 / size);
          else if (pose === 'climbing') pen.at(x, y, size, (p) => drawClimber(p, look, coat, clay), 0, mirror, 0.0055 / size);
          else pen.at(x, y, size, (p) => drawPangolin(p, look, coat, pose), slope * 0.8, mirror, 0.0055 / size);
        });
        // Between two animals
        const px = x + (0.42 + propX * 0.16) * cell;
        const py = line(px) + 0.03;
        const bark = lerpColor(lerpColor(earth, ink, 0.42), gold, 0.12);
        const cap = contrastingColor(ground, [pick(withoutColor(brights, green), tone), pale], 1.35);
        props.push(() => {
          if (prop < 0.3) pen.at(px, py - 0.01, 0.24 + extra * 0.1, (p) => drawTermiteHill(p, look, at, clay), 0, mirror, 0.018);
          else if (prop < 0.54) pen.at(px, py + 0.015, 0.27, (p) => drawLog(p, look, at, bark, lerpColor(green, pale, 0.1), cap), slope, mirror, 0.018);
          else if (prop < 0.76) {
            for (const [dx, s] of [[-0.05, 0.075], [0.02, 0.11], [0.09, 0.06]]) pen.at(px + dx, py + 0.01, s, (p) => drawToadstool(p, look, cap), dx * 2, false, 0.05);
          } else {
            const petal = contrastingColor(ground, [pick(brights, tone), pale], 1.35);
            for (const [dx, s] of [[-0.07, 0.09], [0, 0.13], [0.065, 0.1]]) pen.at(px + dx, py + 0.01, s, (p) => drawFlower(p, lerpColor(green, ink, 0.3), petal, contrastingColor(petal, [gold, pale, ink], 1.4)), dx * 3, dx < 0, 0.04);
          }
        });
      }
      for (const draw of props) draw();
      for (const draw of beasts) draw();
    }
    ctx.restore();
    ctx.restore();
  },
};
