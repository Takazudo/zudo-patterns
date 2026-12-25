import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'reflections', label: 'Reflections (bounces)', min: 1, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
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

// ── Drawing ─────────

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

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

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
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── Visitors, one unit tall, feet at y = 0, seen from the front or from the back ─────────

interface Guest {
  clothes: 'dress' | 'coat' | 'shirt' | 'jacket' | 'tutu';
  /** Half the width of the body */
  wide: number;
  child: boolean;
  hat: number;
  hair: 'short' | 'tails' | 'bun' | 'long';
  prop: number;
  extra?: 'moustache' | 'beard' | 'shades' | 'scarf';
}

const GUESTS: readonly Guest[] = [
  { clothes: 'dress', wide: 0.12, child: true, hat: 0, hair: 'tails', prop: 0 },
  { clothes: 'coat', wide: 0.12, child: false, hat: 1, hair: 'short', prop: 1, extra: 'moustache' },
  { clothes: 'dress', wide: 0.19, child: false, hat: 2, hair: 'bun', prop: 2 },
  { clothes: 'shirt', wide: 0.12, child: true, hat: 3, hair: 'short', prop: 3 },
  { clothes: 'jacket', wide: 0.2, child: false, hat: 4, hair: 'short', prop: 4, extra: 'moustache' },
  { clothes: 'shirt', wide: 0.15, child: false, hat: 5, hair: 'short', prop: 5, extra: 'beard' },
  { clothes: 'coat', wide: 0.14, child: false, hat: 6, hair: 'long', prop: 6 },
  { clothes: 'shirt', wide: 0.12, child: false, hat: 7, hair: 'long', prop: 7, extra: 'scarf' },
  { clothes: 'dress', wide: 0.13, child: true, hat: 8, hair: 'long', prop: 8 },
  { clothes: 'jacket', wide: 0.21, child: false, hat: 9, hair: 'short', prop: 9, extra: 'shades' },
  { clothes: 'coat', wide: 0.15, child: false, hat: 10, hair: 'tails', prop: 10, extra: 'scarf' },
  { clothes: 'tutu', wide: 0.095, child: false, hat: 11, hair: 'bun', prop: 11 },
];
/** Hats 12 to 15 only turn up in reflections that got it wrong. */
const WRONG_HATS = [12, 13, 14, 15];

interface Dress {
  skin: string;
  hair: string;
  main: string;
  second: string;
  low: string;
  shoe: string;
  accent: string;
}

function dressOf(look: Look, rand: Rand, colors: readonly string[], ground: string): Dress {
  const [skinRoll, hairRoll, mainRoll, step] = rolls(rand, 4);
  const start = Math.floor(mainRoll * colors.length);
  const own = colors.map((_color, i) => colors[(start + i * (step < 0.5 ? 1 : colors.length - 1)) % colors.length]);
  const skin = pick(look.skins, skinRoll);
  const main = distinct(skin, [...own.filter((color) => contrastRatio(color, ground) > 1.3), look.ink, look.pale], 100);
  const second = distinct(main, [...own.filter((color) => color !== main), look.pale, look.ink], 100);
  const low = distinct(main, [look.night ? light(look, own[1 % own.length], 0.2) : deep(look, own[1 % own.length], 0.55), look.ink, look.pale], 70);
  return { skin, hair: distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs, look.ink], 60), main, second, low, shoe: look.night ? toned(look, second, 0.6) : look.ink, accent: distinct(main, [near(look, 46, 0.76), look.pale, look.ink], 80) };
}

/** Hats on a head of radius one */
const HATS: readonly ((pen: Pen, c: Dress, back: boolean) => void)[] = [
  (pen, c) => { // A bow
    for (const side of [-1, 1]) pen.blob(c.second, [[0, -1.02], [side * 0.7, -1.5], [side * 0.78, -0.86]]);
    pen.ball(c.second, 0, -1.08, 0.2);
  },
  (pen, c) => { // Top hat
    pen.form(c.low, (p) => {
      p.moveTo(-0.72, -0.72);
      p.lineTo(-0.84, -2.3);
      p.quadraticCurveTo(0, -2.46, 0.84, -2.3);
      p.lineTo(0.72, -0.72);
      p.closePath();
    });
    pen.facet(c.second, [-0.75, -1.12], [0.75, -1.12], [0.72, -0.8], [-0.72, -0.8]);
    pen.ball(c.low, 0, -0.7, 1.28, 0.2);
  },
  (pen, c, back) => { // A wide hat with flowers
    pen.ball(c.accent, 0, -0.94, 0.86, 0.66);
    pen.ball(c.accent, 0, -0.66, 1.75, 0.34);
    for (const [x, y, r] of back ? [[-0.5, -1, 0.24], [0.4, -1.1, 0.2]] : [[-0.6, -0.96, 0.32], [-0.08, -1.08, 0.36], [0.5, -0.98, 0.3]]) {
      for (let i = 0; i < 5; i++) pen.ball(c.second, x + Math.cos(i * 1.257) * r * 0.6, y + Math.sin(i * 1.257) * r * 0.6, r * 0.46, r * 0.46, 0, 0.05);
      pen.disc(pen.look.pale, x, y, r * 0.34);
    }
  },
  (pen, c, back) => { // Cap with a propeller
    for (const [i, tone] of [c.second, c.accent, c.second].entries()) pen.form(tone, (p) => {
      p.moveTo(-1.04 + i * 0.7, -0.4);
      p.quadraticCurveTo(-0.9 + i * 0.6, -1.4, 0, -1.42);
      p.quadraticCurveTo(-0.3 + i * 0.6, -1.3, -0.36 + i * 0.7, -0.4);
      p.closePath();
    }, 0.06);
    if (!back) pen.box(c.main, -0.9, -0.56, 1.8, 0.26, 0.13);
    pen.line(pen.look.ink, 0.12, [0, -1.4], [0, -1.74]);
    for (const side of [-1, 1]) pen.ball(c.main, side * 0.44, -1.74, 0.44, 0.13, side * 0.14);
  },
  (pen, c) => { // The cook's hat
    for (const [x, y, r] of [[-0.62, -1.6, 0.56], [0.62, -1.6, 0.56], [0, -1.86, 0.66]]) pen.ball(pen.look.pale, x, y, r);
    pen.box(pen.look.pale, -0.86, -1.5, 1.72, 0.96, 0.1);
    pen.flat(pen.look.pale, -0.78, -1.76, 1.56, 0.5);
    for (const x of [-0.4, 0, 0.4]) pen.line(deep(pen.look, pen.look.pale, 0.3), 0.06, [x, -1.46], [x, -0.8]);
  },
  (pen, c, back) => { // A sailor's cap
    pen.ball(pen.look.pale, 0, -1.12, 1.16, 0.42);
    pen.box(c.main, -0.94, -1, 1.88, 0.4, 0.12);
    if (back) for (const side of [-1, 1]) pen.limb(c.main, [[side * 0.1, -0.7], [side * 0.34, 0.2]], [0.1, 0.1], 0.05);
    else pen.ball(c.accent, 0, -0.8, 0.17, 0.17, 0, 0.05);
  },
  (pen, c, back) => { // A detective's cap, with a peak in front and behind
    pen.form(c.second, (p) => {
      p.moveTo(-1.1, -0.36);
      p.bezierCurveTo(-1.14, -1.56, 1.14, -1.56, 1.1, -0.36);
      p.closePath();
    });
    for (const x of [-0.5, 0, 0.5]) pen.line(deep(pen.look, c.second, 0.4), 0.06, [x, -0.44], [x * 0.6, -1.26]);
    pen.line(deep(pen.look, c.second, 0.4), 0.06, [-1, -0.8], [1, -0.8]);
    pen.ball(c.second, 0, -0.36, back ? 0.6 : 0.82, 0.24);
    pen.ball(c.accent, 0, -1.3, 0.17, 0.14);
  },
  (pen, c) => { // Beret
    pen.blob(c.second, [[-1.3, -0.72], [-0.9, -1.24], [0.2, -1.4], [1.06, -1.02], [1.02, -0.62], [0, -0.56]]);
    pen.line(pen.look.ink, 0.14, [0.1, -1.36], [0.2, -1.62]);
  },
  (pen, c) => { // A paper cone for a birthday
    pen.poly(c.second, [[-0.72, -0.72], [0, -2.4], [0.72, -0.72]]);
    for (const [x, y] of [[-0.3, -0.96], [0.26, -1.12], [-0.06, -1.46], [0.1, -1.84]]) pen.disc(c.accent, x, y, 0.12);
    pen.ball(c.accent, 0, -2.42, 0.24);
  },
  (pen, c) => { // Straw boater
    pen.box(c.accent, -0.84, -1.34, 1.68, 0.7, 0.08);
    pen.flat(c.second, -0.84, -1, 1.68, 0.28);
    pen.ball(c.accent, 0, -0.64, 1.42, 0.2);
  },
  (pen, c) => { // Bobble hat
    pen.form(c.second, (p) => {
      p.moveTo(-1.04, -0.5);
      p.bezierCurveTo(-1.06, -1.66, 1.06, -1.66, 1.04, -0.5);
      p.closePath();
    });
    for (let i = 0; i < 5; i++) pen.line(c.accent, 0.1, [-0.7 + i * 0.35, -1.06], [-0.52 + i * 0.35, -0.86]);
    pen.box(c.accent, -1.14, -0.74, 2.28, 0.38, 0.19);
    pen.ball(c.accent, 0, -1.54, 0.32);
  },
  (pen, c) => { // Little crown
    pen.poly(c.accent, [[-0.56, -0.84], [-0.62, -1.4], [-0.28, -1.12], [0, -1.56], [0.28, -1.12], [0.62, -1.4], [0.56, -0.84]]);
    pen.disc(c.second, 0, -1.06, 0.12);
  },
  (pen, c) => { // A hen
    const hen = pen.look.pale;
    pen.blob(hen, [[-0.9, -1.7], [-0.6, -0.9], [0.3, -0.8], [0.8, -1.2], [0.7, -1.9], [0.44, -2.1], [0.2, -1.7], [-0.3, -1.4]]);
    pen.blob(c.second, [[0.4, -2.08], [0.38, -2.4], [0.54, -2.24], [0.68, -2.44], [0.76, -2]], 0.06);
    pen.poly(c.accent, [[0.74, -1.92], [1.08, -1.78], [0.74, -1.7]], 0.06);
    pen.disc(pen.look.ink, 0.54, -1.84, 0.08);
    pen.curve(deep(pen.look, hen, 0.35), 0.08, [[-0.4, -1.3], [-0.06, -1.02], [0.34, -1.24]]);
  },
  (pen, c) => { // A cake with a candle
    pen.ball(pen.look.pale, 0, -0.76, 1.3, 0.2);
    pen.box(c.main, -0.84, -1.5, 1.68, 0.72, 0.1);
    pen.blob(pen.look.pale, [[-0.9, -1.54], [0, -1.64], [0.9, -1.54], [0.8, -1.2], [0.5, -1.34], [0.2, -1.1], [-0.2, -1.3], [-0.5, -1.12], [-0.8, -1.3]]);
    pen.box(c.second, -0.09, -2.1, 0.18, 0.5, 0.04, 0.06);
    pen.blob(near(pen.look, 40, 0.8), [[0, -2.5], [0.14, -2.24], [0, -2.1], [-0.14, -2.24]], 0.06);
  },
  (pen, c) => { // A saucepan
    pen.box(near(pen.look, 210, 0.62), -0.9, -1.6, 1.8, 1.0, [0.2, 0.2, 0.06, 0.06]);
    pen.limb(pen.look.ink, [[0.9, -0.9], [1.9, -1.06]], [0.12, 0.1], 0.04);
    pen.flat(light(pen.look, near(pen.look, 210, 0.62), 0.5), -0.6, -1.46, 0.2, 0.7, 0.1);
  },
  (pen, c) => { // A pineapple
    for (const x of [-0.5, -0.25, 0, 0.25, 0.5]) pen.poly(near(pen.look, 130, 0.42), [[x * 0.4 - 0.16, -1.9], [x * 1.5, -2.7 + Math.abs(x) * 0.7], [x * 0.4 + 0.16, -1.9]], 0.06);
    pen.ball(near(pen.look, 44, 0.66), 0, -1.3, 0.62, 0.72);
    for (const k of [-1, 0, 1]) for (const side of [-1, 1]) pen.line(near(pen.look, 30, 0.36), 0.06, [-0.42, -1.3 + k * 0.36 - side * 0.24], [0.42, -1.3 + k * 0.36 + side * 0.24]);
  },
];

/** What is in the hand, with the hand at the origin */
const PROPS: readonly ((pen: Pen, c: Dress) => void)[] = [
  (pen, c) => { // Balloon
    pen.curve(pen.look.ink, 0.01, [[0, 0], [0.03, -0.2], [0, -0.42]]);
    pen.ball(c.second, 0, -0.56, 0.12, 0.145);
    pen.disc(withAlpha(pen.look.pale, 0.6), -0.04, -0.61, 0.026, 0.042, 0.4);
  },
  (pen, c) => { // Cane
    pen.line(deep(pen.look, c.accent, 0.6), 0.032, [0, 0.48], [0, -0.02]);
    pen.line(c.accent, 0.018, [0, 0.48], [0, -0.02]);
    pen.ball(c.accent, 0, -0.02, 0.032);
  },
  (pen, c) => { // Handbag
    pen.arc(c.low, 0.022, 0, 0.05, 0.055, Math.PI, TAU);
    pen.box(c.low, -0.085, 0.05, 0.17, 0.13, 0.03);
    pen.ball(c.accent, 0, 0.09, 0.018, 0.018, 0, 0.008);
  },
  (pen, c) => { // Ice cream
    pen.poly(near(pen.look, 34, 0.56), [[-0.05, -0.05], [0.05, -0.05], [0, 0.1]]);
    pen.ball(c.second, -0.026, -0.085, 0.05);
    pen.ball(pen.look.pale, 0.03, -0.095, 0.045);
    pen.ball(c.main, 0, -0.155, 0.045);
  },
  (pen) => { // A ladle
    pen.line(pen.look.ink, 0.034, [0, 0.03], [0.02, -0.26]);
    pen.line(near(pen.look, 210, 0.66), 0.018, [0, 0.03], [0.02, -0.26]);
    pen.ball(near(pen.look, 210, 0.66), 0.02, -0.29, 0.06, 0.045);
  },
  (pen, c) => { // Candy floss
    pen.line(pen.look.pale, 0.02, [0, 0.1], [0, -0.1]);
    for (const [x, y, r] of [[-0.05, -0.17, 0.07], [0.05, -0.18, 0.07], [0, -0.25, 0.08]]) pen.ball(light(pen.look, c.second, 0.35), x, y, r, r, 0, 0.014);
  },
  (pen, c) => { // Magnifying glass
    pen.line(pen.look.ink, 0.036, [0, 0.04], [0.02, -0.08]);
    pen.ball(lerpColor(near(pen.look, 200, 0.8), pen.look.pale, 0.4), 0.035, -0.16, 0.075, 0.075, 0, 0.028);
    pen.arc(pen.look.pale, 0.012, 0.035, -0.16, 0.048, 3.3, 4.6);
    pen.line(c.accent, 0.012, [0, 0.03], [0.01, -0.05]);
  },
  (pen, c) => { // Brush and paint
    pen.line(near(pen.look, 34, 0.56), 0.02, [-0.02, 0.09], [0.03, -0.16]);
    pen.blob(c.second, [[0.01, -0.15], [0.055, -0.15], [0.055, -0.24], [0.02, -0.2]], 0.01);
  },
  (pen, c) => { // Popcorn
    for (const [x, y] of [[-0.05, -0.1], [0, -0.13], [0.055, -0.1], [0.02, -0.085]]) pen.ball(pen.look.pale, x, y, 0.036, 0.034, 0, 0.01);
    pen.poly(pen.look.pale, [[-0.08, -0.08], [0.08, -0.08], [0.056, 0.09], [-0.056, 0.09]]);
    for (const x of [-0.045, 0, 0.045]) pen.facet(c.second, [x - 0.013, -0.075], [x + 0.013, -0.075], [x * 0.8 + 0.009, 0.085], [x * 0.8 - 0.009, 0.085]);
  },
  (pen) => { // A paper cup
    pen.poly(pen.look.pale, [[-0.045, -0.06], [0.045, -0.06], [0.034, 0.07], [-0.034, 0.07]]);
    pen.line(pen.look.ink, 0.012, [0.01, -0.06], [0.04, -0.14]);
  },
  (pen, c) => { // Umbrella, closed
    pen.line(pen.look.ink, 0.02, [0, -0.04], [0, 0.5]);
    pen.blob(c.second, [[0, 0.06], [0.05, 0.16], [0.02, 0.42], [0, 0.46], [-0.02, 0.42], [-0.05, 0.16]]);
    pen.arc(pen.look.ink, 0.022, 0.03, -0.03, 0.03, Math.PI, TAU);
  },
  (pen, c) => { // A fan
    pen.form(c.second, (p) => {
      p.moveTo(0, 0);
      p.arc(0, 0, 0.16, -2.5, -0.64);
      p.closePath();
    });
    for (const a of [-2.2, -1.88, -1.57, -1.26, -0.94]) pen.line(pen.look.pale, 0.01, [0, 0], [Math.cos(a) * 0.15, Math.sin(a) * 0.15]);
  },
];

function drawGuest(pen: Pen, guest: Guest, c: Dress, back: boolean, hat: number, hands: 'usual' | 'wave' | 'glass' = 'usual') {
  const { look } = pen;
  const { clothes, wide, child, hair, prop, extra } = guest;
  const [hip, shoulder] = child ? [-0.3, -0.56] : [-0.4, -0.69];
  const headR = child ? 0.165 : 0.125;
  const headY = shoulder - headR * 0.98;
  const trouser = clothes === 'coat' || clothes === 'jacket' || clothes === 'shirt';
  const shorts = clothes === 'shirt' && child;
  for (const side of [-1, 1]) {
    const x = side * Math.max(0.055, wide * 0.45);
    pen.limb(trouser && !shorts ? c.low : clothes === 'tutu' ? light(look, c.skin, 0.4) : c.skin, [[x, hip], [x * 1.05, -0.04]], trouser && !shorts ? [0.058, 0.046] : [0.036, 0.028]);
    if (shorts) pen.limb(c.low, [[x, hip], [x * 1.05, hip * 0.55]], [0.062, 0.058]);
    if (!back) pen.ball(c.shoe, x * 1.2, -0.022, 0.056, 0.034);
    else pen.box(c.shoe, x * 1.1 - 0.036, -0.056, 0.072, 0.056, 0.02);
  }
  const arm = (side: number, hand: Dot, bend: number) => {
    const start: Dot = [side * wide * 0.82, shoulder + 0.05];
    const reach = child ? 0.13 : 0.165;
    const joint = elbow(start, hand, reach, reach, bend);
    pen.limb(clothes === 'tutu' ? c.skin : clothes === 'coat' ? deep(look, c.main, 0.14) : c.main, [start, joint, between(joint, hand, 0.72)], clothes === 'tutu' ? [0.03, 0.026, 0.024] : [0.045, 0.038, 0.034]);
    pen.ball(c.skin, hand[0], hand[1], 0.032);
  };
  const far = wide + (child ? 0.09 : 0.11);
  const free: Dot = hands === 'usual' ? [-far, hip - 0.02] : [-far - 0.03, shoulder - 0.18];
  const hold: Dot = hands === 'glass' ? [far + 0.03, shoulder - 0.18] : prop === 1 || prop === 10 || prop === 2 ? [far + 0.02, hip - 0.07] : [far + 0.03, shoulder + 0.09];
  if (back && hands !== 'glass') pen.at(hold[0], hold[1], 1, (thing) => PROPS[prop](thing, c));
  if (back) {
    arm(-1, free, hands === 'usual' ? 1 : -1);
    arm(1, hold, hands === 'glass' ? 1 : -1);
  }
  // Body
  const top = (p: Ctx) => {
    p.moveTo(-wide * 0.55, shoulder);
    p.quadraticCurveTo(-wide * 0.98, shoulder + 0.01, -wide, shoulder + 0.08);
  };
  const close = (p: Ctx) => {
    p.lineTo(wide, shoulder + 0.08);
    p.quadraticCurveTo(wide * 0.98, shoulder + 0.01, wide * 0.55, shoulder);
    p.closePath();
  };
  const outline = (p: Ctx) => {
    top(p);
    if (clothes === 'dress') {
      p.quadraticCurveTo(-wide * 0.8, hip - 0.06, -wide * 1.55, hip * 0.5);
      p.quadraticCurveTo(0, hip * 0.36, wide * 1.55, hip * 0.5);
      p.quadraticCurveTo(wide * 0.8, hip - 0.06, wide, shoulder + 0.08);
    } else if (clothes === 'coat') {
      p.lineTo(-wide * 1.24, hip * 0.42);
      p.lineTo(wide * 1.24, hip * 0.42);
    } else {
      p.quadraticCurveTo(-wide * 1.08, mix(shoulder, hip, 0.7), -wide * 0.86, hip + 0.03);
      p.quadraticCurveTo(0, hip + 0.07, wide * 0.86, hip + 0.03);
      p.quadraticCurveTo(wide * 1.08, mix(shoulder, hip, 0.7), wide, shoulder + 0.08);
    }
    close(p);
  };
  if (clothes === 'tutu') for (const [r, tone] of [[0.27, light(look, c.main, 0.3)], [0.22, c.main]] as const) pen.blob(tone, Array.from({ length: 14 }, (_, i): Dot => [Math.cos((i / 14) * TAU) * r * (i % 2 ? 1 : 0.88), hip - 0.02 + Math.sin((i / 14) * TAU) * r * 0.36]), 0.014);
  pen.form(clothes === 'jacket' && hat === 4 ? look.pale : c.main, outline);
  const mid = (shoulder + hip) / 2;
  pen.clip(outline, () => {
    if (clothes === 'dress') {
      if (wide > 0.15) for (let i = 0; i < 6; i++) pen.flat(c.second, -0.4, shoulder + 0.09 + i * 0.09, 0.8, 0.03);
      else for (let i = 0; i < 24; i++) pen.disc(c.second, -0.2 + (i % 6) * 0.08 + (Math.floor(i / 6) % 2) * 0.04, shoulder + 0.08 + Math.floor(i / 6) * 0.085, 0.017);
    }
    if (clothes === 'shirt') for (let i = 0; i < 6; i++) pen.flat(c.second, -0.3, shoulder + 0.045 + i * 0.062, 0.6, 0.028);
    if (clothes === 'jacket' && hat !== 4) for (let i = 0; i < 9; i++) {
      const [x, y] = [-0.16 + (i % 3) * 0.16, shoulder + 0.07 + Math.floor(i / 3) * 0.11 + (i % 2) * 0.03];
      for (let k = 0; k < 4; k++) pen.disc(c.second, x + Math.cos(k * 1.57) * 0.022, y + Math.sin(k * 1.57) * 0.022, 0.018);
    }
    pen.flat(withAlpha(look.ink, 0.12), wide * 0.55, shoulder, wide, 0.7);
  });
  if (clothes === 'coat') {
    if (back) pen.line(deep(look, c.main, 0.5), 0.014, [0, hip - 0.03], [0, hip * 0.44]);
    else {
      pen.facet(look.pale, [-0.05, shoulder + 0.005], [0.05, shoulder + 0.005], [0, shoulder + 0.13]);
      for (const side of [-1, 1]) pen.poly(light(look, c.main, 0.2), [[side * 0.052, shoulder], [side * 0.086, shoulder + 0.09], [0, shoulder + 0.15]], 0.01);
      pen.line(deep(look, c.main, 0.5), 0.012, [0, shoulder + 0.15], [0, hip * 0.44]);
      for (const y of [mid, mid + 0.07, mid + 0.14]) pen.disc(c.accent, 0.032, y, 0.015);
    }
    pen.flat(c.second, -wide * 1.09, hip - 0.055, wide * 2.18, 0.036);
  }
  if (clothes === 'jacket' && !back) {
    if (hat === 4) for (const side of [-1, 1]) for (const y of [0.1, 0.17, 0.24]) pen.disc(look.ink, side * 0.05, shoulder + y, 0.014);
    else pen.line(deep(look, c.main, 0.5), 0.012, [0, shoulder + 0.02], [0, hip + 0.03]);
  }
  if (hat === 4) pen.box(c.second, -wide * 0.74, hip - 0.09, wide * 1.48, 0.24, 0.02);
  if (prop === 9 && !back) {
    for (const side of [-1, 1]) pen.line(look.ink, 0.014, [side * 0.09, shoulder + 0.01], [side * 0.05, mid + 0.02]);
    pen.box(look.ink, -0.075, mid - 0.01, 0.15, 0.1, 0.016);
    pen.ball(near(look, 205, 0.7), 0, mid + 0.04, 0.034, 0.034, 0, 0.01);
  }
  if (extra === 'scarf') {
    pen.limb(c.second, [[-0.03, shoulder + 0.03], [back ? 0.06 : -0.05, shoulder + 0.2]], [0.035, 0.04]);
    pen.limb(c.second, [[-0.09, shoulder + 0.005], [0.09, shoulder + 0.005]], [0.036, 0.036]);
  }
  pen.limb(c.skin, [[0, shoulder + 0.01], [0, shoulder - 0.03]], [0.036, 0.036], 0);
  // Head
  pen.at(0, headY, headR, (head) => {
    if (hair === 'tails') for (const side of [-1, 1]) {
      head.blob(c.hair, [[side * 0.8, -0.3], [side * 1.6, -0.4], [side * 1.7, 0.5], [side * 1.3, 0.9], [side * 1.02, 0.2]]);
      head.ball(c.accent, side * 0.96, -0.12, 0.17, 0.2, 0, 0.05);
    }
    if (hair === 'long' && !back) head.blob(c.hair, [[0, -1.1], [1.1, -0.6], [1.2, 0.6], [1.02, 1.2], [-1.02, 1.2], [-1.2, 0.6], [-1.1, -0.6]]);
    if (hair === 'bun') head.ball(c.hair, 0, -1.2, 0.52, 0.46);
    for (const side of [-1, 1]) head.ball(c.skin, side * 0.98, 0.08, 0.17, 0.22);
    head.ball(c.skin, 0, 0, 0.98, 1);
    if (back) {
      head.blob(c.hair, hair === 'long' ? [[0, -1.12], [0.98, -0.66], [1.16, 0.3], [1.04, 1.3], [0, 1.44], [-1.04, 1.3], [-1.16, 0.3], [-0.98, -0.66]] : [[0, -1.12], [0.9, -0.7], [1.03, 0], [0.72, 0.66], [0, 0.82], [-0.72, 0.66], [-1.03, 0], [-0.9, -0.7]]);
      for (const x of [-0.4, 0, 0.4]) head.curve(light(look, c.hair, 0.25), 0.06, [[x * 0.6, -0.7], [x * 1.4, 0], [x * 1.1, 0.5]]);
    } else {
      const ink = distinct(c.skin, [look.ink, look.pale], 55);
      head.form(c.hair, (p) => {
        p.moveTo(-1.02, 0.02);
        p.bezierCurveTo(-1.2, -1.36, 1.2, -1.36, 1.02, 0.02);
        p.quadraticCurveTo(0.86, -0.42, 0.3, -0.52);
        p.quadraticCurveTo(-0.6, -0.5, -0.8, -0.22);
        p.quadraticCurveTo(-0.92, -0.14, -1.02, 0.02);
      });
      if (extra === 'shades') {
        for (const side of [-1, 1]) head.box(ink, side * 0.4 - 0.32, -0.16, 0.64, 0.4, 0.14, 0);
        head.line(ink, 0.12, [-1, -0.1], [1, -0.1]);
      } else for (const side of [-1, 1]) head.disc(ink, side * 0.36, 0.02, 0.1, 0.14);
      for (const side of [-1, 1]) head.disc(lerpColor(c.skin, look.single ? look.ink : near(look, 6, 0.5), 0.22), side * 0.6, 0.34, 0.18, 0.13);
      if (hands === 'glass') {
        // Nose and lips flat on the pane
        head.disc(light(look, c.skin, 0.5), 0, 0.2, 0.24, 0.2);
        head.arc(ink, 0.08, 0, 0.6, 0.16, 0, TAU);
      } else {
        head.disc(lerpColor(c.skin, look.ink, 0.2), 0, 0.2, 0.09, 0.07);
        head.stroke(ink, 0.1, (p) => {
          p.moveTo(-0.3, 0.46);
          p.quadraticCurveTo(0, 0.76, 0.3, 0.46);
        });
      }
      if (extra === 'moustache') for (const side of [-1, 1]) head.limb(c.hair, [[side * 0.05, 0.36], [side * 0.4, 0.42], [side * 0.74, 0.2]], [0.13, 0.13, 0.04], 0.05);
      if (extra === 'beard') {
        head.blob(c.hair, [[-0.98, 0.06], [-0.6, 0.38], [0, 0.32], [0.6, 0.38], [0.98, 0.06], [0.86, 0.9], [0, 1.42], [-0.86, 0.9]]);
        head.stroke(c.skin, 0.14, (p) => {
          p.moveTo(-0.24, 0.6);
          p.quadraticCurveTo(0, 0.8, 0.24, 0.6);
        });
      }
    }
    HATS[hat](head, c, back);
  }, 0, false, 0.12);
  if (!back) {
    arm(-1, free, hands === 'usual' ? 1 : -1);
    arm(1, hold, hands === 'glass' ? 1 : -1);
    if (hands !== 'glass') pen.at(hold[0], hold[1], 1, (thing) => PROPS[prop](thing, c));
    if (hands === 'glass') for (const [x, y] of [free, hold]) for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i - 2) * 0.5;
      pen.limb(light(look, c.skin, 0.35), [[x, y], [x + Math.cos(a) * 0.062, y + Math.sin(a) * 0.066]], [0.016, 0.014], 0.008);
      pen.disc(light(look, c.skin, 0.35), x, y, 0.034);
    }
  }
}

// ── A corner of two mirrors. The right half is drawn, from the corner at x = 0 to the near edge. ─────────

const WIDE = 0.66;
/** From the share across and up the mirror to the wall that comes towards us */
const onWall = (u: number, v: number): Dot => {
  const [floor, top] = [mix(-0.1, 0, u), mix(-0.93, -1.05, u)];
  return [u * WIDE, mix(floor, top, v)];
};

interface Hall {
  frame: string;
  bulb: string;
  tile: string;
  tile2: string;
  glass: string;
  veil: string;
}

const bulb = (pen: Pen, hall: Hall, [x, y]: Dot, r: number) => {
  if (pen.look.night) pen.disc(withAlpha(hall.bulb, 0.24), x, y, r * 2.1);
  pen.disc(deep(pen.look, hall.frame, 0.6), x, y, r * 1.25);
  pen.disc(hall.bulb, x, y, r);
  pen.disc(pen.look.pale, x - r * 0.25, y - r * 0.3, r * 0.42);
};

/** Looks through a mirror that bends: narrow, wide or in waves */
function bentImage(pen: Pen, kind: number, draw: (pen: Pen) => void) {
  const { ctx } = pen;
  const slices = Math.max(8, Math.min(30, Math.round(pen.pixel / 7)));
  const warp = [
    (t: number) => ({ y: t < 0.45 ? t * 0.6 : 0.27 + (t - 0.45) * 1.32, x: 0.72, shift: 0 }),
    (t: number) => ({ y: t * 0.66 + 0.02, x: 1.5 + Math.sin(t * Math.PI) * 0.35, shift: 0 }),
    (t: number) => ({ y: t * 0.98, x: 1.06 + Math.sin(t * 11) * 0.3, shift: Math.sin(t * 9 + 1) * 0.06 }),
    (t: number) => ({ y: t < 0.5 ? t * 0.8 : 0.4 + (t - 0.5) * 1.24, x: 0.7 + t * t * 1.3, shift: 0 }),
  ][kind];
  for (let i = 0; i < slices; i++) {
    const [a, b] = [(i / slices) * 1.36, ((i + 1) / slices) * 1.36];
    const [from, to] = [warp(a), warp(b)];
    const m = warp((a + b) / 2);
    ctx.save();
    ctx.beginPath();
    ctx.rect(-1, -to.y - 0.002, 2, to.y - from.y + 0.004);
    ctx.clip();
    const sy = (to.y - from.y) / (b - a);
    ctx.transform(m.x, 0, 0, sy, m.shift, a * sy - from.y);
    draw(pen);
    ctx.restore();
  }
}

/** A guest as the mirrors show them: odd bounces swap front and back */
interface Image {
  back: boolean;
  hat: number;
  guest: Guest;
  dress: Dress;
  upsideDown: boolean;
  waves: boolean;
}

function drawMirror(pen: Pen, hall: Hall, images: readonly Image[], bounces: number, bend: number | undefined, checks: number) {
  const { look } = pen;
  const rect = (k: number) => {
    const s = 0.7 ** k;
    const [vu, vv] = [0.93, 0.5];
    return [vu + (0.045 - vu) * s, vu + (0.955 - vu) * s, vv + (0.03 - vv) * s, vv + (0.965 - vv) * s] as const;
  };
  const quad = ([u0, u1, v0, v1]: readonly [number, number, number, number]) => [onWall(u0, v0), onWall(u1, v0), onWall(u1, v1), onWall(u0, v1)];
  pen.poly(hall.frame, [onWall(0, 0), onWall(1, 0), onWall(1, 1), onWall(0, 1)], 0.014);
  pen.line(light(look, hall.frame, 0.45), 0.01, onWall(0.012, 0.01), onWall(0.012, 0.988), onWall(0.985, 0.99));
  const whole = quad(rect(0));
  pen.poly(hall.glass, whole, 0.012);
  const pane = (c: Ctx) => {
    for (const point of whole) c.lineTo(...point);
    c.closePath();
  };
  const veil = () => pen.facet(hall.veil, ...whole);
  pen.clip(pane, () => {
    if (bend !== undefined) {
      const image = images[0];
      for (let i = 0; i < 5; i++) pen.curve(withAlpha(look.pale, 0.35), 0.012, [onWall(0.1 + i * 0.2, 0), onWall(0.16 + i * 0.2, 0.3), onWall(0.06 + i * 0.2, 0.62), onWall(0.14 + i * 0.2, 1)]);
      const [x, y] = onWall(0.62, 0.06);
      for (let i = 0; i < 7; i++) pen.facet(i % 2 ? hall.tile : hall.tile2, onWall(i / 6 - 0.1, 0), onWall(i / 6 + 0.067, 0), onWall(i / 6 + 0.05, 0.12), onWall(i / 6 - 0.08, 0.12));
      if (image.upsideDown) pen.at(x, y - 0.8, 0.62, (body) => body.at(0, 0, 1, (turned) => {
        turned.ctx.scale(1, -1);
        drawGuest(turned, image.guest, image.dress, image.back, image.hat);
      }), 0, false, 0.02);
      else pen.at(x, y, 0.68, (body) => bentImage(body, bend, (plane) => drawGuest(plane, image.guest, image.dress, image.back, image.hat)), 0, false, 0.02);
      veil();
      return;
    }
    // From the far end of the hall towards us
    const last = rect(bounces);
    pen.poly(deep(look, hall.glass, 0.3), quad(last), 0);
    for (let k = bounces - 1; k >= 0; k--) {
      const [near4, far4] = [rect(k), rect(k + 1)];
      const blend = (t: number) => near4.map((value, i) => mix(value, far4[i], t)) as unknown as readonly [number, number, number, number];
      const [n, f] = [near4, far4];
      // Side walls, ceiling and a floor of checks between two frames
      pen.facet(lerpColor(hall.glass, look.ink, 0.1), onWall(n[0], n[2]), onWall(f[0], f[2]), onWall(f[0], f[3]), onWall(n[0], n[3]));
      pen.facet(lerpColor(hall.glass, look.pale, 0.14), onWall(n[1], n[2]), onWall(f[1], f[2]), onWall(f[1], f[3]), onWall(n[1], n[3]));
      pen.facet(deep(look, hall.frame, 0.55), onWall(n[0], n[3]), onWall(f[0], f[3]), onWall(f[1], f[3]), onWall(n[1], n[3]));
      for (let j = 0; j < 3; j++) {
        const [a, b] = [blend(j / 3), blend((j + 1) / 3)];
        for (let i = 0; i < checks; i++) pen.facet((i + j) % 2 ? hall.tile : hall.tile2, onWall(mix(a[0], a[1], i / checks), a[2]), onWall(mix(a[0], a[1], (i + 1) / checks), a[2]), onWall(mix(b[0], b[1], (i + 1) / checks), b[2]), onWall(mix(b[0], b[1], i / checks), b[2]));
      }
      // The next frame with its lamps
      const rim = [onWall(f[0], f[2]), onWall(f[0], f[3]), onWall(f[1], f[3]), onWall(f[1], f[2])];
      const s = 0.7 ** (k + 1);
      pen.line(deep(look, hall.frame, 0.6), 0.05 * s, ...rim, rim[0]);
      pen.line(hall.frame, 0.036 * s, ...rim, rim[0]);
      if (pen.pixel * s > 90) for (let i = 0; i < 4; i++) for (const spot of [between(rim[1], rim[2], (i + 0.5) / 4), between(rim[0], rim[1], (i + 0.5) / 4)]) bulb(pen, hall, spot, 0.011 * s);
      const image = images[k];
      const spot = blend(0.42);
      // The images move away in a curve, so that each looks out behind the one before
      const [x, y] = onWall([0.4, 0.68, 0.825, 0.89][k], spot[2]);
      const size = 0.73 * 0.7 ** (k + 0.42);
      pen.disc(withAlpha(look.ink, 0.3), x, y, size * 0.2, size * 0.035);
      pen.at(x, y, size, (body) => {
        if (image.upsideDown) {
          body.ctx.translate(0, -1.12);
          body.ctx.scale(1, -1);
        }
        drawGuest(body, image.guest, image.dress, image.back, image.hat, image.waves ? 'wave' : 'usual');
      }, 0, k % 2 === 1, 0.02);
      veil();
    }
  });
  // Gleams
  pen.clip(pane, () => {
    pen.facet(withAlpha(look.pale, 0.12), onWall(0.6, 1), onWall(0.74, 1), onWall(0.34, 0), onWall(0.2, 0));
    pen.facet(withAlpha(look.pale, 0.12), onWall(0.8, 1), onWall(0.84, 1), onWall(0.44, 0), onWall(0.4, 0));
  });
  for (let i = 0; i < 6; i++) bulb(pen, hall, onWall(0.09 + i * 0.165, 0.985), 0.0125 + i * 0.0006);
  for (let i = 0; i < 9; i++) bulb(pen, hall, onWall(0.977, 0.06 + i * 0.105), 0.0155);
}

// ── Small things on the floor ─────────

function drawMouse(pen: Pen, look: Look) {
  const [fur, ink] = [look.night ? toned(look, near(look, 220, 0.6), 0.66) : toned(look, near(look, 220, 0.4), 0.42), look.ink];
  pen.curve(ink, 0.07, [[-0.3, -0.06], [-0.6, -0.04], [-0.7, -0.24], [-0.56, -0.34]]);
  pen.curve(near(look, 350, 0.7), 0.04, [[-0.3, -0.06], [-0.6, -0.04], [-0.7, -0.24], [-0.56, -0.34]]);
  pen.blob(fur, [[0, -0.62], [0.24, -0.4], [0.3, -0.1], [0.16, 0], [-0.2, 0], [-0.34, -0.12], [-0.26, -0.42]]);
  for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.2, -0.94, 0.17);
    pen.disc(near(look, 350, 0.72), side * 0.2, -0.93, 0.1);
  }
  pen.blob(fur, [[0, -0.92], [0.22, -0.8], [0.22, -0.62], [0, -0.48], [-0.22, -0.62], [-0.22, -0.8]]);
  for (const side of [-1, 1]) pen.disc(ink, side * 0.08, -0.74, 0.03, 0.04);
  pen.disc(near(look, 350, 0.6), 0, -0.62, 0.045, 0.035);
  // The map: the way out of the maze
  pen.at(0.02, -0.28, 1, (map) => {
    map.poly(look.pale, [[-0.42, -0.2], [-0.14, -0.13], [0.14, -0.2], [0.42, -0.13], [0.42, 0.24], [0.14, 0.17], [-0.14, 0.24], [-0.42, 0.17]]);
    for (const x of [-0.14, 0.14]) map.line(deep(look, look.pale, 0.3), 0.02, [x, -0.16], [x, 0.2]);
    map.line(distinct(look.pale, [look.brights[0], ink], 90), 0.04, [-0.34, 0.1], [-0.34, -0.06], [-0.2, -0.04], [-0.2, 0.12], [0, 0.08], [0, -0.08], [0.22, -0.1], [0.22, 0.08], [0.34, 0.1]);
    map.disc(near(look, 6, 0.46), 0.34, 0.1, 0.045);
    for (const side of [-1, 1]) map.ball(fur, side * 0.42, 0.02, 0.055);
  }, -0.06);
}

function drawCatBehind(pen: Pen, look: Look, fur: string) {
  pen.limb(fur, [[0.2, -0.08], [0.5, -0.06], [0.58, -0.32], [0.44, -0.46]], [0.07, 0.06, 0.05, 0.04]);
  pen.blob(fur, [[0, -0.62], [0.22, -0.42], [0.3, -0.12], [0.2, 0], [-0.2, 0], [-0.3, -0.12], [-0.22, -0.42]]);
  pen.blob(fur, [[-0.26, -1], [-0.1, -0.9], [0.1, -0.9], [0.26, -1], [0.27, -0.7], [0.12, -0.54], [-0.12, -0.54], [-0.27, -0.7]]);
  for (const y of [-0.44, -0.32, -0.2]) pen.curve(deep(look, fur, 0.4), 0.04, [[-0.1, y], [0, y + 0.04], [0.1, y]]);
}

// scheme-mode: semantic — bg for the hall, foregrounds for visitors, frames and floor
export const mirrorMazeVisitors: PatternGenerator = {
  name: 'mirror-maze-visitors',
  displayName: 'Mirror Maze Visitors',
  description:
    'Visitors in a fairground mirror maze see themselves again and again: from the back, upside down, stretched, waving or with a hen for a hat. Corridors of frames with light bulbs, a checked floor and a mouse who has the map.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const bounces = Math.round(getParam(options, paramDefs, 'reflections'));
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52 * roomSize, 88);
    const [slideX, slideY, firstGuest, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    const stride = pick([1, 5, 7, 11], stepRoll);
    const guestAt = forkPlaces(rand);
    const imageAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.008);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [WIDE * 2, 1.3];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.16];
    const colors = look.single ? [look.brights[0], ink, look.brights[2]] : look.brights;
    const reach = halfX + 0.1;
    const front = 0.24;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const floor = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const other = colors[wrap(row + 2 + Math.floor(firstHue * 7), colors.length)];
      const wall = night ? toned(look, lerpColor(bg, other, 0.4), 0.09) : toned(look, look.single ? lerpColor(ink, pale, 0.3) : lerpColor(other, ink, 0.3), 0.2);
      const tile = night ? toned(look, lerpColor(pale, hue, 0.3), 0.72) : lerpColor(pale, hue, 0.08);
      const tile2 = night ? toned(look, hue, 0.24) : toned(look, look.single ? ink : hue, 0.3);
      pen.flat(wall, -reach, floor + front - down, reach * 2, down);
      // Floor of checks, wider towards us
      const bands = [-0.12, -0.03, 0.08, front];
      const spread = (y: number) => 1 + (y + 0.12) * 0.62;
      const side = 0.19;
      for (let j = 0; j < 3; j++) for (let i = Math.floor(-reach / side) - 1; i * side < reach; i++) {
        const [a, b] = [bands[j], bands[j + 1]];
        pen.facet((i + j) % 2 ? tile : tile2, [i * side * spread(a), floor + a], [(i + 1) * side * spread(a), floor + a], [(i + 1) * side * spread(b), floor + b], [i * side * spread(b), floor + b]);
      }

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const bays = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [frameRoll, facing, dressRoll, bendRoll, step] = rolls(guestAt(row, col), 5);
        const frame = colors[wrap(col + row * 3 + 1 + Math.floor(firstHue * 7) + Math.floor(frameRoll * 2), colors.length)];
        const guest = GUESTS[wrap((col + row * 5) * stride + Math.floor(firstGuest * GUESTS.length), GUESTS.length)];
        const glass = night ? toned(look, lerpColor(bg, near(look, 210, 0.4), 0.6), 0.36) : lerpColor(near(look, 200, 0.72), pale, 0.45);
        return { x: shift + col * across, col, frame: toned(look, frame, night ? 0.5 : 0.42), guest, dress: dressOf(look, forkRand(() => dressRoll), colors, glass), back: facing < 0.6, bendRoll, step, glass };
      });

      for (const { x, col, frame, guest, dress, back, bendRoll, glass } of bays) {
        if (x - WIDE > halfX || x + WIDE < -halfX) continue;
        const hall: Hall = { frame, bulb: near(look, 48, 0.92), tile, tile2, glass, veil: withAlpha(night ? ink : deep(look, near(look, 215, 0.3), 0.4), night ? 0.2 : 0.15) };
        for (const half of [0, 1]) {
          const [odd, wrongAt, wrongHow, hatRoll, bendKind, flip] = rolls(imageAt(row, col, half), 6);
          const images = Array.from({ length: 4 }, (_, k): Image => {
            const wrong = odd < 0.62 && Math.floor(wrongAt * 2.4) === k;
            const how = Math.floor(wrongHow * 4);
            const stranger = wrong && how === 2;
            return {
              back: wrong && how === 3 ? back : k % 2 ? back : !back,
              hat: wrong && how === 0 ? pick(WRONG_HATS, hatRoll) : stranger ? 12 : guest.hat,
              guest: stranger ? GUESTS[(GUESTS.indexOf(guest) + 3) % GUESTS.length] : guest,
              dress,
              upsideDown: wrong && how === 1,
              waves: wrong && how === 3,
            };
          });
          const bends = half === (flip < 0.5 ? 0 : 1) && back && bendRoll < 0.65 ? Math.floor(bendKind * 4) : undefined;
          pen.at(x, floor, 1, (wallPen) => drawMirror(wallPen, hall, images, bounces, bends, 4), 0, half === 0);
        }
        pen.line(deep(look, frame, 0.5), 0.014, [x, floor - 0.1], [x, floor - 0.93]);
      }
      // A valance with lamps over the mirrors
      const top = floor + front - down;
      pen.flat(deep(look, wall, night ? 0.4 : 0.5), -reach, top, reach * 2, 0.035);
      for (let i = Math.floor((-reach - shift) / 0.19) - 1; i * 0.19 + shift < reach + 0.2; i++) {
        const x = shift + i * 0.19;
        pen.form(colors[wrap(i + row, colors.length)], (c) => {
          c.moveTo(x, top + 0.03);
          c.quadraticCurveTo(x + 0.095, top + 0.13, x + 0.19, top + 0.03);
          c.closePath();
        }, 0.006);
      }

      for (const { x, guest, dress, back } of bays) {
        const [gx, gy] = [x, floor + 0.09];
        pen.disc(withAlpha(ink, 0.34), gx, gy, 0.17, 0.034);
        pen.at(gx, gy, guest.child ? 0.62 : 0.68, (body) => drawGuest(body, guest, dress, back, guest.hat), 0, false, 0.018);
      }
      for (const { x, col, step, glass } of bays) {
        const [there, kind, dressRoll, whoRoll, place] = rolls(extraAt(row, col), 5);
        if (there > visitors) continue;
        const [ex, ey] = [x + WIDE + (place - 0.5) * 0.08, floor + 0.17];
        const what = Math.floor(kind * 5);
        const dress = dressOf(look, forkRand(() => dressRoll), colors, glass);
        pen.disc(withAlpha(ink, 0.34), ex, ey, what === 0 || what === 3 ? 0.11 : 0.13, 0.026);
        if (what === 0) pen.at(ex, ey, 0.3, (body) => drawMouse(body, look), 0, step < 0.5, 0.05);
        else if (what === 3) pen.at(ex, ey, 0.28, (body) => drawCatBehind(body, look, distinct(tile, [ink, near(look, 28, 0.5), pale], 100)), 0, step < 0.5, 0.05);
        else if (what === 1) {
          // Somebody has found a pane of glass
          const guest = pick([GUESTS[1], GUESTS[5], GUESTS[7], GUESTS[10]], whoRoll);
          pen.at(ex, ey - 0.02, 0.66, (body) => {
            drawGuest(body, guest, dress, false, guest.hat, 'glass');
            body.facet(withAlpha(near(look, 200, 0.85), 0.26), [-0.36, -1.12], [0.36, -1.12], [0.36, 0.02], [-0.36, 0.02]);
            body.facet(withAlpha(pale, 0.4), [0.1, -1.12], [0.22, -1.12], [-0.12, 0.02], [-0.24, 0.02]);
            body.stroke(ink, 0.05, (c) => c.rect(-0.36, -1.12, 0.72, 1.14));
            body.stroke(near(look, 46, 0.72), 0.03, (c) => c.rect(-0.36, -1.12, 0.72, 1.14));
            for (const x of [-0.42, 0.42]) for (const [y, tilt] of [[-0.98, -0.05], [-0.86, 0], [-0.74, 0.05]]) for (const [tone, w] of [[ink, 0.034], [pale, 0.018]] as const) body.line(tone, w, [x, y], [x + Math.sign(x) * 0.07, y + tilt]);
          }, 0, false, 0.018);
        } else {
          const guest = GUESTS[[0, 3, 8][Math.floor(whoRoll * 3)]];
          pen.at(ex, ey, what === 2 ? 0.62 : 0.56, (body) => drawGuest(body, guest, dress, kind * 5 - what < 0.5, guest.hat, what === 4 ? 'wave' : 'usual'), 0, step < 0.5, 0.018);
        }
      }
      pen.flat(deep(look, wall, 0.6), -reach, floor + front - 0.006, reach * 2, 0.012);
    }
    ctx.restore();
  },
};
