import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'birdSize', label: 'Bird Size', type: 'slider', min: 0.8, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'vineGrowth', label: 'Vine Growth', type: 'slider', min: 0.3, max: 1, step: 0.01, defaultValue: 0.7 },
  { key: 'blossom', label: 'Blossom', type: 'slider', min: 0.3, max: 1, step: 0.01, defaultValue: 0.75 },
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

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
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

/** One kind of hummingbird: back, throat, belly, tail and the length and bend of its beak */
interface Kind {
  back: string;
  throat: string;
  belly: string;
  tail: string;
  wing: string;
  beak: number;
  bend: number;
  /** Shape of the tail */
  train: 'fan' | 'fork' | 'long' | 'rackets';
  crest: boolean;
}
type Mood = 'open' | 'happy' | 'cross';
interface Garden {
  stem: string;
  leaf: string;
  leaf2: string;
  petal: string;
  mouth: string;
  gold: string;
  cream: string;
  dark: string;
  nest: string;
  red: string;
}

/** Wings beat too fast to see: a fan of soft feathers that fade towards their tips */
function drawWing(pen: Pen, color: string, x: number, y: number, from: number, to: number, long: number, strength: number) {
  const { ctx, look } = pen;
  const feathers = pen.pixel > 40 ? 9 : 6;
  // Where the wing was a moment ago
  const sweep = ctx.createRadialGradient(x, y, long * 0.1, x, y, long * 1.02);
  sweep.addColorStop(0, withAlpha(color, 0.2 * strength));
  sweep.addColorStop(0.75, withAlpha(color, 0.13 * strength));
  sweep.addColorStop(1, withAlpha(color, 0));
  pen.form(sweep, (c) => {
    c.moveTo(x, y);
    c.arc(x, y, long, Math.min(from, to) - 0.22, Math.max(from, to) + 0.22);
    c.closePath();
  }, 0);
  for (let i = 0; i < feathers; i++) {
    const t = i / (feathers - 1);
    const a = mix(from, to, t);
    const far = long * (0.66 + 0.34 * Math.sin((0.25 + t * 0.6) * Math.PI));
    const [ex, ey] = polar(x, y, far, a);
    const wide = (long * 0.5) / feathers;
    const tone = i % 2 ? color : light(look, color, 0.3);
    const [nx, ny] = [-Math.sin(a) * wide, Math.cos(a) * wide];
    const fade = ctx.createLinearGradient(x, y, ex, ey);
    fade.addColorStop(0, withAlpha(deep(look, tone, 0.3), 0.95 * strength));
    fade.addColorStop(0.6, withAlpha(tone, 0.8 * strength));
    fade.addColorStop(1, withAlpha(light(look, tone, 0.35), 0.12));
    pen.patch(fade, [[x, y], [mix(x, ex, 0.55) + nx, mix(y, ey, 0.55) + ny], [ex, ey], [mix(x, ex, 0.55) - nx, mix(y, ey, 0.55) - ny]]);
  }
}

/** The tip of the beak is at (0, 0), the bird hangs in the air to the left of it. About one unit from beak to tail. */
function drawHummingbird(pen: Pen, garden: Garden, kind: Kind, { beat, mood, watch }: { beat: number; mood: Mood; watch: boolean }) {
  const { look, ctx } = pen;
  const { back, throat, belly, tail, wing, beak, bend, train, crest } = kind;
  // Head centre
  const hx = -beak - 0.12;
  const hy = bend * 0.5 + 0.015;
  const shoulder: Dot = [hx - 0.14, hy + 0.13];
  drawWing(pen, wing, shoulder[0] + 0.03, shoulder[1] - 0.02, -1.15 + beat * 0.5, -2.05 + beat * 0.5, 0.5, 0.7);
  // Tail
  const [tx, ty] = [hx - 0.3, hy + 0.5];
  const feather = (angle: number, far: number, w: number, color: string) => {
    const [ex, ey] = polar(tx, ty, far, angle);
    const [nx, ny] = [-Math.sin(angle) * w, Math.cos(angle) * w];
    pen.blob(color, [[tx, ty], [mix(tx, ex, 0.6) + nx, mix(ty, ey, 0.6) + ny], [ex + nx * 0.4, ey + ny * 0.4], [ex - nx * 0.4, ey - ny * 0.4], [mix(tx, ex, 0.6) - nx, mix(ty, ey, 0.6) - ny]], 0.014);
  };
  const down = 1.95;
  if (train === 'fan') for (const [i, a] of [-0.5, 0.5, -0.25, 0.25, 0].entries()) feather(down + a, 0.27 - Math.abs(a) * 0.06, 0.036, i % 2 ? tail : deep(look, tail, 0.22));
  else if (train === 'fork') for (const a of [-0.34, 0.3, -0.16, 0.14]) feather(down + a, 0.22 + Math.abs(a) * 0.55, 0.032, Math.abs(a) > 0.2 ? tail : deep(look, tail, 0.25));
  else if (train === 'long') {
    for (const [k, a] of [0.22, -0.02].entries()) pen.limb(k ? tail : deep(look, tail, 0.25), [[tx, ty], polar(tx, ty, 0.24, down + a), polar(tx, ty, 0.5, down + a * 0.4 + 0.12), polar(tx, ty, 0.72, down - a * 0.5)], [0.022, 0.03, 0.028, 0.012], 0.014);
    feather(down + 0.1, 0.2, 0.04, deep(look, tail, 0.3));
  } else {
    for (const a of [-0.42, 0.4]) {
      const end = polar(tx, ty, 0.52, down + a);
      pen.curve(deep(look, tail, 0.4), 0.014, [[tx, ty], polar(tx, ty, 0.26, down + a * 1.5), end]);
      pen.ball(tail, ...end, 0.055, 0.042, down + a, 0.014);
      pen.disc(light(look, tail, 0.5), ...end, 0.024, 0.018, down + a);
    }
    feather(down, 0.17, 0.045, deep(look, tail, 0.25));
  }
  // Body: head and belly in one bow
  const outline: Dot[] = [[hx + 0.115, hy + 0.0], [hx + 0.08, hy - 0.085], [hx - 0.01, hy - 0.118], [hx - 0.1, hy - 0.07], [hx - 0.19, hy + 0.05], [hx - 0.29, hy + 0.23], [hx - 0.345, hy + 0.46], [hx - 0.31, hy + 0.55], [hx - 0.24, hy + 0.52], [hx - 0.1, hy + 0.38], [hx - 0.005, hy + 0.23], [hx + 0.03, hy + 0.12], [hx + 0.095, hy + 0.055]];
  if (crest) for (const [dx, dy] of [[-0.12, -0.23], [-0.17, -0.17], [-0.05, -0.25]]) pen.blob(throat, [[hx - 0.05, hy - 0.1], [hx + dx * 0.8 - 0.015, hy + dy * 0.7], [hx + dx, hy + dy], [hx + dx * 0.7 + 0.03, hy + dy * 0.75], [hx + 0.02, hy - 0.11]], 0.012);
  pen.curve(garden.dark, 0.036, [[hx + 0.08, hy - 0.004], [-beak * 0.5, (hy - 0.01) * 0.5 - bend * 0.12], [0, 0]]);
  pen.blob(back, outline);
  pen.clip((c) => traceSmooth(c, outline), () => {
    pen.patch(belly, [[hx + 0.08, hy + 0.05], [hx - 0.02, hy + 0.13], [hx - 0.1, hy + 0.26], [hx - 0.2, hy + 0.42], [hx - 0.3, hy + 0.56], [hx - 0.1, hy + 0.5], [hx + 0.1, hy + 0.3]]);
    // Green shine on the back
    pen.curve(withAlpha(light(look, back, 0.6), 0.8), 0.022, [[hx - 0.05, hy - 0.085], [hx - 0.155, hy + 0.04], [hx - 0.255, hy + 0.23]]);
    if (pen.pixel > 90) {
      const scales = Array.from({ length: 11 }, (_, i): Dot => [hx - 0.115 - i * 0.017 + (i % 3) * 0.035, hy + 0.07 + i * 0.037]);
      for (const [x, y] of scales) pen.arc(withAlpha(deep(look, back, 0.45), 0.7), 0.011, x, y, 0.022, 0.6, 2.9);
    }
    // The throat shines like small mirrors.
    const glow = ctx.createLinearGradient(hx + 0.1, hy, hx - 0.08, hy + 0.2);
    glow.addColorStop(0, light(look, throat, 0.25));
    glow.addColorStop(0.55, throat);
    glow.addColorStop(1, deep(look, throat, 0.4));
    pen.patch(glow, [[hx + 0.115, hy + 0.01], [hx + 0.03, hy + 0.02], [hx - 0.045, hy + 0.05], [hx - 0.105, hy + 0.13], [hx - 0.06, hy + 0.2], [hx + 0.02, hy + 0.17], [hx + 0.09, hy + 0.07]]);
    if (pen.pixel > 70) for (let row = 0; row < 4; row++) for (let i = 0; i < 5 - (row % 2); i++) {
      const [x, y] = [hx + 0.066 - row * 0.034 - i * 0.012 + (i % 2) * 0.004 - 0.012, hy + 0.04 + i * 0.03 - row * 0.002 + row * 0.012];
      pen.arc(withAlpha(light(look, throat, 0.75), 0.75), 0.009, x, y, 0.014, 0.2, 2.6);
    }
  });
  // Eye
  const [ex, ey] = [hx + 0.02, hy - 0.03];
  pen.disc(light(look, back, 0.65), ex - 0.006, ey, 0.04, 0.036);
  if (mood === 'happy') pen.arc(look.ink, 0.015, ex, ey + 0.012, 0.022, Math.PI * 1.08, Math.PI * 1.92);
  else {
    pen.disc(look.ink, ex, ey, 0.027);
    pen.disc(look.pale, ex + 0.009, ey - 0.01, 0.0095);
    if (mood === 'cross') pen.line(look.ink, 0.016, [ex - 0.035, ey - 0.042], [ex + 0.03, ey - 0.02]);
  }
  drawWing(pen, wing, ...shoulder, -1.55 + beat * 0.55, -2.75 + beat * 0.55, 0.56, 1);
  if (!watch) {
    // Tiny feet
    for (const x of [0.13, 0.17]) pen.lines(garden.dark, 0.012, [[[hx - x, hy + 0.43 + (x - 0.13) * 0.8], [hx - x + 0.03, hy + 0.485 + (x - 0.13)]], [[hx - x + 0.03, hy + 0.485 + (x - 0.13)], [hx - x + 0.055, hy + 0.48 + (x - 0.13)]]]);
    return;
  }
  // How long can one drink of nectar take?
  const [wx, wy] = [hx + 0.13, hy + 0.37];
  pen.curve(garden.gold, 0.014, [[hx - 0.06, hy + 0.33], [hx + 0.03, hy + 0.41], [wx, wy]]);
  pen.ball(garden.gold, wx, wy, 0.082, 0.082, 0, 0.014);
  pen.disc(garden.cream, wx, wy, 0.058);
  pen.box(garden.gold, wx - 0.016, wy - 0.108, 0.032, 0.03, 0.008, 0.01);
  pen.line(garden.dark, 0.012, [wx, wy - 0.04], [wx, wy], [wx + 0.028, wy + 0.012]);
}

/** A trumpet flower. The throat of the flower is at (0, 0) and opens to the left; age runs from bud (0) to full bloom (1). */
function drawTrumpet(pen: Pen, garden: Garden, color: string, age: number) {
  const { look } = pen;
  const dark = deep(look, color, 0.3);
  if (age < 0.4) {
    // Buds stay closed and are still small.
    const s = 0.45 + age;
    pen.at(0.62, 0, s, (bud) => {
      bud.blob(color, [[0.3, -0.05], [-0.2, -0.14], [-0.62, -0.17], [-0.82, 0], [-0.62, 0.17], [-0.2, 0.14], [0.3, 0.05]], 0.05);
      bud.line(dark, 0.04, [-0.7, -0.03], [0.1, 0]);
      bud.blob(garden.leaf, [[0.38, -0.08], [0, -0.17], [-0.12, 0], [0, 0.17], [0.38, 0.08]], 0.05);
    });
    return;
  }
  const open = 0.24 + 0.16 * age;
  // Petals behind the mouth
  for (const [y, s] of [[-open * 1.15, 1], [open * 1.15, 0.94]]) pen.blob(light(look, color, 0.16), [[0.08, y * 0.4], [-0.14, y * 1.15], [-0.05, y * 1.62 * s], [0.13, y * 1.4 * s], [0.18, y * 0.7]], 0.03);
  pen.blob(color, [[0, -open], [0.14, -open * 0.72], [0.42, -0.13], [0.86, -0.075], [1.06, -0.045], [1.06, 0.045], [0.86, 0.075], [0.42, 0.13], [0.14, open * 0.72], [0, open]], 0.035);
  if (pen.pixel > 18) {
    pen.curve(light(look, color, 0.42), 0.035, [[0.1, -open * 0.5], [0.42, -0.06], [0.88, -0.03]]);
    pen.curve(dark, 0.024, [[0.1, open * 0.5], [0.42, 0.065], [0.88, 0.035]]);
  }
  // The rim turns outwards
  pen.blob(light(look, color, 0.1), [[0.03, -open * 1.05], [-0.16, -open * 0.72], [-0.13, -open * 0.36], [-0.24, 0], [-0.13, open * 0.36], [-0.16, open * 0.72], [0.03, open * 1.05], [0.13, open * 0.55], [0.15, 0], [0.13, -open * 0.55]], 0.03);
  pen.disc(garden.mouth, 0.02, 0, 0.075, open * 0.66);
  for (const y of [-0.05, 0.03]) {
    pen.line(garden.cream, 0.022, [0.05, y], [-0.13, y * 2.2]);
    pen.disc(garden.gold, -0.14, y * 2.2, 0.036);
  }
  pen.blob(garden.leaf, [[1.16, -0.05], [0.92, -0.125], [0.8, -0.03], [0.8, 0.03], [0.92, 0.125], [1.16, 0.05]], 0.03);
}

const LEAFLET: readonly Dot[] = [[0, 0], [0.3, -0.24], [0.55, -0.25], [0.74, -0.15], [1.08, 0], [0.74, 0.15], [0.55, 0.25], [0.3, 0.24]];
/** Leaves of the trumpet vine: pairs of small toothed leaves on one stalk */
function drawSpray(pen: Pen, garden: Garden, color: string, pairs: number) {
  const { look } = pen;
  const leaves = Array.from({ length: pairs * 2 + 1 }, (_, i) => {
    const s = i === pairs * 2 ? 0 : i % 2 ? 1 : -1;
    const t = s ? (Math.floor(i / 2) + 0.75) / (pairs + 0.55) : 1;
    const [x, y, a, k] = [t, -Math.sin(t * Math.PI) * 0.05 + t * 0.03, s * 1.05, 0.4 * (1 - Math.abs(t - 0.45) * 0.4)];
    return { s, on: (u: number, v: number): Dot => [x + (u * Math.cos(a) - v * Math.sin(a)) * k, y + (u * Math.sin(a) + v * Math.cos(a)) * k] };
  });
  pen.curve(garden.stem, 0.032, [[0, 0], [0.5, -0.05], [1, 0.03]]);
  // A frame can hold thousands of leaves, so all of one tone share a path and the rim is a larger leaf, not a stroke.
  const trace = pen.pixel > 40 ? traceSmooth : traceStraight;
  const margin = Math.max(0.025, 1.3 / pen.pixel);
  const rim = LEAFLET.map(([u, v]): Dot => [u + Math.sign(u - 0.5) * margin * (v ? 0.4 : 1.4), v + Math.sign(v) * margin]);
  for (const upper of [false, true]) {
    const tone = upper ? color : deep(look, color, 0.14);
    for (const [paint, shape] of [[deep(look, tone, 0.72), rim], [tone, LEAFLET]] as const) pen.form(paint, (c) => {
      for (const { s, on } of leaves) if (s < 0 === upper) trace(c, shape.map(([u, v]) => on(u, v)));
    }, 0);
  }
  if (pen.pixel > 24) pen.lines(light(look, color, 0.35), 0.014, leaves.map(({ on }): [Dot, Dot] => [on(0.08, 0), on(0.92, 0)]));
  if (pen.pixel > 65) pen.lines(light(look, color, 0.25), 0.009, leaves.flatMap(({ on }) => [0.3, 0.5, 0.68].flatMap((u) => [-1, 1].map((d): [Dot, Dot] => [on(u, 0), on(u + 0.12, d * 0.14)]))));
}

/** A nest as small as a thimble, with two beaks in it */
function drawNest(pen: Pen, garden: Garden, kind: Kind, rand: Rand) {
  const { look } = pen;
  for (const [x, turn, open] of [[-0.15, -0.4, true], [0.16, 0.24, false]] as const) pen.at(x, -0.28, 1, (chick) => {
    chick.ball(deep(look, kind.back, 0.1), 0, 0, 0.17, 0.16, 0, 0.035);
    if (open) for (const a of [-0.24, 0.24]) chick.poly(garden.gold, [[-0.05, -0.1], [Math.sin(a) * 0.42, -0.42], [0.05, -0.1]], 0.025);
    else chick.poly(garden.gold, [[-0.045, -0.12], [0, -0.44], [0.045, -0.12]], 0.025);
    chick.disc(look.ink, -0.07, -0.02, 0.028);
    chick.disc(look.ink, 0.07, -0.02, 0.028);
  }, turn);
  pen.form(garden.nest, (c) => {
    c.moveTo(-0.46, -0.26);
    c.bezierCurveTo(-0.5, 0.2, -0.24, 0.42, 0, 0.42);
    c.bezierCurveTo(0.24, 0.42, 0.5, 0.2, 0.46, -0.26);
    c.quadraticCurveTo(0, -0.1, -0.46, -0.26);
  }, 0.05);
  const threads: [Dot, Dot][] = Array.from({ length: 16 }, () => {
    const [a, b, c] = rolls(rand, 3);
    const [x, y] = [(a - 0.5) * 0.7, -0.08 + b * 0.38];
    return [[x, y], [x + 0.13, y + (c - 0.5) * 0.14]];
  });
  pen.lines(light(look, garden.nest, 0.4), 0.026, threads.slice(0, 9));
  pen.lines(garden.leaf, 0.026, threads.slice(9));
}

/** It has a straw, and all the time in the world. */
function drawSnail(pen: Pen, garden: Garden, shell: string) {
  const { look } = pen;
  const skin = lerpColor(garden.nest, look.pale, 0.35);
  for (const [x, y] of [[0.5, -0.62], [0.66, -0.56]]) {
    pen.line(deep(look, skin, 0.6), 0.075, [0.5, -0.3], [x, y]);
    pen.line(skin, 0.045, [0.5, -0.3], [x, y]);
    pen.ball(look.pale, x, y - 0.03, 0.06, 0.06, 0, 0.025);
    pen.disc(look.ink, x + 0.015, y - 0.03, 0.028);
  }
  pen.blob(skin, [[-0.72, 0], [-0.3, -0.13], [0.2, -0.13], [0.38, -0.36], [0.56, -0.4], [0.66, -0.26], [0.56, -0.06], [0.4, 0.02], [-0.2, 0.03]], 0.04);
  pen.ball(shell, -0.1, -0.34, 0.36, 0.34, 0, 0.045);
  const spiral = Array.from({ length: 22 }, (_, i): Dot => polar(-0.1, -0.34, 0.29 * (1 - i / 23), i * 0.62));
  pen.curve(deep(look, shell, 0.45), 0.045, spiral);
  pen.curve(light(look, shell, 0.5), 0.03, [[-0.36, -0.42], [-0.26, -0.58], [-0.08, -0.62]]);
  pen.arc(look.ink, 0.025, 0.56, -0.24, 0.05, 0.4, 2.4);
  // The straw
  pen.line(deep(look, garden.red, 0.5), 0.075, [0.62, -0.2], [0.9, -0.34], [1.2, -0.72]);
  pen.line(garden.cream, 0.048, [0.62, -0.2], [0.9, -0.34], [1.2, -0.72]);
  pen.lines(garden.red, 0.048, [0.15, 0.45, 0.75].map((t): [Dot, Dot] => [between([0.9, -0.34], [1.2, -0.72], t), between([0.9, -0.34], [1.2, -0.72], t + 0.12)]));
}

// ── The vine: one rule for every order of branch ────────────────────────────

interface Shoot {
  points: Dot[];
  order: number;
  girth: number;
}
interface Growth {
  shoots: Shoot[];
  leaves: { x: number; y: number; a: number; size: number; tone: number }[];
  flowers: { x: number; y: number; a: number; age: number; size: number }[];
  tendrils: Dot[][];
}

/**
 * A shoot bends a little at every node. Each node carries a leaf on one side and, on the other, a new shoot that
 * follows the same rule, a tendril or a truss of flowers. Every order is shorter and thinner than the one before.
 */
function grow(growth: Growth, rand: Rand, x: number, y: number, heading: number, long: number, order: number, side: number, limits: { orders: number; blossom: number }) {
  const nodes = [5, 4, 3][order - 1] ?? 3;
  const points: Dot[] = [[x, y]];
  let [px, py, a] = [x, y, heading];
  const [bend] = rolls(rand, 1);
  for (let i = 0; i < nodes; i++) {
    const [wobble, chance, tone, kind] = rolls(rand, 4);
    const child = forkRand(rand);
    a += side * (0.17 + bend * 0.13) + (wobble - 0.5) * 0.28;
    const step = (long / nodes) * (1.12 - (i / nodes) * 0.3);
    px += Math.cos(a) * step;
    py += Math.sin(a) * step;
    points.push([px, py]);
    const way = i % 2 ? 1 : -1;
    growth.leaves.push({ x: px, y: py, a: a + way * mix(0.9, 1.25, tone), size: [0.15, 0.125, 0.1][order - 1] ?? 0.1, tone });
    if (i === nodes - 1) continue;
    if (order < limits.orders && chance < 0.72) grow(growth, child, px, py, a - way * mix(0.75, 1.05, kind), long * mix(0.5, 0.62, tone), order + 1, way, limits);
    else if (chance > 0.62) growth.tendrils.push(curl(px, py, a - way * 0.8, 0.075 + kind * 0.03, -way));
  }
  // Every shoot ends in flowers of all ages, or in a tendril that still looks for something to hold.
  const [ends] = rolls(rand, 1);
  if (ends < limits.blossom) for (const [k, turn] of [-0.72, 0.05, 0.74].entries()) growth.flowers.push({ x: px, y: py, a: a + turn, age: [0.62, 1, 0.16][(k + Math.floor(bend * 3)) % 3], size: 0.082 });
  else growth.tendrils.push(curl(px, py, a, 0.1, side));
  growth.shoots.push({ points, order, girth: [0.0075, 0.005, 0.0036][order - 1] ?? 0.0036 });
}

function curl(x: number, y: number, a: number, size: number, side: number): Dot[] {
  const start = polar(x, y, size * 0.9, a);
  const centre = polar(start[0], start[1], size * 0.42, a + side * 0.9);
  const from = Math.atan2(start[1] - centre[1], start[0] - centre[0]);
  return [[x, y], polar(x, y, size * 0.45, a - side * 0.2), ...Array.from({ length: 10 }, (_, i) => polar(centre[0], centre[1], size * 0.42 * (1 - i / 11), from + side * i * 0.95))];
}

// scheme-mode: semantic — leaves from the greens, trumpets from the warm colours, birds shine in all of them
export const hummingbirdTrumpetVines: PatternGenerator = {
  name: 'hummingbird-trumpet-vines',
  displayName: 'Hummingbird Trumpet Vines',
  description:
    'Hummingbirds with shining throats and blurred wings hover at trumpet flowers on vines that branch, curl and send out tendrils. There are nests as small as thimbles, a queue at the best flower and a snail with a straw.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const vineGrowth = getParam(options, paramDefs, 'vineGrowth');
    const blossom = getParam(options, paramDefs, 'blossom');
    // Birds shrink more slowly than the slider grows, so beaks and throats stay visible. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;

    const look = lookOf(bg, fgColors);
    const { brights, night, single, ink, pale } = look;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, start, tint, wave] = rolls(place(0), 5);
    const greenHue = nearestHue(brights, 135);
    const ground = night ? lerpColor(ink, toned(look, tint < 0.5 ? greenHue : nearestHue(brights, 220), 0.3), 0.32) : lerpColor(bg, pick([greenHue, nearestHue(brights, 200), nearestHue(brights, 45)], tint), 0.14);
    const showy = withoutColor(brights, greenHue);
    // Without hues to tell them apart, the vines step back and the birds come forward.
    const quiet = fewHues(look);
    const green = quiet ? (night ? 0.36 : 0.72) : night ? 0.54 : 0.42;
    const warm = nearestHue(showy, 12);
    const gardenOf = (petal: string): Garden => ({
      stem: toned(look, lerpColor(greenHue, nearestHue(brights, 30), 0.3), quiet ? green - 0.06 : night ? 0.5 : 0.3),
      leaf: toned(look, greenHue, green),
      leaf2: toned(look, lerpColor(greenHue, nearestHue(brights, 50), 0.4), green + (quiet ? 0.05 : 0.1)),
      petal,
      mouth: deep(look, petal, 0.62),
      gold: near(look, 45, 0.76),
      cream: lerpColor(pale, nearestHue(brights, 45), 0.05),
      dark: lerpColor(ink, pale, night ? 0.22 : 0.05),
      nest: toned(look, lerpColor(nearestHue(brights, 38), lerpColor(ink, pale, 0.5), 0.4), 0.58),
      red: near(look, 6, 0.48),
    });
    const petals = quiet ? (night ? [0.62, 0.72, 0.56] : [0.5, 0.42, 0.56]).map((level) => toned(look, warm, level)) : [toned(look, warm, night ? 0.62 : 0.5), toned(look, nearestHue(showy, 40), 0.68), toned(look, pick(showy, start), night ? 0.64 : 0.54)];
    const garden = gardenOf(petals[0]);
    const shine = (hue: number, level: number) => near(look, hue, quiet ? (night ? 0.55 + level * 0.5 : level * 0.8 - 0.12) : level);
    const wing = night ? light(look, near(look, 210, 0.6), 0.3) : lerpColor(near(look, 220, 0.42), ink, 0.12);
    const kinds: readonly Kind[] = [
      { back: shine(150, 0.42), throat: shine(5, 0.5), belly: garden.cream, tail: shine(150, 0.3), wing, beak: 0.3, bend: 0, train: 'fan', crest: false },
      { back: shine(215, 0.4), throat: shine(280, 0.5), belly: shine(190, 0.7), tail: shine(215, 0.3), wing, beak: 0.27, bend: 0.03, train: 'fork', crest: false },
      { back: shine(125, 0.48), throat: shine(45, 0.74), belly: shine(120, 0.68), tail: shine(280, 0.42), wing, beak: 0.32, bend: 0.075, train: 'long', crest: false },
      { back: shine(28, 0.5), throat: shine(12, 0.62), belly: garden.cream, tail: shine(20, 0.36), wing, beak: 0.25, bend: 0, train: 'fan', crest: true },
      { back: shine(285, 0.42), throat: shine(165, 0.62), belly: shine(290, 0.72), tail: shine(220, 0.46), wing, beak: 0.3, bend: 0.055, train: 'rackets', crest: false },
      { back: shine(190, 0.44), throat: shine(340, 0.58), belly: garden.cream, tail: shine(340, 0.4), wing, beak: 0.42, bend: 0, train: 'fork', crest: true },
    ];

    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.004);
    const seen = (x: number, y: number, reach: number) => Math.abs(x) < halfW + reach && Math.abs(y) < halfH + reach;

    // ── Soft shapes of a garden far behind
    const haze = lerpColor(ground, toned(look, greenHue, night ? 0.36 : 0.6), night ? 0.3 : 0.24);
    for (let j = -Math.ceil(halfH / 0.42) - 1; j <= halfH / 0.42 + 1; j++) for (let i = -Math.ceil(halfW / 0.5) - 1; i <= halfW / 0.5 + 1; i++) {
      const [dx, dy, turn, size, tone] = rolls(place(1, i, j), 5);
      const [x, y] = [(i + dx) * 0.5, (j + dy) * 0.42];
      if (!seen(x, y, 0.3)) continue;
      pen.at(x, y, 0.2 + size * 0.14, (own) => own.patch(lerpColor(haze, ground, tone * 0.6), [[0, 0], [0.3, -0.24], [0.7, -0.2], [1.1, 0], [0.7, 0.2], [0.3, 0.24]]), turn * TAU);
    }

    // ── Vines climb in columns. Between two of them there is air for the birds.
    const COLUMN = 0.62;
    const ROW = 0.5;
    const cols = Math.ceil(halfW / COLUMN) + 2;
    const rows = Math.ceil(halfH / ROW) + 2;
    const stemX = (col: number, y: number) => (col + shiftX) * COLUMN + Math.sin(y * 2.6 + col * 1.9 + wave * TAU) * 0.055 + Math.sin(y * 6.1 + col) * 0.014;
    const orders = vineGrowth > 0.62 ? 3 : 2;

    interface Bloom {
      x: number;
      y: number;
      a: number;
      petal: string;
      col: number;
      row: number;
    }
    const stage: Bloom[] = [];
    for (let col = -cols; col <= cols; col++) {
      if (!seen((col + shiftX) * COLUMN, 0, 0.75)) continue;
      const growth: Growth = { shoots: [], leaves: [], flowers: [], tendrils: [] };
      const blooms: Bloom[] = [];
      for (let row = -rows; row <= rows; row++) {
        const own = place(2, col, row);
        const [dy, rise, petalRoll, ageRoll] = rolls(own, 4);
        const y = (row + shiftY + (dy - 0.5) * 0.3) * ROW;
        const x = stemX(col, y);
        if (!seen(x, y, 0.7)) continue;
        // Neighbours in one row open to the same side, so no two flowers meet in one gap.
        const way = mod(row + Math.floor(start * 2), 2) ? -1 : 1;
        // One shoot on each side: the lower one makes leaves, the upper one carries the great flowers.
        grow(growth, place(3, col, row, 1), x, y, way > 0 ? -0.5 : Math.PI + 0.5, mix(0.16, 0.36, vineGrowth), 1, -way, { orders, blossom: blossom * 0.6 });
        grow(growth, place(3, col, row, 2), x, y + ROW * 0.42, way > 0 ? Math.PI + 0.7 : -0.7, mix(0.12, 0.27, vineGrowth), 2, way, { orders, blossom: blossom * 0.5 });
        const petal = petals[Math.floor(petalRoll * petals.length)];
        const [fx, fy] = [x - way * 0.13, y - 0.02 - rise * 0.05];
        growth.shoots.push({ points: [[x, y + 0.05], [x - way * 0.05, y - 0.01], [fx, fy]], order: 2, girth: 0.005 });
        blooms.push({ x: fx, y: fy, a: way > 0 ? 0.28 : Math.PI - 0.28, petal, col, row });
        if (ageRoll < blossom) growth.flowers.push({ x: x - way * 0.05, y: y - 0.01, a: way > 0 ? Math.PI + 1.0 : -1.0, age: 0.2 + ageRoll * 0.9, size: 0.09 });
      }
      for (const { x, y, a, size, tone } of growth.leaves) if (seen(x, y, size)) pen.at(x, y, size, (own) => drawSpray(own, garden, tone < 0.6 ? garden.leaf : garden.leaf2, size > 0.12 ? 3 : 2), a, false, 0.03);
      for (const tendril of growth.tendrils) pen.curve(garden.leaf2, 0.0042, tendril);
      const first = Math.floor(-halfH / 0.08) - 2;
      const last = Math.ceil(halfH / 0.08) + 2;
      const main = (phase: number, amp: number) => Array.from({ length: last - first + 1 }, (_, i): Dot => {
        const y = (first + i) * 0.08;
        return [stemX(col, y) + Math.sin(y * 13 + phase) * amp, y];
      });
      for (const { points, girth } of growth.shoots) pen.limb(garden.stem, points, [girth, girth * 0.7]);
      // Two old stems wind around each other
      pen.limb(deep(look, garden.stem, 0.25), main(Math.PI, 0.011), [0.0075]);
      pen.limb(garden.stem, main(0, 0.011), [0.0095]);
      pen.curve(light(look, garden.stem, 0.35), 0.003, main(0, 0.011).map(([x, y]): Dot => [x - 0.003, y]));
      for (const { x, y, a, age, size } of growth.flowers) {
        if (!seen(x, y, size * 1.4)) continue;
        const [fx, fy] = polar(x, y, size * 1.12, a);
        pen.at(fx, fy, size, (own) => drawTrumpet(own, gardenOf(petals[mod(col + Math.floor(age * 7), petals.length)]), petals[mod(col + Math.floor(age * 7), petals.length)], age), a + Math.PI, false, 0.03);
      }
      stage.push(...blooms);
    }

    // ── Birds at the great flowers, the queue, nests and the snail
    const FLOWER = 0.15;
    for (const { x, y, a, petal, col, row } of stage) {
      const [kindRoll, beat, sort, who, tilt, moodRoll] = rolls(place(4, col, row), 6);
      const facing = Math.cos(a) > 0 ? -1 : 1;
      // The flower points away from its stem.
      const dir = facing > 0 ? 0.24 : Math.PI - 0.24;
      const mouth = polar(x, y, FLOWER * 1.06, dir);
      if (!seen(mouth[0], mouth[1], 0.62)) continue;
      pen.at(mouth[0], mouth[1], FLOWER, (own) => drawTrumpet(own, gardenOf(petal), petal, 1), dir + Math.PI, false, 0.03);
      const size = 0.36 * birdSize;
      const index = Math.floor(kindRoll * 100) + Math.floor(start * 6) + col + row * 2;
      const bird = (n: number, at: Dot, scale: number, turn: number, mood: Mood, watch = false) => pen.at(at[0], at[1], scale, (own) => drawHummingbird(own, garden, kinds[mod(n, kinds.length)], { beat: beat - 0.5, mood, watch }), facing > 0 ? turn : -turn, facing > 0, 0.018);
      const tip = polar(mouth[0], mouth[1], 0.01, dir + Math.PI);
      if (sort < 0.78) {
        bird(index, tip, size, -0.1 + (tilt - 0.5) * 0.3, moodRoll < 0.4 ? 'happy' : 'open');
        if (sort < 0.24) {
          // The best flower has a queue.
          bird(index + 1, [tip[0] + facing * size * 0.66, tip[1] + size * 0.56], size * 0.84, 0.1, 'cross', true);
        }
      } else if (sort < 0.9) {
        // A snail comes along the leaf with its straw.
        const [sx, sy] = [mouth[0] + facing * 0.17, mouth[1] + 0.1];
        pen.limb(garden.stem, [[stemX(col, y + 0.24), y + 0.24], [mouth[0] - facing * 0.05, sy + 0.08], [sx, sy + 0.03]], [0.006, 0.005]);
        pen.at(sx, sy, 0.13, (own) => {
          own.blob(garden.leaf2, [[-1.4, 0.1], [-0.6, -0.06], [0.4, -0.02], [1.1, 0.16], [0.4, 0.34], [-0.6, 0.36]], 0.035);
          own.line(light(look, garden.leaf2, 0.4), 0.03, [-1.2, 0.12], [0.9, 0.16]);
          drawSnail(own, garden, toned(look, pick(showy, who), 0.55));
        }, 0, facing > 0, 0.03);
      }
      if (who < 0.3) {
        const nestY = y + ROW * 0.5;
        const nestX = stemX(col, nestY) + facing * 0.035;
        pen.at(nestX, nestY, 0.075, (own) => drawNest(own, garden, kinds[mod(index, kinds.length)], place(6, col, row)), 0, false, 0.05);
      }
    }
  },
};
