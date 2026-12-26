import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mugSize', label: 'Mug Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stretch', label: 'Stretch of the Paintings', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'pictures', label: 'Finished Pictures', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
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
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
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
  /** Ornament inside an outline */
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

interface Colors {
  red: string;
  orange: string;
  yellow: string;
  green: string;
  blue: string;
  sky: string;
  violet: string;
  rose: string;
  white: string;
  dark: string;
  brown: string;
  skin: string;
}

// ── A picture is a list of areas, x from -1 to 1 and y from 0 to 2, y goes up. It is drawn twice:
// ── once bent around the foot of the mug and once as the mug shows it. ─────────

type Place = (x: number, y: number) => Dot;

class Bent {
  constructor(private readonly pen: Pen, private readonly place: Place) {}
  /** Straight edges become curves, so they get points on the way */
  area(color: string, points: readonly Dot[]) {
    const n = points.length;
    this.pen.form(color, (g) => {
      for (let i = 0; i < n; i++) {
        const [a, b] = [points[i], points[(i + 1) % n]];
        const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.14));
        for (let s = 0; s < steps; s++) g.lineTo(...this.place(...between(a, b, s / steps)));
      }
      g.closePath();
    }, 0);
  }
  box(color: string, x: number, y: number, w: number, h: number) {
    this.area(color, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
  }
  oval(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.area(color, Array.from({ length: 22 }, (_, i): Dot => {
      const [a, b] = polar(1, (i / 22) * TAU);
      return [x + a * rx * Math.cos(turn) - b * ry * Math.sin(turn), y + a * rx * Math.sin(turn) + b * ry * Math.cos(turn)];
    }));
  }
  /** A soft outline through the points */
  soft(color: string, points: readonly Dot[]) {
    const n = points.length;
    const ring = [points[n - 1], ...points, points[0], points[1]];
    this.area(color, sampleLimb(ring, ring.map(() => 0), 5).slice(5, -5).map(([x, y]): Dot => [x, y]));
  }
  line(color: string, wide: number, ...points: Dot[]) {
    const spots = sampleLimb(points, points.map(() => 0), points.length < 3 ? 2 : 5);
    const side = (way: number) => spots.map(([x, y], i): Dot => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
      const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [x - ((b[1] - a[1]) / far) * wide * 0.5 * way, y + ((b[0] - a[0]) / far) * wide * 0.5 * way];
    });
    this.area(color, [...side(1), ...side(-1).reverse()]);
  }
}

type Picture = (b: Bent, c: Colors) => void;
const eye = (b: Bent, c: Colors, x: number, y: number, r = 0.08) => { b.oval(c.dark, x, y, r); b.oval(c.white, x - r * 0.3, y + r * 0.35, r * 0.35); };

const PICTURES: readonly { ground: (c: Colors) => string; draw: Picture }[] = [
  { // A horse
    ground: (c) => c.yellow,
    draw: (b, c) => {
      b.box(c.green, -1, 0, 2, 0.34);
      for (const [x, y] of [[-0.42, 0.72], [-0.2, 0.7], [0.3, 0.72], [0.48, 0.78]]) b.box(c.brown, x - 0.07, 0.16, 0.14, y - 0.16);
      b.line(c.dark, 0.17, [-0.58, 1.02], [-0.82, 0.9], [-0.84, 0.5]);
      b.soft(c.brown, [[-0.62, 0.86], [-0.44, 1.12], [0.06, 1.06], [0.3, 1.28], [0.38, 1.66], [0.56, 1.76], [0.72, 1.62], [0.94, 1.4], [0.84, 1.26], [0.64, 1.32], [0.6, 0.96], [0.46, 0.66], [0, 0.6], [-0.48, 0.62]]);
      b.area(c.brown, [[0.42, 1.66], [0.46, 1.92], [0.58, 1.7]]);
      b.line(c.dark, 0.17, [0.4, 1.76], [0.24, 1.56], [0.14, 1.22]);
      b.area(c.red, [[-0.24, 0.84], [-0.2, 1.12], [0.1, 1.1], [0.14, 0.84]]);
      eye(b, c, 0.64, 1.54, 0.055);
    },
  },
  { // A ship
    ground: (c) => c.sky,
    draw: (b, c) => {
      b.oval(c.yellow, 0.62, 1.62, 0.22);
      b.box(c.brown, -0.05, 0.6, 0.08, 1.24);
      b.area(c.red, [[0.03, 1.86], [0.36, 1.76], [0.03, 1.66]]);
      b.soft(c.white, [[-0.62, 0.8], [-0.44, 1.26], [-0.58, 1.6], [0.0, 1.58], [0.34, 1.2], [0.2, 0.78]]);
      b.line(c.red, 0.1, [-0.48, 1.16], [0.0, 1.24], [0.32, 1.14]);
      b.area(c.red, [[-0.8, 0.72], [0.82, 0.72], [0.56, 0.26], [-0.56, 0.26]]);
      for (const x of [-0.4, 0, 0.4]) b.oval(c.yellow, x, 0.52, 0.08);
      b.box(c.blue, -1, 0, 2, 0.3);
      for (const x of [-0.8, -0.4, 0, 0.4, 0.8]) b.oval(c.blue, x, 0.3, 0.2, 0.1);
    },
  },
  { // A queen
    ground: (c) => c.sky,
    draw: (b, c) => {
      b.soft(c.dark, [[-0.6, 0.5], [-0.62, 1.1], [-0.3, 1.52], [0.3, 1.52], [0.62, 1.1], [0.6, 0.5], [0, 0.4]]);
      b.area(c.blue, [[-0.86, 0], [-0.5, 0.42], [0.5, 0.42], [0.86, 0]]);
      b.soft(c.white, [[-0.5, 0.36], [-0.3, 0.52], [0, 0.44], [0.3, 0.52], [0.5, 0.36], [0.2, 0.22], [-0.2, 0.22]]);
      b.soft(c.skin, [[-0.38, 0.9], [-0.34, 1.26], [0, 1.42], [0.34, 1.26], [0.38, 0.9], [0, 0.46]]);
      b.area(c.yellow, [[-0.42, 1.36], [-0.54, 1.86], [-0.24, 1.62], [0, 1.94], [0.24, 1.62], [0.54, 1.86], [0.42, 1.36]]);
      for (const x of [-0.26, 0, 0.26]) b.oval(c.red, x, 1.48, 0.06);
      for (const x of [-0.17, 0.17]) { eye(b, c, x, 1.04, 0.055); b.oval(c.red, x * 1.4, 0.86, 0.07, 0.05); }
      b.line(c.red, 0.07, [-0.12, 0.76], [0, 0.7], [0.12, 0.76]);
      b.oval(c.green, 0, 0.24, 0.08);
    },
  },
  { // A cat
    ground: (c) => c.green,
    draw: (b, c) => {
      b.soft(c.orange, [[-0.5, 0], [-0.44, 0.5], [0, 0.7], [0.44, 0.5], [0.5, 0]]);
      for (const s of [-1, 1]) { b.area(c.orange, [[s * 0.62, 1.1], [s * 0.6, 1.84], [s * 0.12, 1.5]]); b.area(c.rose, [[s * 0.52, 1.3], [s * 0.52, 1.64], [s * 0.26, 1.46]]); }
      b.oval(c.orange, 0, 1.06, 0.68, 0.52);
      for (const x of [-0.18, 0, 0.18]) b.area(c.brown, [[x - 0.05, 1.56], [x + 0.05, 1.56], [x, 1.32]]);
      for (const s of [-1, 1]) { b.oval(c.yellow, s * 0.28, 1.12, 0.15, 0.16); b.oval(c.dark, s * 0.28, 1.12, 0.055, 0.14); b.line(c.white, 0.045, [s * 0.32, 0.88], [s * 0.86, 0.94]); b.line(c.white, 0.045, [s * 0.32, 0.8], [s * 0.82, 0.7]); }
      b.oval(c.white, 0, 0.8, 0.24, 0.16);
      b.area(c.red, [[-0.08, 0.94], [0.08, 0.94], [0, 0.84]]);
      b.line(c.dark, 0.045, [-0.12, 0.74], [-0.05, 0.7], [0, 0.8], [0.05, 0.7], [0.12, 0.74]);
      b.line(c.white, 0.08, [-0.2, 0.3], [0, 0.24], [0.2, 0.3]);
    },
  },
  { // A house at night
    ground: (c) => c.blue,
    draw: (b, c) => {
      b.oval(c.yellow, -0.6, 1.6, 0.2); b.oval(c.blue, -0.5, 1.66, 0.17);
      for (const [x, y] of [[0.66, 1.76], [0.2, 1.84], [-0.2, 1.7], [0.82, 1.36]]) b.oval(c.white, x, y, 0.045);
      b.box(c.green, -1, 0, 2, 0.3);
      b.box(c.brown, 0.62, 0.26, 0.1, 0.4); b.oval(c.green, 0.67, 0.86, 0.24, 0.34);
      b.box(c.brown, 0.1, 1.2, 0.16, 0.36);
      b.box(c.white, -0.52, 0.24, 0.88, 0.76);
      b.area(c.red, [[-0.68, 0.96], [-0.08, 1.54], [0.52, 0.96]]);
      b.box(c.brown, -0.18, 0.24, 0.24, 0.46);
      for (const x of [-0.44, 0.12]) b.box(c.yellow, x, 0.62, 0.18, 0.2);
    },
  },
  { // A flower in a pot
    ground: (c) => c.rose,
    draw: (b, c) => {
      b.line(c.green, 0.1, [0, 0.5], [0.04, 0.8], [0, 1.2]);
      for (const s of [-1, 1]) b.soft(c.green, [[0, 0.58], [s * 0.26, 0.86], [s * 0.6, 0.9], [s * 0.36, 0.64]]);
      for (let k = 0; k < 8; k++) b.oval(k % 2 ? c.red : c.orange, ...polar(0.34, k * 0.785, 0, 1.36), 0.22, 0.13, k * 0.785);
      b.oval(c.yellow, 0, 1.36, 0.2);
      b.area(c.blue, [[-0.42, 0.56], [0.42, 0.56], [0.28, 0.06], [-0.28, 0.06]]);
      b.box(c.blue, -0.5, 0.48, 1, 0.14);
      b.line(c.yellow, 0.07, [-0.34, 0.26], [-0.12, 0.38], [0.12, 0.26], [0.34, 0.38]);
    },
  },
  { // A fish
    ground: (c) => c.blue,
    draw: (b, c) => {
      b.area(c.orange, [[-0.4, 1.0], [-0.9, 1.44], [-0.8, 1.0], [-0.9, 0.56]]);
      b.area(c.red, [[-0.2, 1.36], [0.14, 1.74], [0.34, 1.34]]);
      b.soft(c.orange, [[-0.52, 1.0], [-0.1, 1.44], [0.46, 1.38], [0.82, 1.02], [0.46, 0.62], [-0.1, 0.56]]);
      for (const x of [-0.16, 0.14]) b.soft(c.white, [[x, 1.44], [x + 0.13, 1.42], [x + 0.18, 1], [x + 0.13, 0.6], [x, 0.58], [x + 0.06, 1]]);
      eye(b, c, 0.56, 1.12, 0.09);
      b.line(c.dark, 0.05, [0.74, 0.94], [0.62, 0.88], [0.54, 0.92]);
      for (const [x, y, r] of [[0.84, 1.4, 0.06], [0.78, 1.62, 0.08], [0.88, 1.82, 0.05]]) b.oval(c.sky, x, y, r);
      for (const x of [-0.7, -0.5, 0.5, 0.72]) b.line(c.green, 0.09, [x, 0], [x + 0.08, 0.2], [x - 0.02, 0.42]);
    },
  },
  { // A balloon ride
    ground: (c) => c.sky,
    draw: (b, c) => {
      for (const [x, y] of [[-0.66, 0.66], [0.66, 1.5]]) { b.oval(c.white, x, y, 0.24, 0.1); b.oval(c.white, x + 0.08, y + 0.08, 0.13, 0.1); }
      b.oval(c.red, 0, 1.28, 0.54, 0.58);
      for (const [x, w] of [[-0.28, 0.12], [0, 0.15], [0.28, 0.12]]) b.oval(c.yellow, x, 1.28, w, 0.57 - Math.abs(x) * 0.36);
      b.area(c.red, [[-0.34, 0.86], [0.34, 0.86], [0.14, 0.6], [-0.14, 0.6]]);
      for (const x of [-0.13, 0.13]) b.line(c.dark, 0.035, [x, 0.62], [x * 0.9, 0.42]);
      b.oval(c.skin, 0, 0.5, 0.09);
      b.area(c.brown, [[-0.18, 0.42], [0.18, 0.42], [0.14, 0.16], [-0.14, 0.16]]);
    },
  },
  { // A pear with a guest
    ground: (c) => c.violet,
    draw: (b, c) => {
      b.box(c.yellow, -1, 0, 2, 0.32);
      b.soft(c.green, [[0, 1.6], [0.24, 1.42], [0.3, 1.1], [0.56, 0.7], [0.4, 0.28], [0, 0.2], [-0.4, 0.28], [-0.56, 0.7], [-0.3, 1.1], [-0.24, 1.42]]);
      b.line(c.brown, 0.08, [0, 1.54], [0.04, 1.72], [0.14, 1.84]);
      b.soft(c.orange, [[0.1, 1.7], [0.36, 1.86], [0.58, 1.74], [0.34, 1.62]]);
      b.oval(c.dark, 0.14, 0.72, 0.17);
      b.line(c.rose, 0.18, [0.14, 0.7], [0.4, 0.78], [0.62, 0.98], [0.7, 1.2]);
      eye(b, c, 0.66, 1.2, 0.045);
      b.oval(c.white, -0.24, 0.9, 0.07, 0.16);
    },
  },
];
/** What the ninth mug shows, whatever lies before it */
const SURPRISE: { ground: (c: Colors) => string; draw: Picture } = {
  ground: (c) => c.yellow,
  draw: (b, c) => {
    for (const s of [-1, 1]) { b.oval(c.green, s * 0.4, 1.44, 0.28); b.oval(c.white, s * 0.4, 1.48, 0.2); b.oval(c.dark, s * 0.34, 1.46, 0.1); }
    b.soft(c.green, [[-0.84, 0.8], [-0.5, 1.34], [0.5, 1.34], [0.84, 0.8], [0.5, 0.24], [-0.5, 0.24]]);
    b.soft(c.dark, [[-0.6, 0.92], [0, 0.78], [0.6, 0.92], [0.34, 0.5], [-0.34, 0.5]]);
    b.soft(c.red, [[-0.18, 0.66], [0.18, 0.66], [0.24, 0.24], [0, 0.06], [-0.24, 0.24]]);
    for (const s of [-1, 1]) b.oval(c.rose, s * 0.62, 1.02, 0.12, 0.08);
  },
};
const blank: Picture = (b, c) => { b.line(c.sky, 0.05, [-0.5, 0.5], [-0.2, 1.3], [0.2, 0.7], [0.5, 1.4]); };

// ── Things on the table, about one unit wide ─────────

type Thing = (p: Pen, c: Colors, wood: string) => void;
const crumb = (p: Pen, color: string, spots: readonly Dot[]) => { for (const [x, y] of spots) p.disc(color, x, y, 0.016, 0.012); };
const THINGS: readonly Thing[] = [
  (p, c) => { // Tea
    p.ball(c.white, 0, 0.06, 0.34, 0.2); p.stroke(c.blue, 0.014, (g) => g.ellipse(0, 0.055, 0.29, 0.165, 0, 0, TAU));
    p.arc(c.white, 0.05, 0.2, -0.03, 0.08, -1.4, 1.6);
    p.form(c.white, (g) => { g.moveTo(-0.19, -0.1); g.quadraticCurveTo(-0.17, 0.14, 0, 0.14); g.quadraticCurveTo(0.17, 0.14, 0.19, -0.1); g.closePath(); });
    p.ball(c.white, 0, -0.1, 0.19, 0.085); p.disc(c.orange, 0, -0.09, 0.155, 0.062);
    for (const x of [-0.12, 0, 0.12]) p.disc(c.red, x, 0.02 + (x ? 0 : 0.02), 0.026);
    p.curve(withAlpha(c.white, 0.8), 0.022, [[-0.03, -0.2], [0.03, -0.28], [-0.03, -0.36], [0.02, -0.44]]);
  },
  (p, c, wood) => { // Brushes
    for (const [k, color] of [c.red, c.blue, c.yellow].entries()) p.at(-0.02 + k * 0.17, 0.0, 1, (q) => { q.box(color, -0.024, -0.12, 0.048, 0.46, 0.02); q.box(c.white, -0.03, -0.2, 0.06, 0.09); q.blob(deep(p.look, wood, 0.7), [[-0.034, -0.2], [-0.045, -0.29], [0, -0.42], [0.045, -0.29], [0.034, -0.2]]); q.disc([c.green, c.orange, c.violet][k], 0, -0.36, 0.02, 0.045); }, 0.5 - k * 0.24);
    p.blob(c.green, [[-0.42, 0.02], [-0.3, -0.05], [-0.2, 0.04], [-0.28, 0.13], [-0.4, 0.12]], 0); p.disc(c.green, -0.44, 0.16, 0.03);
  },
  (p, c, wood) => { // Biscuits
    p.ball(c.sky, 0, 0, 0.38, 0.25); p.ball(c.white, 0, 0, 0.29, 0.18);
    for (const [x, y] of [[-0.12, -0.03], [0.1, -0.05], [0.0, 0.07]]) { p.ball(lerpColor(c.orange, c.brown, 0.3), x, y, 0.12, 0.09); for (const [dx, dy] of [[-0.04, -0.02], [0.04, 0.0], [0, 0.035]]) p.disc(c.dark, x + dx, y + dy, 0.016, 0.012); }
    crumb(p, lerpColor(c.brown, wood, 0.2), [[0.44, 0.14], [0.5, 0.06], [0.42, 0.24], [-0.42, 0.2], [0.34, 0.28]]);
  },
  (p, c, wood) => { // A palette
    p.blob(lerpColor(wood, c.white, 0.5), [[-0.42, 0.04], [-0.26, -0.2], [0.12, -0.26], [0.42, -0.08], [0.36, 0.16], [0.12, 0.12], [0.02, 0.24], [-0.26, 0.22]]);
    p.ball(wood, 0.24, 0.03, 0.05, 0.04);
    for (const [k, color] of [c.red, c.yellow, c.blue, c.green, c.violet].entries()) { const [x, y] = [[-0.28, 0.06], [-0.18, -0.09], [0, -0.14], [0.18, -0.12], [-0.1, 0.1]][k]; p.blob(color, [[x - 0.06, y], [x, y - 0.05], [x + 0.07, y - 0.01], [x + 0.02, y + 0.05], [x - 0.04, y + 0.04]], 0); p.disc(withAlpha(c.white, 0.6), x - 0.01, y - 0.015, 0.014, 0.01); }
  },
  (p, c) => { // Tubes of paint
    for (const [k, color] of [c.red, c.blue].entries()) p.at(-0.14 + k * 0.32, 0.02 + k * 0.05, 1, (q) => { q.poly(c.white, [[-0.09, 0.24], [0.09, 0.24], [0.075, -0.1], [-0.075, -0.1]]); q.flat(color, -0.08, -0.04, 0.16, 0.16); q.box(c.white, -0.1, 0.22, 0.2, 0.045, 0.01); q.box(c.dark, -0.035, -0.17, 0.07, 0.07, 0.01); if (!k) q.limb(color, [[0, -0.2], [0.04, -0.28], [-0.06, -0.34], [0.04, -0.4]], [0.03, 0.035, 0.03, 0.012], 0); }, -0.5 + k * 0.9);
  },
  (p, c) => { // An apple, one bite
    p.disc(withAlpha(c.dark, 0.16), 0.03, 0.14, 0.2, 0.06);
    p.blob(c.red, [[0, -0.14], [0.16, -0.18], [0.23, -0.02], [0.13, 0.16], [0, 0.14], [-0.13, 0.16], [-0.23, -0.02], [-0.16, -0.18]]);
    p.blob(c.white, [[0.24, -0.1], [0.14, -0.08], [0.12, 0.0], [0.15, 0.08], [0.23, 0.06]], 0.01);
    p.line(c.brown, 0.03, [0, -0.13], [0.03, -0.25]); p.blob(c.green, [[0.03, -0.2], [0.12, -0.29], [0.2, -0.25], [0.11, -0.18]]);
    p.disc(withAlpha(c.white, 0.6), -0.11, -0.06, 0.03, 0.05);
  },
];

/** It looks at the smear before the mug on the left and sees a cat */
function realCat(p: Pen, c: Colors, coat: string) {
  const dark = deep(p.look, coat, 0.35);
  p.disc(withAlpha(c.dark, 0.16), 0.04, 0.3, 0.32, 0.08);
  p.limb(coat, [[0.2, 0.22], [0.4, 0.2], [0.44, 0.0], [0.36, -0.12]], [0.055, 0.055, 0.045, 0.03]);
  p.blob(coat, [[-0.14, 0.3], [-0.16, 0.0], [-0.04, -0.2], [0.14, -0.14], [0.27, 0.1], [0.26, 0.3]]);
  for (const x of [-0.12, 0.0]) p.ball(coat, x, 0.29, 0.06, 0.04);
  for (const y of [-0.02, 0.09]) p.limb(dark, [[0.24, y + 0.02], [0.13, y]], [0.03, 0.008], 0);
  p.at(-0.12, -0.28, 1, (h) => {
    for (const s of [-1, 1]) { h.poly(coat, [[s * 0.17, -0.02], [s * 0.17, -0.25], [s * 0.03, -0.14]]); h.facet(c.rose, [s * 0.14, -0.1], [s * 0.145, -0.19], [s * 0.07, -0.14]); }
    h.ball(coat, 0, 0, 0.2, 0.165);
    for (const s of [-1, 1]) { h.ball(c.white, s * 0.075 - 0.02, 0.0, 0.052, 0.055, 0, 0.01); h.disc(c.dark, s * 0.075 - 0.04, 0.022, 0.026, 0.032); }
    h.facet(c.red, [-0.055, 0.062], [-0.005, 0.062], [-0.03, 0.088]);
    for (const s of [-1, 1]) for (const y of [0.07, 0.1]) h.line(c.white, 0.01, [s * 0.09 - 0.03, y], [s * 0.24 - 0.03, y + (y - 0.08)]);
    h.arc(c.dark, 0.012, -0.03, 0.105, 0.026, 0, Math.PI);
    for (const x of [-0.05, 0, 0.05]) h.line(dark, 0.02, [x, -0.15], [x * 0.8, -0.095]);
  }, -0.2);
}

export const magicMugMirrors: PatternGenerator = {
  name: 'magic-mug-mirrors',
  displayName: 'Magic Mug Mirrors',
  description:
    'Shining mugs and cans stand on stretched and crooked paintings, and in their mirrors everything is right: a smear becomes a horse, a puddle a ship, a carpet a queen. A cat looks at the smear and sees a cat, and one mug shows something quite different.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stretch = getParam(options, paramDefs, 'stretch');
    const pictures = getParam(options, paramDefs, 'pictures');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 80) * getParam(options, paramDefs, 'mugSize');
    const [slideX, slideY, first, wave] = rolls(forkRand(rand), 4);
    const mugAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);
    const boardAt = forkPlaces(rand);

    const tone = (level: number) => lerpColor(ink, pale, level);
    const c: Colors = single
      ? { red: tone(0.42), orange: tone(0.62), yellow: tone(0.86), green: tone(0.5), blue: tone(0.24), sky: tone(0.76), violet: tone(0.34), rose: tone(0.8), white: tone(0.97), dark: tone(0.05), brown: tone(0.3), skin: tone(0.9) }
      : { red: near(look, 6, 0.48), orange: near(look, 26, 0.64), yellow: near(look, 46, 0.82), green: near(look, 150, 0.46), blue: near(look, 214, 0.36), sky: near(look, 200, 0.7), violet: near(look, 290, 0.4), rose: near(look, 345, 0.74), white: pale, dark: tone(0.05), brown: lerpColor(near(look, 20, 0.4), ink, 0.1), skin: look.skins[0] };
    const wood = single ? tone(night ? 0.12 : 0.7) : night ? lerpColor(near(look, 214, 0.2), ink, 0.1) : lerpColor(near(look, 34, 0.7), pale, 0.2);
    const steels = (single ? [0.7, 0.8] : [0.74, 0.8]).map((level) => (single ? tone(level) : lerpColor(near(look, 205, level), tone(level), 0.45)));

    ctx.fillStyle = wood;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.016);

    const STEP = 2.16;
    const ROW = 1.98;
    const slots = (step: number, margin: number, shift: number, draw: (x: number, k: number) => void) => {
      for (let k = Math.floor((-halfX - margin) / step - shift) - 1; (k + shift) * step < halfX + margin; k++) if ((k + shift) * step > -halfX - margin) draw((k + shift) * step, k);
    };
    const baseY = (slideY - 0.5) * 0.4 * ROW + 0.35;
    // The boards of the table
    const board = 0.66;
    for (let i = Math.floor(-halfY / board) - 2; i * board < halfY + board; i++) {
      const y = i * board + baseY;
      const own = rolls(boardAt(i, 0), 2);
      pen.flat(lerpColor(wood, i % 2 ? ink : pale, 0.03 + own[0] * 0.05), -halfX - 0.5, y, halfX * 2 + 1, board);
      const vein = lerpColor(wood, night ? pale : ink, 0.13);
      pen.line(lerpColor(wood, ink, 0.3), 0.018, [-halfX - 0.5, y], [halfX + 0.5, y]);
      slots(1.7, 1.2, wave + i * 0.37, (x, k) => {
        const [a, b] = rolls(boardAt(i, k + 5000), 2);
        pen.curve(vein, 0.012, [[x, y + 0.14 + a * 0.1], [x + 0.4, y + 0.2 + a * 0.1], [x + 0.9, y + 0.13 + b * 0.12]]);
        pen.curve(vein, 0.012, [[x + 0.5, y + 0.42 + b * 0.1], [x + 0.9, y + 0.47], [x + 1.4, y + 0.42 + a * 0.08]]);
        if (a < 0.3) for (const r of [0.05, 0.1]) pen.stroke(vein, 0.012, (g) => g.ellipse(x + 1.2, y + 0.22, r * 1.8, r * 0.8, 0, 0, TAU));
      });
    }

    const [R, HIGH] = [0.4, 0.98];
    const FAN = 1.18;
    const LONG = 0.52 + stretch * 0.28;
    // The table is seen from above and in front, so circles on it are flat
    const [TILT, FLAT] = [0.84, 0.35];
    const onTable: Place = (x, y) => { const [a, out] = [x * FAN, (y / 2) * LONG]; return [Math.sin(a) * (R * 1.05 + out), Math.cos(a) * (R * FLAT * 1.25 + out * TILT)]; };
    const inMirror: Place = (x, y) => { const a = x * 1.2; return [(Math.sin(a) / Math.sin(1.2)) * R * 0.9, -0.05 - (y / 2) * (HIGH - 0.17) + (Math.cos(a) - 0.4) * R * 0.3]; };

    for (let row = Math.floor(-halfY / ROW) - 2; ; row++) {
      const foot = row * ROW + baseY;
      if (foot - 1.5 > halfY) break;
      if (foot + 1.2 < -halfY) continue;
      const shift = slideX + (wrap(row, 2) ? 0.5 : 0);
      const serialOf = (k: number) => wrap(k * 2 + row * 3 + Math.floor(first * 10), 10);
      slots(STEP, 1.3, shift, (x, k) => {
        const own = rolls(mugAt(row, k), 5);
        const serial = serialOf(k);
        const odd = serial === 9;
        const painted = PICTURES[odd ? 5 : serial];
        const done = own[0] < pictures;
        const shown = odd && done ? SURPRISE : painted;
        const steel = steels[k & 1];
        const can = own[1] < 0.4;
        pen.at(x, foot, 1, (p) => {
          // The paper, with a white border and a shadow
          const sheet = (place: Place, by: number): Dot[] => [...Array.from({ length: 21 }, (_, i) => place((i / 10 - 1) * (1 + by), -by * 0.6)), ...Array.from({ length: 21 }, (_, i) => place((1 - i / 10) * (1 + by), 2 + by * 2.2))];
          p.poly(withAlpha(ink, 0.2), sheet(onTable, 0.09).map(([a, b]): Dot => [a + 0.04, b + 0.05]), 0);
          p.poly(c.white, sheet(onTable, 0.09), 0.01);
          const lying = new Bent(p, onTable);
          lying.box(done ? painted.ground(c) : c.white, -1, 0, 2, 2);
          p.clip((g) => { for (const spot of sheet(onTable, 0)) g.lineTo(...spot); g.closePath(); }, () => (done ? painted.draw : blank)(lying, c));
          p.disc(withAlpha(ink, 0.3), 0.05, 0.03, R * 1.06, R * 0.42);

          // The mug
          const edge = deep(look, steel, 0.4);
          if (!can) p.form(steel, (g) => { g.moveTo(R * 0.9, -0.78); g.bezierCurveTo(R + 0.42, -0.86, R + 0.4, -0.18, R * 0.9, -0.2); g.lineTo(R * 0.9, -0.31); g.bezierCurveTo(R + 0.24, -0.28, R + 0.26, -0.72, R * 0.9, -0.67); g.closePath(); });
          const wall = (g: Ctx) => { g.moveTo(-R, -HIGH); g.lineTo(-R, 0); g.ellipse(0, 0, R, R * FLAT, 0, Math.PI, 0, true); g.lineTo(R, -HIGH); g.closePath(); };
          p.form(steel, wall, 0.024);
          p.clip(wall, () => {
            const mirror = new Bent(p, inMirror);
            mirror.box(done ? shown.ground(c) : c.white, -1, 0, 2, 2);
            (done ? shown.draw : blank)(mirror, c);
            // Edges of the mirror: dark, bright, then the picture
            for (const s of [-1, 1]) { p.flat(edge, s * R - 0.035, -HIGH - 0.2, 0.07, HIGH + 0.4); p.flat(withAlpha(ink, 0.16), s * R * 0.84 - 0.05, -HIGH, 0.1, HIGH + 0.2); }
            p.flat(withAlpha(pale, 0.62), -R * 0.76, -HIGH, 0.045, HIGH + 0.2);
            p.flat(withAlpha(pale, 0.34), -R * 0.6, -HIGH, 0.022, HIGH + 0.2);
            p.flat(withAlpha(pale, 0.4), R * 0.7, -HIGH, 0.03, HIGH + 0.2);
          });
          if (can) for (const y of [-HIGH + 0.075, 0.0]) p.stroke(edge, 0.022, (g) => g.ellipse(0, y, R, R * FLAT, 0, 0, Math.PI));
          p.ball(steel, 0, -HIGH, R, R * FLAT, 0, 0.024);
          p.ball(deep(look, steel, 0.55), 0, -HIGH + 0.008, R * 0.88, R * 0.285, 0, 0);
          if (own[2] < 0.6) { // Somebody works here
            p.clip((g) => { g.rect(-1, -2.2, 2, 2.2 - HIGH); g.ellipse(0, -HIGH + 0.008, R * 0.88, R * 0.285, 0, 0, Math.PI); }, () => {
              for (let i = 0; i < 3; i++) p.at(-0.14 + i * 0.13, -HIGH + 0.06, 1, (q) => { const color = [c.red, c.yellow, c.blue, c.green][(i + k + 400) % 4]; q.box(color, -0.022, -0.32, 0.044, 0.36, 0.01, 0.012); q.box(c.white, -0.028, -0.38, 0.056, 0.07, 0.006, 0.012); q.blob(c.brown, [[-0.03, -0.37], [-0.036, -0.43], [0, -0.51], [0.036, -0.43], [0.03, -0.37]], 0.012); }, -0.3 + i * 0.3 + (own[3] - 0.5) * 0.2);
            });
          } else { p.disc(c.orange, 0, -HIGH + 0.03, R * 0.76, R * 0.21); if (own[2] > 0.8) p.curve(withAlpha(c.white, 0.8), 0.026, [[0, -HIGH - 0.04], [0.05, -HIGH - 0.14], [-0.04, -HIGH - 0.24], [0.03, -HIGH - 0.34]]); }
        });
      });
      // Between the mugs
      slots(STEP, 1, shift + 0.5, (x, k) => {
        const own = rolls(thingAt(row, k), 4);
        const guest = serialOf(k) === 3 || serialOf(k + 1) === 3;
        for (let i = 0; i < 3; i++) if (own[i + 1] < 0.6) pen.disc([c.red, c.blue, c.yellow][i], x - 0.4 + own[i + 1] * 1.2, foot - 0.86 + own[(i + 2) % 4] * 0.2, 0.026 + own[i] * 0.02, 0.02 + own[i] * 0.014);
        pen.at(x + 0.06, foot - 0.38, guest ? 1.12 : 0.96, (p) => (guest ? realCat(p, c, single ? tone(0.36) : serialOf(k) === 3 ? c.orange : lerpColor(ink, pale, 0.3)) : THINGS[wrap(k + row * 2 + Math.floor(own[0] * 2) * 3, THINGS.length)](p, c, wood)), 0, guest && serialOf(k) !== 3);
      });
    }
    ctx.restore();
  },
};
