import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cutPlans', label: 'Cut Plans', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'cloths', label: 'Cloths', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

// ── Tools ─────────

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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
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
    ctx.strokeStyle = color;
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';
/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];
/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

type Mien = Mood | 'angry' | 'worried';
/** A small face around (x, y) for things that have come alive */
function smallFace(pen: Pen, on: string, x: number, y: number, gap: number, mood: Mien, size = 1) {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  const closed = mood === 'shut' || mood === 'laugh' || mood === 'sleep';
  for (const s of [-1, 1]) {
    const ex = x + s * gap;
    if (closed) pen.arc(line, 0.024 * size, ex, y + (mood === 'sleep' ? -0.02 : 0.02) * size, 0.036 * size, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
    else pen.disc(line, ex, y, 0.027 * size, 0.037 * size);
    if (mood === 'angry') pen.line(line, 0.026 * size, [ex - s * 0.045 * size, y - 0.05 * size], [ex + s * 0.05 * size, y - 0.095 * size]);
    if (mood === 'worried') pen.line(line, 0.022 * size, [ex - s * 0.035 * size, y - 0.1 * size], [ex + s * 0.05 * size, y - 0.07 * size]);
    pen.disc(withAlpha(look.single ? line : near(look, 5, 0.58), look.single ? 0.2 : 0.5), ex + s * 0.055 * size, y + 0.07 * size, 0.034 * size, 0.022 * size);
  }
  const my = y + 0.085 * size;
  if (mood === 'open') pen.disc(line, x, my + 0.02 * size, 0.032 * size, 0.042 * size);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.arc(x, my - 0.012 * size, 0.055 * size, 0, Math.PI);
    c.closePath();
  }, 0);
  else if (mood === 'angry' || mood === 'worried') pen.arc(line, 0.022 * size, x, my + 0.045 * size, 0.045 * size, Math.PI + 0.35, TAU - 0.35);
  else if (mood === 'puff' || mood === 'sleep') pen.line(line, 0.022 * size, [x - 0.025 * size, my], [x + 0.025 * size, my]);
  else pen.arc(line, 0.022 * size, x, my - 0.03 * size, 0.05 * size, 0.3, Math.PI - 0.3);
}

/** The outline of `corners` as pinking shears cut it: teeth of `tooth` along every edge */
function pinked(corners: readonly Dot[], tooth: number, closed = true): Dot[] {
  const result: Dot[] = [];
  for (let i = 0; i < corners.length - (closed ? 0 : 1); i++) {
    const [a, b] = [corners[i], corners[(i + 1) % corners.length]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const count = Math.max(1, Math.round(far / tooth));
    const [nx, ny] = [(b[1] - a[1]) / (far || 1), -(b[0] - a[0]) / (far || 1)];
    for (let k = 0; k < count; k++) {
      result.push(between(a, b, k / count));
      const [x, y] = between(a, b, (k + 0.5) / count);
      result.push([x + nx * tooth * 0.5, y + ny * tooth * 0.5]);
    }
  }
  if (!closed) result.push(corners[corners.length - 1]);
  return result;
}

// ── This pattern ─────────

const TOOTH = 0.075;
const ring = (count: number, radius: (k: number) => number, turn = -Math.PI / 2): Dot[] => Array.from({ length: count }, (_, k): Dot => polar(radius(k), turn + (k / count) * TAU));
/** Shapes to cut out, about one unit to each side */
const PLANS: readonly (readonly Dot[])[] = [
  ring(10, (k) => (k % 2 ? 0.5 : 1)),
  [[0, 0.9], [-0.92, -0.05], [-0.88, -0.6], [-0.42, -0.8], [0, -0.42], [0.42, -0.8], [0.88, -0.6], [0.92, -0.05]],
  ring(9, () => 0.86),
  [[0, -0.95], [0.72, 0], [0, 0.95], [-0.72, 0]],
  [[0.3, -0.9], [-0.42, -0.72], [-0.78, 0], [-0.42, 0.72], [0.3, 0.9], [-0.04, 0.42], [-0.18, 0], [-0.04, -0.42]],
  [[-0.95, -0.5], [-0.42, -0.02], [0.2, -0.56], [0.95, 0], [0.2, 0.56], [-0.42, 0.06], [-0.95, 0.55]],
  [[0, -0.95], [0.8, -0.2], [0.55, -0.2], [0.55, 0.8], [-0.55, 0.8], [-0.55, -0.2], [-0.8, -0.2]],
  [[0, -1], [0.5, -0.4], [0.28, -0.4], [0.72, 0.3], [0.16, 0.3], [0.16, 0.85], [-0.16, 0.85], [-0.16, 0.3], [-0.72, 0.3], [-0.28, -0.4], [-0.5, -0.4]],
  [[0, -0.2], [0.8, -0.85], [0.92, -0.1], [0.5, 0.1], [0.72, 0.75], [0, 0.3], [-0.72, 0.75], [-0.5, 0.1], [-0.92, -0.1], [-0.8, -0.85]],
  [[-0.95, 0.1], [-0.4, -0.12], [-0.1, -0.55], [0.36, -0.75], [0.6, -0.5], [0.95, -0.36], [0.58, -0.2], [0.5, 0.4], [0, 0.62], [-0.5, 0.45]],
  [[-0.7, -0.62], [-0.3, -0.62], [0, -0.3], [0.3, -0.62], [0.7, -0.62], [0.62, 0.7], [-0.62, 0.7]],
  ring(12, (k) => (k % 3 === 0 ? 1 : 0.62)),
];

const scaled = (points: readonly Dot[], size: number, x = 0, y = 0): Dot[] => points.map(([px, py]): Dot => [x + px * size, y + py * size]);
interface Workshop {
  look: Look;
  sky: string;
  dyes: readonly string[];
  white: string;
  gold: string;
  steel: string;
  wood: string;
  /** The shadow of a flat thing on what lies behind it */
  dark: string;
}

/** A flat cut-out with a flat shadow */
function cut(pen: Pen, { dark }: Workshop, color: string, points: readonly Dot[], tooth = TOOTH, lift = 0.035) {
  const edge = pinked(points, tooth);
  if (lift) pen.facet(dark, ...edge.map(([x, y]): Dot => [x + lift, y + lift]));
  pen.poly(color, edge, 0.012);
}

interface Bird {
  color: string;
  wing: string;
  beak: string;
  /** Direction of the beak; 0 looks to the right */
  aim: number;
  gape: number;
  mood: 'busy' | 'proud' | 'shock';
  crest: number;
  /** The small one has a beak without teeth */
  plain?: boolean;
  /** On a branch: the legs are short */
  sits?: boolean;
}

/** Half of a pair of pinking shears along the x axis, its teeth below */
function blade(pen: Pen, { steel, look }: Workshop, color: string, side: number, plain: boolean) {
  const teeth: Dot[] = [];
  const count = 6;
  for (let k = 0; k <= count; k++) {
    const x = 0.05 + (k / count) * 0.4;
    teeth.push([x, side * 0.0]);
    if (k < count && !plain) teeth.push([x + 0.2 / count, side * 0.055]);
  }
  pen.poly(color, [[0, side * -0.1], [0.24, side * -0.1], [0.5, side * -0.01], ...teeth.reverse(), [0, side * 0.01]], 0.014);
  pen.line(light(look, steel, 0.4), 0.014, [0.06, side * -0.065], [0.26, side * -0.065]);
}

function drawBird(pen: Pen, shop: Workshop, bird: Bird) {
  const { look, dark, white } = shop;
  const { color, wing, beak, aim, gape, mood, crest, sits } = bird;
  const leg = distinct(shop.sky, [beak, look.ink, look.pale], 70);
  if (!sits) for (const x of [-0.12, 0.08]) {
    pen.line(leg, 0.035, [x, -0.28], [x, -0.02]);
    pen.line(leg, 0.035, [x - 0.06, -0.015], [x + 0.1, -0.015]);
    pen.line(leg, 0.03, [x, -0.04], [x + 0.06, 0.02]);
  }
  // Tail, body, neck
  pen.poly(wing, [[-0.26, -0.4], ...pinked([[-0.66, -0.36], [-0.72, -0.66]], 0.09, false), [-0.28, -0.56]]);
  const body: readonly Dot[] = [[-0.38, -0.46], [-0.24, -0.62], [0.02, -0.7], [0.08, -0.94], [0.3, -0.92], [0.34, -0.68], [0.28, -0.36], [0.06, -0.2], [-0.2, -0.24]];
  pen.at(0.035, 0.035, 1, (p) => p.form(dark, (c) => traceSmooth(c, body), 0));
  pen.blob(color, body);
  cut(pen, { ...shop, dark: deep(look, color, 0.25) }, distinct(color, [light(look, color, 0.5), white], 40), [[0.12, -0.6], [0.27, -0.58], [0.22, -0.36], [0.06, -0.28]], 0.06, 0);
  const plume: Dot[] = [[-0.04, -0.58], ...pinked([[0.02, -0.38], [-0.4, -0.34]], 0.085, false), [-0.3, -0.54]];
  pen.poly(wing, plume, 0.014);
  // Head and beak
  const [hx, hy] = [0.19, -0.92];
  pen.at(hx, hy, 1, (p) => {
    if (crest === 0) for (const k of [-1, 0, 1]) p.poly(wing, [[-0.09, -0.1 + k * 0.03], polar(0.36, -Math.PI * 0.62 + k * 0.38), [0.05, -0.13 - k * 0.02]], 0.014);
    if (crest === 1) p.poly(wing, [[-0.18, 0], ...pinked([[-0.24, -0.16], [0.1, -0.26]], 0.08, false), [0.14, -0.1]], 0.014);
    p.ball(color, 0, 0, 0.2, 0.19);
    if (crest === 2) p.poly(wing, [[-0.19, -0.02], [-0.12, -0.16], [0.02, -0.2], [0.15, -0.13], ...pinked([[0.17, -0.06], [-0.17, -0.02]], 0.07, false)], 0.014);
    p.at(0.13, 0.04, 1, (q) => {
      q.at(0, 0, 1, (b) => blade(b, shop, deep(look, beak, 0.18), -1, !!bird.plain), gape);
      q.at(0, 0, 1, (b) => blade(b, shop, beak, 1, !!bird.plain), -gape);
      q.ball(shop.steel, 0.03, 0, 0.042, undefined, 0, 0.014);
    }, aim);
    const eye = distinct(color, [look.ink, look.pale], 90);
    if (mood === 'proud') p.arc(eye, 0.028, 0.03, -0.035, 0.05, Math.PI, TAU);
    else {
      p.disc(eye, 0.03, -0.05, mood === 'shock' ? 0.05 : 0.036, mood === 'shock' ? 0.055 : 0.04);
      p.disc(distinct(eye, [look.pale, look.ink], 60), 0.045, -0.065, 0.013);
    }
    p.disc(withAlpha(near(look, 5, 0.58), look.single ? 0 : 0.5), -0.04, 0.05, 0.045, 0.03);
  });
}

const clouds: readonly Dot[] = [[-0.7, 0.2], [-0.78, -0.02], [-0.5, -0.2], [-0.32, -0.42], [0, -0.46], [0.2, -0.26], [0.5, -0.32], [0.74, -0.08], [0.72, 0.2]];
/** What happens at one place; ground is y = 0, the washing line is at y = -1.72 */
type Job = (pen: Pen, shop: Workshop, own: readonly number[], tones: readonly string[], bird: (part: Partial<Bird>, x: number, y: number, size: number, mirror?: boolean) => void, plan: number) => void;

function hang(pen: Pen, shop: Workshop, color: string, x: number, w: number, h: number, weaveKind: number) {
  const { look, wood } = shop;
  const area = [x - w, -1.68, x + w, -1.68 + h] as const;
  const edge = pinked([[area[0], area[1]], [area[2], area[1]], [area[2], area[3]], [area[0], area[3]]], TOOTH);
  pen.facet(shop.dark, ...edge.map(([px, py]): Dot => [px + 0.045, py + 0.045]));
  pen.poly(color, edge, 0.012);
  const mark = light(look, color, 0.22);
  pen.clip((c) => c.rect(area[0], area[1], w * 2, h), () => ornament(pen, [0, 2, 7, 1, 6][weaveKind % 5], mark, mark, area, 0.19));
  for (const s of [-1, 1]) pen.box(light(look, wood, 0.4), x + s * w * 0.72 - 0.025, -1.79, 0.05, 0.16, 0.012, 0.012);
}

const JOBS: readonly Job[] = [
  // A cloth with a hole; the piece falls or is worn
  (pen, shop, own, [a], bird, plan) => {
    hang(pen, shop, a, 0.22, 0.46, 0.86, Math.floor(own[1] * 5));
    const shape = scaled(PLANS[plan], 0.31, 0.22, -1.26);
    pen.facet(shop.sky, ...pinked(shape, 0.06));
    pen.at(0.52, -0.34, 1, (p) => cut(p, shop, light(shop.look, a, 0.12), scaled(PLANS[plan], 0.29), 0.06), 0.25);
    bird({ aim: -0.62 }, -0.58, 0, 1);
  },
  // The shape is ready and shown with pride
  (pen, shop, own, [a, b], bird, plan) => {
    hang(pen, shop, a, -0.28, 0.4, 0.62, Math.floor(own[1] * 5));
    pen.at(0.44, -1.05, 1, (p) => cut(p, shop, b, scaled(PLANS[plan], 0.42), TOOTH), 0.12);
    bird({ aim: -0.35, gape: 0.06, mood: 'proud' }, -0.3, 0, 1);
  },
  // A row of little birds, folded and cut once
  (pen, shop, _own, [a, b, c], bird) => {
    for (let k = 0; k < 4; k++) pen.at(-0.58 + k * 0.38, -1.42, 1, (p) => {
      cut(p, shop, k % 2 ? b : a, scaled(PLANS[9], 0.25), 0.05);
      p.disc(shop.look.pale, 0.12, -0.09, 0.02);
    }, 0, false);
    bird({ aim: -0.5, color: c }, -0.24, 0, 1);
  },
];

const cloudJob: Job = (pen, shop, _own, [a], bird) => {
  const { white, look } = shop;
  pen.at(0.3, -1.24, 1, (p) => {
    cut(p, shop, white, clouds, 0.09, 0.05);
    // The cloud has teeth now, and likes them
    smallFace(p, white, 0, -0.14, 0.17, 'shut', 1.5);
    p.poly(look.ink, [[-0.24, 0], [0.24, 0], [0.14, 0.13], [-0.14, 0.13]], 0);
    for (let k = 0; k < 5; k++) p.facet(white, [-0.21 + k * 0.085, 0], [-0.13 + k * 0.085, 0], [-0.17 + k * 0.085, 0.07]);
    for (let k = 0; k < 4; k++) p.facet(white, [-0.15 + k * 0.08, 0.13], [-0.07 + k * 0.08, 0.13], [-0.11 + k * 0.08, 0.07]);
  });
  bird({ aim: -0.66, color: a }, -0.6, 0, 1);
};

/** He has cut off the branch he sits on */
const branchJob: Job = (pen, shop, _own, [a, , c], bird) => {
  const { wood, look } = shop;
  const green = look.single ? c : near(look, 135, 0.44);
  pen.poly(wood, [[-0.72, 0.02], [-0.66, -1.0], [-0.5, -1.0], [-0.42, 0.02]]);
  for (const [k, w] of [[0, 0.46], [1, 0.38], [2, 0.28]]) cut(pen, shop, k % 2 ? light(look, green, 0.12) : green, [[-0.56, -1.62 - k * 0.12], [-0.56 + w, -1.0 - k * 0.27], [-0.56 - w, -1.0 - k * 0.27]], TOOTH, 0.03);
  pen.limb(wood, [[-0.5, -0.66], [-0.22, -0.7]], [0.07, 0.06]);
  pen.facet(light(look, wood, 0.5), ...pinked([[-0.24, -0.77], [-0.17, -0.73], [-0.17, -0.67], [-0.24, -0.63]], 0.05));
  // The other end is on its way down
  pen.at(0.32, -0.46, 1, (p) => {
    p.limb(wood, [[-0.4, 0.03], [0.02, 0], [0.46, -0.05]], [0.06, 0.055, 0.035]);
    p.facet(light(look, wood, 0.5), ...pinked([[-0.46, -0.03], [-0.4, -0.04], [-0.4, 0.1], [-0.46, 0.09]], 0.045));
    cut(p, shop, green, [[0.4, -0.2], [0.56, -0.08], [0.42, 0.08], [0.32, -0.06]], 0.06, 0);
  }, 0.24);
  bird({ aim: -0.1, color: a, mood: 'shock', gape: 0.34, sits: true, crest: 0 }, 0.34, -0.27, 0.92, true);
  for (const x of [0.0, 0.34, 0.66]) pen.line(withAlpha(shop.white, 0.9), 0.025, [x, -1.42], [x, -1.58]);
};

/** The fringe has gone wrong; the mirror says so */
const fringeJob: Job = (pen, shop, _own, [a, b, c], bird) => {
  const { wood, steel, white, look } = shop;
  pen.box(wood, 0.4, -0.12, 0.12, 0.12, 0.01);
  pen.poly(wood, pinked(ring(14, () => 0.44).map(([x, y]): Dot => [x * 0.8 + 0.46, y - 0.62]), 0.08));
  pen.ball(lerpColor(steel, white, 0.5), 0.46, -0.62, 0.28, 0.36);
  pen.clip((k) => k.ellipse(0.46, -0.62, 0.28, 0.36, 0, 0, TAU), () => pen.at(0.56, -0.02, 0.72, (p) => drawBird(p, shop, { color: a, wing: b, beak: c, aim: 0.2, gape: 0.2, mood: 'shock', crest: 2 }), 0, true));
  pen.line(white, 0.03, [0.28, -0.7], [0.36, -0.84]);
  bird({ aim: 0.1, gape: 0.3, mood: 'shock', crest: 2, color: a, wing: b, beak: c }, -0.36, 0, 1);
  for (const [x, y, t] of [[-0.02, -1.36, 0.4], [-0.34, -1.42, -0.3], [0.2, -1.24, 0.9]]) pen.at(x, y, 1, (p) => p.poly(b, [[-0.05, -0.04], [0.06, -0.03], [0, 0.07]], 0.012), t);
  hang(pen, shop, light(look, b, 0.1), -0.5, 0.24, 0.3, 1);
};

/** The small one can only do straight lines */
const smallJob: Job = (pen, shop, _own, [a, b, c], bird) => {
  hang(pen, shop, b, 0.1, 0.52, 0.5, 3);
  for (let k = 0; k < 6; k++) pen.at(0.12 + k * 0.12, -0.02, 1, (p) => {
    p.facet(shop.dark, [-0.01, -0.49], [0.11, -0.49], [0.11, 0.03], [-0.01, 0.03]);
    p.box(k % 2 ? a : c, -0.04, -0.52, 0.09, 0.52, 0, 0.012);
  }, (k - 2.5) * 0.03);
  bird({ aim: 0, gape: 0.18, plain: true, mood: 'proud', crest: 0, color: a }, -0.4, 0, 0.62);
  bird({ aim: 0.3, gape: 0.1, mood: 'shock', color: c }, 0.62, -0.5, 0.5, true);
};

// scheme-mode: semantic
export const pinkingShearBirds: PatternGenerator = {
  name: 'pinking-shear-birds',
  displayName: 'Pinking Shear Birds',
  description:
    'Birds with beaks like zigzag scissors cut out their own world: a cloud has teeth now, one has cut off the branch he sits on, one fringe is lost for ever, and a small one can only do straight lines.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const cutPlans = getParam(options, paramDefs, 'cutPlans');
    const cloths = getParam(options, paramDefs, 'cloths');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 68);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.018);
    const place = forkPlaces(rand);
    const plans = deckOf(rand, PLANS.length);
    const jobs = deckOf(rand, 9);
    const [shiftX, shiftY, hue] = rolls(forkRand(rand), 3);

    const tones = turned(dyes(look, 0.5), hue * 8);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const sky = single ? lerpColor(bg, night ? pale : ink, 0.1) : night ? lerpColor(bg, near(look, 215, 0.34), 0.5) : lerpColor(near(look, 195, 0.8), white, 0.42);
    const ground = single ? lerpColor(bg, night ? pale : ink, 0.3) : night ? lerpColor(bg, near(look, 40, 0.42), 0.55) : lerpColor(near(look, 42, 0.76), white, 0.15);
    const shop: Workshop = {
      look, sky, white, dyes: tones,
      gold: single ? lerpColor(ink, pale, 0.75) : near(look, 44, 0.68),
      steel: lerpColor(ink, pale, 0.72),
      wood: single ? lerpColor(ink, pale, 0.34) : near(look, 26, 0.42),
      dark: withAlpha(night ? lerpColor(ink, '#000000', 0.5) : ink, night ? 0.4 : 0.2),
    };

    const [cell, row] = [1.84, 2.1];
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(sky, -hx, -hy, hx * 2, hy * 2);
    for (const j of span(-hy, hy + 1.9, row, sy)) {
      const y = sy + j * row;
      const shift = sx + wrap(j, 2) * cell * 0.5;
      const cols = span(-hx, hx, cell, shift, 2);
      // Far hills and a sun from the same cloth
      for (const i of cols) {
        const x = shift + i * cell;
        const roll = rolls(place(i, j, 1), 4);
        if (wrap(i + j * 2, 4) === 1) cut(pen, shop, shop.gold, scaled(ring(16, () => 1), 0.36, x + cell * 0.5, y - 0.98), 0.12, 0.03);
        pen.facet(lerpColor(sky, look.single ? (night ? pale : ink) : near(look, 150, night ? 0.4 : 0.55), 0.3), ...pinked([[x + 0.5 * cell, y - 0.6 - roll[0] * 0.35], [x + 1.15 * cell, y + 0.08], [x - 0.15 * cell, y + 0.08]], 0.13));
      }
      const [left, right] = [Math.floor((-hx - 1 - shift) / 0.12) * 0.12 + shift, Math.ceil((hx + 1 - shift) / 0.12) * 0.12 + shift];
      pen.facet(ground, ...pinked([[left, y - 0.1], [right, y - 0.1]], 0.12, false), ...pinked([[right, y + 0.3], [left, y + 0.3]], 0.12, false));
      // Offcuts on the ground
      for (const i of span(-hx, hx, 0.27, shift)) {
        const roll = rolls(place(i, j, 2), 4);
        if (roll[0] < 0.75) pen.at(shift + i * 0.27, y + 0.06 + roll[1] * 0.2, 0.7 + roll[2] * 0.6, (p) => p.poly(tones[wrap(i, tones.length)], [[-0.05, 0.04], [0.05, 0.04], [0, -0.05]], 0.01), roll[3] * TAU);
      }
      const cord = distinct(sky, [shop.wood, ink, pale], 60);
      pen.line(cord, 0.022, [-hx, y - 1.72], [hx, y - 1.72]);
      for (const i of cols) {
        const x = shift + i * cell;
        if (!see(x, y - 0.8, 1.5)) continue;
        const own = rolls(place(i, j), 8);
        const at = wrap(i + j * 2, tones.length);
        const free = turned(tones, at).filter((color) => distinct(sky, [color, color], 35) === color);
        const list = free.length > 2 ? free : turned(tones, at);
        const what = dealt(jobs, i + j * 4);
        const busy = own[2] < cloths;
        const plan = PLANS.length > cutPlans ? dealt(plans, i + j * 5) % cutPlans : dealt(plans, i + j * 5);
        const job = what === 0 ? cloudJob : what === 1 ? branchJob : what === 2 ? fringeJob : what === 3 ? smallJob : JOBS[wrap(what, 4) === 0 ? 2 : what % 2];
        const bird = (part: Partial<Bird>, bx: number, by: number, size: number, mirror = false) => {
          const color = part.color ?? list[1 % list.length];
          if (!part.sits) pen.disc(shop.dark, bx + 0.06, by + 0.03, 0.34 * size, 0.045);
          pen.at(bx, by, size * birdSize, (p) => drawBird(p, shop, {
            color, wing: distinct(color, [list[2 % list.length], list[0], white, ink], 60), beak: distinct(sky, [distinct(color, [shop.gold, shop.steel], 50), shop.gold, ink], 40),
            aim: 0, gape: 0.24, mood: 'busy', crest: Math.floor(own[3] * 3), ...part,
          }), 0, mirror);
        };
        const tints = [list[0], list[1 % list.length], list[2 % list.length]];
        pen.at(x, y, 1, (p) => {
          if (busy || what < 4) job(p, shop, own, tints, bird, plan);
          else bird({ mood: 'proud', aim: -0.2, gape: 0.05 }, -0.2, 0, 1);
        }, 0, own[4] < 0.4);
      }
    }
    ctx.restore();
  },
};
