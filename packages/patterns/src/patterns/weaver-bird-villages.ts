import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'nestSize', label: 'Nest Size', type: 'slider', min: 0.8, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'weaving', label: 'Weaving (loose to fine)', type: 'slider', min: 0.15, max: 1, step: 0.01, defaultValue: 0.6 },
  { key: 'neighbours', label: 'Neighbours', type: 'slider', min: 0.3, max: 1, step: 0.01, defaultValue: 0.75 },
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

interface Kit {
  /** Three colours of grass, from fresh to dry */
  straws: readonly [string, string, string];
  gap: string;
  fine: number;
  coat: string;
  mask: string;
  wing: string;
  cream: string;
  hen: string;
  beak: string;
  eye: string;
  red: string;
  cloth: string;
  cloth2: string;
  wood: string;
  leaf: string;
  metal: string;
}

// ── Weaving ─────────────────────────────────────────────────────────────────

interface Weave {
  /** Strands you can count from one side to the other on a nest of half a unit */
  across?: number;
  /** Share of the strands that are there already */
  full?: number;
  /** Loose ends along the rim */
  loose?: number;
  /** Rows of coils instead of a plait */
  coiled?: boolean;
  /** Close the form with a dome at its start and its end, as a share of the width there */
  domes?: readonly [number, number];
}

/** A form of grass around a line: strands cross over and under and get narrower where the form turns away. */
function drawWoven(pen: Pen, kit: Kit, rand: Rand, points: readonly Dot[], widths: readonly number[], { across = 11, full = 1, loose = 1, coiled = false, domes = [0, 0] }: Weave = {}) {
  const { ctx, look, pixel } = pen;
  const spots = sampleLimb(points, widths, 12);
  const [head, tail] = [spots[0], spots[spots.length - 1]];
  const dome = ({ x, y, w, a }: Spot, share: number, t: number, way: number): Spot => ({ x: x + Math.cos(a) * way * w * share * Math.sin(t), y: y + Math.sin(a) * way * w * share * Math.sin(t), w: Math.max(0.004, w * Math.cos(t)), a });
  for (const t of [0.35, 0.7, 1, 1.25, 1.45, 1.57]) {
    if (domes[0]) spots.unshift(dome(head, domes[0], t, -1));
    if (domes[1]) spots.push(dome(tail, domes[1], t, 1));
  }
  const lengths = [0];
  for (let i = 1; i < spots.length; i++) lengths.push(lengths[i - 1] + Math.hypot(spots[i].x - spots[i - 1].x, spots[i].y - spots[i - 1].y));
  const total = lengths[lengths.length - 1];
  const widest = Math.max(...widths);
  const edge = deep(look, kit.straws[2], 0.72);
  if (full > 0.85) pen.form(kit.gap, (c) => traceLimb(c, spots, 0, false, false), pen.rim, edge);
  if (pen.flatColor) return;

  // Strands stay wide enough to follow with the eye.
  const columns = Math.max(4, Math.min(Math.round(across * (widest / 0.27) * mix(0.72, 1.3, kit.fine)), Math.floor((widest * 2 * pixel) / 4.6)));
  const high = (Math.PI * widest) / columns;
  const rows = Math.max(3, Math.round(total / high));
  let s = 0;
  const at = (row: number, column: number): Dot => {
    const v = clamp01(row / rows) * total;
    while (s > 0 && lengths[s] > v) s--;
    while (s < spots.length - 2 && lengths[s + 1] < v) s++;
    const t = clamp01((v - lengths[s]) / (lengths[s + 1] - lengths[s] || 1));
    const [a, b] = [spots[s], spots[s + 1]];
    const off = mix(a.w, b.w, t) * Math.sin((clamp01(column / columns) - 0.5) * Math.PI) * 1.02;
    const turn = mix(a.a, b.a, t);
    return [mix(a.x, b.x, t) + Math.sin(turn) * off, mix(a.y, b.y, t) - Math.cos(turn) * off];
  };
  const girth = Math.max(high * 0.6, 1.6 / pixel);
  ctx.lineCap = 'round';
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const [there, tone, lift] = rolls(rand, 3);
    if (there > full) continue;
    const down = coiled || (row + column) % 2 === 0;
    const [a, b, c] = coiled
      ? [at(row + 0.5, column - 0.1), at(row + 0.62, column + 0.5), at(row + 0.5, column + 1.1)]
      : [at(row + (down ? -0.12 : 1.12), column - 0.12), at(row + 0.5, column + 0.5), at(row + (down ? 1.12 : -0.12), column + 1.12)];
    // Light comes from the upper left; `at` runs from right to left.
    const side = (column + 0.5) / columns;
    const shade = clamp01(0.2 + Math.abs(0.68 - side) * 0.85 + (row / rows - 0.5) * 0.16 + (lift - 0.5) * 0.1);
    const straw = pick(kit.straws, tone);
    const color = shade > 0.42 ? deep(look, straw, (shade - 0.42) * 0.95) : light(look, straw, (0.42 - shade) * 1.5);
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.quadraticCurveTo(...b, ...c);
    ctx.lineWidth = girth + Math.max(high * 0.2, 1.1 / pixel);
    ctx.strokeStyle = kit.gap;
    ctx.stroke();
    ctx.lineWidth = girth;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  // Loose ends
  const ends = Math.round((8 + 14 * (1 - kit.fine)) * loose);
  for (let i = 0; i < ends; i++) {
    const [v, side, long, bend] = rolls(rand, 4);
    const row = v * rows;
    const [x, y] = at(row, side < 0.5 ? 0.2 : columns - 0.2);
    const [mx] = at(row, columns / 2);
    const out = Math.sign(x - mx) || 1;
    const far = widest * (0.14 + long * 0.34);
    pen.stroke(pick(kit.straws, bend), girth * 0.4, (c) => {
      c.moveTo(x, y);
      c.quadraticCurveTo(x + out * far * 0.7, y - far * 0.2, x + out * far, y + far * (bend - 0.1));
    });
  }
}

/** Strands wound around the twig that passes through (0, 0) */
function drawKnot(pen: Pen, kit: Kit, size = 1) {
  const [fresh, , dry] = kit.straws;
  pen.limb(dry, [[0, -0.02], [0.015, 0.14 * size]], [0.03 * size, 0.045 * size]);
  for (const [i, x] of [-0.062, -0.022, 0.02, 0.06].entries()) pen.limb(i % 2 ? fresh : dry, [[x - 0.018, -0.07], [x + 0.012, 0], [x - 0.006, 0.07]], [0.02 * size, 0.022 * size, 0.018 * size]);
  pen.curve(fresh, 0.02 * size, [[0.05, -0.05], [0.13, -0.1], [0.17, -0.03], [0.24, -0.06]]);
  pen.curve(dry, 0.018 * size, [[-0.05, 0.05], [-0.13, 0.1], [-0.15, 0.2]]);
}

/** A dark way in with a plaited rim */
function drawDoor(pen: Pen, kit: Kit, x: number, y: number, rx: number, ry: number) {
  pen.ball(kit.straws[2], x, y, rx + 0.026, ry + 0.026);
  pen.disc(deep(pen.look, kit.gap, 0.65), x, y, rx, ry);
  if (pen.pixel * rx < 9) return;
  const twists = 14;
  pen.lines(light(pen.look, kit.straws[2], 0.45), 0.012, Array.from({ length: twists }, (_, i): [Dot, Dot] => {
    const a = (i / twists) * TAU;
    return [[x + Math.cos(a) * (rx + 0.004), y + Math.sin(a) * (ry + 0.004)], [x + Math.cos(a + 0.2) * (rx + 0.026), y + Math.sin(a + 0.2) * (ry + 0.026)]];
  }));
}

// ── Birds ───────────────────────────────────────────────────────────────────

interface Stance {
  wings?: 'folded' | 'fan' | 'flight';
  /** She is brown and has the last word. */
  hen?: boolean;
  look?: 'open' | 'happy' | 'worried';
  /** Feet, if it stands */
  legs?: readonly [Dot, Dot];
  /** Drawn at the tip of the beak */
  beakful?: (pen: Pen) => void;
}

function drawFan(pen: Pen, color: string, tips: string, x: number, y: number, from: number, to: number, long: number, feathers = 7) {
  for (let i = 0; i < feathers; i++) {
    const a = mix(from, to, i / (feathers - 1));
    const far = long * (1 - Math.abs(i / (feathers - 1) - 0.55) * 0.35);
    const [ex, ey] = polar(x, y, far, a);
    const [nx, ny] = [-Math.sin(a) * long * 0.095, Math.cos(a) * long * 0.095];
    pen.blob(i % 2 ? color : deep(pen.look, color, 0.14), [[x, y], [mix(x, ex, 0.6) + nx, mix(y, ey, 0.6) + ny], [ex, ey], [mix(x, ex, 0.6) - nx, mix(y, ey, 0.6) - ny]], 0.018);
    pen.line(tips, 0.022, between([x, y], [ex, ey], 0.72), between([x, y], [ex, ey], 0.95));
  }
}

/** Looks to the right. Its feet are at (0, 0), and it is about one unit long. */
function drawBird(pen: Pen, kit: Kit, { wings = 'folded', hen = false, look: mood = 'open', legs, beakful }: Stance = {}) {
  const { look } = pen;
  const coat = hen ? kit.hen : kit.coat;
  const wing = hen ? deep(look, kit.hen, 0.3) : kit.wing;
  const tips = hen ? kit.cream : light(look, coat, 0.35);
  if (wings !== 'folded') drawFan(pen, deep(look, wing, 0.2), tips, 0, -0.5, wings === 'flight' ? -2.0 : -0.4, wings === 'flight' ? -1.05 : -1.15, 0.62);
  pen.poly(wing, [[-0.2, -0.32], [-0.64, -0.16], [-0.62, -0.05], [-0.52, -0.03], [-0.16, -0.16]]);
  pen.line(tips, 0.018, [-0.26, -0.24], [-0.56, -0.1]);
  for (const [x, y] of legs ?? []) {
    pen.line(kit.beak, 0.036, [x * 0.5, -0.16], [x, y]);
    pen.lines(kit.beak, 0.026, [-0.07, 0.03, 0.085].map((dx): [Dot, Dot] => [[x, y], [x + dx, y + 0.015]]));
  }
  pen.blob(coat, [[0.02, -0.76], [0.17, -0.82], [0.32, -0.73], [0.345, -0.57], [0.29, -0.4], [0.21, -0.2], [0.04, -0.1], [-0.17, -0.13], [-0.31, -0.27], [-0.24, -0.42], [-0.1, -0.58]]);
  pen.patch(light(look, coat, 0.5), [[0.26, -0.42], [0.18, -0.21], [0.03, -0.13], [-0.12, -0.16], [0.02, -0.26], [0.16, -0.4]]);
  if (hen) {
    pen.patch(kit.cream, [[0.08, -0.72], [0.2, -0.76], [0.3, -0.7], [0.2, -0.7]]);
    pen.lines(deep(look, coat, 0.35), 0.016, [[0.02, -0.68], [0.05, -0.56], [0.17, -0.36], [0.08, -0.3], [0.13, -0.24]].map(([x, y]): [Dot, Dot] => [[x, y], [x - 0.02, y + 0.06]]));
  } else pen.patch(kit.mask, [[0.11, -0.7], [0.22, -0.75], [0.33, -0.69], [0.35, -0.56], [0.27, -0.45], [0.18, -0.44], [0.12, -0.55]]);
  pen.poly(kit.beak, [[0.32, -0.7], [0.55, -0.59], [0.32, -0.52]]);
  pen.line(deep(look, kit.beak, 0.6), 0.016, [0.33, -0.6], [0.52, -0.59]);
  if (mood === 'happy') pen.arc(hen ? look.ink : kit.eye, 0.024, 0.215, -0.6, 0.038, Math.PI * 1.1, Math.PI * 1.9);
  else {
    pen.disc(hen ? look.pale : kit.eye, 0.215, -0.62, mood === 'worried' ? 0.055 : 0.046);
    pen.disc(look.ink, 0.222, mood === 'worried' ? -0.605 : -0.62, 0.025);
    pen.disc(look.pale, 0.23, -0.635, 0.01);
    if (mood === 'worried') pen.line(hen ? look.ink : kit.eye, 0.018, [0.14, -0.68], [0.23, -0.715]);
  }
  if (wings === 'folded') {
    pen.blob(wing, [[0.09, -0.46], [-0.06, -0.52], [-0.26, -0.36], [-0.46, -0.16], [-0.22, -0.2], [0.04, -0.25]]);
    pen.lines(tips, 0.018, [[[0.0, -0.44], [-0.22, -0.31]], [[0.03, -0.37], [-0.24, -0.25]], [[0.03, -0.3], [-0.16, -0.23]]]);
  } else drawFan(pen, wing, tips, -0.02, -0.44, wings === 'flight' ? -2.45 : -2.75, wings === 'flight' ? -1.5 : -2.0, 0.66);
  if (beakful) pen.at(0.52, -0.59, 1, beakful);
}

/** A long strand that trails from the beak */
const strand = (kit: Kit, long = 1, tone = 0) => (pen: Pen) => {
  pen.curve(deep(pen.look, kit.straws[tone], 0.6), 0.044, [[-0.02, 0], [-0.1, 0.16], [-0.42 * long, 0.2], [-0.8 * long, 0.42], [-1.25 * long, 0.36]]);
  pen.curve(kit.straws[tone], 0.026, [[0.1, -0.08], [0, 0], [-0.1, 0.16], [-0.42 * long, 0.2], [-0.8 * long, 0.42], [-1.25 * long, 0.36]]);
};

// ── Nests: each one hangs from (0, 0) ───────────────────────────────────────

type Nest = (pen: Pen, kit: Kit, rand: Rand, busy: (chance: number) => boolean) => void;
const BIRD = 0.44;

/** Stage one: a ring to stand in */
const ring: Nest = (pen, kit, rand) => {
  drawKnot(pen, kit);
  const loop = Array.from({ length: 13 }, (_, i): Dot => {
    const [x, y] = polar(0, 0.44, 0.29, -Math.PI / 2 + (i / 12) * TAU);
    return [x, y];
  });
  drawWoven(pen, kit, rand, loop, [0.042, 0.05, 0.055, 0.05, 0.042], { across: 22, loose: 1.6 });
  pen.at(-0.02, 0.69, BIRD, (own) => drawBird(own, kit, { legs: [[-0.08, 0], [0.1, 0]], beakful: strand(kit, 0.7) }));
};

/** Stage two: one half of the shell */
const halfShell: Nest = (pen, kit, rand) => {
  drawKnot(pen, kit);
  const loop = Array.from({ length: 13 }, (_, i): Dot => polar(0.02, 0.46, 0.3, -Math.PI / 2 - (i / 12) * TAU));
  pen.clip((c) => {
    c.ellipse(0.02, 0.46, 0.44, 0.36, 0, 0, TAU);
  }, () => drawWoven(pen, kit, rand, [[-0.12, 0.08], [-0.2, 0.3], [-0.2, 0.62], [-0.1, 0.84]], [0.1, 0.2, 0.2, 0.1], { across: 12, full: 0.93, loose: 0 }));
  drawWoven(pen, kit, rand, loop, [0.036, 0.044, 0.048, 0.044, 0.036], { across: 22, loose: 1.4 });
  pen.at(0.1, 0.72, BIRD, (own) => drawBird(own, kit, { legs: [[-0.06, 0], [0.1, 0]], look: 'happy', beakful: strand(kit, 0.35, 1) }), 0, true);
};

/** Stage three: a basket you can still see through */
const basket: Nest = (pen, kit, rand, busy) => {
  drawKnot(pen, kit);
  drawWoven(pen, kit, rand, [[0, 0.1], [0, 0.3], [0, 0.56], [0, 0.78], [0, 0.88]], [0.06, 0.2, 0.3, 0.26, 0.16], { across: 9, full: 0.7, loose: 2.4, domes: [0, 0.5] });
  pen.at(0.02, 0.62, BIRD * 0.86, (own) => drawBird(own, kit, { look: 'happy' }), -0.1);
  drawWoven(pen, kit, rand, [[0, 0.52], [0, 0.66], [0, 0.82], [0, 0.9]], [0.3, 0.29, 0.24, 0.14], { across: 9, full: 0.55, loose: 1, domes: [0, 0.5] });
  if (busy(0.8)) pen.at(0.5, 0.42, BIRD, (own) => drawBird(own, kit, { wings: 'flight', beakful: strand(kit, 0.9) }), -0.12, true);
};

/** Round, with a door at the side and a buyer who looks very closely */
const roundHouse: Nest = (pen, kit, rand, busy) => {
  drawKnot(pen, kit);
  drawWoven(pen, kit, rand, [[0, 0.1], [0, 0.28], [0, 0.54], [0, 0.78], [0, 0.88]], [0.06, 0.22, 0.31, 0.24, 0.13], { domes: [0, 0.5] });
  drawDoor(pen, kit, -0.07, 0.58, 0.115, 0.13);
  pen.at(-0.12, 0.79, BIRD * 0.8, (own) => {
    own.clip((c) => c.rect(-0.2, -0.98, 0.9, 0.74), () => drawBird(own, kit, { look: 'worried' }));
  }, 0, false);
  if (!busy(0.95)) return;
  pen.at(-0.46, 0.82, BIRD * 1.05, (own) => {
    own.limb(kit.wood, [[-0.3, 0.02], [0.75, 0.05]], [0.026, 0.02]);
    drawBird(own, kit, { hen: true, legs: [[-0.08, 0], [0.1, 0.01]] });
    // A magnifying glass
    own.line(kit.wood, 0.05, [0.38, -0.3], [0.5, -0.46]);
    own.stroke(kit.metal, 0.045, (c) => c.arc(0.6, -0.6, 0.15, 0, TAU));
    own.disc(withAlpha(own.look.pale, 0.35), 0.6, -0.6, 0.13);
  });
};

/** Long, with a tunnel to keep snakes out */
const longTunnel: Nest = (pen, kit, rand, busy) => {
  drawKnot(pen, kit);
  drawWoven(pen, kit, rand, [[0, 0.1], [0, 0.24], [0, 0.42], [0.01, 0.6], [0.03, 0.78], [0, 0.98]], [0.05, 0.18, 0.27, 0.19, 0.1, 0.115]);
  drawDoor(pen, kit, 0, 0.98, 0.09, 0.032);
  if (busy(0.95)) pen.at(0.03, 1.01, BIRD * 0.95, (own) => drawBird(own, kit, { wings: 'fan', look: 'happy', legs: [[-0.06, 0], [0.1, 0]] }), Math.PI - 0.12, true);
};

const bentTunnel: Nest = (pen, kit, rand, busy) => {
  drawKnot(pen, kit);
  drawWoven(pen, kit, rand, [[-0.02, 0.1], [-0.05, 0.27], [-0.08, 0.5], [0.04, 0.68], [0.22, 0.66], [0.32, 0.82], [0.32, 1.06]], [0.05, 0.18, 0.26, 0.23, 0.15, 0.1, 0.11]);
  drawDoor(pen, kit, 0.32, 1.06, 0.084, 0.03);
  if (busy(0.9)) {
    pen.at(-0.36, 0.95, BIRD, (own) => {
      drawBird(own, kit, { legs: [[-0.08, 0], [0.1, 0]], hen: true, look: 'happy' });
      // With a suitcase, ready to move in
      own.limb(kit.wood, [[-0.6, 0.03], [0.85, 0.05]], [0.026, 0.02]);
      own.box(kit.red, 0.36, -0.28, 0.42, 0.3, 0.04);
      own.stroke(kit.wood, 0.035, (c) => c.arc(0.57, -0.29, 0.08, Math.PI, TAU));
      own.lines(kit.cream, 0.03, [[[0.46, -0.27], [0.46, 0.01]], [[0.68, -0.27], [0.68, 0.01]]]);
    });
  }
};

/** Two floors and a balcony */
const twoFloors: Nest = (pen, kit, rand, busy) => {
  drawKnot(pen, kit);
  drawWoven(pen, kit, rand, [[0, 0.08], [0, 0.22], [0, 0.38], [0, 0.55], [0, 0.74], [0, 0.94], [0, 1.08]], [0.05, 0.19, 0.24, 0.13, 0.25, 0.27, 0.13], { domes: [0, 0.5] });
  for (const [k, y] of [0.36, 0.86].entries()) {
    drawDoor(pen, kit, k ? -0.04 : 0.03, y, 0.1, 0.105);
    if (busy(k ? 1 : 0.8)) pen.at(k ? -0.09 : 0.08, y + 0.18, BIRD * 0.74, (own) => own.clip((c) => c.rect(-0.2, -0.98, 0.9, 0.72), () => drawBird(own, kit, { hen: k === 1, look: k ? 'worried' : 'happy' })), 0, k === 0);
  }
  // Washing between the floors
  pen.curve(kit.wood, 0.012, [[0.2, 0.42], [0.4, 0.52], [0.58, 0.36]]);
  for (const [x, y, w] of [[0.27, 0.48, 0.07], [0.37, 0.515, 0.085], [0.47, 0.48, 0.06]]) pen.poly(x === 0.37 ? kit.cloth : kit.red, [[x, y], [x + w, y - 0.004], [x + w * 0.92, y + 0.12], [x + w * 0.1, y + 0.125]], 0.014);
};

/** Nearly done: the foreman wants another row */
const pear: Nest = (pen, kit, rand, busy) => {
  drawKnot(pen, kit);
  drawWoven(pen, kit, rand, [[0, 0.08], [0, 0.24], [-0.01, 0.44], [0, 0.68], [0.02, 0.88]], [0.045, 0.085, 0.17, 0.29, 0.24], { coiled: true, across: 10, loose: 1.4, domes: [0, 0.5] });
  drawDoor(pen, kit, 0.04, 0.74, 0.12, 0.13);
  if (busy(0.9)) pen.at(-0.3, 0.38, BIRD * 0.95, (own) => {
    drawBird(own, kit, { legs: [[0.08, 0.04], [0.24, 0.06]], beakful: strand(kit, 0.4) });
    own.blob(kit.red, [[-0.01, -0.73], [0.03, -0.9], [0.18, -0.96], [0.32, -0.88], [0.4, -0.74], [0.2, -0.79]]);
  });
};

/** The first try */
const firstTry: Nest = (pen, kit, rand, busy) => {
  drawKnot(pen, kit, 0.8);
  drawWoven(pen, kit, rand, [[0, 0.1], [0.06, 0.28], [-0.05, 0.46], [0.13, 0.62], [0.06, 0.86]], [0.04, 0.17, 0.27, 0.17, 0.2], { across: 7, full: 0.5, loose: 5 });
  for (const [x, y, s] of [[-0.28, 0.62, 1], [0.22, 0.82, -1], [0.02, 1.0, 1], [-0.12, 0.9, -1]]) {
    pen.curve(kit.straws[s > 0 ? 0 : 1], 0.02, [[x, y], [x + s * 0.07, y + 0.12], [x - s * 0.06, y + 0.24], [x + s * 0.04, y + 0.36]]);
  }
  // A plaster should hold it
  for (const a of [-0.6, 0.9]) pen.at(0.02, 0.47, 1, (own) => {
    own.box(kit.cream, -0.13, -0.036, 0.26, 0.072, 0.034, 0.014);
    own.flat(deep(own.look, kit.cream, 0.2), -0.04, -0.034, 0.08, 0.068, 0.008);
  }, a);
  if (busy(1)) pen.at(0.45, 0.82, BIRD, (own) => {
    own.limb(kit.wood, [[-0.5, 0.05], [0.7, 0.02]], [0.026, 0.02]);
    drawBird(own, kit, { legs: [[-0.08, 0.02], [0.1, 0.01]], look: 'worried', wings: 'fan' });
  }, 0, true);
};

/** One roof for forty families. It takes two places on the branch. */
const towerBlock: Nest = (pen, kit, rand, busy) => {
  const body: Dot[] = [[0, 0.0], [0, 0.22], [0.02, 0.5], [0, 0.82], [0, 1.0]];
  drawWoven(pen, { ...kit, straws: [kit.straws[2], kit.straws[1], kit.straws[2]] }, rand, body, [0.56, 0.74, 0.8, 0.7, 0.46], { across: 9, loose: 3, domes: [0.36, 0.42] });
  for (const x of [-0.38, -0.12, 0.16, 0.4]) pen.at(x, 0, 1.1, (own) => drawKnot(own, kit, 0.9));
  const doors: Dot[] = [[-0.42, 0.24], [-0.14, 0.22], [0.15, 0.24], [0.43, 0.25], [-0.56, 0.5], [-0.28, 0.5], [0, 0.5], [0.3, 0.51], [0.58, 0.5], [-0.42, 0.77], [-0.14, 0.79], [0.15, 0.78], [0.42, 0.76], [-0.15, 1.04], [0.15, 1.04]];
  for (const [i, [x, y]] of doors.entries()) {
    drawDoor(pen, kit, x, y, 0.085, 0.085);
    const [who, flip, mood] = rolls(rand, 3);
    if (busy(0.75 * (who + 0.35))) pen.at(x + (flip < 0.5 ? -1 : 1) * -0.045, y + 0.15, BIRD * 0.62, (own) => own.clip((c) => c.rect(-0.2, -0.98, 0.9, 0.74), () => drawBird(own, kit, { hen: who < 0.4, look: mood < 0.4 ? 'happy' : 'open' })), 0, flip >= 0.5);
    else if (i % 4 === 1) for (const dx of [-0.045, 0, 0.045]) {
      pen.line(kit.leaf, 0.012, [x + dx, y + 0.09], [x + dx * 1.3, y + 0.03]);
      pen.disc(kit.red, x + dx * 1.3, y + 0.02, 0.022);
    }
  }
  // A ladder between two floors
  for (const x of [-0.31, -0.23]) pen.line(kit.wood, 0.016, [x + 0.02, 0.4], [x, 0.7]);
  pen.lines(kit.wood, 0.013, [0.45, 0.52, 0.59, 0.66].map((y): [Dot, Dot] => [[-0.305 + (0.7 - y) * 0.06, y], [-0.225 + (0.7 - y) * 0.06, y]]));
};

const NESTS: readonly Nest[] = [longTunnel, ring, roundHouse, firstTry, twoFloors, halfShell, bentTunnel, basket, pear];
/** These have their visitors on the right, all others on the left. */
const RIGHT_HANDED: readonly Nest[] = [firstTry, twoFloors, basket];

/** A feathery twig with many small leaves */
function drawTwig(pen: Pen, kit: Kit, color: string) {
  pen.curve(kit.wood, 0.035, [[0, 0], [0.3, -0.08], [0.62, -0.02], [1, 0.1]]);
  for (let i = 0; i < 9; i++) {
    const t = 0.12 + i * 0.105;
    const [x, y] = [t, -Math.sin(t * 2.4) * 0.08 + t * t * 0.13];
    for (const s of [-1, 1]) pen.disc(s > 0 ? color : deep(pen.look, color, 0.2), x + 0.05, y + s * 0.105 * (1.15 - t * 0.5), 0.042, 0.1 * (1.15 - t * 0.5), s * -0.45);
  }
}

const PITCH = 0.655;

// scheme-mode: semantic — sky, grass, leaves and bark from the nearest palette hues, birds from the yellows and reds
export const weaverBirdVillages: PatternGenerator = {
  name: 'weaver-bird-villages',
  displayName: 'Weaver Bird Villages',
  description:
    'Weaver birds knot, pull and plait hanging nests from grass: round ones, long ones with a tunnel, a first try that falls apart, a tower block for forty families, and a buyer who inspects the door with a magnifying glass.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const nestSize = getParam(options, paramDefs, 'nestSize');
    const weaving = getParam(options, paramDefs, 'weaving');
    const neighbours = getParam(options, paramDefs, 'neighbours');
    // Nests shrink more slowly than the slider grows, so the weave stays visible. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.72 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;

    const look = lookOf(bg, fgColors);
    const { brights, ink, pale, night, single } = look;
    const place = forkPlaces(rand);
    const [skyRoll, shiftX, shiftY, start, stepRoll, wave] = rolls(place(0), 6);
    const skyHue = pick([205, 190, 350, 265], skyRoll);
    const green = nearestHue(brights, 120);
    const gold = nearestHue(brights, 45);
    const brown = lerpColor(nearestHue(brights, 38), nearestHue(brights, 14), 0.5);
    const sky = near(look, skyHue, night ? (single ? 0.05 : 0.17) : single ? 0.93 : 0.82);
    const haze = night ? lerpColor(sky, near(look, 30, 0.4), 0.35) : lerpColor(sky, near(look, 40, 0.9), 0.55);
    const far = lerpColor(haze, toned(look, green, night ? 0.36 : 0.55), 0.34);
    const wood = toned(look, brown, night ? 0.38 : 0.3);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.006);
    const seen = (x: number, y: number, reach: number) => Math.abs(x) < halfW + reach && Math.abs(y) < halfH + reach;

    const branchY = (row: number, x: number) => (row + shiftY) * PITCH + Math.sin(x * 2.1 + row * 2.7 + wave * TAU) * 0.022 + Math.sin(x * 5.3 + row) * 0.006;
    const step = [1, 2, 4, 5][Math.floor(stepRoll * 4)];
    const size = 0.415 * nestSize;
    const slot = 0.42 * mix(1, nestSize, 0.75);
    const rows = Math.ceil(halfH / PITCH) + 2;
    const slots = Math.ceil((halfW + 0.5) / slot) + 2;

    const kitOf = (a: number, b: number): Kit => {
      const dry = toned(look, lerpColor(gold, brown, 0.42), night ? 0.66 : 0.58);
      const fresh = toned(look, lerpColor(green, gold, 0.35), night ? 0.6 : 0.5);
      const mixed = lerpColor(dry, fresh, 0.5);
      return {
        straws: a < 0.4 ? [mixed, dry, dry] : a < 0.7 ? [fresh, mixed, dry] : [fresh, fresh, mixed],
        gap: deep(look, dry, single ? 0.72 : 0.6),
        fine: weaving,
        coat: b < 0.72 ? toned(look, nearestHue(brights, 48), night ? 0.82 : 0.72) : toned(look, nearestHue(brights, 8), night ? 0.62 : 0.5),
        mask: lerpColor(ink, brown, 0.05),
        wing: toned(look, lerpColor(ink, brown, 0.4), 0.26),
        cream: lerpColor(pale, gold, 0.06),
        hen: toned(look, lerpColor(brown, lerpColor(ink, pale, 0.5), 0.35), 0.62),
        beak: toned(look, lerpColor(ink, pale, 0.5), night ? 0.5 : 0.36),
        eye: near(look, 12, 0.6),
        red: near(look, 8, 0.44),
        cloth: toned(look, pick(brights, b), 0.55),
        cloth2: near(look, 215, 0.5),
        wood,
        leaf: toned(look, green, night ? 0.46 : 0.4),
        metal: near(look, 210, 0.62),
      };
    };
    const base = kitOf(0.5, 0.2);

    // ── Every stretch of air between two branches has its own savannah.
    for (let row = -rows; row <= rows; row++) {
      const top = (row + shiftY) * PITCH;
      if (!seen(0, top + PITCH / 2, PITCH / 2 + 0.1)) continue;
      const air = ctx.createLinearGradient(0, top, 0, top + PITCH);
      air.addColorStop(0, sky);
      air.addColorStop(1, haze);
      const span = (step2: number, y: (x: number) => number): Dot[] => Array.from({ length: Math.ceil((halfW * 2 + 0.2) / step2) + 1 }, (_, i) => [-halfW - 0.1 + i * step2, y(-halfW - 0.1 + i * step2)]);
      pen.form(air, (c) => traceStraight(c, [...span(0.12, (x) => branchY(row, x)), ...span(0.12, (x) => branchY(row + 1, x) + 0.005).reverse()]), 0);
      const land = (x: number) => top + PITCH - 0.085 + Math.sin(x * 1.3 + row * 1.9) * 0.02;
      // Flat-topped trees far away
      for (let i = -Math.ceil(halfW / 0.62) - 1; i <= halfW / 0.62 + 1; i++) {
        const [dx, big, lean, there] = rolls(place(1, row, i), 4);
        if (there < 0.25) continue;
        const [x, s] = [(i + dx) * 0.62, 0.11 + big * 0.09];
        const y = land(x) + 0.01;
        for (const a of [-0.5, -0.1, 0.35]) pen.line(far, 0.008, [x, y], [x + lean * 0.02, y - s * 0.45], [x + a * s * 1.3, y - s]);
        for (const [cx, cy, w] of [[-0.45, -1.02, 0.62], [0.4, -1.08, 0.7], [0, -1.2, 0.6]]) pen.disc(far, x + cx * s, y + cy * s, w * s, s * 0.17);
      }
      pen.form(far, (c) => traceStraight(c, [...span(0.12, land), ...span(0.12, (x) => branchY(row + 1, x) + 0.01).reverse()]), 0);
    }

    for (let row = -rows; row <= rows; row++) {
      if (!seen(0, (row + shiftY) * PITCH + 0.25, 0.42)) continue;
      const shift = (mod(row, 2) / 2 + shiftX) * slot;
      const slotX = (col: number) => col * slot - shift;
      const first = Math.floor((-halfW - 0.3) / 0.09);
      const count = Math.ceil((halfW + 0.3) / 0.09) - first;
      const bough = Array.from({ length: count + 1 }, (_, i): Dot => [(first + i) * 0.09, branchY(row, (first + i) * 0.09)]);
      // Visitors keep to one side along a branch, so they never share a perch.
      const flipped = rolls(place(8, row), 1)[0] < 0.5;
      const girthAt = (x: number) => 0.0135 + Math.sin(x * 6 + row) * 0.002;

      for (let col = -slots; col <= slots; col++) for (const half of [0, 1]) {
        const [dx, turn, flip, big, fall] = rolls(place(2, row, col, half), 5);
        const x = slotX(col) + slot * (0.32 + half * 0.36) + (dx - 0.5) * 0.06;
        if (!seen(x, branchY(row, x), 0.2)) continue;
        pen.at(x, branchY(row, x), 0.11 + big * 0.05, (own) => drawTwig(own, base, half ? base.leaf : light(look, base.leaf, 0.16)), (fall < 0.62 ? -0.75 : 0.35) + (turn - 0.5) * 0.7, flip < 0.5);
      }
      const thorns: [Dot, Dot][] = [];
      for (let i = first; i < first + count; i++) {
        const [a, b] = rolls(place(3, row, i), 2);
        const x = (i + a) * 0.09;
        const s = b < 0.5 ? -1 : 1;
        for (const d of [-1, 1]) thorns.push([[x, branchY(row, x)], [x + d * 0.013, branchY(row, x) + s * 0.034]]);
      }
      pen.lines(light(look, wood, 0.5), 0.0045, thorns);
      pen.limb(wood, bough, bough.map(([x]) => girthAt(x)));
      pen.curve(light(look, wood, 0.28), 0.004, bough.map(([x, y]): Dot => [x, y - 0.006]));

      for (let col = -slots; col <= slots; col++) {
        const x = slotX(col);
        if (!seen(x, 0, 0.62)) continue;
        const [a, b, sway, tie] = rolls(place(4, row, col), 4);
        const [visit, kind, lift, tone] = rolls(place(6, row, col), 4);
        const kit = kitOf(a, b);
        // A tower block takes the place of two nests.
        const isBlock = (c2: number) => mod(c2 + row * 4 + Math.floor(start * 9), 9) === 3;
        if (isBlock(col - 1)) continue;
        const at = isBlock(col) ? x + slot / 2 : x + (sway - 0.5) * 0.03;
        const nest = isBlock(col) ? towerBlock : NESTS[mod(Math.floor(start * 9) + col * step + row * 4, NESTS.length)];
        const chances = place(5, row, col);
        const drop = isBlock(col) ? 0 : tie * 0.03;
        if (drop > 0) pen.limb(kit.straws[2], [[at, branchY(row, at)], [at, branchY(row, at) + drop + 0.02]], [0.007, 0.007], 0.004);
        pen.at(at, branchY(row, at) + drop, size, (own) => nest(own, kit, place(7, row, col), (chance) => chances() < chance * mix(0.35, 1.25, neighbours)), isBlock(col) ? 0 : (sway - 0.5) * 0.1, !isBlock(col) && flipped !== RIGHT_HANDED.includes(nest), 0.018);
        // Guests on the branch
        const seat = x + slot * 0.5;
        if (visit < neighbours * 0.6 && !isBlock(col)) pen.at(seat, branchY(row, seat) - 0.012, size * BIRD * 0.92, (own) => drawBird(own, kitOf(a, tone), { legs: [[-0.08, 0], [0.1, 0]], hen: kind < 0.4, look: lift < 0.5 ? 'happy' : 'open', beakful: kind > 0.55 ? strand(kit, 0.6) : undefined }), 0, tone < 0.5, 0.036);
      }
    }
  },
};
