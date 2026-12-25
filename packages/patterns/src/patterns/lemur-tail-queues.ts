import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'lemurSize', label: 'Lemur Size', type: 'slider', min: 0.8, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'tailLength', label: 'Tail Length', type: 'slider', min: 0.6, max: 1.3, step: 0.01, defaultValue: 1 },
  { key: 'company', label: 'Company (babies, birds, chameleons)', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Equal colours get black or white as their second tone.
  if (contrastRatio(pale, ink) < 1.8) {
    if (lightness(pale) > 5) ink = lerpColor(ink, '#000000', 0.85);
    else pale = lerpColor(pale, '#ffffff', 0.85);
  }
  const strong = fgColors.filter((color) => contrastRatio(color, ink) >= 1.12 && contrastRatio(color, pale) >= 1.12);
  return {
    bg,
    ink,
    pale,
    brights: strong.length > 0 ? strong : [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)),
    single: strong.length === 0,
    night: bg === ink || (bg !== pale && lightness(bg) < contrastRatio(bg, '#ffffff')),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

function traceStraight(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/** The same points on the other side of the vertical axis, in reverse, to close a symmetric outline */
const mirrored = (points: readonly Dot[]): Dot[] => [...points, ...[...points].reverse().filter(([x]) => x !== 0).map(([x, y]): Dot => [-x, y])];

interface Spot {
  x: number;
  y: number;
  /** Half width */
  w: number;
  /** Heading */
  a: number;
}

/** Points along a smooth line, with half a width and a heading at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): Spot[] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: Spot[] = [];
  const last = points.length - 1;
  const add = (x: number, y: number, w: number) => result.push({ x, y, w, a: 0 });
  for (let i = 0; i < last; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      const w = (i + t) * ((widths.length - 1) / last);
      add(spline(0), spline(1), mix(at(widths, Math.floor(w)), at(widths, Math.floor(w) + 1), w % 1));
    }
  }
  add(points[last][0], points[last][1], at(widths, widths.length - 1));
  result.forEach((spot, i) => {
    const [a, b] = [result[Math.max(0, i - 1)], result[Math.min(result.length - 1, i + 1)]];
    spot.a = Math.atan2(b.y - a.y, b.x - a.x);
  });
  return result;
}

/** The outline of a limb between two of its spots, round at the ends that are free. */
function traceLimb(ctx: Ctx, spots: readonly Spot[], more = 0, roundStart = true, roundEnd = true) {
  spots.forEach(({ x, y, w, a }, i) => {
    const [px, py] = [x + Math.sin(a) * (w + more), y - Math.cos(a) * (w + more)];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const end = spots[spots.length - 1];
  if (roundEnd) ctx.arc(end.x, end.y, end.w + more, end.a - Math.PI / 2, end.a + Math.PI / 2);
  for (let i = spots.length - 1; i >= 0; i--) {
    const { x, y, w, a } = spots[i];
    ctx.lineTo(x - Math.sin(a) * (w + more), y + Math.cos(a) * (w + more));
  }
  const start = spots[0];
  if (roundStart) ctx.arc(start.x, start.y, start.w + more, start.a + Math.PI / 2, start.a + Math.PI * 1.5);
  ctx.closePath();
}

type Paint = string | CanvasGradient;

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceStraight(ctx, points), rim);
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: Paint, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  /** A smooth patch without a rim */
  patch(color: Paint, points: readonly Dot[]) {
    this.blob(color, points, 0);
  }
  /** Arms, legs, tails: half widths along the line, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 7 : 4);
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      ctx.beginPath();
      traceLimb(ctx, spots, Math.max(rim, 1.1 / pixel) / 2);
      ctx.fill();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.beginPath();
    traceLimb(ctx, spots);
    ctx.fill();
  }
  line(color: Paint, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))));
  }
  /** Many short lines of one colour */
  lines(color: Paint, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
    });
  }
  curve(color: Paint, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: Paint, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: Paint, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
}

interface Kit {
  fur: string;
  dark: string;
  cream: string;
  eye: string;
  fruit: string;
  leaf: string;
  bark: string;
  gold: string;
  bright: string;
}

type Mood = 'open' | 'happy' | 'asleep' | 'side' | 'shades' | 'chew';

const TAIL = [0.038, 0.058, 0.07, 0.074, 0.07, 0.044] as const;

/** Rings follow the bend and get closer towards the tip. `from` and `to` pick a stretch, for tails that wind around each other. */
function drawTail(pen: Pen, kit: Kit, points: readonly Dot[], from = 0, to = 1, girth = 1) {
  const { ctx, look, pixel } = pen;
  const dense = sampleLimb(points, TAIL.map((w) => w * girth), 24);
  const lengths = [0];
  for (let i = 1; i < dense.length; i++) lengths.push(lengths[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y));
  const total = lengths[lengths.length - 1];
  const slice = (a: number, b: number) => dense.filter((_, i) => lengths[i] >= a * total - 0.012 && lengths[i] <= b * total + 0.012);
  const shown = slice(from, to);
  if (shown.length < 2) return;
  ctx.fillStyle = deep(look, kit.dark, 0.6);
  ctx.beginPath();
  traceLimb(ctx, shown, Math.max(pen.rim, 1.1 / pixel) / 2, from === 0, to === 1);
  ctx.fill();
  ctx.fillStyle = kit.cream;
  ctx.beginPath();
  traceLimb(ctx, shown, 0, from === 0, to === 1);
  ctx.fill();
  const rings = Math.max(6, Math.round(Math.min(total / 0.108, (total * pixel) / 5)));
  const at = (u: number) => u * (1.32 - 0.32 * u);
  for (let k = 0; k < rings; k++) {
    const [a, b] = [at((k + 0.42) / rings), k === rings - 1 ? 1 : at((k + 1) / rings)];
    if (b < from || a > to) continue;
    const band = slice(Math.max(a, from), Math.min(b, to));
    if (band.length < 2) continue;
    const [first, last] = [band[0], band[band.length - 1]];
    ctx.fillStyle = kit.dark;
    ctx.beginPath();
    band.forEach(({ x, y, w, a: turn }, i) => (i ? ctx.lineTo(x + Math.sin(turn) * w, y - Math.cos(turn) * w) : ctx.moveTo(x + Math.sin(turn) * w, y - Math.cos(turn) * w)));
    // Ends bow towards the tip, so the tail looks round
    const bow = (spot: Spot, side: number, by: number) => ctx.quadraticCurveTo(spot.x + Math.cos(spot.a) * spot.w * by, spot.y + Math.sin(spot.a) * spot.w * by, spot.x - Math.sin(spot.a) * spot.w * side, spot.y + Math.cos(spot.a) * spot.w * side);
    if (k === rings - 1 && to === 1) ctx.arc(last.x, last.y, last.w, last.a - Math.PI / 2, last.a + Math.PI / 2);
    else bow(last, 1, 0.75);
    for (let i = band.length - 1; i >= 0; i--) ctx.lineTo(band[i].x - Math.sin(band[i].a) * band[i].w, band[i].y + Math.cos(band[i].a) * band[i].w);
    bow(first, -1, 0.75);
    ctx.closePath();
    ctx.fill();
  }
}

function drawHead(pen: Pen, kit: Kit, [x, y]: Dot, turn: number, gaze: number, mood: Mood, size = 1) {
  pen.at(x, y, size, (head) => {
    const { look } = head;
    for (const s of [-1, 1]) {
      head.blob(kit.cream, [[s * 0.09, -0.12], [s * 0.13, -0.24], [s * 0.2, -0.31], [s * 0.225, -0.2], [s * 0.27, -0.16], [s * 0.215, -0.09], [s * 0.18, -0.02]]);
      head.patch(kit.dark, [[s * 0.13, -0.13], [s * 0.16, -0.21], [s * 0.195, -0.24], [s * 0.2, -0.16], [s * 0.18, -0.09]]);
    }
    head.blob(kit.cream, mirrored([[0, -0.2], [0.1, -0.185], [0.175, -0.1], [0.205, 0.01], [0.17, 0.09], [0.09, 0.15], [0.055, 0.205], [0, 0.215]]));
    const g = gaze * 0.026;
    head.patch(kit.fur, [[-0.17, -0.105], [-0.1, -0.187], [0, -0.2], [0.1, -0.187], [0.17, -0.105], [0.09 + g, -0.105], [0.03 + g, -0.06], [g, -0.02], [-0.03 + g, -0.06], [-0.09 + g, -0.105]]);
    for (const s of [-1, 1]) {
      head.patch(kit.dark, [[s * 0.022 + g, 0.03], [s * 0.05 + g, -0.05], [s * 0.105 + g, -0.08], [s * 0.165 + g * 0.6, -0.025], [s * 0.15 + g * 0.6, 0.04], [s * 0.085 + g, 0.06]]);
      const [ex, ey] = [s * 0.093 + g * 1.1, -0.006];
      if (mood === 'asleep') head.arc(kit.cream, 0.018, ex, ey - 0.012, 0.032, 0.35, 2.8);
      else if (mood === 'happy' || mood === 'chew') head.arc(kit.cream, 0.018, ex, ey + 0.018, 0.032, Math.PI * 1.12, Math.PI * 1.88);
      else if (mood !== 'shades') {
        head.disc(kit.eye, ex, ey, 0.043);
        head.disc(look.ink, ex + gaze * (mood === 'side' ? 0.02 : 0.008), ey, 0.021);
        head.disc(look.pale, ex + gaze * 0.01 + 0.01, ey - 0.014, 0.0095);
        if (mood === 'side') head.patch(kit.dark, [[ex - 0.05, ey - 0.052], [ex + 0.05, ey - 0.052], [ex + 0.045, ey - 0.014], [ex - 0.045, ey - 0.014]]);
      }
    }
    head.patch(lerpColor(kit.dark, kit.fur, 0.3), [[g - 0.045, 0.1], [g, 0.06], [g + 0.045, 0.1], [g * 1.5 + 0.052, 0.155], [g * 1.5, 0.2], [g * 1.5 - 0.052, 0.155]]);
    head.disc(look.ink, g * 1.7, 0.116, 0.034, 0.026);
    head.disc(look.pale, g * 1.7 - 0.01, 0.107, 0.009, 0.007);
    if (mood === 'chew') head.disc(kit.fruit, g * 1.6, 0.172, 0.022, 0.014);
    else head.arc(kit.cream, 0.011, g * 1.6, 0.146, 0.026, 0.5, 2.64);
    if (mood === 'shades') {
      for (const s of [-1, 1]) {
        head.blob(deep(look, kit.bright, 0.35), [[s * 0.02 + g, -0.045], [s * 0.16 + g, -0.06], [s * 0.17 + g, 0.02], [s * 0.1 + g, 0.06], [s * 0.035 + g, 0.025]], 0.016);
        head.line(light(look, kit.bright, 0.6), 0.012, [s * 0.095 + g - 0.03, 0.015], [s * 0.095 + g + 0.015, -0.03]);
      }
      head.line(kit.dark, 0.014, [g - 0.03, -0.03], [g + 0.03, -0.03]);
    }
  }, turn);
}

function drawHand(pen: Pen, kit: Kit, [x, y]: Dot, angle: number, size = 1) {
  pen.disc(kit.dark, x, y, 0.036 * size);
  pen.lines(kit.dark, 0.022 * size, [-0.6, -0.18, 0.24, 0.68].map((a): [Dot, Dot] => [[x, y], polar(x, y, 0.078 * size, angle + a)]));
}

/** An arm or a leg with one joint that sticks out by `bend` */
function drawArm(pen: Pen, kit: Kit, from: Dot, to: Dot, bend: number, color = kit.fur, girth = 1) {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const elbow: Dot = [(from[0] + to[0]) / 2 - ((to[1] - from[1]) / far) * bend, (from[1] + to[1]) / 2 + ((to[0] - from[0]) / far) * bend];
  pen.limb(color, [from, elbow, to], [0.058 * girth, 0.046 * girth, 0.032 * girth]);
  drawHand(pen, kit, to, Math.atan2(to[1] - elbow[1], to[0] - elbow[0]), girth);
}

/** Sits on y = 0 and looks at us; about one unit tall. */
function drawSitting(pen: Pen, kit: Kit, pose: { hands: readonly [Dot, Dot]; bends?: readonly [number, number]; mood: Mood; nod?: number; gaze?: number; feet?: number; head?: Dot }, hold?: () => void) {
  const { hands, bends = [0.08, -0.08], mood, nod = 0, gaze = 0, feet = 0.2, head = [0, -0.72] } = pose;
  pen.blob(kit.fur, mirrored([[0, -0.6], [0.11, -0.55], [0.175, -0.36], [0.2, -0.14], [0.12, 0], [0, 0.01]]));
  pen.patch(kit.cream, mirrored([[0, -0.54], [0.08, -0.5], [0.125, -0.32], [0.135, -0.12], [0.07, -0.03], [0, -0.02]]));
  if (pen.pixel > 90) pen.lines(withAlpha(kit.fur, 0.7), 0.01, [[-0.04, -0.4], [0.05, -0.32], [-0.05, -0.2], [0.03, -0.13]].map(([x, y]): [Dot, Dot] => [[x, y], [x + 0.008, y + 0.045]]));
  for (const s of [-1, 1]) {
    pen.limb(kit.fur, [[s * 0.11, -0.09], [s * 0.27, -0.27], [s * (feet + 0.02), -0.045]], [0.085, 0.066, 0.036]);
    pen.ball(kit.dark, s * (feet + 0.05), -0.02, 0.075, 0.03);
  }
  drawHead(pen, kit, head, nod, gaze, mood);
  hold?.();
  for (const [k, hand] of hands.entries()) drawArm(pen, kit, [(k ? 1 : -1) * 0.12, -0.5], hand, bends[k]);
}

/** Sits with its back to us: the best view of a tail */
function drawFromBehind(pen: Pen, kit: Kit, turn: number, tail: () => void) {
  for (const s of [-1, 1]) pen.ball(kit.dark, s * 0.17, -0.015, 0.07, 0.03);
  for (const s of [-1, 1]) pen.blob(kit.cream, [[s * 0.09 + turn, -0.83], [s * 0.13 + turn, -0.95], [s * 0.2 + turn, -1.02], [s * 0.225 + turn, -0.9], [s * 0.19 + turn, -0.75]]);
  pen.blob(kit.fur, mirrored([[0, -0.6], [0.12, -0.55], [0.18, -0.34], [0.22, -0.13], [0.13, 0], [0, 0.01]]));
  pen.blob(kit.fur, mirrored([[0, -0.92], [0.11, -0.905], [0.185, -0.8], [0.185, -0.68], [0.1, -0.58], [0, -0.56]]).map(([x, y]): Dot => [x + turn, y]));
  pen.patch(deep(pen.look, kit.fur, 0.16), mirrored([[0, -0.5], [0.05, -0.42], [0.075, -0.2], [0.05, -0.06], [0, -0.05]]));
  if (pen.pixel > 70) pen.lines(deep(pen.look, kit.fur, 0.35), 0.011, [[-0.12, -0.3], [0.11, -0.34], [-0.13, -0.16], [0.14, -0.18], [turn - 0.06, -0.76], [turn + 0.07, -0.72], [turn, -0.84]].map(([x, y]): [Dot, Dot] => [[x, y], [x + 0.004, y + 0.055]]));
  tail();
  pen.patch(kit.fur, [[-0.05, -0.12], [0, -0.17], [0.05, -0.12], [0.034, -0.05], [-0.034, -0.05]]);
}

interface Seat {
  kit: Kit;
  other: Kit;
  /** Length of the tails */
  long: number;
  /** Swing of the tails, shared along the branch */
  phase: number;
  rand: Rand;
  baby: boolean;
}
type Scene = (pen: Pen, seat: Seat) => void;

/** Tails that hang over the branch, in the rhythm of the row */
const hanging = (x: number, side: number, { long, phase }: Seat, sway = 0.13): Dot[] => [
  [x, -0.08],
  [x + side * 0.15, -0.09],
  [x + side * 0.2, 0.1],
  ...[0.24, 0.43, 0.62, 0.81, 1].map((t, i): Dot => [x + side * 0.15 + Math.sin(phase + i * 1.25) * sway * (0.7 + i * 0.14), 0.08 + t * long * 1.36]),
];
const curled = (x: number, side: number, { long }: Seat, turns = 1.5): Dot[] => {
  const drop = 0.1 + 0.52 * long;
  const r = 0.2 + 0.1 * long;
  const spiral = Array.from({ length: 11 }, (_, i): Dot => {
    const t = i / 10;
    return polar(x + side * (0.16 + r * 0.98), drop, r * (1 - t * 0.74), side > 0 ? Math.PI - t * turns * TAU : t * turns * TAU);
  });
  return [[x, -0.08], [x + side * 0.12, -0.09], [x + side * 0.17, 0.06], ...spiral];
};

const zen: Scene = (pen, seat) => {
  drawTail(pen, seat.kit, hanging(0, 1, seat));
  drawSitting(pen, seat.kit, { hands: [[-0.36, -0.34], [0.36, -0.34]], bends: [0.05, -0.05], mood: 'happy', nod: -0.04 });
};
const sunbather: Scene = (pen, seat) => {
  drawTail(pen, seat.kit, curled(0, -1, seat));
  drawSitting(pen, seat.kit, { hands: [[-0.42, -0.62], [0.42, -0.62]], bends: [0.03, -0.03], mood: 'shades', feet: 0.27 });
};
const fromBehind: Scene = (pen, seat) => drawFromBehind(pen, seat.kit, (seat.rand() - 0.5) * 0.08, () => drawTail(pen, seat.kit, hanging(0, 0, seat, 0.12).map(([x, y], i): Dot => (i === 1 ? [0, -0.02] : [x, y]))));
const curlBehind: Scene = (pen, seat) => drawFromBehind(pen, seat.kit, 0.03, () => drawTail(pen, seat.kit, curled(-0.03, 1, seat).map(([x, y], i): Dot => (i === 1 ? [0.02, 0] : i === 2 ? [0.06, 0.12] : [x - 0.04, y]))));

const scarf: Scene = (pen, seat) => {
  const { kit } = seat;
  // Up behind the back, twice around the neck, and the end hangs down in front
  drawTail(pen, kit, [[0.05, -0.08], [0.36, -0.06], [0.42, -0.36], [0.22, -0.6]]);
  drawSitting(pen, kit, { hands: [[-0.34, -0.2], [0.31, -0.2]], mood: 'happy', head: [0, -0.82], bends: [0.05, -0.05] }, () => {
    drawTail(pen, kit, [[0.24, -0.63], [0.1, -0.55], [-0.08, -0.54], [-0.24, -0.62]], 0, 1, 0.95);
    drawTail(pen, kit, [[-0.24, -0.66], [-0.06, -0.62], [0.09, -0.54], [0.13, -0.36], [0.08, -0.16], [0.13, 0.04], [0.09, 0.06 + 0.3 * seat.long]], 0, 1, 0.95);
  });
};

const counting: Scene = (pen, seat) => {
  const { kit } = seat;
  // How many rings? It has to start again.
  drawTail(pen, kit, [[0.02, -0.08], [-0.24, -0.08], [-0.36, 0.14], [-0.24, 0.12 + 0.46 * seat.long], [0.16, 0.14 + 0.46 * seat.long], [0.38, 0.14], [0.32, -0.26], [0.1, -0.4], [-0.1, -0.32]]);
  drawSitting(pen, kit, { hands: [[-0.1, -0.34], [0.14, -0.37]], mood: 'side', gaze: -0.7, nod: 0.12, bends: [0.1, -0.12] });
};

const asleep: Scene = (pen, seat) => {
  const { kit } = seat;
  for (const s of [-1, 1]) pen.ball(kit.dark, s * 0.15, -0.015, 0.075, 0.032);
  pen.blob(kit.fur, [[-0.24, -0.02], [-0.3, -0.22], [-0.16, -0.42], [0.08, -0.44], [0.28, -0.28], [0.28, -0.05], [0, 0.01]]);
  drawHead(pen, kit, [-0.06, -0.48], 0.24, 0, 'asleep');
  drawTail(pen, kit, [[0.24, -0.06], [0.36, -0.24], [0.2, -0.4], [-0.04, -0.27], [-0.26, -0.2], [-0.32, 0.02], [-0.26, 0.4 * seat.long], [-0.38, 0.72 * seat.long], [-0.26, 1.02 * seat.long]]);
  drawArm(pen, kit, [0.12, -0.36], [-0.14, -0.27], -0.05);
  pen.dots(kit.cream, 0.022, [[0.18, -0.78]]);
  pen.dots(kit.cream, 0.032, [[0.26, -0.88]]);
};

const strolling: Scene = (pen, seat) => {
  const { kit } = seat;
  const up = 0.75 + seat.long * 0.25;
  // On all fours, with the tail as a question mark
  drawTail(pen, kit, [[-0.3, -0.44], [-0.44, -0.56], [-0.5, -0.78 * up], [-0.4, -1.02 * up], [-0.2, -1.04 * up], [-0.16, -0.88 * up], [-0.28, -0.8 * up]]);
  const far = deep(pen.look, kit.fur, 0.24);
  drawArm(pen, kit, [-0.22, -0.34], [-0.1, -0.03], 0.09, far, 1.1);
  drawArm(pen, kit, [0.22, -0.38], [0.36, -0.03], -0.04, far, 1.1);
  pen.limb(kit.fur, [[-0.26, -0.38], [0, -0.42], [0.22, -0.44]], [0.15, 0.125, 0.12]);
  pen.limb(kit.cream, [[-0.14, -0.31], [0.05, -0.33], [0.2, -0.36]], [0.03, 0.045, 0.04], 0);
  drawArm(pen, kit, [-0.28, -0.34], [-0.36, -0.03], 0.1, kit.fur, 1.15);
  drawArm(pen, kit, [0.22, -0.38], [0.18, -0.03], -0.05, kit.fur, 1.1);
  if (seat.baby) pen.at(-0.05, -0.52, 0.5, (own) => {
    drawTail(own, kit, [[-0.2, -0.1], [-0.4, -0.2], [-0.4, -0.5], [-0.22, -0.6]]);
    own.limb(kit.fur, [[-0.2, -0.08], [0.02, -0.16]], [0.13, 0.11]);
    drawHead(own, kit, [0.12, -0.34], -0.08, 0.5, 'open', 0.95);
    drawArm(own, kit, [0.02, -0.12], [0.16, 0], 0.03);
  });
  drawHead(pen, kit, [0.36, -0.62], 0.04, 0.8, 'open');
};

const dangling: Scene = (pen, seat) => {
  const { kit } = seat;
  // Hangs by its feet, just to see everybody upside down. The tail holds on as well.
  drawTail(pen, kit, [[0.04, 0.34], [0.2, 0.2], [0.24, -0.02], [0.12, -0.12], [0, 0.02], [0.04, 0.14], [0.26, 0.3], [0.34, 0.36 + 0.34 * seat.long], [0.24, 0.44 + 0.6 * seat.long], [0.36, 0.5 + 0.86 * seat.long]]);
  for (const s of [-1, 1]) drawArm(pen, kit, [s * 0.08, 0.3], [s * 0.12 - 0.04, 0.0], s * 0.07, kit.fur, 1.15);
  pen.limb(kit.fur, [[0, 0.28], [0.01, 0.48], [0, 0.62]], [0.125, 0.14, 0.11]);
  pen.limb(kit.cream, [[0, 0.33], [0.01, 0.48], [0, 0.6]], [0.075, 0.09, 0.06], 0);
  drawHead(pen, kit, [0, 0.76], Math.PI + 0.08, 0, 'open', 0.96);
  drawArm(pen, kit, [-0.09, 0.62], [-0.3, 0.84], 0.05);
  drawArm(pen, kit, [0.09, 0.62], [0.24, 0.9], -0.05);
};

/** Half a fruit with seeds */
function drawFruit(pen: Pen, kit: Kit, x: number, y: number, r: number, turn: number, cut = true) {
  pen.at(x, y, r, (fruit) => {
    fruit.ball(kit.fruit, 0, 0, 1, 1, 0, 0.14);
    if (cut) {
      fruit.disc(light(fruit.look, kit.fruit, 0.7), 0, 0, 0.74);
      fruit.dots(fruit.look.ink, 0.1, Array.from({ length: 6 }, (_, i) => polar(0, 0, 0.42, i * 1.047)));
    } else {
      fruit.disc(light(fruit.look, kit.fruit, 0.5), -0.38, -0.38, 0.2, 0.3, 0.7);
      fruit.poly(kit.leaf, [[-0.4, -0.95], [-0.1, -0.8], [0, -1.25], [0.12, -0.8], [0.42, -0.95], [0, -0.62]], 0.08);
    }
  }, turn);
}

const sharing: Scene = (pen, seat) => {
  const { kit, other } = seat;
  drawTail(pen, kit, curled(-0.4, -1, seat));
  drawTail(pen, other, curled(0.4, 1, seat));
  pen.at(-0.4, 0, 1, (own) => drawSitting(own, kit, { hands: [[-0.14, -0.3], [0.3, -0.48]], bends: [0.12, 0.02], mood: 'open', gaze: 0.9, nod: 0.05 }));
  pen.at(0.4, 0, 1, (own) => drawSitting(own, other, { hands: [[-0.28, -0.42], [0.1, -0.56]], bends: [-0.02, -0.14], mood: 'chew', gaze: -0.9, nod: -0.05 }));
  drawFruit(pen, kit, 0.01, -0.5, 0.115, 0.3);
};

const linked: Scene = (pen, seat) => {
  const { kit, other, long } = seat;
  // Two tails wind around each other; halfway between two crossings the upper one changes.
  const strand = (side: number): Dot[] => [
    [side * 0.32, -0.08],
    [side * 0.2, -0.05],
    ...Array.from({ length: 11 }, (_, i): Dot => [side * Math.cos((i / 10) * Math.PI * 3.5) * mix(0.17, 0.12, i / 10), 0.12 + (i / 10) * 1.12 * long]),
  ];
  const [a, b] = [strand(-1), strand(1)];
  const cuts = [0, 0.3, 0.52, 0.76, 1];
  for (let k = 0; k < 4; k++) for (const [who, points] of (k % 2 ? [[other, b], [kit, a]] : [[kit, a], [other, b]]) as [Kit, Dot[]][]) drawTail(pen, who, points, cuts[k], cuts[k + 1]);
  // Heads together
  pen.at(-0.3, 0, 1, (own) => drawSitting(own, kit, { hands: [[-0.2, -0.24], [0.26, -0.3]], bends: [0.1, -0.06], mood: 'happy', gaze: 0.6, nod: 0.16, head: [0.09, -0.71] }));
  pen.at(0.3, 0, 1, (own) => drawSitting(own, other, { hands: [[-0.26, -0.3], [0.2, -0.24]], bends: [0.06, -0.1], mood: 'asleep', gaze: -0.6, nod: -0.16, head: [-0.09, -0.71] }));
};

const whispering: Scene = (pen, seat) => {
  const { kit, other } = seat;
  // One behind the other in the queue, and the last one has a secret
  drawTail(pen, kit, hanging(-0.38, -1, seat));
  drawTail(pen, other, hanging(0.36, -1, seat));
  pen.at(0.36, 0, 1, (own) => drawSitting(own, other, { hands: [[-0.17, -0.26], [0.17, -0.26]], bends: [0.1, -0.1], mood: 'side', gaze: -1 }));
  pen.at(-0.34, 0, 1, (own) => drawSitting(own, kit, { hands: [[-0.18, -0.26], [0.36, -0.66]], bends: [0.1, -0.05], mood: 'happy', gaze: 1, nod: 0.14, head: [0.12, -0.74] }));
};

const umbrella: Scene = (pen, seat) => {
  const { kit } = seat;
  drawTail(pen, kit, hanging(0, -1, seat));
  pen.at(0.24, -0.6, 1, (leaf) => {
    leaf.limb(deep(leaf.look, kit.leaf, 0.3), [[-0.05, 0.3], [0, 0], [-0.03, -0.5]], [0.016, 0.016, 0.014]);
    leaf.blob(kit.leaf, [[-0.52, -0.4], [-0.3, -0.62], [0, -0.7], [0.26, -0.6], [0.42, -0.36], [0.18, -0.44], [-0.05, -0.46], [-0.28, -0.4]]);
    leaf.lines(deep(leaf.look, kit.leaf, 0.35), 0.012, [-0.36, -0.16, 0.06, 0.26].map((x): [Dot, Dot] => [[-0.03, -0.67], [x, -0.45]]));
  });
  drawSitting(pen, kit, { hands: [[-0.17, -0.26], [0.2, -0.38]], mood: 'open', gaze: 0.4 });
};

const SINGLES: readonly Scene[] = [zen, fromBehind, scarf, sunbather, dangling, curlBehind, counting, strolling, asleep, umbrella];
const DUOS: readonly Scene[] = [linked, sharing, whispering];

// ── Friends ─────────────────────────────────────────────────────────────────

/** Sits on y = 0, one unit long, and has tried to copy the rings */
function drawChameleon(pen: Pen, kit: Kit) {
  const skin = kit.leaf;
  const { look } = pen;
  pen.limb(skin, [[-0.3, -0.2], [-0.5, -0.12], [-0.6, 0.06], [-0.48, 0.18], [-0.36, 0.1], [-0.42, 0.02]], [0.07, 0.05, 0.04, 0.032, 0.026, 0.02]);
  for (const x of [-0.2, 0.16]) pen.limb(deep(look, skin, 0.2), [[x, -0.16], [x + 0.06, -0.07], [x, 0.01]], [0.036, 0.03, 0.03]);
  pen.blob(skin, [[-0.34, -0.2], [-0.16, -0.38], [0.08, -0.4], [0.28, -0.3], [0.24, -0.14], [0, -0.09], [-0.24, -0.11]]);
  pen.lines(kit.cream, 0.04, [-0.18, -0.06, 0.06].map((x): [Dot, Dot] => [[x, -0.32], [x + 0.02, -0.15]]));
  pen.blob(skin, [[0.2, -0.32], [0.24, -0.5], [0.42, -0.4], [0.6, -0.27], [0.56, -0.19], [0.3, -0.17]]);
  pen.line(deep(look, skin, 0.55), 0.016, [0.58, -0.235], [0.42, -0.24], [0.36, -0.21]);
  pen.ball(light(look, skin, 0.45), 0.38, -0.33, 0.075, 0.07);
  pen.disc(look.ink, 0.4, -0.325, 0.026);
}

function drawBird(pen: Pen, kit: Kit) {
  const { look } = pen;
  pen.poly(deep(look, kit.bright, 0.35), [[-0.2, -0.3], [-0.66, -0.12], [-0.6, -0.02], [-0.16, -0.14]]);
  for (const x of [-0.02, 0.1]) pen.line(kit.dark, 0.03, [x, -0.1], [x + 0.02, 0.01]);
  pen.blob(kit.bright, [[-0.28, -0.24], [-0.1, -0.44], [0.08, -0.62], [0.26, -0.62], [0.32, -0.46], [0.24, -0.2], [0.04, -0.07], [-0.16, -0.1]]);
  pen.patch(kit.cream, [[0.08, -0.1], [0.24, -0.22], [0.3, -0.42], [0.16, -0.36], [0.04, -0.2]]);
  pen.blob(deep(look, kit.bright, 0.3), [[-0.3, -0.2], [-0.08, -0.38], [0.08, -0.3], [-0.04, -0.15]], 0.02);
  pen.poly(kit.gold, [[0.3, -0.56], [0.48, -0.49], [0.3, -0.44]], 0.02);
  pen.disc(look.pale, 0.2, -0.52, 0.05);
  pen.disc(look.ink, 0.21, -0.52, 0.026);
}

/** A comet moth, which has two long tails of its own */
function drawMoth(pen: Pen, kit: Kit) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.limb(deep(look, kit.gold, 0.12), [[s * 0.1, 0.1], [s * 0.26, 0.5], [s * 0.2, 0.86], [s * 0.36, 1.16]], [0.1, 0.045, 0.045, 0.075], 0.035);
    pen.blob(kit.gold, [[s * 0.04, -0.14], [s * 0.44, -0.52], [s * 0.78, -0.42], [s * 0.6, -0.04], [s * 0.4, 0.2], [s * 0.04, 0.16]], 0.04);
    pen.ball(kit.bright, s * 0.44, -0.2, 0.13, 0.13, 0, 0.03);
    pen.disc(look.ink, s * 0.44, -0.2, 0.05);
    pen.curve(kit.dark, 0.04, [[s * 0.03, -0.24], [s * 0.1, -0.44], [s * 0.24, -0.52]]);
  }
  pen.ball(kit.cream, 0, 0, 0.09, 0.27, 0, 0.035);
}

const STEP = 0.5;
const PITCH = 0.625;

// scheme-mode: semantic — sky, fur, bark and leaves from the nearest palette hues, tails always in the darkest and the palest colour
export const lemurTailQueues: PatternGenerator = {
  name: 'lemur-tail-queues',
  displayName: 'Lemur Tail Queues',
  description:
    'Ring-tailed lemurs queue up on branches and let their black and white striped tails hang, curl, wave and link up. They sunbathe with open arms, share fruit, count their rings and wear a tail as a scarf. Madagascar, stripes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lemurSize = getParam(options, paramDefs, 'lemurSize');
    const tailLength = getParam(options, paramDefs, 'tailLength');
    const company = getParam(options, paramDefs, 'company');
    // Lemurs shrink more slowly than the slider grows, so faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;

    const look = lookOf(bg, fgColors);
    const { brights, ink, pale, night, single } = look;
    const place = forkPlaces(rand);
    const [skyRoll, shiftX, shiftY, start, stepRoll, wave, duoRoll, sunRoll] = rolls(place(0), 8);
    const skyHue = pick([200, 45, 160, 20], skyRoll);
    const sky = near(look, skyHue, night ? (single ? 0.06 : 0.2) : single ? 0.9 : 0.72);
    const sun = near(look, skyHue === 45 ? 20 : 45, night ? (single ? 0.16 : 0.34) : single ? 0.72 : 0.85);
    const green = nearestHue(brights, 130);
    const brown = lerpColor(nearestHue(brights, 38), nearestHue(brights, 14), 0.5);
    const middle = lerpColor(ink, pale, 0.5);
    const showy = withoutColor(brights, green);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.006);
    const seen = (x: number, y: number, reach: number) => Math.abs(x) < halfW + reach && Math.abs(y) < halfH + reach;

    // ── Suns behind the branches
    const lap: Dot = [1.7, PITCH * 2];
    for (let j = -Math.ceil(halfH / lap[1]) - 1; j <= halfH / lap[1] + 1; j++) for (let i = -Math.ceil(halfW / lap[0]) - 1; i <= halfW / lap[0] + 1; i++) {
      const [x, y] = [(i + mod(j, 2) / 2 + sunRoll * 0.6 - 0.3) * lap[0], (j + shiftY - 0.32) * lap[1]];
      if (!seen(x, y, 0.62)) continue;
      const rays = 26;
      pen.form(withAlpha(sun, 0.42), (c) => {
        for (let k = 0; k < rays; k++) {
          const a = ((k + sunRoll) / rays) * TAU;
          c.moveTo(...polar(x, y, 0.35, a - 0.05));
          c.lineTo(...polar(x, y, k % 2 ? 0.52 : 0.6, a - 0.012));
          c.lineTo(...polar(x, y, k % 2 ? 0.52 : 0.6, a + 0.012));
          c.lineTo(...polar(x, y, 0.35, a + 0.05));
        }
      }, 0);
      pen.disc(withAlpha(sun, 0.45), x, y, 0.32);
      pen.disc(sun, x, y, 0.26);
    }

    const kitOf = (a: number, b: number): Kit => ({
      fur: toned(look, lerpColor(middle, a < 0.5 ? brown : pale, 0.16), 0.5 + (a - 0.5) * 0.12),
      dark: lerpColor(ink, brown, single ? 0 : 0.06),
      cream: lerpColor(pale, brown, 0.03),
      eye: near(look, 32, 0.68),
      fruit: near(look, pick([5, 25, 330], b), 0.5),
      leaf: toned(look, green, night ? 0.5 : 0.42),
      bark: toned(look, brown, night ? 0.36 : 0.3),
      gold: near(look, 45, 0.68),
      bright: toned(look, pick(showy, b), 0.5),
    });
    const base = kitOf(0.4, 0.2);

    const rows = Math.ceil(halfH / PITCH) + 2;
    const cols = Math.ceil(halfW / (STEP * 2)) + 2;
    const branchY = (row: number, x: number) => (row + shiftY) * PITCH + Math.sin(x * 1.9 + row * 2.3 + wave * TAU) * 0.024 + Math.sin(x * 4.7 + row * 1.7) * 0.007;
    const turnOf = (row: number, x: number) => Math.atan2(branchY(row, x + 0.05) - branchY(row, x - 0.05), 0.1);
    const step = [1, 3, 7, 9][Math.floor(stepRoll * 4)];
    const size = 0.26 * lemurSize;
    // Two lemurs share one stretch of a branch
    const stretch = STEP * 2 * mix(1, lemurSize, 0.7) * 0.53;

    for (let row = -rows; row <= rows; row++) {
      if (!seen(0, (row + shiftY) * PITCH, 0.62)) continue;
      const shift = (mod(row, 2) / 2 + shiftX) * stretch;
      const first = Math.floor((-halfW - 0.5) / 0.09);
      const last = Math.ceil((halfW + 0.5) / 0.09);
      const bough: Dot[] = Array.from({ length: last - first + 1 }, (_, i): Dot => [(first + i) * 0.09, branchY(row, (first + i) * 0.09) + 0.014]);
      const girth = bough.map(([x]) => 0.0165 + Math.sin(x * 7 + row) * 0.0022);

      // Leaves and fruit grow behind the bough.
      const slots = Math.ceil((halfW + 0.4) / stretch) + 1;
      for (let col = -slots; col <= slots; col++) for (const half of [0, 1]) {
        const [dx, turn, there, ripe, tone] = rolls(place(3, row, col, half), 5);
        const x = (col + half * 0.5 + 0.25) * stretch - shift + (dx - 0.5) * 0.05;
        const y = branchY(row, x);
        if (!seen(x, y, 0.2)) continue;
        for (const [k, a] of [-0.75, 0.75, 0.1].entries()) {
          if (k === 2 && there < 0.5) continue;
          pen.at(x, y + 0.02, 0.09 + tone * 0.03, (leaf) => {
            const color = k === 1 ? deep(look, base.leaf, 0.16) : base.leaf;
            leaf.blob(color, [[0, 0], [0.24, 0.26], [0.24, 0.62], [0, 1.05], [-0.24, 0.62], [-0.24, 0.26]], 0.05);
            leaf.line(deep(look, color, 0.35), 0.035, [0, 0.12], [0, 0.88]);
          }, a + (turn - 0.5) * 0.5);
        }
        if (ripe < 0.35) {
          pen.line(base.bark, 0.006, [x, y + 0.02], [x + 0.012, y + 0.09]);
          drawFruit(pen, { ...base, fruit: kitOf(0, tone).fruit }, x + 0.012, y + 0.115, 0.03, 0.1, false);
        }
      }
      pen.limb(base.bark, bough, girth);
      pen.curve(light(look, base.bark, 0.25), 0.0045, bough.map(([x, y]): Dot => [x, y - 0.008]));
      const knots: [Dot, Dot][] = [];
      for (let i = first; i < last; i++) {
        const [a, b] = rolls(place(4, row, i), 2);
        const x = (i + a) * 0.09;
        knots.push([[x, branchY(row, x) + 0.014 + b * 0.01], [x + 0.03, branchY(row, x + 0.03) + 0.014 + b * 0.01]]);
      }
      pen.lines(deep(look, base.bark, 0.35), 0.0035, knots);

      for (let col = -slots; col <= slots; col++) {
        const own = place(5, row, col);
        const [a, b, c, d, duo, flip, friend, kind] = rolls(own, 8);
        const middleX = (col + 0.5) * stretch - shift;
        if (!seen(middleX, 0, 0.45)) continue;
        const [kit, other] = [kitOf(a, b), kitOf(c, d)];
        const seat = (who: Kit, x: number): Seat => ({ kit: who, other, long: tailLength, phase: x * 2.2 + row * 1.4 + wave * TAU, rand: place(6, row, col, Math.round(x * 50)), baby: friend < company });
        const put = (x: number, scale: number, mirror: boolean, draw: (own2: Pen) => void) => pen.at(x, branchY(row, x) + 0.002, scale, draw, turnOf(row, x), mirror, 0.02);
        if (duo < 0.16 + duoRoll * 0.3) {
          put(middleX, size, flip < 0.5, (p) => DUOS[mod(col + row + Math.floor(start * 3), 3)](p, seat(kit, middleX)));
        } else for (const half of [0, 1]) {
          const x = middleX + (half - 0.5) * stretch * 0.5 + ((half ? c : d) - 0.5) * 0.02;
          const scene = SINGLES[mod(Math.floor(start * 10) + (col * 2 + half) * step + row * 3, SINGLES.length)];
          put(x, size, (half ? flip : b) < 0.5, (p) => scene(p, seat(half ? other : kit, x)));
        }
        // Small company between two lemurs
        const x = middleX - stretch / 2;
        if (friend < company * 0.95) put(x, 0.11 * lemurSize, kind < 0.5, (p) => (kind * 7) % 1 < 0.5 ? drawChameleon(p, other) : drawBird(p, other));
        // Somebody has flown in to look at the tails.
        const [away, up, sway] = rolls(own, 3);
        if (away < company * 0.9) pen.at(middleX + (sway - 0.5) * 0.1, branchY(row, middleX) - size * (1.12 + up * 0.12), 0.075 * lemurSize, (p) => drawMoth(p, kit), (sway - 0.5) * 1.2, flip < 0.5, 0.03);
      }
    }
  },
};
