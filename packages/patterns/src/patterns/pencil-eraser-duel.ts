import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drawingSize', label: 'Drawing Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'duel', label: 'Duel (drawing to erasing)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'crumbs', label: 'Crumbs', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
    /** Makes flat drawings larger all round */
    readonly grow = 0,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor, grow } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor, grow / size));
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
    if (flatColor && this.grow > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = this.grow * 2;
      ctx.strokeStyle = flatColor;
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
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 300 ? 16 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
    trace(this.grow);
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
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel) + this.grow * 2;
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

// ── What gets drawn: lines in the order of the pencil, about one unit wide and high ─────────

type Line = readonly Dot[];

/** A soft line through a few points */
const soft = (...points: Dot[]): Line => sampleLimb(points, [0], points.length < 3 ? 1 : 6).map(([x, y]): Dot => [x, y]);
const loop = (...points: Dot[]): Line => {
  const wrapped = [points[points.length - 1], ...points, points[0], points[1]];
  const line = sampleLimb(wrapped, [0], 6).map(([x, y]): Dot => [x, y]);
  return line.slice(6, line.length - 6);
};
const straight = (...points: Dot[]): Line => points;
const ring = (x: number, y: number, rx: number, ry = rx, from = 0, to = TAU): Line => Array.from({ length: 25 }, (_, i): Dot => [x + Math.cos(mix(from, to, i / 24)) * rx, y + Math.sin(mix(from, to, i / 24)) * ry]);

interface Picture {
  /** Circles and axes that help at the start */
  guides: readonly Line[];
  lines: readonly Line[];
  /** Areas with hatching */
  shade: readonly Line[];
  /** What it has to say when half of it is gone */
  upset?: boolean;
}

const wheel = (x: number, y: number, r: number): Line[] => [ring(x, y, r), ring(x, y, r * 0.86), ...[0, 1, 2, 3].map((i) => straight([x + Math.cos(i * 0.785) * r * 0.86, y + Math.sin(i * 0.785) * r * 0.86], [x - Math.cos(i * 0.785) * r * 0.86, y - Math.sin(i * 0.785) * r * 0.86]))];

const PICTURES: readonly Picture[] = [
  { // Cat
    guides: [ring(-0.04, 0.18, 0.24, 0.27), ring(0.02, -0.2, 0.18, 0.16), straight([0.02, -0.5], [0.0, 0.5]), straight([-0.22, -0.18], [0.26, -0.18])],
    lines: [
      soft([-0.13, -0.08], [-0.25, 0.08], [-0.28, 0.28], [-0.2, 0.42], [0.02, 0.44], [0.18, 0.43]),
      soft([0.13, -0.08], [0.15, 0.1], [0.12, 0.28], [0.2, 0.42]),
      straight([-0.14, -0.27], [-0.17, -0.46], [-0.04, -0.36]),
      straight([0.08, -0.36], [0.2, -0.46], [0.18, -0.26]),
      soft([-0.04, -0.36], [0.02, -0.37], [0.08, -0.36]),
      soft([-0.14, -0.27], [-0.17, -0.18], [-0.12, -0.08], [0.02, -0.04], [0.15, -0.08], [0.2, -0.17], [0.18, -0.26]),
      ring(-0.06, -0.21, 0.035, 0.045), ring(0.1, -0.21, 0.035, 0.045), ring(-0.055, -0.205, 0.012, 0.03), ring(0.095, -0.205, 0.012, 0.03),
      straight([0.0, -0.15], [0.04, -0.15], [0.02, -0.13], [0.0, -0.15]),
      loop([-0.02, -0.11], [0.02, -0.12], [0.06, -0.11], [0.04, -0.065], [0.0, -0.065]),
      soft([-0.12, -0.15], [-0.24, -0.18], [-0.32, -0.17]), soft([-0.12, -0.12], [-0.24, -0.11], [-0.31, -0.08]),
      soft([0.15, -0.15], [0.27, -0.18], [0.35, -0.17]), soft([0.15, -0.12], [0.27, -0.11], [0.34, -0.08]),
      soft([-0.24, 0.38], [-0.4, 0.4], [-0.47, 0.24], [-0.4, 0.1]), soft([-0.24, 0.3], [-0.36, 0.32], [-0.39, 0.22], [-0.34, 0.12]), soft([-0.4, 0.1], [-0.37, 0.07], [-0.34, 0.12]),
      soft([0.0, 0.2], [0.02, 0.34], [-0.02, 0.44]), soft([-0.18, 0.2], [-0.08, 0.26], [-0.06, 0.38]),
      soft([-0.23, 0.04], [-0.14, 0.05], [-0.09, 0.02]), soft([-0.27, 0.15], [-0.17, 0.16], [-0.11, 0.12]), soft([-0.28, 0.26], [-0.2, 0.26], [-0.16, 0.23]),
      soft([-0.02, -0.35], [0.0, -0.3], [0.01, -0.28]), soft([0.05, -0.35], [0.04, -0.3], [0.035, -0.28]),
    ],
    shade: [soft([-0.13, -0.08], [-0.25, 0.08], [-0.28, 0.28], [-0.2, 0.42], [-0.06, 0.44], [-0.1, 0.24], [-0.02, -0.02]), straight([-0.14, -0.27], [-0.17, -0.46], [-0.04, -0.36]), straight([0.08, -0.36], [0.2, -0.46], [0.18, -0.26])],
    upset: true,
  },
  { // A horse at a gallop
    guides: [ring(-0.16, -0.02, 0.17, 0.14), ring(0.12, -0.04, 0.15, 0.14), ring(0.37, -0.29, 0.1, 0.07), straight([-0.3, -0.06], [0.42, -0.34]), straight([-0.5, 0.42], [0.5, 0.42])],
    lines: [
      soft([-0.32, -0.08], [-0.2, -0.16], [-0.02, -0.12], [0.1, -0.16], [0.2, -0.3], [0.28, -0.38]),
      straight([0.28, -0.38], [0.3, -0.46], [0.34, -0.39]),
      soft([0.34, -0.39], [0.42, -0.32], [0.5, -0.25], [0.49, -0.2], [0.43, -0.2], [0.35, -0.23]),
      soft([0.35, -0.23], [0.3, -0.18], [0.26, -0.06], [0.24, 0.04]),
      soft([0.24, 0.04], [0.1, 0.1], [-0.08, 0.06], [-0.16, 0.1]),
      soft([0.24, 0.02], [0.38, 0.04], [0.48, 0.0], [0.44, 0.09], [0.4, 0.13]), soft([0.2, 0.08], [0.36, 0.1], [0.42, 0.07], [0.39, 0.12]),
      soft([0.12, 0.09], [0.24, 0.2], [0.34, 0.2], [0.32, 0.29], [0.28, 0.32]), soft([0.05, 0.09], [0.2, 0.25], [0.29, 0.25], [0.27, 0.3]),
      soft([-0.32, -0.06], [-0.34, 0.08], [-0.44, 0.16], [-0.42, 0.28], [-0.48, 0.34]), soft([-0.22, 0.1], [-0.3, 0.17], [-0.37, 0.2], [-0.37, 0.29], [-0.43, 0.35], [-0.48, 0.34]),
      soft([-0.16, 0.1], [-0.18, 0.2], [-0.28, 0.26], [-0.26, 0.38], [-0.31, 0.42]), soft([-0.08, 0.07], [-0.11, 0.22], [-0.21, 0.29], [-0.2, 0.39], [-0.25, 0.43]),
      soft([-0.32, -0.08], [-0.44, -0.16], [-0.52, -0.06], [-0.6, -0.08]), soft([-0.33, -0.04], [-0.44, -0.08], [-0.5, 0.02], [-0.58, 0.0]),
      soft([0.28, -0.38], [0.18, -0.4], [0.1, -0.32]), soft([0.24, -0.33], [0.14, -0.33], [0.06, -0.24]), soft([0.19, -0.27], [0.1, -0.27], [0.02, -0.18]),
      ring(0.385, -0.31, 0.012, 0.014), ring(0.475, -0.235, 0.007, 0.009), soft([0.44, -0.21], [0.47, -0.215], [0.49, -0.225]),
      soft([-0.56, 0.4], [-0.6, 0.34], [-0.67, 0.36], [-0.66, 0.42]), soft([-0.7, 0.3], [-0.75, 0.25], [-0.8, 0.29]),
    ],
    shade: [soft([-0.32, -0.02], [-0.16, 0.0], [0.05, -0.02], [0.24, 0.0], [0.2, 0.07], [0.05, 0.1], [-0.16, 0.1], [-0.3, 0.1]), soft([0.28, -0.38], [0.18, -0.4], [0.06, -0.24], [0.02, -0.17], [0.12, -0.18], [0.22, -0.32])],
  },
  { // Ship
    guides: [ring(-0.02, -0.12, 0.34), straight([-0.5, 0.24], [0.5, 0.24]), straight([0, -0.5], [0, 0.42])],
    lines: [
      soft([-0.44, 0.1], [-0.36, 0.3], [-0.2, 0.36], [0.2, 0.36], [0.34, 0.28], [0.46, 0.04]),
      soft([-0.44, 0.1], [-0.2, 0.17], [0.1, 0.17], [0.46, 0.04]),
      straight([0.0, 0.16], [0.0, -0.48]), straight([0.03, 0.16], [0.03, -0.48]),
      soft([0.05, -0.4], [0.24, -0.34], [0.32, -0.18], [0.27, -0.04], [0.05, 0.02]), straight([0.05, -0.4], [0.05, 0.08]),
      soft([0.05, 0.08], [0.18, 0.06], [0.3, 0.02]),
      straight([-0.03, -0.42], [-0.38, 0.05], [-0.03, 0.09], [-0.03, -0.42]),
      soft([0.03, -0.48], [0.1, -0.52], [0.16, -0.47], [0.22, -0.49]), soft([0.03, -0.42], [0.1, -0.45], [0.16, -0.41], [0.22, -0.43]), straight([0.22, -0.49], [0.22, -0.43]),
      ring(-0.18, 0.26, 0.03), ring(0.0, 0.27, 0.03), ring(0.18, 0.25, 0.03),
      soft([-0.56, 0.4], [-0.46, 0.35], [-0.36, 0.42], [-0.24, 0.37], [-0.12, 0.44], [0.02, 0.38], [0.14, 0.44], [0.28, 0.37], [0.4, 0.42], [0.54, 0.34]),
      soft([-0.4, 0.5], [-0.28, 0.46], [-0.16, 0.51], [-0.02, 0.46], [0.12, 0.51], [0.26, 0.46]),
      soft([0.36, -0.36], [0.4, -0.4], [0.43, -0.36], [0.47, -0.41], [0.51, -0.37]),
    ],
    shade: [soft([-0.42, 0.14], [-0.2, 0.2], [0.1, 0.2], [0.44, 0.09], [0.32, 0.3], [0.18, 0.36], [-0.2, 0.36], [-0.35, 0.3]), straight([-0.03, -0.2], [-0.2, 0.06], [-0.03, 0.09])],
  },
  { // House
    guides: [straight([-0.36, 0.42], [-0.36, -0.42]), straight([0.32, 0.42], [0.32, -0.42]), straight([-0.5, 0.4], [0.5, 0.4]), straight([-0.48, -0.06], [0.48, -0.06]), straight([-0.02, -0.5], [-0.02, 0.45])],
    lines: [
      straight([-0.32, -0.04], [-0.32, 0.4], [0.28, 0.4], [0.28, -0.04]),
      straight([-0.42, -0.02], [-0.02, -0.38], [0.38, -0.02], [-0.42, -0.02]),
      straight([0.14, -0.24], [0.14, -0.42], [0.24, -0.42], [0.24, -0.15]),
      soft([0.19, -0.44], [0.12, -0.5], [0.2, -0.55], [0.3, -0.51], [0.36, -0.57], [0.46, -0.54]),
      straight([-0.09, 0.4], [-0.09, 0.14], [0.07, 0.14], [0.07, 0.4]), ring(0.04, 0.28, 0.012),
      straight([-0.26, 0.07], [-0.14, 0.07], [-0.14, 0.2], [-0.26, 0.2], [-0.26, 0.07]), straight([-0.2, 0.07], [-0.2, 0.2]), straight([-0.26, 0.135], [-0.14, 0.135]),
      straight([0.12, 0.07], [0.24, 0.07], [0.24, 0.2], [0.12, 0.2], [0.12, 0.07]), straight([0.18, 0.07], [0.18, 0.2]), straight([0.12, 0.135], [0.24, 0.135]),
      ring(-0.02, -0.17, 0.055), straight([-0.075, -0.17], [0.035, -0.17]), straight([-0.02, -0.225], [-0.02, -0.115]),
      soft([-0.56, 0.41], [-0.46, 0.38], [-0.36, 0.41]), soft([0.3, 0.41], [0.42, 0.38], [0.56, 0.41]),
      soft([0.4, 0.38], [0.41, 0.24], [0.4, 0.16]), loop([0.4, -0.04], [0.5, 0.04], [0.48, 0.16], [0.4, 0.2], [0.32, 0.14], [0.32, 0.02]),
      soft([-0.05, 0.42], [-0.1, 0.48], [-0.02, 0.54]), soft([0.05, 0.42], [0.06, 0.48], [0.14, 0.54]),
    ],
    shade: [straight([-0.42, -0.02], [-0.02, -0.38], [0.38, -0.02]), straight([0.12, -0.02], [0.28, -0.02], [0.28, 0.4], [0.12, 0.4]), loop([0.4, -0.04], [0.5, 0.04], [0.48, 0.16], [0.4, 0.2], [0.4, 0.1])],
  },
  { // Bicycle
    guides: [ring(-0.27, 0.2, 0.24), ring(0.3, 0.2, 0.24), straight([-0.56, 0.42], [0.58, 0.42]), straight([-0.27, 0.2], [0.3, 0.2])],
    lines: [
      ...wheel(-0.27, 0.2, 0.21), ...wheel(0.3, 0.2, 0.21),
      straight([-0.27, 0.2], [-0.12, -0.12], [0.2, -0.14], [0.02, 0.22], [-0.27, 0.2]), straight([-0.12, -0.12], [0.02, 0.22]),
      soft([0.3, 0.2], [0.23, 0.02], [0.18, -0.24]), soft([0.18, -0.24], [0.26, -0.29], [0.33, -0.24], [0.31, -0.18]),
      straight([-0.12, -0.12], [-0.15, -0.21]), loop([-0.26, -0.23], [-0.15, -0.26], [-0.05, -0.23], [-0.14, -0.19]),
      ring(0.02, 0.22, 0.055), straight([0.02, 0.22], [0.09, 0.32]), straight([0.05, 0.33], [0.13, 0.33]),
      straight([0.26, -0.2], [0.44, -0.2], [0.41, -0.04], [0.29, -0.04], [0.26, -0.2]), straight([0.275, -0.12], [0.425, -0.12]), straight([0.33, -0.2], [0.33, -0.04]), straight([0.385, -0.2], [0.38, -0.04]),
      ring(0.31, -0.25, 0.035), ring(0.39, -0.26, 0.035), soft([0.34, -0.22], [0.36, -0.32], [0.44, -0.36]),
    ],
    shade: [straight([0.27, -0.12], [0.43, -0.12], [0.41, -0.04], [0.29, -0.04]), loop([-0.26, -0.23], [-0.15, -0.26], [-0.05, -0.23], [-0.14, -0.19]), ring(0.02, 0.22, 0.055)],
  },
  { // Fish
    guides: [ring(-0.02, 0.0, 0.34, 0.22), straight([-0.5, 0], [0.55, 0]), straight([-0.12, -0.35], [-0.12, 0.35])],
    lines: [
      soft([-0.4, 0.02], [-0.26, -0.17], [-0.02, -0.24], [0.2, -0.13], [0.32, 0.0]), soft([-0.4, 0.02], [-0.26, 0.18], [-0.02, 0.23], [0.2, 0.13], [0.32, 0.0]),
      soft([0.32, 0.0], [0.42, -0.14], [0.54, -0.22], [0.5, 0.0], [0.54, 0.22], [0.42, 0.14], [0.32, 0.0]),
      soft([-0.18, -0.21], [-0.08, -0.38], [0.1, -0.35], [0.16, -0.16]), soft([-0.06, 0.23], [0.04, 0.36], [0.12, 0.32], [0.12, 0.19]),
      soft([-0.2, -0.15], [-0.14, 0.0], [-0.2, 0.16]),
      ring(-0.28, -0.05, 0.045), ring(-0.275, -0.045, 0.018), soft([-0.4, 0.04], [-0.33, 0.07], [-0.27, 0.06]),
      ...[[-0.04, -0.1], [-0.04, 0.02], [-0.04, 0.14], [0.06, -0.04], [0.06, 0.08], [0.15, -0.09], [0.15, 0.02]].map(([x, y]) => ring(x, y, 0.05, 0.06, -1.4, 1.4)),
      soft([0.4, -0.1], [0.46, -0.13], [0.5, -0.17]), soft([0.4, 0.0], [0.45, 0.0], [0.49, 0.0]), soft([0.4, 0.1], [0.46, 0.13], [0.5, 0.17]),
      ring(-0.46, -0.16, 0.03), ring(-0.52, -0.27, 0.022), ring(-0.45, -0.36, 0.035),
      soft([-0.12, 0.05], [-0.02, 0.09], [-0.1, 0.13], [-0.12, 0.05]),
    ],
    shade: [soft([-0.36, 0.06], [-0.1, 0.08], [0.14, 0.06], [0.32, 0.0], [0.2, 0.13], [-0.02, 0.23], [-0.26, 0.18]), soft([-0.18, -0.21], [-0.08, -0.38], [0.1, -0.35], [0.16, -0.16], [0.0, -0.23])],
    upset: true,
  },
  { // Owl
    guides: [ring(0, 0.06, 0.27, 0.36), ring(0, -0.18, 0.24, 0.18), straight([0, -0.5], [0, 0.5]), straight([-0.3, -0.18], [0.3, -0.18])],
    lines: [
      soft([-0.2, -0.32], [-0.27, -0.1], [-0.28, 0.14], [-0.17, 0.36], [0, 0.41]), soft([0.2, -0.32], [0.27, -0.1], [0.28, 0.14], [0.17, 0.36], [0, 0.41]),
      soft([-0.2, -0.32], [-0.25, -0.46], [-0.1, -0.37], [0.0, -0.36], [0.1, -0.37], [0.25, -0.46], [0.2, -0.32]),
      ring(-0.1, -0.19, 0.1), ring(0.1, -0.19, 0.1), ring(-0.1, -0.19, 0.045), ring(0.1, -0.19, 0.045), ring(-0.1, -0.19, 0.025), ring(0.1, -0.19, 0.025),
      straight([-0.03, -0.13], [0.0, -0.05], [0.03, -0.13]),
      soft([-0.26, -0.06], [-0.16, 0.06], [-0.18, 0.26], [-0.22, 0.32]), soft([0.26, -0.06], [0.16, 0.06], [0.18, 0.26], [0.22, 0.32]),
      ...[0.04, 0.14, 0.24].flatMap((y, j) => [-1, 0, 1].map((i) => ring((i + (j % 2) * 0.5 - (j % 2) * 0.5) * 0.09, y, 0.04, 0.04, 0.1, 3.04))),
      soft([-0.12, 0.4], [-0.1, 0.46], [-0.06, 0.41]), soft([0.06, 0.41], [0.1, 0.46], [0.12, 0.4]),
      soft([-0.5, 0.47], [-0.2, 0.44], [0.16, 0.46], [0.5, 0.42]), soft([-0.48, 0.53], [-0.1, 0.5], [0.2, 0.52], [0.48, 0.48]), soft([0.34, 0.43], [0.42, 0.34], [0.52, 0.33], [0.44, 0.42]),
    ],
    shade: [soft([-0.26, -0.06], [-0.16, 0.06], [-0.18, 0.26], [-0.22, 0.32], [-0.29, 0.14]), soft([0.26, -0.06], [0.16, 0.06], [0.18, 0.26], [0.22, 0.32], [0.29, 0.14]), ring(-0.1, -0.19, 0.045), ring(0.1, -0.19, 0.045)],
    upset: true,
  },
  { // Teapot
    guides: [ring(0, 0.08, 0.29, 0.26), straight([0, -0.45], [0, 0.45]), straight([-0.5, 0.33], [0.5, 0.33])],
    lines: [
      soft([-0.2, -0.13], [-0.31, 0.02], [-0.29, 0.2], [-0.16, 0.33], [0.16, 0.33], [0.29, 0.2], [0.31, 0.02], [0.2, -0.13]),
      soft([-0.2, -0.13], [0, -0.1], [0.2, -0.13]), soft([-0.19, -0.15], [-0.12, -0.25], [0.12, -0.25], [0.19, -0.15]), ring(0, -0.295, 0.045),
      soft([0.29, 0.14], [0.4, 0.08], [0.42, -0.08], [0.52, -0.18]), soft([0.31, 0.0], [0.35, -0.06], [0.38, -0.16], [0.46, -0.24]), straight([0.46, -0.24], [0.52, -0.18]),
      soft([-0.27, -0.03], [-0.45, -0.1], [-0.52, 0.04], [-0.42, 0.18], [-0.28, 0.17]), soft([-0.3, 0.03], [-0.42, -0.02], [-0.45, 0.05], [-0.4, 0.12], [-0.3, 0.11]),
      ...[0, 1, 2, 3, 4].map((i) => ring(Math.cos((i / 5) * TAU - 1.57) * 0.07, 0.1 + Math.sin((i / 5) * TAU - 1.57) * 0.07, 0.04)), ring(0, 0.1, 0.03),
      soft([-0.11, 0.14], [-0.19, 0.2], [-0.21, 0.12], [-0.11, 0.14]), soft([0.11, 0.14], [0.19, 0.2], [0.21, 0.12], [0.11, 0.14]),
      soft([0.56, -0.22], [0.52, -0.3], [0.6, -0.36], [0.55, -0.44]), soft([-0.13, 0.35], [0, 0.38], [0.13, 0.35]),
    ],
    shade: [soft([0.2, -0.13], [0.31, 0.02], [0.29, 0.2], [0.16, 0.33], [-0.1, 0.33], [0.12, 0.24], [0.2, 0.06]), soft([-0.02, -0.17], [0.19, -0.15], [0.12, -0.25])],
  },
  { // Elephant
    guides: [ring(-0.1, 0.0, 0.28, 0.23), ring(0.24, -0.12, 0.17), straight([-0.5, 0.4], [0.55, 0.4])],
    lines: [
      soft([0.12, -0.24], [-0.06, -0.25], [-0.28, -0.2], [-0.38, 0.0], [-0.36, 0.2], [-0.35, 0.4]), straight([-0.35, 0.4], [-0.2, 0.4]), soft([-0.2, 0.4], [-0.2, 0.26], [-0.18, 0.2]),
      soft([-0.18, 0.2], [-0.08, 0.23], [0.02, 0.2]), soft([0.02, 0.2], [0.0, 0.3], [0.0, 0.4]), straight([0.0, 0.4], [0.15, 0.4]), soft([0.15, 0.4], [0.16, 0.24], [0.2, 0.06]),
      soft([0.12, -0.24], [0.2, -0.31], [0.33, -0.28], [0.4, -0.16]), soft([0.4, -0.16], [0.46, 0.0], [0.44, 0.18], [0.52, 0.24], [0.58, 0.16]), soft([0.28, 0.02], [0.35, 0.08], [0.35, 0.22], [0.46, 0.33], [0.62, 0.26], [0.65, 0.17]),
      soft([0.58, 0.16], [0.61, 0.14], [0.65, 0.17]),
      soft([0.17, -0.22], [0.02, -0.28], [-0.06, -0.12], [0.0, 0.04], [0.12, 0.08], [0.2, -0.04]), soft([0.12, -0.17], [0.03, -0.18], [0.01, -0.08], [0.08, 0.0]),
      ring(0.29, -0.14, 0.016), soft([0.25, -0.2], [0.29, -0.215], [0.33, -0.2]), soft([0.31, 0.03], [0.4, 0.09], [0.48, 0.06]),
      soft([-0.38, -0.04], [-0.46, 0.04], [-0.44, 0.16]), straight([-0.46, 0.15], [-0.44, 0.22], [-0.41, 0.15]),
      ...[-0.31, -0.24, 0.04, 0.11].map((x) => ring(x, 0.39, 0.025, 0.03, Math.PI, TAU)),
    ],
    shade: [soft([-0.38, 0.02], [-0.2, 0.08], [0.0, 0.08], [0.18, 0.1], [0.02, 0.2], [-0.18, 0.2], [-0.2, 0.4], [-0.35, 0.4]), soft([0.12, -0.17], [0.03, -0.18], [0.01, -0.08], [0.08, 0.0], [0.16, -0.08])],
    upset: true,
  },
  { // Snail
    guides: [ring(-0.08, -0.02, 0.28), straight([-0.5, 0.36], [0.56, 0.36]), straight([-0.08, -0.4], [-0.08, 0.36])],
    lines: [
      Array.from({ length: 70 }, (_, i): Dot => [-0.08 + Math.cos(0.9 - i * 0.25) * (0.28 - i * 0.0038), -0.0 + Math.sin(0.9 - i * 0.25) * (0.28 - i * 0.0038)]),
      soft([0.1, 0.22], [0.24, 0.16], [0.28, 0.0], [0.31, -0.14], [0.4, -0.18], [0.48, -0.1], [0.46, 0.06], [0.42, 0.24], [0.26, 0.36]),
      soft([0.26, 0.36], [0.0, 0.37], [-0.3, 0.37], [-0.52, 0.35], [-0.36, 0.3], [-0.24, 0.22]),
      soft([0.36, -0.17], [0.33, -0.3], [0.3, -0.36]), soft([0.43, -0.16], [0.47, -0.29], [0.5, -0.35]), ring(0.295, -0.385, 0.028), ring(0.51, -0.375, 0.028),
      ring(0.42, -0.07, 0.012), soft([0.4, 0.0], [0.44, 0.015], [0.47, -0.01]),
      ...[0, 1, 2, 3, 4, 5].map((i) => soft([-0.08 + Math.cos(2.6 + i * 0.55) * 0.275, Math.sin(2.6 + i * 0.55) * 0.275], [-0.08 + Math.cos(2.7 + i * 0.55) * 0.24, Math.sin(2.7 + i * 0.55) * 0.24], [-0.08 + Math.cos(2.65 + i * 0.55) * 0.2, Math.sin(2.65 + i * 0.55) * 0.2])),
      soft([-0.56, 0.4], [-0.3, 0.41], [0.1, 0.4], [0.5, 0.41]),
    ],
    shade: [soft([-0.32, 0.1], [-0.08, 0.14], [0.18, 0.06], [0.12, 0.2], [-0.08, 0.28], [-0.26, 0.2])],
    upset: true,
  },
  { // Tree with a swing
    guides: [ring(0, -0.18, 0.36, 0.28), straight([0, -0.5], [0, 0.46]), straight([-0.5, 0.42], [0.5, 0.42])],
    lines: [
      soft([-0.1, 0.42], [-0.05, 0.24], [-0.06, 0.06], [-0.16, -0.06]), soft([0.12, 0.42], [0.06, 0.24], [0.08, 0.06], [0.18, -0.08]), soft([-0.03, -0.04], [0.01, 0.04], [0.05, -0.06]),
      loop([-0.12, 0.02], [-0.28, 0.06], [-0.38, -0.02], [-0.44, -0.16], [-0.36, -0.28], [-0.26, -0.4], [-0.1, -0.44], [0.04, -0.5], [0.2, -0.44], [0.34, -0.36], [0.42, -0.22], [0.42, -0.06], [0.3, 0.04], [0.16, 0.02], [0.02, 0.0]),
      ...[[-0.24, -0.18], [-0.05, -0.3], [0.16, -0.24], [0.28, -0.1], [-0.1, -0.12], [0.06, -0.12]].map(([x, y]) => soft([x - 0.05, y], [x - 0.02, y - 0.05], [x + 0.01, y], [x + 0.045, y - 0.04], [x + 0.07, y + 0.01])),
      straight([0.24, 0.04], [0.25, 0.28]), straight([0.36, 0.0], [0.37, 0.28]), straight([0.21, 0.28], [0.41, 0.28], [0.41, 0.31], [0.21, 0.31], [0.21, 0.28]),
      loop([-0.02, 0.2], [0.02, 0.17], [0.05, 0.22], [0.01, 0.26]),
      soft([-0.54, 0.43], [-0.3, 0.41], [-0.12, 0.43]), soft([0.14, 0.43], [0.34, 0.41], [0.54, 0.44]), straight([-0.4, 0.42], [-0.42, 0.34]), straight([-0.38, 0.42], [-0.37, 0.35]), straight([-0.36, 0.42], [-0.32, 0.36]),
    ],
    shade: [loop([-0.12, 0.02], [-0.28, 0.06], [-0.38, -0.02], [-0.3, -0.1], [-0.1, -0.05], [0.14, -0.08], [0.4, -0.14], [0.42, -0.06], [0.3, 0.04], [0.02, 0.0]), soft([-0.1, 0.42], [-0.05, 0.24], [-0.06, 0.06], [0.0, 0.06], [0.0, 0.42])],
  },
  { // Castle
    guides: [straight([-0.5, 0.4], [0.5, 0.4]), straight([-0.42, -0.4], [-0.42, 0.45]), straight([0.42, -0.4], [0.42, 0.45]), straight([0, -0.55], [0, 0.45]), straight([-0.5, 0.05], [0.5, 0.05])],
    lines: [
      straight([-0.4, 0.4], [-0.4, -0.1], [-0.2, -0.1], [-0.2, 0.4]), straight([-0.44, -0.1], [-0.3, -0.36], [-0.16, -0.1], [-0.44, -0.1]),
      straight([0.2, 0.4], [0.2, -0.1], [0.4, -0.1], [0.4, 0.4]), straight([0.16, -0.1], [0.3, -0.36], [0.44, -0.1], [0.16, -0.1]),
      straight([-0.2, 0.08], [-0.2, 0.02], [-0.13, 0.02], [-0.13, 0.08], [-0.07, 0.08], [-0.07, 0.02], [0.07, 0.02], [0.07, 0.08], [0.13, 0.08], [0.13, 0.02], [0.2, 0.02]),
      straight([-0.09, 0.02], [-0.09, -0.26], [0.09, -0.26], [0.09, 0.02]), straight([-0.13, -0.26], [0, -0.5], [0.13, -0.26], [-0.13, -0.26]),
      straight([-0.4, 0.4], [0.4, 0.4]), soft([-0.09, 0.4], [-0.09, 0.26], [0, 0.18], [0.09, 0.26], [0.09, 0.4]), straight([-0.045, 0.22], [-0.045, 0.4]), straight([0, 0.18], [0, 0.4]), straight([0.045, 0.22], [0.045, 0.4]), straight([-0.09, 0.31], [0.09, 0.31]),
      straight([0, -0.5], [0, -0.6]), straight([0, -0.6], [0.12, -0.57], [0, -0.53]), straight([-0.3, -0.36], [-0.3, -0.44]), straight([-0.3, -0.44], [-0.2, -0.415], [-0.3, -0.39]), straight([0.3, -0.36], [0.3, -0.44]), straight([0.3, -0.44], [0.4, -0.415], [0.3, -0.39]),
      ring(-0.3, 0.02, 0.025, 0.045), ring(0.3, 0.02, 0.025, 0.045), ring(0, -0.14, 0.025, 0.045),
      straight([-0.36, 0.2], [-0.3, 0.2], [-0.3, 0.24]), straight([-0.28, 0.32], [-0.23, 0.32]), straight([0.24, 0.16], [0.3, 0.16]), straight([0.3, 0.28], [0.36, 0.28], [0.36, 0.32]),
    ],
    shade: [straight([-0.44, -0.1], [-0.3, -0.36], [-0.16, -0.1]), straight([0.16, -0.1], [0.3, -0.36], [0.44, -0.1]), straight([-0.13, -0.26], [0, -0.5], [0.13, -0.26]), straight([0.32, -0.1], [0.4, -0.1], [0.4, 0.4], [0.32, 0.4]), straight([-0.28, -0.1], [-0.2, -0.1], [-0.2, 0.4], [-0.28, 0.4])],
  },
  { // Rocket
    guides: [ring(0, -0.06, 0.16, 0.38), straight([0, -0.55], [0, 0.55]), straight([-0.3, 0.22], [0.3, 0.22])],
    lines: [
      soft([0, -0.5], [-0.13, -0.3], [-0.17, -0.06], [-0.12, 0.22]), soft([0, -0.5], [0.13, -0.3], [0.17, -0.06], [0.12, 0.22]), straight([-0.12, 0.22], [0.12, 0.22]),
      soft([-0.11, -0.32], [0, -0.29], [0.11, -0.32]), ring(0, -0.12, 0.08), ring(0, -0.12, 0.055),
      soft([-0.16, 0.0], [-0.3, 0.12], [-0.32, 0.34]), straight([-0.32, 0.34], [-0.13, 0.2]), soft([0.16, 0.0], [0.3, 0.12], [0.32, 0.34]), straight([0.32, 0.34], [0.13, 0.2]),
      straight([-0.08, 0.22], [-0.1, 0.28], [0.1, 0.28], [0.08, 0.22]),
      soft([-0.09, 0.29], [-0.13, 0.42], [-0.05, 0.4], [0.0, 0.56], [0.05, 0.4], [0.13, 0.42], [0.09, 0.29]), soft([-0.04, 0.3], [-0.03, 0.38], [0.0, 0.45], [0.03, 0.38], [0.04, 0.3]),
      straight([0, 0.04], [0, 0.2]), ...[[-0.36, -0.3], [0.36, -0.2], [0.3, -0.44]].flatMap(([x, y]) => [straight([x - 0.045, y], [x + 0.045, y]), straight([x, y - 0.055], [x, y + 0.055])]),
      soft([-0.44, 0.02], [-0.36, -0.06], [-0.28, 0.0]), ring(0.42, 0.06, 0.05),
    ],
    shade: [soft([0, -0.5], [0.13, -0.3], [0.17, -0.06], [0.12, 0.22], [0.05, 0.22], [0.09, -0.06], [0.06, -0.3]), straight([-0.16, 0.02], [-0.3, 0.14], [-0.32, 0.34], [-0.13, 0.2]), straight([0.16, 0.02], [0.3, 0.14], [0.32, 0.34], [0.13, 0.2])],
  },
  { // Butterfly
    guides: [ring(-0.22, -0.12, 0.22, 0.24), ring(0.22, -0.12, 0.22, 0.24), straight([0, -0.45], [0, 0.42]), straight([-0.5, 0.06], [0.5, 0.06])],
    lines: [
      loop([0, -0.2], [0.03, -0.1], [0.03, 0.12], [0, 0.26], [-0.03, 0.12], [-0.03, -0.1]), ring(0, -0.24, 0.035),
      ...[-1, 1].flatMap((s) => [
        soft([s * 0.03, -0.14], [s * 0.16, -0.36], [s * 0.38, -0.4], [s * 0.46, -0.24], [s * 0.36, -0.02], [s * 0.03, 0.02]),
        soft([s * 0.03, 0.03], [s * 0.26, 0.04], [s * 0.36, 0.18], [s * 0.26, 0.36], [s * 0.12, 0.3], [s * 0.03, 0.14]),
        ring(s * 0.29, -0.23, 0.07), ring(s * 0.29, -0.23, 0.035), ring(s * 0.21, 0.19, 0.05),
        soft([s * 0.05, -0.1], [s * 0.14, -0.18], [s * 0.2, -0.28]), soft([s * 0.05, -0.05], [s * 0.18, -0.08], [s * 0.3, -0.08]),
        soft([s * 0.02, -0.27], [s * 0.08, -0.4], [s * 0.17, -0.47], [s * 0.2, -0.43]),
      ]),
    ],
    shade: [-1, 1].flatMap((s) => [soft([s * 0.03, -0.14], [s * 0.16, -0.36], [s * 0.38, -0.4], [s * 0.3, -0.31], [s * 0.18, -0.2]), soft([s * 0.36, 0.18], [s * 0.26, 0.36], [s * 0.12, 0.3], [s * 0.2, 0.26]), ring(s * 0.29, -0.23, 0.035)]),
  },
  { // Robot
    guides: [straight([0, -0.5], [0, 0.45]), straight([-0.3, -0.1], [0.3, -0.1]), straight([-0.5, 0.42], [0.5, 0.42]), ring(0, 0.06, 0.24)],
    lines: [
      straight([-0.17, -0.14], [-0.17, -0.38], [0.17, -0.38], [0.17, -0.14], [-0.17, -0.14]), straight([-0.22, -0.08], [0.22, -0.08], [0.22, 0.2], [-0.22, 0.2], [-0.22, -0.08]),
      straight([-0.05, -0.14], [-0.05, -0.08]), straight([0.05, -0.14], [0.05, -0.08]),
      ring(-0.075, -0.27, 0.045), ring(0.075, -0.27, 0.045), ring(-0.07, -0.265, 0.018), ring(0.08, -0.265, 0.018), straight([-0.08, -0.185], [0.08, -0.185]), straight([-0.03, -0.2], [-0.03, -0.17]), straight([0.03, -0.2], [0.03, -0.17]),
      straight([0, -0.38], [0, -0.46]), ring(0, -0.485, 0.028),
      soft([-0.22, -0.03], [-0.36, 0.0], [-0.38, 0.14]), soft([0.22, -0.03], [0.34, -0.1], [0.4, -0.24]), ring(-0.385, 0.19, 0.045, 0.045, -1.1, 4.2), ring(0.41, -0.29, 0.045, 0.045, 2.1, 7.3),
      straight([-0.13, 0.2], [-0.13, 0.36]), straight([-0.06, 0.2], [-0.06, 0.36]), straight([0.06, 0.2], [0.06, 0.36]), straight([0.13, 0.2], [0.13, 0.36]),
      straight([-0.2, 0.42], [-0.18, 0.36], [-0.03, 0.36], [-0.02, 0.42], [-0.2, 0.42]), straight([0.02, 0.42], [0.03, 0.36], [0.18, 0.36], [0.2, 0.42], [0.02, 0.42]),
      ring(-0.09, 0.04, 0.06), straight([-0.09, 0.04], [-0.06, 0.0]), ring(0.1, 0.0, 0.022), ring(0.1, 0.07, 0.022), straight([0.02, 0.14], [0.17, 0.14]),
      soft([-0.17, -0.3], [-0.21, -0.27], [-0.17, -0.23]), soft([0.17, -0.3], [0.21, -0.27], [0.17, -0.23]),
    ],
    shade: [straight([0.1, -0.38], [0.17, -0.38], [0.17, -0.14], [0.1, -0.14]), straight([0.14, -0.08], [0.22, -0.08], [0.22, 0.2], [0.14, 0.2]), straight([-0.13, 0.2], [-0.06, 0.2], [-0.06, 0.36], [-0.13, 0.36]), straight([0.06, 0.2], [0.13, 0.2], [0.13, 0.36], [0.06, 0.36])],
    upset: true,
  },
  { // Guitar
    guides: [ring(-0.14, 0.16, 0.22), ring(0.02, -0.02, 0.15), straight([-0.42, 0.44], [0.48, -0.5])],
    lines: [
      loop([-0.34, 0.12], [-0.3, 0.32], [-0.12, 0.38], [0.02, 0.28], [0.05, 0.16], [0.14, 0.08], [0.13, -0.06], [0.02, -0.14], [-0.1, -0.1], [-0.14, 0.0], [-0.24, 0.02]),
      ring(-0.05, 0.07, 0.065), ring(-0.05, 0.07, 0.05),
      straight([0.02, -0.08], [0.33, -0.4]), straight([0.09, -0.01], [0.39, -0.34]), straight([0.33, -0.4], [0.38, -0.52], [0.5, -0.4], [0.39, -0.34]),
      ...[0, 1, 2, 3, 4].map((i) => straight([0.08 + i * 0.055, -0.14 - i * 0.057], [0.14 + i * 0.055, -0.075 - i * 0.057])),
      straight([-0.22, 0.19], [-0.15, 0.26]), straight([-0.2, 0.2], [0.36, -0.4]), straight([-0.185, 0.22], [0.38, -0.385]), straight([-0.17, 0.235], [0.395, -0.37]),
      ring(0.36, -0.5, 0.016), ring(0.41, -0.53, 0.016), ring(0.5, -0.45, 0.016), ring(0.52, -0.39, 0.016),
      ring(0.3, 0.12, 0.035, 0.028), straight([0.335, 0.12], [0.335, -0.03], [0.4, 0.02]), ring(-0.38, -0.14, 0.035, 0.028), straight([-0.345, -0.14], [-0.345, -0.3], [-0.24, -0.33], [-0.24, -0.17]), ring(-0.275, -0.17, 0.035, 0.028),
    ],
    shade: [soft([-0.34, 0.14], [-0.3, 0.32], [-0.12, 0.38], [0.02, 0.28], [-0.1, 0.3], [-0.24, 0.26]), ring(-0.05, 0.07, 0.05), straight([0.33, -0.4], [0.38, -0.52], [0.5, -0.4], [0.39, -0.34])],
  },
];

// ── Graphite ─────────

/** Draws with a soft pencil: two passes, a trembling hand and the grain of the paper */
class Graphite {
  constructor(
    readonly ctx: Ctx,
    readonly pixel: number,
    readonly color: string,
    /** The paper shows through as grain */
    readonly paper: string,
    readonly wide = 0.021,
  ) {}
  line(points: Line, strength = 1, wide = this.wide) {
    if (points.length < 2) return;
    const { ctx, pixel, color, paper } = this;
    const [x0, y0] = points[0];
    // Small things need a steady hand
    const calm = Math.min(1, points.reduce((far, [x, y]) => Math.max(far, Math.abs(x - x0), Math.abs(y - y0)), 0) * 5);
    const pass = (hand: number, phase: number) => {
      const shake = hand * calm;
      ctx.beginPath();
      points.forEach(([x, y], i) => ctx.lineTo(x + Math.sin(i * 0.9 + phase + x0 * 40) * shake, y + Math.cos(i * 1.1 + phase + y0 * 40) * shake));
      ctx.stroke();
    };
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = withAlpha(color, 0.62 * strength);
    ctx.lineWidth = Math.max(wide, 1.1 / pixel);
    pass(0.0025, 0);
    ctx.strokeStyle = withAlpha(color, 0.72 * strength);
    ctx.lineWidth = Math.max(wide * 0.55, 0.8 / pixel);
    if (pixel > 110) ctx.setLineDash([0.05, 0.006, 0.021, 0.004, 0.09, 0.009, 0.034, 0.005]);
    pass(0.0045, 2);
    if (pixel > 110) {
      ctx.strokeStyle = withAlpha(paper, 0.55 * strength);
      ctx.lineWidth = wide * 0.2;
      ctx.lineCap = 'butt';
      for (const side of [-0.32, 0.12, 0.4]) {
        ctx.setLineDash([0.006, 0.013 + side * 0.01, 0.011, 0.024, 0.004, 0.009, 0.015, 0.031]);
        ctx.save();
        ctx.translate(side * wide, side * wide * 0.7);
        pass(0.0045, 2);
        ctx.restore();
      }
    }
    ctx.setLineDash([]);
  }
  /** Hatching inside an area */
  hatch(area: Line, strength: number, turn = -0.9) {
    const { ctx, pixel, color } = this;
    const xs = area.map(([x]) => x);
    const ys = area.map(([, y]) => y);
    const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const reach = Math.hypot(Math.max(...xs) - cx, Math.max(...ys) - cy);
    const step = Math.max(0.0165, 2.1 / pixel);
    ctx.save();
    ctx.beginPath();
    area.forEach((point) => ctx.lineTo(...point));
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = withAlpha(color, 0.24 * strength);
    ctx.fill();
    ctx.translate(cx, cy);
    ctx.rotate(turn);
    ctx.strokeStyle = withAlpha(color, 0.66 * strength);
    ctx.lineWidth = step * 0.55;
    ctx.beginPath();
    for (let i = Math.floor(-reach / step); i * step < reach; i++) {
      const y = i * step;
      const lean = Math.sin(i * 5.3) * step * 0.7;
      ctx.moveTo(-reach, y + lean);
      ctx.lineTo(reach, y - lean);
    }
    ctx.stroke();
    ctx.restore();
  }
}

/** Everything up to `done` (0 to 1). Returns the place where the pencil is. */
function drawPicture(lead: Graphite, tint: Graphite, { guides, lines, shade }: Picture, done: number): Dot {
  const helped = Math.min(1, done / 0.22);
  const traced = Math.min(1, Math.max(0, (done - 0.22) / 0.58));
  const shaded = Math.min(1, Math.max(0, (done - 0.8) / 0.2));
  let end: Dot = guides[0][0];
  const some = (all: readonly Line[], share: number, draw: (line: Line) => void) => {
    const whole = all.reduce((sum, line) => sum + line.length, 0) * share;
    let used = 0;
    for (const line of all) {
      const part = line.slice(0, Math.ceil(whole - used));
      used += line.length;
      if (part.length < 1) return;
      draw(part);
      end = part[part.length - 1];
      if (used >= whole) return;
    }
  };
  // The guides fade while the picture grows
  some(guides, helped, (line) => lead.line(line, 0.5 - traced * 0.26, lead.wide * 0.6));
  if (traced > 0) some(lines, traced, (line) => lead.line(line));
  if (shaded > 0) some(shade, shaded, (area) => {
    if (area.length < 4) return;
    tint.hatch(area, 1);
    if (tint.pixel > 110) tint.hatch(area, 0.42, 0.7);
  });
  return end;
}
// ── The two parties ─────────

interface Paints {
  look: Look;
  line: string;
  glove: string;
  wood: string;
  steel: string;
  rubber: string;
}

type Feeling = 'brave' | 'cross' | 'glad' | 'worried';

/** A face that stays upright. Eyes are 0.05 apart from the middle. */
function face(pen: Pen, x: number, y: number, size: number, feeling: Feeling, look: number) {
  const { ink, pale } = pen.look;
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.ball(pale, s * 0.24, -0.08, 0.2, 0.24, 0, 0.06);
      p.disc(ink, s * 0.24 + look * 0.08, -0.05, 0.095, 0.12);
      if (feeling === 'brave' || feeling === 'cross') p.line(ink, 0.09, [s * 0.46, -0.44], [s * 0.1, -0.31]);
      if (feeling === 'worried') p.line(ink, 0.09, [s * 0.44, -0.33], [s * 0.14, -0.46]);
    }
    if (feeling === 'glad' || feeling === 'brave') p.arc(ink, 0.085, look * 0.05, 0.2, 0.17, 0.15, Math.PI - 0.15);
    else p.arc(ink, 0.085, look * 0.05, 0.46, 0.16, Math.PI + 0.3, TAU - 0.3);
  });
}

const glove = (pen: Pen, color: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  for (const a of [-0.7, 0, 0.7]) p.limb(color, [[0, 0], [Math.cos(a) * 0.85, Math.sin(a) * 0.85]], [0.2, 0.17]);
  p.limb(color, [[0, 0], [-0.1, -0.65]], [0.2, 0.16]);
  p.disc(color, 0, 0, 0.42);
}, turn, false, 0.14);

function limbTo(pen: Pen, color: string, from: Dot, to: Dot, bend: number, wide = 0.022) {
  const middle: Dot = [(from[0] + to[0]) / 2 + (to[1] - from[1]) * bend, (from[1] + to[1]) / 2 - (to[0] - from[0]) * bend];
  pen.curve(color, wide, [from, middle, to]);
}

const boot = (pen: Pen, color: string, x: number, y: number, size: number, mirror = false, turn = 0) => pen.at(x, y, size, (p) => p.form(color, (c) => {
  c.moveTo(-0.32, -0.6);
  c.lineTo(0.22, -0.6);
  c.lineTo(0.24, -0.2);
  c.quadraticCurveTo(0.8, -0.2, 0.86, 0.18);
  c.lineTo(-0.34, 0.18);
  c.closePath();
}), turn, mirror, 0.14);

/**
 * A pencil, one unit long, its tip at the origin and its body along `turn`.
 * Its face stays upright, its legs swing at the far end. With a cape it is a
 * fountain pen that comes to help.
 */
function pencilHero(pen: Pen, paints: Paints, coat: string, turn: number, feeling: Feeling, own: readonly number[], cape?: string) {
  const { look, line, wood, steel } = paints;
  const side = Math.cos(turn) < 0 ? -1 : 1;
  const along = (t: number, off = 0): Dot => [Math.cos(turn) * t - Math.sin(turn) * off * side, Math.sin(turn) * t + Math.cos(turn) * off * side];
  const w = 0.088;
  if (cape) pen.blob(cape, [along(0.5, -w), along(0.62, -0.2), along(0.9, -0.3), along(1.12, -0.2), along(1.0, -0.1), along(1.1, 0.02), along(0.86, 0.04), along(0.6, w)]);
  // Legs behind the body
  const hip = along(0.9);
  const kick = own[0] * 0.12;
  const feet: [Dot, Dot] = [[hip[0] + side * (0.2 + kick), hip[1] + 0.2], [hip[0] - side * (0.02 + kick), hip[1] + 0.27]];
  for (const [i, foot] of feet.entries()) {
    limbTo(pen, line, hip, [foot[0], foot[1] - 0.04], (i ? 0.2 : -0.2) * side, 0.026);
    boot(pen, coat, foot[0], foot[1], 0.075, side > 0);
  }
  limbTo(pen, line, along(0.5, -w * 0.6), along(0.36, -0.24 - own[1] * 0.05), 0.25 * side);
  glove(pen, paints.glove, ...along(0.35, -0.25 - own[1] * 0.05), 0.05, turn);
  // Body
  const quad = (a: number, b: number, from: number, to: number): Dot[] => [along(a, from), along(b, from), along(b, to), along(a, to)];
  const dark = deep(look, coat, 0.28);
  if (cape) pen.limb(coat, [along(0.3), along(0.96)], [w * 1.02, w * 0.8]);
  else {
    pen.poly(paints.rubber, quad(0.97, 1.05, -w * 0.92, w * 0.92));
    pen.poly(steel, quad(0.88, 0.98, -w, w));
    for (const t of [0.905, 0.955]) pen.line(deep(look, steel, 0.4), 0.012, along(t, -w * 0.9), along(t, w * 0.9));
  }
  pen.poly(coat, quad(0.22, 0.89, -w, w), cape ? 0 : undefined);
  pen.facet(light(look, coat, 0.35), ...quad(0.215, 0.885, -w * 0.95, -w * 0.36));
  pen.facet(dark, ...quad(0.215, 0.885, w * 0.36, w * 0.95));
  if (cape) {
    for (const t of [0.24, 0.66]) pen.poly(wood, quad(t, t + 0.035, -w * 1.04, w * 1.04), 0.008);
    pen.form(steel, (c) => {
      c.moveTo(...along(0, 0));
      c.quadraticCurveTo(...along(0.1, -w * 1.1), ...along(0.24, -w * 0.62));
      c.lineTo(...along(0.24, w * 0.62));
      c.quadraticCurveTo(...along(0.1, w * 1.1), ...along(0, 0));
    });
    pen.line(line, 0.01, along(0.01, 0), along(0.12, 0));
    pen.disc(line, ...along(0.13, 0), 0.016);
    // A trail of ink
    for (const [t, off, r] of [[-0.06, 0.05, 0.022], [-0.1, 0.13, 0.03], [-0.02, 0.16, 0.017]]) pen.disc(coat, ...along(t, off), r, r * 1.25);
  } else {
    pen.poly(wood, [along(0, 0), along(0.235, -w), along(0.2, -w * 0.66), along(0.24, -w * 0.33), along(0.2, 0), along(0.24, w * 0.33), along(0.2, w * 0.66), along(0.235, w)]);
    pen.facet(line, along(-0.005, 0), along(0.08, -w * 0.36), along(0.065, 0), along(0.08, w * 0.36));
  }
  face(pen, ...along(0.42), 0.2, feeling, -side * 0.9);
  limbTo(pen, line, along(0.62, w * 0.7), along(0.44, 0.25 + own[2] * 0.05), -0.3 * side);
  glove(pen, paints.glove, ...along(0.43, 0.26 + own[2] * 0.05), 0.052, turn + 2);
}

/** An eraser, half a unit wide, standing on y = 0. It looks to the left. */
function eraserHero(pen: Pen, paints: Paints, sleeve: string, feeling: Feeling, pose: 'rub' | 'fight' | 'rest', own: readonly number[]) {
  const { look, line, rubber, steel } = paints;
  const boots = distinct(sleeve, [...look.brights, look.ink], 80);
  const lean = pose === 'rub' ? -0.3 : pose === 'fight' ? 0.1 : 0;
  const lift = 0.14;
  for (const [x, back] of [[0.1, 0.12], [-0.08, pose === 'fight' ? -0.12 : 0.02]] as const) {
    limbTo(pen, line, [x, -lift - 0.06], [x + back, -0.04], 0.15, 0.026);
    boot(pen, boots, x + back, 0, 0.08, true);
  }
  pen.at(0, -lift, 1, (p) => {
    if (pose !== 'rub') {
      limbTo(p, line, [0.18, -0.2], [0.33, -0.34 - own[1] * 0.06], -0.2);
      glove(p, paints.glove, 0.34, -0.35 - own[1] * 0.06, 0.055, -0.8);
    }
    // The working corner is worn and dirty
    p.blob(rubber, [[-0.25, -0.02], [-0.27, -0.2], [-0.24, -0.4], [0.0, -0.43], [0.2, -0.42], [0.23, -0.2], [0.22, 0.0], [0.0, 0.02]]);
    p.blob(withAlpha(line, 0.3), [[-0.26, -0.03], [-0.27, -0.12], [-0.18, -0.06], [-0.06, 0.0], [-0.14, 0.015]], 0);
    p.curve(light(look, rubber, 0.6), 0.02, [[-0.21, -0.36], [-0.1, -0.395], [0.0, -0.395]]);
    p.form(sleeve, (c) => {
      c.moveTo(-0.0, -0.45);
      c.lineTo(0.24, -0.44);
      c.lineTo(0.25, 0.02);
      c.lineTo(0.0, 0.035);
      c.closePath();
    });
    for (const x of [0.05, 0.19]) p.line(look.pale, 0.03, [x, -0.43], [x, 0.015]);
    face(p, -0.12, -0.23, 0.23, feeling, -1);
    if (pose === 'rub') for (const [x, y] of [[-0.22, 0.06], [0.02, 0.1]]) {
      limbTo(p, line, [x + 0.18, -0.08], [x - 0.02, y - 0.02], 0.3);
      glove(p, paints.glove, x - 0.03, y - 0.02, 0.055, 2.4);
    }
    if (pose === 'fight') {
      // A drawing pin makes a fine sword
      limbTo(p, line, [-0.16, -0.03], [-0.3, -0.15], -0.35);
      p.line(steel, 0.03, [-0.34, -0.17], [-0.68, -0.3]);
      p.line(light(look, steel, 0.6), 0.011, [-0.36, -0.185], [-0.66, -0.3]);
      p.ball(boots, -0.355, -0.18, 0.034, 0.085, 0.36);
      glove(p, paints.glove, -0.3, -0.16, 0.055, 3.4);
    }
  }, lean);
}

/** The sharpener keeps an eye on the rules */
function referee(pen: Pen, paints: Paints, coat: string, flag: string, own: readonly number[]) {
  const { look, line, steel, wood } = paints;
  for (const s of [-1, 1]) {
    limbTo(pen, line, [s * 0.08, -0.16], [s * 0.1, -0.04], 0.1 * s, 0.024);
    boot(pen, coat, s * 0.1, 0, 0.066, s < 0);
  }
  limbTo(pen, line, [0.14, -0.28], [0.25, -0.5], -0.2);
  pen.line(wood, 0.02, [0.245, -0.46], [0.27, -0.76]);
  pen.blob(flag, [[0.27, -0.76], [0.36, -0.79], [0.46, -0.74], [0.45, -0.62], [0.36, -0.66], [0.265, -0.62]]);
  glove(pen, paints.glove, 0.25, -0.5, 0.048, -1.4);
  pen.poly(steel, [[-0.17, -0.14], [0.17, -0.14], [0.13, -0.24], [0.17, -0.42], [-0.17, -0.42], [-0.13, -0.24]]);
  pen.facet(light(look, steel, 0.55), [-0.15, -0.4], [0.15, -0.4], [0.14, -0.36], [-0.14, -0.36]);
  for (const y of [-0.17, -0.2]) pen.line(deep(look, steel, 0.4), 0.01, [-0.14, y], [0.14, y]);
  // The curl of the last pencil is its wig
  for (let i = 0; i < 5; i++) pen.arc(i % 2 ? coat : wood, 0.045, -0.12 + i * 0.06, -0.44, 0.045, Math.PI * 0.9, Math.PI * 2.1);
  face(pen, 0, -0.3, 0.17, 'cross', own[0] < 0.5 ? -1 : 1);
  limbTo(pen, line, [-0.14, -0.28], [-0.13, -0.21], 0.8);
  pen.ball(flag, -0.03, -0.215, 0.035, 0.028);
  pen.line(flag, 0.024, [-0.02, -0.228], [0.045, -0.228]);
}

/** Curly crumbs of rubber */
function crumb(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => p.limb(color, [[-0.5, 0.1], [-0.15, -0.22], [0.2, 0.18], [0.5, -0.1]], [0.12, 0.2, 0.2, 0.1]), turn, false, 0.09);
}

/** What a drawing says about its missing half, without words */
function complaint(pen: Pen, lead: Graphite, paper: string, x: number, y: number, side: number, own: readonly number[]) {
  const { line } = { line: lead.color };
  pen.at(x, y, 1, (p) => {
    p.form(paper, (c) => {
      c.moveTo(-0.06, 0.1);
      c.quadraticCurveTo(-0.1, 0.18, -0.19, 0.22);
      c.quadraticCurveTo(-0.13, 0.13, -0.14, 0.07);
      c.bezierCurveTo(-0.26, 0.0, -0.18, -0.15, 0.0, -0.15);
      c.bezierCurveTo(0.2, -0.15, 0.26, 0.02, 0.12, 0.09);
      c.quadraticCurveTo(0.03, 0.13, -0.06, 0.1);
    }, 0.016, line);
    // A grumpy scribble, or a small storm
    if (own[3] < 0.5) lead.line(Array.from({ length: 34 }, (_, i): Dot => [-0.1 + i * 0.006 + Math.cos(i * 0.9) * 0.03, -0.03 + Math.sin(i * 0.9) * 0.05]), 1, 0.012);
    else {
      lead.line([[-0.09, -0.03], [-0.12, -0.05], [-0.11, -0.085], [-0.07, -0.09], [-0.045, -0.12], [0.0, -0.125], [0.03, -0.1], [0.075, -0.1], [0.095, -0.065], [0.075, -0.03], [-0.09, -0.03]], 1, 0.014);
      lead.line([[0.0, -0.02], [-0.03, 0.02], [0.01, 0.015], [-0.02, 0.06]], 1, 0.015);
      for (const drop of [-0.07, 0.06]) lead.line([[drop, -0.005], [drop - 0.01, 0.03]], 1, 0.012);
    }
  }, 0, side < 0);
}
const ACROSS = 1.4;
const DOWN = 1.14;

/** How far each picture is: drawn share, erased share. A finished one is a place for the duel itself. */
const STAGES: readonly (readonly [number, number])[] = [[0.62, 0], [1, 0.58], [1, 0], [0.95, 0], [1, 0.36], [0.22, 0], [1, 0], [1, 0.48], [0.5, 0]];

// scheme-mode: semantic — bg for the paper, its opposite for the graphite, foregrounds for pencils and erasers
export const pencilEraserDuel: PatternGenerator = {
  name: 'pencil-eraser-duel',
  displayName: 'Pencil Eraser Duel',
  description:
    'Pencils draw, erasers rub it out again: sketches of a horse, a ship, an owl or a castle in every stage from the first guide line to half gone, a cat that complains about its missing half, a sharpener as referee, flying crumbs. Graphite sketchbook, stationery fight.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drawingSize = getParam(options, paramDefs, 'drawingSize');
    const duel = getParam(options, paramDefs, 'duel');
    const crumbs = getParam(options, paramDefs, 'crumbs');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 145);
    const scene = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, (scene[1] - 0.5) * 0.3];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const line = night ? lerpColor(pale, bg, 0.08) : lerpColor(ink, bg, 0.1);
    const smear = lerpColor(bg, line, 0.12);
    const ghost = new Graphite(ctx, unit, line, bg, 0.013);

    // ── Paper with its fibres and a few old smudges
    pen.flat(bg, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const cells: { col: number; row: number; x: number; y: number; own: number[]; memo: number[] }[] = [];
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const place = placeAt(row, col);
        cells.push({ col, row, x: shift + (col + 0.5) * ACROSS, y: offY + row * DOWN, own: rolls(place, 20), memo: rolls(place, 60) });
      }
    }
    for (const { x, y, memo } of cells) {
      for (let i = 0; i < 26; i++) {
        const [fx, fy, a] = [x + (memo[i] - 0.5) * ACROSS, y + (memo[i + 20] - 0.5) * DOWN, memo[i + 30] * 3];
        pen.line(withAlpha(line, 0.13), 0.005, [fx, fy], [fx + Math.cos(a) * 0.03, fy + Math.sin(a) * 0.03]);
      }
    }
    const stride = pick([3, 6, 7], scene[2]);
    const jobs = cells.map((cell) => {
      const { col, row, own } = cell;
      const number = col * stride + row * 5 + Math.floor(scene[3] * PICTURES.length);
      const kind = wrap(col * 2 + row * 5 + Math.floor(scene[4] * STAGES.length), STAGES.length);
      return { ...cell, kind, fight: STAGES[kind][0] === 1 && STAGES[kind][1] === 0 && own[6] < 0.2 + duel, picture: PICTURES[wrap(number, PICTURES.length)], old: PICTURES[wrap(number + 7, PICTURES.length)], mirror: own[0] < 0.5 };
    });
    // What was here before
    for (const { x, y, own, old, fight } of jobs) {
      ctx.save();
      ctx.translate(x + ACROSS * 0.5, y + 0.02);
      ctx.rotate((own[1] - 0.5) * 0.5);
      ctx.scale(0.5, 0.5);
      for (const part of old.lines) ghost.line(part, fight ? 0.13 : 0.1);
      ctx.restore();
    }

    const paints: Paints = { look, line: night ? pale : ink, glove: light(look, pale, 0.5), wood: near(look, 34, 0.74), steel: lerpColor(near(look, 210, 0.68), pale, 0.3), rubber: light(look, near(look, 352, 0.66), 0.25) };
    // With one foreground colour the pencils have to be as strong as their lines
    const clear = brights.filter((color) => (look.single ? contrastRatio(color, bg) >= 3 : distinct(bg, [color, bg], 70) === color));
    const coats = clear.length > 0 ? clear : [line];
    const coatOf = (roll: number, not = bg) => distinct(not, [pick(coats, roll), ...coats, ...(night ? [pale, ink] : [ink, pale])], look.single ? 40 : 80);

    // Pictures lie below everybody who works on them
    const crowd: (() => void)[] = [];
    for (const { x, y, own, memo, kind, fight, picture, mirror } of jobs) {
      const size = drawingSize * 0.98;
      const turn = (own[2] - 0.5) * 0.12;
      const [coat, sleeve] = [coatOf(own[4]), coatOf(own[5])];
      const side = mirror ? -1 : 1;
      const scatter = (cx: number, cy: number, count: number, spread: number) => {
        for (let i = 0; i < Math.round(count * crumbs); i++) {
          const a = -Math.PI * memo[i % 60];
          const r = spread * (0.25 + memo[(i * 7 + 11) % 60] * 0.85);
          crumb(pen, i % 3 ? paints.rubber : lerpColor(paints.rubber, line, 0.4), cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.75, 0.034 + memo[(i + 23) % 60] * 0.042, memo[(i + 31) % 60] * 6);
        }
      };

      if (fight) {
        // ── The duel
        crowd.push(() => {
        pen.at(x, y + 0.42, 0.86 * drawingSize, (p) => {
          p.blob(withAlpha(line, 0.12), [[-0.72, 0.0], [-0.2, -0.03], [0.4, -0.02], [0.72, 0.02], [0.3, 0.06], [-0.4, 0.06]], 0);
          p.at(0.04, -0.5, 0.66, (q) => referee(q, paints, coatOf(own[7], sleeve), coatOf(own[8], coat), own));
          p.at(-0.03, -0.36, 0.84, (q) => pencilHero(q, paints, coat, Math.PI - 0.22, 'brave', own));
        }, 0, mirror);
        pen.at(x, y + 0.42, 0.86 * drawingSize, (p) => {
          p.at(0.46, 0.02, 0.86, (q) => eraserHero(q, paints, sleeve, 'cross', 'fight', own));
          for (let i = 0; i < 8; i++) {
            const a = (i / 8) * TAU + 0.2;
            p.line(line, 0.022, [-0.05 + Math.cos(a) * 0.08, -0.36 + Math.sin(a) * 0.08], [-0.05 + Math.cos(a) * (0.13 + (i % 2) * 0.05), -0.36 + Math.sin(a) * (0.13 + (i % 2) * 0.05)]);
          }
        }, 0, mirror);
        scatter(x + side * 0.42, y + 0.32, 16, 0.5);
        });
        continue;
      }

      const [done, plan] = STAGES[kind];
      const gone = plan * (0.45 + duel * 0.75);
      const tint = new Graphite(ctx, unit * size, own[9] < 0.85 ? lerpColor(coat, line, 0.12) : line, bg);
      const pencil = new Graphite(ctx, unit * size, line, bg);
      let end: Dot = [0, 0];
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(size * side, size);
      end = drawPicture(pencil, tint, picture, done);
      const reach = 0.62 - gone * 1.2;
      if (gone > 0) {
        // The eraser goes up and down from the right and leaves a pale smear
        const strokes = 26;
        const track = (shift: number): Dot[] => Array.from({ length: strokes }, (_, i): Dot => {
          const t = i / (strokes - 1);
          const top = i % 2 === 1;
          return [mix(0.66, reach, t) + (top ? 0.13 : -0.04) + shift, top ? -0.38 - own[(i % 9) + 5] * 0.16 : 0.36 + own[(i % 7) + 9] * 0.13];
        });
        const rub = (color: string, wide: number, points: readonly Dot[]) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = wide;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          points.forEach((point) => ctx.lineTo(...point));
          ctx.stroke();
        };
        rub(smear, 0.115, track(0));
        rub(bg, 0.078, track(0.004));
        rub(withAlpha(smear, 0.7), 0.012, track(0.02));
        rub(withAlpha(smear, 0.7), 0.009, track(-0.014));
        // Pressed lines stay visible
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(reach + 0.1, -0.8);
        ctx.lineTo(2, -0.8);
        ctx.lineTo(2, 0.8);
        ctx.lineTo(reach - 0.06, 0.8);
        ctx.clip();
        for (const part of picture.lines) pencil.line(part, 0.16, 0.014);
        ctx.restore();
      }
      ctx.restore();
      const place = ([px, py]: Dot): Dot => {
        const [qx, qy] = [px * size * side, py * size];
        return [x + Math.cos(turn) * qx - Math.sin(turn) * qy, y + Math.sin(turn) * qx + Math.cos(turn) * qy];
      };
      if (gone > 0) {
        const [ex, ey] = place([reach + 0.28, 0.42]);
        crowd.push(() => {
          scatter(ex + side * 0.1, ey, 20, 0.46);
          pen.at(ex + side * 0.06, ey + 0.08, 0.86, (p) => eraserHero(p, paints, sleeve, own[10] < 0.5 ? 'glad' : 'cross', 'rub', own), 0, mirror);
        });
        if (picture.upset) complaint(pen, pencil, bg, ...place([-0.34, -0.5]), side, own);
      }
      if (done === 1 && gone === 0) {
        // Nobody draws here: the pen comes to help
        const help = coatOf(own[11], coat);
        crowd.push(() => pen.at(...place([0.5, 0.34]), 0.72, (p) => pencilHero(p, paints, coat, mirror ? Math.PI + 0.5 : -0.5, 'glad', own, help)));
      } else if (gone === 0) {
        const lean = own[12] * 0.5;
        // The pencil stands where its line ends
        const tip = place(end);
        const right = end[0] * side > -0.1;
        crowd.push(() => pen.at(tip[0], tip[1], 0.7, (p) => pencilHero(p, paints, coat, right ? -0.35 - lean : Math.PI + 0.35 + lean, done < 0.5 ? 'glad' : 'brave', own)));
      }
    }
    for (const act of crowd) act();
    ctx.restore();
  },
};
