import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'raccoonSize', label: 'Raccoon Size', type: 'slider', min: 0.8, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'mischief', label: 'Mischief', type: 'slider', min: 0.6, max: 1, step: 0.01, defaultValue: 0.9 },
  { key: 'nightLight', label: 'Night Light', type: 'slider', min: 0.15, max: 1, step: 0.01, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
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

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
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
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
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
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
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
  clip(trace: (ctx: Ctx) => void, draw: () => void, rule: CanvasFillRule = 'nonzero') {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip(rule);
    draw();
    ctx.restore();
  }
}

/** Colours of one row of the yard */
interface Kit {
  coat: string;
  dark: string;
  cream: string;
  metal: string;
  bin: string;
  wood: string;
  card: string;
  red: string;
  gold: string;
  green: string;
  cloth: string;
  cloth2: string;
  water: string;
  glow: string;
  /** Light on upper edges */
  gleam: string;
}

type Mood = 'open' | 'happy' | 'sly' | 'wide' | 'asleep' | 'chew';

interface Pose {
  hip: Dot;
  chest: Dot;
  head: Dot;
  /** Turn of the head */
  nod?: number;
  /** -1 looks left, 1 looks right */
  gaze?: number;
  mood?: Mood;
  /** The far hand, then the near one */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** How far elbows and knees stick out */
  elbows?: readonly [number, number];
  knees?: readonly [number, number];
  /** From the hip */
  tail: readonly Dot[];
}

/** The joint between two ends of an arm or a leg */
function joint(from: Dot, to: Dot, bend: number): Dot {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  return [(from[0] + to[0]) / 2 - ((to[1] - from[1]) / far) * bend, (from[1] + to[1]) / 2 + ((to[0] - from[0]) / far) * bend];
}

/** A limb with cross bands that follow its bend. The last band covers the tip. */
function drawRingTail(pen: Pen, base: string, band: string, points: readonly Dot[], widths: readonly number[], bands: number) {
  pen.limb(base, points, widths);
  if (pen.flatColor) return;
  const spots = sampleLimb(points, widths, 9);
  const last = spots.length - 1;
  for (let k = 0; k < bands; k++) {
    const tip = k === bands - 1;
    const from = Math.round(((k + 0.55) / bands) * last);
    const to = tip ? last : Math.round(((k + 1) / bands) * last);
    pen.form(band, (ctx) => traceLimb(ctx, spots.slice(from, to + 1), 0, false, tip), 0);
  }
}

function drawHead(pen: Pen, kit: Kit, [x, y]: Dot, turn: number, gaze: number, mood: Mood, size = 1) {
  pen.at(x, y, size, (head) => {
    const { look } = head;
    for (const s of [-1, 1]) {
      const ear = s * 0.165 + gaze * 0.02;
      head.ball(kit.dark, ear, -0.165, 0.078, 0.085, s * 0.3);
      head.disc(kit.cream, ear + gaze * 0.008, -0.15, 0.048, 0.055, s * 0.3);
      head.disc(lerpColor(kit.dark, kit.coat, 0.4), ear + gaze * 0.012, -0.135, 0.03, 0.04, s * 0.3);
    }
    head.blob(kit.coat, mirrored([[0, -0.205], [0.12, -0.19], [0.205, -0.1], [0.245, 0], [0.31, 0.055], [0.235, 0.085], [0.225, 0.135], [0.12, 0.165], [0, 0.18]]));
    // Pale brows and cheeks, then the mask, both pushed towards where it looks
    const g = gaze * 0.034;
    head.patch(kit.cream, mirrored([[0, -0.045], [0.07, -0.105], [0.17, -0.092], [0.225, 0], [0.285, 0.055], [0.215, 0.08], [0.2, 0.12], [0.1, 0.155], [0, 0.165]]).map(([px, py]): Dot => [px + g * (1 - Math.abs(px) * 3.2), py]));
    for (const s of [-1, 1]) head.patch(kit.dark, [[s * 0.012 + g, -0.03], [s * 0.08 + g, -0.07], [s * 0.165 + g * 0.6, -0.045], [s * 0.23, 0.045], [s * 0.18 + g * 0.5, 0.082], [s * 0.095 + g, 0.06], [s * 0.03 + g, 0.045]]);
    head.patch(kit.dark, [[g * 0.6 - 0.02, -0.18], [g * 0.6 + 0.02, -0.18], [g + 0.03, -0.03], [g + 0.022, 0.05], [g - 0.022, 0.05], [g - 0.03, -0.03]]);
    head.disc(kit.cream, g * 1.4, 0.088, 0.07, 0.052);
    for (const s of [-1, 1]) {
      const [ex, ey] = [s * 0.1 + g * 1.15, -0.004];
      if (mood === 'asleep') head.arc(kit.cream, 0.02, ex, ey - 0.01, 0.034, 0.35, 2.8);
      else if (mood === 'happy' || mood === 'chew') head.arc(kit.cream, 0.02, ex, ey + 0.018, 0.036, Math.PI * 1.12, Math.PI * 1.88);
      else {
        const r = mood === 'wide' ? 0.046 : 0.039;
        head.disc(look.pale, ex, ey, r, r * 1.06);
        head.disc(look.ink, ex + gaze * 0.013, ey + 0.002, r * 0.62);
        head.disc(look.pale, ex + gaze * 0.013 + 0.008, ey - 0.012, r * 0.24);
        if (mood === 'sly') head.patch(kit.dark, [[ex - 0.055, ey - 0.055], [ex + 0.055, ey - 0.055], [ex + 0.048, ey - 0.006 + s * 0.008], [ex - 0.048, ey - 0.006 - s * 0.008]]);
      }
    }
    if (mood === 'wide') head.ball(kit.red, g * 1.5, 0.125, 0.026, 0.03, 0, 0.012);
    else if (mood === 'chew') head.ball(look.ink, g * 1.5 + 0.01, 0.118, 0.022, 0.014, 0, 0);
    else head.stroke(look.ink, 0.014, (c) => {
      const mx = g * 1.45;
      c.moveTo(mx - 0.05, 0.1);
      c.quadraticCurveTo(mx - 0.025, 0.13, mx, 0.096);
      c.quadraticCurveTo(mx + 0.025, 0.13, mx + 0.055, mood === 'sly' ? 0.088 : 0.1);
    });
    head.ball(look.ink, g * 1.6, 0.062, 0.034, 0.024, 0, 0);
    head.disc(look.pale, g * 1.6 - 0.01, 0.054, 0.009);
    head.curve(kit.gleam, 0.02, [[-0.21, -0.09], [-0.12, -0.185], [0, -0.198], [0.12, -0.185], [0.2, -0.1]]);
  }, turn);
}

/** A small dark hand with separate fingers that point along `angle` */
function drawHand(pen: Pen, kit: Kit, [x, y]: Dot, angle: number) {
  const fingers = [-0.62, -0.2, 0.22, 0.66].map((a): [Dot, Dot] => [polar(x, y, 0.02, angle + a), polar(x, y, 0.082, angle + a * 0.85)]);
  pen.lines(deep(pen.look, kit.dark, 0.5), 0.044, fingers);
  pen.disc(kit.dark, x, y, 0.045);
  pen.lines(kit.dark, 0.026, fingers);
}

/** Stands on y = 0 and is about one unit tall. `hold` comes between the body and the near arm. */
function drawRaccoon(pen: Pen, kit: Kit, pose: Pose, hold?: () => void, behind?: () => void) {
  const { look } = pen;
  const { hip, chest, head, nod = 0, gaze = 0.6, mood = 'open', hands, feet, elbows = [0.08, 0.08], knees = [-0.05, -0.05], tail } = pose;
  const far = deep(look, kit.coat, 0.26);
  drawRingTail(pen, kit.coat, kit.dark, tail.map(([x, y]): Dot => [hip[0] + x, hip[1] + y]), [0.055, 0.088, 0.096, 0.082, 0.03], 6);
  behind?.();
  const shoulder: Dot = [chest[0], chest[1] - 0.03];
  const lean = Math.atan2(chest[1] - hip[1], chest[0] - hip[0]);
  const across: Dot = [-Math.sin(lean), Math.cos(lean)];
  const leg = (foot: Dot, side: number, color: string, bend: number) => {
    const from: Dot = [hip[0] + across[0] * side, hip[1] + across[1] * side + 0.03];
    pen.limb(color, [from, joint(from, foot, bend), [foot[0], foot[1] - 0.035]], [0.11, 0.08, 0.05]);
    pen.ball(kit.dark, foot[0] + 0.035, foot[1] - 0.028, 0.085, 0.036);
    if (pen.pixel > 90) pen.lines(deep(look, kit.dark, 0.6), 0.01, [0.06, 0.085].map((dx): [Dot, Dot] => [[foot[0] + dx, foot[1] - 0.034], [foot[0] + dx + 0.02, foot[1] - 0.022]]));
  };
  const arm = (hand: Dot, side: number, color: string, bend: number) => {
    const from: Dot = [shoulder[0] + across[0] * side, shoulder[1] + across[1] * side];
    const elbow = joint(from, hand, bend);
    pen.limb(color, [from, elbow, hand], [0.068, 0.054, 0.04]);
    drawHand(pen, kit, hand, Math.atan2(hand[1] - elbow[1], hand[0] - elbow[0]));
  };
  leg(feet[0], -0.07, far, knees[0]);
  arm(hands[0], -0.06, far, elbows[0]);
  const middle: Dot = [(hip[0] + chest[0]) / 2, (hip[1] + chest[1]) / 2];
  pen.limb(kit.coat, [hip, middle, chest], [0.19, 0.2, 0.135]);
  // A paler belly on the side it faces
  pen.limb(lerpColor(kit.coat, kit.cream, 0.55), [[hip[0] + 0.055, hip[1] - 0.01], [middle[0] + 0.065, middle[1]], [chest[0] + 0.045, chest[1]]], [0.1, 0.115, 0.07], 0);
  if (pen.pixel > 80) pen.lines(deep(look, kit.coat, 0.3), 0.012, [0.1, 0.35, 0.6, 0.85].map((t): [Dot, Dot] => {
    const [x, y] = between(hip, chest, t);
    return [[x - 0.13, y - 0.02], [x - 0.15, y + 0.035]];
  }));
  leg(feet[1], 0.06, kit.coat, knees[1]);
  drawHead(pen, kit, head, nod, gaze, mood);
  hold?.();
  arm(hands[1], 0.05, kit.coat, elbows[1]);
}

// ── Things from the yard ────────────────────────────────────────────────────

function drawLid(pen: Pen, kit: Kit, x: number, y: number, turn = 0, size = 1) {
  pen.at(x, y, size, (lid) => {
    const edge = light(pen.look, kit.metal, 0.3);
    lid.stroke(deep(pen.look, kit.metal, 0.6), 0.034, (c) => c.arc(0, -0.115, 0.055, Math.PI, TAU));
    lid.form(kit.metal, (c) => {
      c.moveTo(-0.27, 0);
      c.bezierCurveTo(-0.24, -0.13, 0.24, -0.13, 0.27, 0);
      c.closePath();
    });
    lid.curve(edge, 0.018, [[-0.2, -0.045], [-0.08, -0.085], [0.05, -0.09]]);
    lid.box(edge, -0.29, -0.018, 0.58, 0.045, 0.02);
  }, turn);
}

/** A ribbed bin, 0.72 tall. Its foot stands on y = 0. */
function drawBin(pen: Pen, kit: Kit, filled = true) {
  const { look } = pen;
  const [top, foot, tall] = [0.265, 0.215, 0.7];
  for (const s of [-1, 1]) pen.stroke(deep(look, kit.bin, 0.6), 0.03, (c) => c.arc(s * 0.25, -0.46, 0.055, -s * 1.4, s * 1.6, s < 0));
  if (filled) {
    pen.ball(deep(look, kit.bin, 0.5), 0, -tall, top, 0.05);
  }
  pen.form(kit.bin, (c) => {
    c.moveTo(-top, -tall);
    c.lineTo(-foot, -0.02);
    c.quadraticCurveTo(0, 0.045, foot, -0.02);
    c.lineTo(top, -tall);
    c.quadraticCurveTo(0, -tall + 0.09, -top, -tall);
  });
  const [shade, shine] = [deep(look, kit.bin, 0.28), light(look, kit.bin, 0.3)];
  if (!pen.flatColor) pen.clip((c) => traceStraight(c, [[-top, -tall], [-foot, -0.02], [0, 0.02], [foot, -0.02], [top, -tall], [0, -tall + 0.045]]), () => {
    pen.facet(withAlpha(look.ink, 0.22), [0.07, -tall], [0.3, -tall], [0.3, 0.1], [0.06, 0.1]);
    for (let i = -3; i <= 3; i++) {
      const at = i / 3.6;
      pen.line(shade, 0.022, [at * top, -tall + 0.14], [at * foot, -0.04]);
      pen.line(shine, 0.012, [at * top - 0.018, -tall + 0.14], [at * foot - 0.016, -0.04]);
    }
  });
  const hoop = (y: number, r: number) => pen.stroke(shine, 0.026, (c) => {
    c.moveTo(-r, y);
    c.quadraticCurveTo(0, y + 0.085, r, y);
  });
  hoop(-tall, top);
  hoop(-0.1, 0.223);
}

function drawPizza(pen: Pen, kit: Kit, x: number, y: number, turn: number, size = 1) {
  pen.at(x, y, size, (slice) => {
    slice.poly(kit.gold, [[-0.12, -0.12], [0.12, -0.12], [0, 0.17]]);
    slice.limb(deep(slice.look, kit.gold, 0.32), [[-0.13, -0.13], [0, -0.155], [0.13, -0.13]], [0.032, 0.036, 0.032]);
    for (const [px, py] of [[-0.045, -0.06], [0.05, -0.045], [0, 0.04]]) slice.disc(kit.red, px, py, 0.032);
    slice.limb(kit.gold, [[-0.06, 0.02], [-0.062, 0.09]], [0.016, 0.018], 0);
  }, turn);
}

function drawFishBone(pen: Pen, kit: Kit, x: number, y: number, turn: number, size = 1) {
  pen.at(x, y, size, (bone) => {
    bone.line(kit.cream, 0.026, [-0.16, 0], [0.12, 0]);
    bone.lines(kit.cream, 0.02, [-0.09, -0.035, 0.02, 0.075].map((bx, i): [Dot, Dot] => [[bx - 0.02, -0.075 + i * 0.008], [bx - 0.02, 0.075 - i * 0.008]]));
    bone.poly(kit.cream, [[-0.15, 0], [-0.24, -0.07], [-0.21, 0], [-0.24, 0.07]], 0.012);
    bone.blob(kit.cream, [[0.1, -0.06], [0.2, -0.045], [0.25, 0.01], [0.18, 0.055], [0.1, 0.055]], 0.012);
    bone.disc(bone.look.ink, 0.17, -0.01, 0.015);
  }, turn);
}

function drawApple(pen: Pen, kit: Kit, x: number, y: number, r = 0.075) {
  pen.blob(kit.red, [[x, y - r * 0.8], [x + r * 0.8, y - r], [x + r * 1.05, y], [x + r * 0.5, y + r], [x, y + r * 0.85], [x - r * 0.5, y + r], [x - r * 1.05, y], [x - r * 0.8, y - r]]);
  pen.disc(light(pen.look, kit.red, 0.6), x - r * 0.45, y - r * 0.4, r * 0.22, r * 0.32, 0.4);
  pen.line(kit.dark, 0.016, [x, y - r * 0.7], [x + r * 0.25, y - r * 1.5]);
  pen.disc(kit.green, x + r * 0.7, y - r * 1.4, r * 0.45, r * 0.22, -0.4);
}

function drawTin(pen: Pen, kit: Kit, color: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (tin) => {
    tin.box(color, -0.06, -0.14, 0.12, 0.14, 0.012);
    tin.flat(light(tin.look, color, 0.6), -0.06, -0.1, 0.12, 0.06);
    tin.disc(kit.red, 0, -0.07, 0.022);
    tin.ball(kit.metal, 0, -0.14, 0.06, 0.018, 0, 0.014);
    tin.ball(kit.metal, 0.035, -0.185, 0.058, 0.02, -1.1, 0.014);
  }, turn);
}

function drawSack(pen: Pen, color: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (sack) => {
    sack.blob(color, [[-0.05, -0.36], [-0.16, -0.27], [-0.25, -0.1], [-0.17, 0], [0.17, 0], [0.25, -0.1], [0.16, -0.27], [0.05, -0.36]]);
    sack.blob(color, [[-0.03, -0.35], [-0.1, -0.45], [-0.02, -0.42], [0.04, -0.47], [0.09, -0.43], [0.03, -0.35]]);
    sack.curve(light(sack.look, color, 0.35), 0.016, [[-0.17, -0.17], [-0.12, -0.25], [-0.04, -0.31]]);
    sack.curve(deep(sack.look, color, 0.4), 0.014, [[0.08, -0.28], [0.12, -0.16], [0.09, -0.06]]);
  }, turn);
}

function drawCrate(pen: Pen, kit: Kit, x: number, y: number, w: number, h: number) {
  pen.box(kit.wood, x - w / 2, y - h, w, h, 0.012);
  pen.lines(deep(pen.look, kit.wood, 0.42), 0.014, [1 / 3, 2 / 3].map((t): [Dot, Dot] => [[x - w / 2 + 0.02, y - h * t], [x + w / 2 - 0.02, y - h * t]]));
  for (const s of [-1, 1]) pen.flat(light(pen.look, kit.wood, 0.16), x + s * (w / 2 - 0.04) - 0.025, y - h + 0.01, 0.05, h - 0.02);
}

// ── The raid: every scene stands on y = 0 and faces right ───────────────────

type Scene = (pen: Pen, kit: Kit, friend: Kit) => void;
/** A scene and the room it needs to the left and to the right */
type Staged = readonly [Scene, number, number];

const WALK: Pose = { hip: [-0.02, -0.27], chest: [0.05, -0.5], head: [0.09, -0.74], hands: [[0.34, -0.5], [0.36, -0.46]], feet: [[-0.2, -0.02], [0.17, -0.01]], tail: [[-0.1, 0.06], [-0.28, 0.12], [-0.46, 0.02], [-0.55, -0.16]] };

const popOut: Scene = (pen, kit, friend) => {
  drawBinBack(pen, kit);
  drawRingTail(pen, kit.coat, kit.dark, [[-0.12, -0.62], [-0.27, -0.86], [-0.42, -0.9], [-0.47, -1.1]], [0.05, 0.08, 0.085, 0.03], 5);
  pen.limb(kit.coat, [[0, -0.55], [0.01, -0.8]], [0.17, 0.14]);
  drawHead(pen, kit, [0.02, -0.98], 0.06, 0.7, 'sly');
  drawLid(pen, kit, 0.01, -1.14, 0.14);
  drawBin(pen, kit, false);
  for (const s of [-1, 1]) {
    pen.limb(kit.coat, [[s * 0.13, -0.82], [s * 0.21, -0.77], [s * 0.17, -0.67]], [0.055, 0.05, 0.04]);
    drawHand(pen, kit, [s * 0.17, -0.655], Math.PI / 2);
  }
  // A friend waits for what comes next
  pen.at(0.72, 0, 0.92, (own) => drawRaccoon(own, friend, { ...WALK, chest: [0.0, -0.5], head: [0.0, -0.75], nod: -0.12, hands: [[0.3, -0.68], [0.26, -0.62]], feet: [[-0.12, -0.02], [0.12, -0.01]], mood: 'open' }), 0, true);
  drawFishBone(pen, kit, 0.44, -0.86, -0.5, 0.8);
};
function drawBinBack(pen: Pen, kit: Kit) {
  pen.ball(deep(pen.look, kit.bin, 0.55), 0, -0.7, 0.265, 0.05);
}

const fishing: Scene = (pen, kit) => {
  drawCrate(pen, kit, -0.45, 0, 0.5, 0.32);
  drawCrate(pen, { ...kit, wood: deep(pen.look, kit.wood, 0.15) }, -0.48, -0.32, 0.4, 0.28);
  pen.at(0.52, 0, 1, (own) => drawBin(own, kit));
  const tip: Dot = [0.5, -1.45];
  pen.at(-0.46, -0.6, 1, (own) => drawRaccoon(own, kit, {
    hip: [0, -0.15], chest: [0.05, -0.39], head: [0.08, -0.63], nod: 0.1, mood: 'happy',
    hands: [[0.33, -0.42], [0.25, -0.33]], feet: [[0.26, 0.1], [0.2, 0.13]], knees: [-0.13, -0.13], tail: [[-0.1, 0.05], [-0.24, 0.2], [-0.27, 0.42], [-0.4, 0.55]],
  }, () => {
    own.curve(kit.wood, 0.03, [[0.18, -0.22], [0.5, -0.62], [tip[0] + 0.46, tip[1] + 0.6]]);
    own.ball(kit.metal, 0.27, -0.29, 0.035);
  }));
  pen.line(kit.cream, 0.01, tip, [0.52, -0.98]);
  pen.arc(kit.metal, 0.018, 0.53, -0.96, 0.03, -0.4, 3);
  drawPizza(pen, kit, 0.53, -0.8, 0.12);
};

const washing: Scene = (pen, kit) => {
  drawRaccoon(pen, kit, {
    hip: [-0.36, -0.2], chest: [-0.16, -0.4], head: [-0.05, -0.62], nod: 0.16, mood: 'happy',
    hands: [[0.16, -0.34], [0.13, -0.29]], feet: [[-0.3, -0.02], [-0.18, 0]], elbows: [0.05, 0.07], knees: [-0.1, -0.1], tail: [[-0.1, 0.08], [-0.27, 0.13], [-0.42, 0.02], [-0.45, -0.18]],
  }, () => drawApple(pen, kit, 0.2, -0.38, 0.078));
  // A tub of water with the moon in it
  pen.form(kit.metal, (c) => {
    c.moveTo(-0.04, -0.22);
    c.lineTo(0.03, 0);
    c.lineTo(0.53, 0);
    c.lineTo(0.6, -0.22);
    c.closePath();
  });
  pen.ball(kit.water, 0.28, -0.22, 0.32, 0.055);
  pen.disc(kit.glow, 0.36, -0.215, 0.06, 0.014);
  for (const [r, x] of [[0.09, 0.17], [0.14, 0.17]]) pen.stroke(withAlpha(pen.look.pale, 0.7), 0.01, (c) => c.ellipse(x, -0.225, r, r * 0.2, 0, 0, TAU));
  for (const [x, y] of [[0.08, -0.4], [0.31, -0.44], [0.36, -0.33], [0.26, -0.52]]) pen.disc(light(pen.look, kit.water, 0.5), x, y, 0.013, 0.02);
  drawApple(pen, kit, 0.72, -0.07);
  drawApple(pen, { ...kit, red: kit.green }, 0.87, -0.065, 0.068);
};

const lookout: Scene = (pen, kit) => {
  pen.at(0, -0.62, 1, (own) => drawBin(own, kit, false), Math.PI);
  pen.at(0, -0.62, 1, (own) => {
    drawRaccoon(own, kit, { hip: [-0.02, -0.26], chest: [0.02, -0.5], head: [0.04, -0.74], gaze: 1, mood: 'open', hands: [[0.29, -0.72], [0.23, -0.68]], feet: [[-0.12, 0], [0.1, 0.01]], elbows: [0.13, 0.15], tail: [[-0.1, 0.05], [-0.26, 0.1], [-0.38, -0.05], [-0.34, -0.26]] }, () => {
      // Two paper rolls make good field glasses
      for (const [x, y] of [[0.2, -0.77], [0.17, -0.735]]) {
        own.limb(kit.card, [[x, y], [x + 0.24, y - 0.03]], [0.042, 0.048]);
        own.ball(own.look.ink, x + 0.25, y - 0.032, 0.018, 0.046, -0.1, 0.012);
      }
    });
  });
};

const armoured: Scene = (pen, kit) => {
  drawRaccoon(pen, kit, { ...WALK, head: [0.07, -0.75], mood: 'sly', hands: [[0.36, -0.78], [0.2, -0.42]], elbows: [0.07, 0.06], feet: [[-0.16, -0.02], [0.2, -0.05]] }, () => {
    drawLid(pen, kit, 0.06, -0.92, -0.1);
  }, () => {
    pen.line(kit.wood, 0.036, [0.34, -0.66], [0.48, -1.12]);
    pen.ball(kit.wood, 0.5, -1.18, 0.062, 0.085, 0.3);
  });
  pen.ball(kit.metal, 0.25, -0.4, 0.2, 0.235, 0.12);
  pen.stroke(light(pen.look, kit.metal, 0.35), 0.022, (c) => c.ellipse(0.25, -0.4, 0.145, 0.17, 0.12, 0, TAU));
  pen.ball(light(pen.look, kit.metal, 0.3), 0.25, -0.4, 0.05, 0.055);
};

const cake: Scene = (pen, kit, friend) => {
  const { look } = pen;
  pen.at(-0.55, 0, 1, (own) => drawRaccoon(own, kit, { ...WALK, mood: 'happy', hands: [[0.32, -0.56], [0.3, -0.5]] }));
  pen.at(0.62, 0, 1, (own) => drawRaccoon(own, friend, { ...WALK, mood: 'wide', gaze: 0.8, feet: [[-0.13, -0.02], [0.2, -0.06]], hands: [[0.34, -0.56], [0.32, -0.5]] }), 0, true);
  pen.disc(withAlpha(kit.glow, 0.16), 0.03, -0.95, 0.42);
  pen.disc(withAlpha(kit.glow, 0.2), 0.03, -0.95, 0.27);
  pen.box(kit.metal, -0.33, -0.57, 0.72, 0.035, 0.016);
  const [sponge, icing] = [light(look, kit.gold, 0.35), kit.cream];
  pen.box(sponge, -0.24, -0.74, 0.54, 0.17, 0.02);
  pen.flat(kit.red, -0.235, -0.67, 0.53, 0.03);
  pen.form(icing, (c) => {
    c.moveTo(-0.255, -0.76);
    c.lineTo(0.315, -0.76);
    for (let i = 5; i >= 0; i--) c.arc(-0.2075 + i * 0.095, -0.71 + (i % 2) * 0.012, 0.0475, 0, Math.PI);
    c.closePath();
  });
  pen.box(sponge, -0.13, -0.88, 0.32, 0.12, 0.02);
  pen.box(icing, -0.145, -0.905, 0.35, 0.05, 0.022);
  for (const [i, x] of [-0.2, -0.105, -0.01, 0.085, 0.18, 0.265].entries()) if (i !== 2 && i !== 3) pen.disc(kit.red, x, -0.775, 0.026);
  for (const [i, x] of [-0.07, 0.03, 0.13].entries()) {
    pen.box(i % 2 ? kit.cloth : kit.cloth2, x - 0.013, -1.01, 0.026, 0.11, 0.006, 0.01);
    pen.blob(kit.glow, [[x, -1.1], [x + 0.024, -1.045], [x, -1.015], [x - 0.024, -1.045]], 0.008);
  }
};

const sneaking: Scene = (pen, kit) => {
  drawRaccoon(pen, kit, { hip: [0, -0.3], chest: [0.1, -0.52], head: [0.17, -0.74], nod: 0.06, mood: 'sly', hands: [[-0.04, -0.68], [0.25, -0.59]], feet: [[-0.24, -0.06], [0.24, -0.02]], elbows: [-0.1, 0.12], knees: [-0.04, -0.1], tail: [[-0.1, 0.06], [-0.28, 0.14], [-0.48, 0.1], [-0.6, -0.05]] }, undefined, () => {
    drawSack(pen, kit.cloth, -0.24, -0.4, 1.15, -0.5);
    drawFishBone(pen, kit, -0.5, -0.86, -0.9, 0.7);
  });
};

const diving: Scene = (pen, kit) => {
  drawBinBack(pen, kit);
  drawRingTail(pen, kit.coat, kit.dark, [[-0.03, -0.96], [-0.22, -1.1], [-0.3, -1.3], [-0.16, -1.42]], [0.055, 0.09, 0.09, 0.03], 6);
  for (const [s, knee, foot] of [[-1, [-0.2, -1.05], [-0.3, -0.9]], [1, [0.22, -1.06], [0.36, -1.18]]] as [number, Dot, Dot][]) {
    pen.limb(s < 0 ? deep(pen.look, kit.coat, 0.2) : kit.coat, [[s * 0.08, -0.86], knee, foot], [0.11, 0.075, 0.045]);
    pen.ball(kit.dark, foot[0] + s * 0.03, foot[1] - 0.01, 0.085, 0.042, s * -0.6);
  }
  pen.blob(kit.coat, [[-0.17, -0.62], [-0.18, -0.86], [0, -0.99], [0.18, -0.86], [0.17, -0.62]]);
  drawBin(pen, kit, false);
  // What was in the way flies out
  drawFishBone(pen, kit, 0.52, -0.96, 0.8, 0.85);
  drawTin(pen, kit, kit.cloth2, -0.55, -0.86, -0.7);
  drawApple(pen, kit, 0.62, -0.54, 0.06);
  for (const [x, y, a] of [[0.36, -0.86, -0.4], [-0.38, -0.8, Math.PI + 0.4]]) pen.arc(withAlpha(pen.look.pale, 0.7), 0.014, x, y, 0.07, a - 0.6, a + 0.6);
};

const picnic: Scene = (pen, kit, friend) => {
  drawRaccoon(pen, kit, { hip: [-0.2, -0.17], chest: [-0.18, -0.41], head: [-0.15, -0.65], mood: 'chew', hands: [[0.05, -0.56], [0.02, -0.5]], feet: [[0.13, -0.01], [0.09, 0.02]], knees: [-0.09, -0.11], elbows: [0.1, 0.12], tail: [[-0.1, 0.1], [-0.27, 0.12], [-0.42, 0], [-0.4, -0.2]] }, () => drawPizza(pen, kit, 0.06, -0.6, -1.1, 0.85));
  // The box
  pen.poly(kit.card, [[0.26, -0.05], [0.4, -0.34], [0.86, -0.34], [0.78, -0.05]]);
  pen.disc(deep(pen.look, kit.card, 0.25), 0.58, -0.19, 0.12, 0.09);
  pen.box(kit.card, 0.24, -0.06, 0.55, 0.06, 0.008);
  pen.ball(kit.gold, 0.5, -0.07, 0.2, 0.03, 0, 0.016);
  for (const x of [0.4, 0.5, 0.6]) pen.disc(kit.red, x, -0.075, 0.03, 0.011);
  pen.at(1.02, 0, 0.72, (own) => drawRaccoon(own, friend, { hip: [0, -0.17], chest: [0.05, -0.38], head: [0.08, -0.62], mood: 'wide', nod: 0.1, hands: [[0.32, -0.3], [0.3, -0.24]], feet: [[0.1, -0.01], [0.16, 0.01]], tail: [[-0.1, 0.1], [-0.28, 0.12], [-0.42, 0], [-0.44, -0.2]] }), 0, true);
};

const sleeping: Scene = (pen, kit) => {
  const heap = deep(pen.look, kit.cloth, 0.25);
  drawSack(pen, heap, -0.38, 0, 1.05);
  drawSack(pen, deep(pen.look, kit.cloth2, 0.2), 0.34, 0, 0.95);
  drawSack(pen, kit.cloth, 0, 0.02, 1);
  drawRingTail(pen, kit.coat, kit.dark, [[0.3, -0.42], [0.52, -0.4], [0.64, -0.22], [0.62, -0.02]], [0.055, 0.09, 0.09, 0.03], 5);
  for (const [knee, foot] of [[[0.42, -0.62], [0.56, -0.52]], [[0.34, -0.66], [0.5, -0.66]]] as [Dot, Dot][]) {
    pen.limb(kit.coat, [[0.2, -0.48], knee, foot], [0.1, 0.075, 0.045]);
    pen.ball(kit.dark, foot[0] + 0.03, foot[1] - 0.02, 0.045, 0.08, 0.3);
  }
  pen.blob(kit.coat, [[-0.3, -0.46], [-0.14, -0.64], [0.1, -0.7], [0.29, -0.58], [0.31, -0.42], [0.05, -0.36], [-0.22, -0.36]]);
  pen.patch(lerpColor(kit.coat, kit.cream, 0.55), [[-0.16, -0.58], [0.08, -0.675], [0.25, -0.58], [0.1, -0.52], [-0.1, -0.52]]);
  drawHead(pen, kit, [-0.4, -0.55], -0.5, 0.2, 'asleep');
  pen.limb(kit.coat, [[-0.18, -0.56], [-0.04, -0.6], [0.06, -0.68]], [0.06, 0.05, 0.04]);
  drawHand(pen, kit, [0.06, -0.69], 0.3);
  pen.limb(kit.coat, [[-0.24, -0.44], [-0.28, -0.24], [-0.2, -0.12]], [0.06, 0.05, 0.04]);
  drawHand(pen, kit, [-0.2, -0.11], 1.4);
  drawPizza(pen, kit, 0.12, -0.03, 1.7, 0.8);
  for (const [i, x] of [-0.42, -0.34, -0.23].entries()) pen.ball(withAlpha(pen.look.pale, 0.75), x - 0.12, -0.86 - i * 0.13, 0.022 + i * 0.012, undefined, 0, 0);
};

const sausages: Scene = (pen, kit) => {
  // A bin lies on its side, somebody inside hands out the string
  pen.at(0.98, -0.25, 1, (own) => {
    own.ball(deep(own.look, kit.bin, 0.6), 0, -0.7, 0.265, 0.09);
    drawBin(own, kit, false);
    own.ball(deep(own.look, kit.bin, 0.62), 0, -0.7, 0.25, 0.075, 0, 0);
  }, -Math.PI / 2);
  const link = (points: readonly Dot[]) => pen.limb(kit.red, points, [0.03, 0.046, 0.03]);
  link([[0.1, -0.37], [0.18, -0.29]]);
  link([[0.19, -0.27], [0.25, -0.18], [0.32, -0.16]]);
  link([[-0.02, -0.48], [0.07, -0.4]]);
  for (const [x, y] of [[0.085, -0.385], [0.185, -0.28], [0.335, -0.16]]) pen.disc(kit.cream, x, y, 0.015);
  drawRaccoon(pen, kit, { hip: [-0.36, -0.26], chest: [-0.4, -0.5], head: [-0.4, -0.75], nod: -0.2, mood: 'sly', hands: [[-0.06, -0.52], [-0.12, -0.45]], feet: [[-0.12, -0.02], [-0.02, -0.01]], elbows: [0.02, 0.03], knees: [-0.04, -0.03], tail: [[-0.1, 0.08], [-0.26, 0.17], [-0.44, 0.12], [-0.5, -0.06]] }, () => {
    link([[-0.12, -0.53], [-0.2, -0.5], [-0.28, -0.42]]);
    link([[-0.29, -0.4], [-0.28, -0.3], [-0.21, -0.24]]);
  });
};

const torch: Scene = (pen, kit) => {
  if (!pen.flatColor) {
    const beam = pen.ctx.createLinearGradient(0.45, 0, 1.6, 0);
    beam.addColorStop(0, withAlpha(kit.glow, 0.5));
    beam.addColorStop(1, withAlpha(kit.glow, 0));
    pen.facet(beam, [0.44, -0.58], [1.6, -0.86], [1.6, -0.06], [0.44, -0.48]);
  }
  drawRaccoon(pen, kit, { ...WALK, mood: 'wide', hands: [[0.1, -0.56], [0.27, -0.5]], elbows: [0.12, 0.09], feet: [[-0.14, -0.02], [0.14, -0.01]] }, () => {
    pen.limb(kit.cloth, [[0.2, -0.51], [0.36, -0.525]], [0.034, 0.034]);
    pen.poly(kit.cloth2, [[0.35, -0.565], [0.44, -0.6], [0.44, -0.46], [0.35, -0.487]]);
    pen.ball(kit.glow, 0.44, -0.53, 0.02, 0.07);
  });
};

const tower: Scene = (pen, kit, friend) => {
  const stood = (hands: readonly [Dot, Dot], gaze: number, mood: Mood): Pose => ({ hip: [0, -0.24], chest: [0, -0.45], head: [0.01, -0.67], gaze, mood, hands, feet: [[-0.12, -0.01], [0.12, 0]], elbows: [0.09, -0.09], tail: [[-0.1, 0.05], [-0.28, 0.08], [-0.42, -0.06], [-0.4, -0.25]] });
  pen.at(0, 0, 0.92, (own) => drawRaccoon(own, kit, stood([[-0.3, -0.7], [0.3, -0.7]], 0.1, 'wide')));
  pen.at(0.01, -0.74, 0.84, (own) => drawRaccoon(own, friend, { ...stood([[-0.3, -0.68], [0.3, -0.68]], 0.5, 'sly'), tail: [[0.1, 0.05], [0.28, 0.1], [0.42, 0], [0.42, -0.2]] }));
  pen.at(0.02, -1.36, 0.74, (own) => {
    drawRaccoon(own, kit, { ...stood([[0.1, -0.62], [0.38, -0.84]], 0.9, 'happy'), elbows: [0.1, 0.05] });
    drawPizza(own, kit, 0.46, -0.93, -0.4, 0.9);
  });
};

const ladder: Scene = (pen, kit, friend) => {
  // Built from brooms, forks and bones
  const [lean, tall] = [0.3, 1.5];
  const rail = (dx: number, t: number): Dot => [dx + t * lean, -t * tall];
  pen.limb(kit.wood, [rail(0.1, 0), rail(0.1, 1.02)], [0.028, 0.024]);
  pen.limb(deep(pen.look, kit.wood, 0.2), [rail(0.45, 0), rail(0.45, 0.97)], [0.028, 0.024]);
  for (let i = 0; i < 6; i++) {
    const t = 0.11 + i * 0.158;
    const [a, b] = [rail(0.06, t), rail(0.49, t + (i % 2 ? 0.025 : -0.02))];
    if (i % 3 === 1) {
      pen.limb(kit.cream, [a, b], [0.022, 0.022]);
      for (const [x, y] of [a, b]) for (const s of [-1, 1]) pen.ball(kit.cream, x, y + s * 0.025, 0.03, 0.028);
    } else pen.limb(i % 3 ? kit.metal : light(pen.look, kit.wood, 0.25), [a, b], [0.022, 0.022]);
    pen.lines(kit.cream, 0.014, [[[a[0] + 0.02, a[1] - 0.03], [a[0] + 0.06, a[1] + 0.03]], [[a[0] + 0.06, a[1] - 0.03], [a[0] + 0.02, a[1] + 0.03]]]);
  }
  pen.at(0.23, -0.52, 0.94, (own) => drawRaccoon(own, friend, { hip: [0, -0.28], chest: [0.08, -0.5], head: [0.1, -0.74], nod: -0.16, mood: 'happy', hands: [[0.3, -0.86], [0.26, -0.6]], feet: [[0.05, 0.02], [0.2, -0.17]], knees: [-0.06, -0.14], elbows: [0.06, 0.09], tail: [[-0.1, 0.06], [-0.24, 0.2], [-0.22, 0.4], [-0.36, 0.52]] }));
  pen.at(-0.42, 0, 0.94, (own) => drawRaccoon(own, kit, { ...WALK, mood: 'open', nod: -0.2, hands: [[0.42, -0.36], [0.24, -0.86]], elbows: [0.03, 0.12], feet: [[-0.13, -0.02], [0.14, -0.01]] }, () => {
    own.line(kit.wood, 0.034, [0.2, -0.8], [0.33, -1.02]);
    own.at(0.345, -1.05, 1, (head) => head.box(kit.metal, -0.1, -0.04, 0.19, 0.08, 0.015), 1.02);
  }));
};

const SCENES: readonly Staged[] = [
  [fishing, 0.9, 0.85],
  [popOut, 0.5, 1.15],
  [ladder, 0.95, 0.85],
  [washing, 0.85, 0.95],
  [cake, 1.1, 1.1],
  [diving, 0.65, 0.75],
  [tower, 0.5, 0.5],
  [sausages, 0.85, 1.05],
  [armoured, 0.6, 0.6],
  [picnic, 0.7, 1.4],
  [sneaking, 0.7, 0.45],
  [sleeping, 0.75, 0.75],
  [torch, 0.6, 0.9],
  [lookout, 0.45, 0.5],
];

/** Quiet corners between the scenes */
const CORNERS: readonly Staged[] = [
  [(pen, kit) => {
    pen.at(0, 0, 1, (own) => drawBin(own, kit));
    drawLid(pen, kit, 0.02, -0.72, -0.05);
    pen.at(0.55, 0, 0.8, (own) => drawBin(own, { ...kit, bin: kit.cloth2 }));
    drawLid(pen, kit, 0.6, -0.61, 0.28, 0.82);
    drawSack(pen, deep(pen.look, kit.cloth, 0.3), -0.46, 0, 0.85);
  }, 0.75, 0.85],
  [(pen, kit) => {
    drawCrate(pen, kit, 0, 0, 0.56, 0.36);
    for (const [x, s] of [[-0.14, 1], [0.13, 0.85]]) pen.at(x, -0.36, s, (pot) => {
      for (const a of [-0.5, 0, 0.5]) pot.blob(kit.green, [[0, -0.16], [Math.sin(a - 0.24) * 0.24, -0.16 - Math.cos(a - 0.24) * 0.22], [Math.sin(a) * 0.4, -0.16 - Math.cos(a) * 0.38], [Math.sin(a + 0.24) * 0.24, -0.16 - Math.cos(a + 0.24) * 0.22]]);
      pot.poly(kit.red, [[-0.12, -0.17], [0.12, -0.17], [0.085, 0], [-0.085, 0]]);
      pot.box(kit.red, -0.135, -0.2, 0.27, 0.055, 0.01);
    });
    drawTin(pen, kit, kit.cloth, 0.46, 0, 0);
    drawTin(pen, kit, kit.cloth2, 0.62, 0, 0);
    drawTin(pen, kit, kit.gold, 0.54, -0.15, 0.04);
  }, 0.4, 0.8],
  // The cat of the house disapproves
  [(pen, kit) => {
    pen.at(0, 0, 1, (own) => drawBin(own, kit));
    pen.box(kit.metal, -0.29, -0.735, 0.58, 0.05, 0.02);
    const coat = deep(pen.look, kit.cloth2, 0.35);
    pen.limb(coat, [[0.13, -0.79], [0.3, -0.72], [0.31, -0.5], [0.4, -0.42]], [0.045, 0.04, 0.036, 0.03]);
    pen.blob(coat, [[0, -1.12], [0.12, -1.02], [0.2, -0.84], [0.17, -0.74], [-0.13, -0.74], [-0.13, -0.95]]);
    pen.blob(coat, [[-0.2, -1.36], [-0.12, -1.29], [0.02, -1.29], [0.1, -1.36], [0.12, -1.2], [0.05, -1.08], [-0.15, -1.08], [-0.22, -1.2]]);
    for (const x of [-0.12, 0.02]) {
      pen.disc(kit.gold, x, -1.19, 0.034, 0.026);
      pen.disc(pen.look.ink, x + 0.008, -1.19, 0.01, 0.024);
      pen.line(coat, 0.022, [x - 0.04, -1.215], [x + 0.04, -1.215]);
    }
    pen.disc(kit.red, -0.05, -1.145, 0.016, 0.012);
    pen.arc(kit.cream, 0.012, -0.05, -1.09, 0.024, Math.PI * 1.15, Math.PI * 1.85);
    for (const x of [-0.08, 0.02]) pen.ball(coat, x, -0.755, 0.05, 0.03);
  }, 0.35, 0.45],
  // A wheelbarrow full of weeds
  [(pen, kit) => {
    for (const [x, a] of [[-0.12, -0.4], [0.02, 0.05], [0.16, 0.45], [0.09, 0.2], [-0.04, -0.2]]) pen.blob(kit.green, [[x, -0.36], [x + Math.sin(a) * 0.2 - 0.05, -0.5], [x + Math.sin(a) * 0.4, -0.72], [x + Math.sin(a) * 0.2 + 0.05, -0.5]]);
    pen.limb(kit.wood, [[-0.7, -0.44], [0.12, -0.2]], [0.026, 0.026]);
    pen.limb(kit.wood, [[-0.24, -0.24], [-0.3, 0]], [0.026, 0.026]);
    pen.poly(kit.cloth, [[-0.36, -0.42], [0.42, -0.46], [0.24, -0.16], [-0.2, -0.16]]);
    pen.curve(light(pen.look, kit.cloth, 0.4), 0.018, [[-0.32, -0.385], [0.36, -0.42]]);
    pen.ball(deep(pen.look, kit.metal, 0.5), 0.36, -0.13, 0.13);
    pen.ball(kit.metal, 0.36, -0.13, 0.055);
  }, 0.7, 0.55],
];

function drawWindow(pen: Pen, p: { wall: string; glass: string; frame: string; glow: string; cloth: string; skin: string }, w: number, h: number, lit: boolean) {
  const { look } = pen;
  pen.box(lit ? p.glow : p.glass, -w / 2, -h / 2, w, h, 0.004, 0.006);
  if (lit) {
    // Somebody in a nightcap has heard a noise
    pen.clip((c) => c.rect(-w / 2, -h / 2, w, h), () => {
      pen.blob(p.cloth, [[-0.034, h * 0.6], [-0.032, h * 0.3], [0, h * 0.2], [0.032, h * 0.3], [0.034, h * 0.6]], 0.004);
      pen.ball(p.skin, 0, h * 0.08, 0.022, 0.024, 0, 0.004);
      pen.blob(p.cloth, [[-0.025, h * 0.02], [-0.016, -h * 0.16], [0.006, -h * 0.27], [0.034, -h * 0.2], [0.046, -h * 0.02], [0.036, -h * 0.04], [0.025, h * 0.02]], 0.004);
      pen.box(look.pale, -0.027, -h * 0.02, 0.054, 0.011, 0.005, 0.003);
      pen.disc(look.pale, 0.044, h * 0.02, 0.0085);
      for (const s of [-1, 1]) {
        pen.disc(look.ink, s * 0.008, h * 0.1, 0.0032);
        pen.blob(light(look, p.cloth, 0.3), [[s * w * 0.55, -h * 0.55], [s * w * 0.22, -h * 0.55], [s * w * 0.3, 0], [s * w * 0.42, h * 0.55], [s * w * 0.55, h * 0.55]], 0.004);
      }
    });
  } else pen.facet(withAlpha(look.pale, 0.12), [-w * 0.3, h / 2], [w * 0.1, -h / 2], [w * 0.32, -h / 2], [-w * 0.08, h / 2]);
  pen.lines(p.frame, 0.006, [[[0, -h / 2], [0, lit ? -h * 0.2 : h / 2]], [[-w / 2, -h * 0.02], [lit ? -w * 0.3 : w / 2, -h * 0.02]]]);
  pen.stroke(p.frame, 0.008, (c) => c.rect(-w / 2, -h / 2, w, h));
  pen.box(p.frame, -w / 2 - 0.012, h / 2, w + 0.024, 0.014, 0.003, 0.004);
}

const ROW = 0.4;

// scheme-mode: tonal — always night between the darkest and the lightest palette colour, bins, bags and food bring the bright ones
export const raccoonBinRaid: PatternGenerator = {
  name: 'raccoon-bin-raid',
  displayName: 'Raccoon Bin Raid',
  description:
    'Masked raccoons take over the back yards at night: they wear bin lids, fish for pizza, build a ladder, wash an apple, keep watch and carry off a birthday cake, while one window lights up. Moonlight, fences, dustbins.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const raccoonSize = getParam(options, paramDefs, 'raccoonSize');
    const mischief = getParam(options, paramDefs, 'mischief');
    const nightLight = getParam(options, paramDefs, 'nightLight');

    const look = lookOf(bg, fgColors);
    const { brights } = look;
    const place = forkPlaces(rand);
    const [skyRoll, moonRoll, startRoll, stepRoll, litRoll, colorTurn, slideRoll] = rolls(forkRand(rand), 7);
    const blue = nearestHue(brights, skyRoll < 0.6 ? 215 : 265);
    const green = nearestHue(brights, 130);
    const brown = lerpColor(nearestHue(brights, 38), nearestHue(brights, 14), 0.5);
    const glow = light(look, near(look, 46, 0.86), 0.25);
    const day = nightLight * (look.single ? 0.06 : 0.17);
    /** Surroundings go darker when there is no second hue to tell things apart. */
    const scenery = (color: string, level: number) => toned(look, color, look.single ? level * 0.5 : level);

    const { width, height } = enterVisibleFrame(ctx, options);
    const [overX, overY] = [(options.width - width) / 2, (options.height - height) / 2];
    // Raccoons shrink more slowly than the slider grows, so their faces stay readable.
    const unit = Math.min(height, width / 1.25) / (granularity > 1 ? granularity ** 0.62 : granularity);
    ctx.scale(unit, unit);
    const [wide, tall] = [width / unit, height / unit];
    ctx.translate(wide / 2, 0);
    const half = wide / 2 + overX / unit;
    const farY = overY / unit;
    const pen = new Pen(ctx, look, unit, 0.006);

    const front = tall - 0.055;
    const rows = Math.max(2, Math.floor((front - 0.42) / ROW) + 1);
    const groundOf = (k: number) => front - k * ROW;
    const horizon = groundOf(rows - 1) - 0.1;

    // ── Sky
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, toned(look, blue, 0.09 + day * 0.5));
    sky.addColorStop(1, scenery(blue, 0.32 + day));
    ctx.fillStyle = sky;
    ctx.fillRect(-half, -farY, half * 2, tall + farY * 2);
    const stars: Dot[] = [];
    for (let i = -Math.ceil(half / 0.09); i <= half / 0.09; i++) for (let j = -Math.ceil(farY / 0.09); j * 0.09 < horizon; j++) {
      const [dx, dy, there] = rolls(place(1, i, j), 3);
      if (there < 0.5) stars.push([(i + dx) * 0.09, (j + dy) * 0.09]);
    }
    pen.dots(withAlpha(look.pale, 0.8), 0.0026, stars);
    const moon: Dot = [(moonRoll < 0.5 ? -1 : 1) * wide * (0.14 + (moonRoll % 0.5) * 0.44), Math.max(0.13, horizon * 0.34)];
    const moonside = Math.sign(moon[0]);
    for (const [r, a] of [[0.34, 0.08], [0.24, 0.1], [0.165, 0.14]]) pen.disc(withAlpha(glow, a * (0.4 + nightLight)), ...moon, r);
    pen.disc(lerpColor(toned(look, blue, 0.6), light(look, glow, 0.6), 0.45 + nightLight * 0.55), ...moon, 0.105);
    for (const [x, y, r] of [[-0.03, -0.03, 0.03], [0.035, 0.015, 0.024], [-0.02, 0.045, 0.018]]) pen.disc(withAlpha(toned(look, blue, 0.55), 0.3), moon[0] + x, moon[1] + y, r);

    const kitOf = (level: number, a: number, b: number): Kit => {
      const cloth = toned(look, pick(brights, (a + colorTurn) % 1), level + 0.2);
      const metal = toned(look, lerpColor(blue, lerpColor(look.ink, look.pale, 0.5), 0.7), level + 0.3);
      return {
        coat: toned(look, lerpColor(lerpColor(look.ink, look.pale, 0.5), b < 0.5 ? brown : blue, 0.16), level + 0.27 + (b - 0.5) * 0.1),
        dark: toned(look, lerpColor(look.ink, blue, 0.25), 0.05 + level * 0.12),
        cream: lerpColor(look.pale, blue, 0.05 + (0.3 - level) * 0.3),
        metal,
        bin: a < 0.45 ? metal : toned(look, pick(brights, (a * 3.7 + b) % 1), level + 0.2),
        wood: toned(look, brown, level + 0.18),
        card: toned(look, brown, level + 0.38),
        red: near(look, 8, level + 0.24),
        gold: near(look, 45, level + 0.46),
        green: near(look, 130, level + 0.22),
        cloth,
        cloth2: distinct(cloth, [toned(look, pick(brights, (a + colorTurn + 0.4) % 1), level + 0.34), toned(look, pick(brights, (a + colorTurn + 0.7) % 1), level + 0.34), look.pale], 90),
        water: toned(look, blue, level + 0.18),
        glow,
        gleam: withAlpha(light(look, glow, 0.5), 0.25 + nightLight * 0.6),
      };
    };

    // ── The backs of the houses
    const HOUSE = 0.56;
    const base = groundOf(rows - 1) - 0.02;
    const houses = Math.ceil(half / HOUSE) + 1;
    const span = Math.max(1, Math.floor((wide / HOUSE) * 0.6));
    const litHouse = Math.floor((litRoll - 0.5) * span);
    const slide = (slideRoll - 0.5) * 0.5 * HOUSE;
    for (let i = -houses; i <= houses; i++) {
      const [h, tone, roofRoll, pipe, dress, who] = rolls(place(2, i), 6);
      const x = i * HOUSE + slide;
      if (Math.abs(x) > half + HOUSE) continue;
      const wall = scenery(tone < 0.5 ? brown : blue, 0.2 + tone * 0.08 + day);
      const top = base - 0.275 - h * 0.05;
      const eave = HOUSE / 2 + 0.012;
      const roof = scenery(tone < 0.5 ? blue : brown, 0.13 + day * 0.7);
      const stack = x + (roofRoll < 0.5 ? -1 : 1) * 0.16;
      pen.box(deep(look, wall, 0.2), stack - 0.032, top - 0.15, 0.064, 0.13, 0.003);
      for (const s of [-1, 1]) pen.box(near(look, 14, 0.3 + day), stack + s * 0.015 - 0.01, top - 0.175, 0.02, 0.03, 0.003, 0.004);
      const ridge = top - 0.12;
      if (roofRoll < 0.5) pen.poly(roof, [[x - eave, top], [x, ridge], [x + eave, top]]);
      else pen.poly(roof, [[x - eave, top], [x - eave + 0.07, ridge + 0.03], [x + eave - 0.07, ridge + 0.03], [x + eave, top]]);
      if (roofRoll < 0.5) pen.line(withAlpha(glow, 0.2 + nightLight * 0.5), 0.004, moonside < 0 ? [x - eave, top] : [x, ridge], moonside < 0 ? [x, ridge] : [x + eave, top]);
      else pen.line(withAlpha(glow, 0.2 + nightLight * 0.5), 0.004, [x - eave + 0.07, ridge + 0.03], [x + eave - 0.07, ridge + 0.03]);
      pen.box(wall, x - HOUSE / 2, top, HOUSE, base + 0.1 - top, 0);
      const bricks: [Dot, Dot][] = [];
      for (let b = 0; b < 16; b++) {
        const [bx, by] = rolls(place(3, i, b), 2);
        const at: Dot = [x + (bx - 0.5) * (HOUSE - 0.08), top + 0.03 + Math.floor(by * 11) * 0.028];
        bricks.push([at, [at[0] + 0.03, at[1]]]);
      }
      pen.lines(deep(look, wall, 0.3), 0.005, bricks);
      for (const [n, dx] of [-0.15, 0.15].entries()) {
        const lit = i === litHouse && n === (who < 0.5 ? 0 : 1);
        const at: Dot = [x + dx, top + 0.088];
        if (lit) for (const [r, a] of [[0.2, 0.1], [0.14, 0.16], [0.095, 0.2]]) pen.disc(withAlpha(glow, a * (0.5 + nightLight * 0.7)), ...at, r);
        const paint = { wall, glass: toned(look, blue, 0.14 + day * 0.6), frame: toned(look, blue, 0.5 + day), glow: toned(look, glow, 0.95), cloth: toned(look, pick(brights, dress), 0.4), skin: hasWarmth(brights) ? lerpColor('#8d5a3c', '#e8b896', who) : light(look, near(look, 25, 0.6), 0.4) };
        pen.at(...at, 1, (own) => drawWindow(own, paint, 0.115, 0.122, lit));
      }
    }
    for (let i = -houses; i <= houses; i++) {
      const [h, tone, roofRoll, pipe, dress, who] = rolls(place(2, i), 6);
      const x = i * HOUSE + slide;
      const top = base - 0.275 - h * 0.05;
      // A pipe runs down between two houses, sometimes with a climber
      const px = x + HOUSE / 2;
      const metal = toned(look, blue, 0.42 + day);
      pen.line(deep(look, metal, 0.7), 0.024, [px, top - 0.004], [px, base + 0.05]);
      pen.line(metal, 0.016, [px, top - 0.004], [px, base + 0.05]);
      pen.lines(deep(look, metal, 0.45), 0.02, [0.08, 0.2].map((dy): [Dot, Dot] => [[px - 0.006, top + dy], [px + 0.006, top + dy]]));
      pen.box(metal, px - 0.022, top - 0.014, 0.044, 0.022, 0.004);
      if (pipe < mischief * 0.75) {
        const kit = kitOf(0.26 + day, tone, h);
        pen.at(px - 0.026 * moonside, top + 0.205 - dress * 0.05, 0.165 * raccoonSize, (own) => drawRaccoon(own, kit, { hip: [-0.1, -0.3], chest: [-0.06, -0.54], head: [-0.04, -0.79], nod: -0.1, mood: who < 0.5 ? 'sly' : 'open', hands: [[0.12, -0.96], [0.13, -0.6]], feet: [[0.1, -0.24], [0.1, -0.02]], knees: [-0.12, -0.12], tail: [[-0.1, 0.05], [-0.24, 0.17], [-0.22, 0.38], [-0.34, 0.5]] }), 0, moonside < 0, 0.022);
      } else if (pipe > 0.8) {
        // A look-out on the ridge
        const kit = kitOf(0.26 + day, tone, h);
        pen.at(x - 0.02, top + (roofRoll < 0.5 ? -0.108 : -0.084), 0.15 * raccoonSize, (own) => drawRaccoon(own, kit, { hip: [0, -0.17], chest: [0.02, -0.4], head: [0.03, -0.64], gaze: 1, hands: [[0.12, -0.14], [0.18, -0.12]], feet: [[0.1, -0.01], [0.18, 0.02]], tail: [[-0.1, 0.06], [-0.26, 0.12], [-0.4, 0.02], [-0.44, -0.18]] }), 0, dress < 0.5, 0.022);
      }
    }

    // ── Yards, from the houses to us
    const step = [3, 5, 9, 11][Math.floor(stepRoll * 4)];
    const start = Math.floor(startRoll * SCENES.length);
    for (let k = rows - 1; k >= 0; k--) {
      const ground = groundOf(k);
      const depth = Math.min(2, k);
      const level = 0.27 - depth * 0.025 + day;
      const [fenceRoll, shiftRoll] = rolls(place(4, k), 2);
      const fenceTop = ground - (k === rows - 1 ? 0.2 : 0.235);
      const yard = ground - 0.075;
      const brick = mod(k + Math.floor(fenceRoll * 2), 2) === 1;
      const fence = scenery( brick ? lerpColor(near(look, 14, 0.4), blue, 0.25) : lerpColor(brown, blue, 0.2), 0.27 - depth * 0.03 + day);
      const edge = withAlpha(light(look, glow, 0.4), 0.2 + nightLight * 0.6);
      if (brick) {
        pen.box(fence, -half - 0.1, fenceTop + 0.014, half * 2 + 0.2, yard - fenceTop + 0.02, 0);
        const joints: [Dot, Dot][] = [];
        for (let j = 0; fenceTop + 0.04 + j * 0.026 < yard; j++) {
          const y = fenceTop + 0.04 + j * 0.026;
          joints.push([[-half, y], [half, y]]);
          for (let i = -Math.ceil(half / 0.066); i <= half / 0.066; i++) joints.push([[(i + (j % 2) / 2) * 0.066, y], [(i + (j % 2) / 2) * 0.066, y + 0.026]]);
        }
        pen.lines(deep(look, fence, 0.32), 0.0035, joints);
        pen.box(light(look, fence, 0.12), -half - 0.1, fenceTop, half * 2 + 0.2, 0.022, 0.003);
        pen.line(edge, 0.005, [-half, fenceTop + 0.002], [half, fenceTop + 0.002]);
      } else {
        const board = 0.066;
        pen.flat(deep(look, fence, 0.62), -half, fenceTop + 0.05, half * 2, yard - fenceTop - 0.05);
        for (let i = -Math.ceil(half / board) - 1; i <= half / board + 1; i++) {
          const [tone, drop, tilt, knot, gone] = rolls(place(5, k, i), 5);
          if (gone < 0.05) continue;
          const [x, y] = [i * board, fenceTop + drop * 0.012];
          const w = board * 0.44;
          const plank = lerpColor(fence, tone < 0.5 ? look.ink : look.pale, tone * 0.14);
          const lean = (tilt - 0.5) * 0.008;
          pen.poly(plank, [[x - w + lean, y + 0.026], [x + lean, y], [x + w + lean, y + 0.026], [x + w, yard + 0.02], [x - w, yard + 0.02]], 0.005);
          pen.line(edge, 0.004, moonside < 0 ? [x - w + lean, y + 0.027] : [x + lean, y + 0.002], moonside < 0 ? [x + lean, y + 0.002] : [x + w + lean, y + 0.027]);
          if (knot < 0.4) pen.disc(deep(look, plank, 0.4), x + (knot - 0.2) * 0.06, mix(y + 0.05, yard, tone), 0.005, 0.009);
          pen.line(deep(look, plank, 0.25), 0.003, [x + (tone - 0.5) * 0.03, y + 0.05], [x + (tone - 0.5) * 0.02, y + 0.09 + knot * 0.05]);
        }
      }
      const lawn = scenery(lerpColor(green, blue, 0.4), 0.21 - depth * 0.02 + day * 0.8);
      pen.form(lawn, (c) => {
        c.moveTo(-half - 0.1, yard);
        c.lineTo(half + 0.1, yard);
        c.lineTo(half + 0.1, tall + farY + 0.1);
        c.lineTo(-half - 0.1, tall + farY + 0.1);
        c.closePath();
      }, 0);
      const [blades, slabs]: [[Dot, Dot][], Dot[]] = [[], []];
      for (let i = -Math.ceil(half / 0.03); i <= half / 0.03; i++) for (const j of [0, 1, 2]) {
        const [dx, dy, there] = rolls(place(6, k, i, j), 3);
        const at: Dot = [(i + dx) * 0.03, yard + (j ? 0.012 + dy * 0.15 : 0.004)];
        if (there < 0.75) for (const s of [-1, 0, 1]) blades.push([[at[0] + s * 0.004, at[1]], [at[0] + s * 0.009, at[1] - 0.013 - (s ? 0 : 0.006)]]);
        if (j === 1 && there > 0.8) slabs.push([at[0], ground + 0.012 + dy * 0.03]);
      }
      pen.lines(light(look, lawn, 0.16), 0.004, blades);
      for (const [x, y] of slabs) pen.disc(light(look, lawn, 0.12), x, y, 0.045, 0.009);

      const shadow = deep(look, lawn, 0.4 + nightLight * 0.35);
      const size = (k ? 0.2 : 0.24) * raccoonSize;
      const things: { x: number; y: number; draw: (pen: Pen) => void; mirror: boolean }[] = [];
      // Scenes fill the row from the middle outwards, each with the room it needs.
      const reach = { left: 0, right: 0 };
      const count = Math.ceil((half + 0.3) / (0.85 * size)) + 1;
      for (let i = 0; i <= count; i++) for (const side of ['right', 'left'] as const) {
        const sign = side === 'left' ? -1 : 1;
        if ((i === 0 && sign < 0) || Math.abs(reach[side]) > half + 0.3) continue;
        const [dx, dy, calm, flip, a, b, c, d] = rolls(place(7, k, i * sign), 8);
        const kit = kitOf(level, a, b);
        const friend = { ...kitOf(level, c, d), cloth: kit.cloth };
        const [scene, back, ahead] = calm > mischief ? CORNERS[Math.floor(b * CORNERS.length)] : SCENES[mod(start + i * sign * step + k * 6, SCENES.length)];
        const mirror = flip < 0.5;
        const [before, after] = mirror === sign > 0 ? [ahead, back] : [back, ahead];
        const gap = i ? 0.012 + dx * 0.035 : (shiftRoll - 0.5) * 0.5 - before * size;
        const x = reach[side] + sign * (gap + before * size);
        if (i === 0) reach.left = gap;
        reach[side] += sign * (gap + (before + after) * size);
        things.push({ x, y: ground + (dy - 0.6) * 0.03, mirror, draw: (own) => scene(own, kit, friend) });
      }
      // Moonlight comes from behind, so shadows fall towards us.
      if (nightLight > 0) for (const { x, y, draw, mirror } of things) {
        if (Math.abs(x) > half + 0.4) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.transform(1, 0, moonside * 0.55, -0.3, 0, 0);
        ctx.scale(mirror ? -size : size, size);
        draw(new Pen(ctx, look, unit * size, 0.022, shadow));
        ctx.restore();
      }
      for (const { x, y, draw, mirror } of things) if (Math.abs(x) <= half + 0.4) pen.at(x, y, size, draw, 0, mirror, 0.022);
    }
    ctx.restore();
  },
};
