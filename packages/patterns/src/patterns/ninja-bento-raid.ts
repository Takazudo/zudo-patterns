import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foodKinds', label: 'Food Kinds', min: 4, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'raiders', label: 'Raiders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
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

// ── This pattern ─────────

interface Kitchen {
  look: Look;
  rice: string;
  nori: string;
  egg: string;
  yolk: string;
  salmon: string;
  shrimp: string;
  green: string;
  leaf: string;
  red: string;
  plum: string;
  root: string;
  purple: string;
}

type Tray = readonly [x: number, y: number, w: number, h: number];

/** Six ways to divide a box of 1.5 by 1.14; the first tray holds the rice */
const LAYOUTS: readonly (readonly Tray[])[] = [
  [[0, 0, 0.5, 1], [0.5, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
  [[0, 0.46, 0.62, 0.54], [0, 0, 0.38, 0.46], [0.38, 0, 0.62, 0.46], [0.62, 0.46, 0.38, 0.54]],
  [[0.46, 0, 0.54, 0.56], [0, 0, 0.46, 0.56], [0, 0.56, 0.5, 0.44], [0.5, 0.56, 0.5, 0.44]],
  [[0.3, 0, 0.4, 1], [0, 0, 0.3, 0.5], [0, 0.5, 0.3, 0.5], [0.7, 0, 0.3, 0.5], [0.7, 0.5, 0.3, 0.5]],
  [[0, 0, 0.6, 0.5], [0.6, 0, 0.4, 1], [0, 0.5, 0.6, 0.5]],
  [[0.36, 0.48, 0.64, 0.52], [0, 0, 0.36, 1], [0.36, 0, 0.32, 0.48], [0.68, 0, 0.32, 0.48]],
];

type Food = 'eggroll' | 'shrimp' | 'salmon' | 'octopus' | 'broccoli' | 'onigiri' | 'lotus' | 'tomato' | 'peas' | 'fishcake' | 'pickle' | 'maki';
const FOODS: readonly Food[] = ['shrimp', 'octopus', 'eggroll', 'salmon', 'broccoli', 'maki', 'onigiri', 'tomato', 'peas', 'fishcake', 'lotus', 'pickle'];

/** One piece of food in a square of one unit around (0, 0) */
function morsel(pen: Pen, k: Kitchen, food: Food, mood: Mien) {
  const { look } = k;
  if (food === 'eggroll') {
    pen.box(k.yolk, -0.4, -0.32, 0.8, 0.64, 0.2);
    pen.curve(deep(look, k.yolk, 0.3), 0.045, [[0.26, 0.2], [-0.2, 0.22], [-0.3, 0], [-0.2, -0.2], [0.22, -0.2], [0.3, -0.02]]);
    smallFace(pen, k.yolk, 0, -0.02, 0.1, mood, 1.7);
  } else if (food === 'shrimp') {
    // The only one who has seen the ninjas
    for (const s of [-1, 1]) pen.poly(k.red, [[0.3, 0.34], [0.36 + s * 0.12, 0.5], [0.16 + s * 0.1, 0.52]]);
    pen.limb(k.shrimp, [[-0.12, -0.3], [0.24, -0.22], [0.36, 0.08], [0.26, 0.36]], [0.23, 0.22, 0.16, 0.07]);
    for (const [a, b, c, d] of [[0.2, -0.42, 0.12, -0.04], [0.42, -0.18, 0.24, 0.08], [0.48, 0.12, 0.26, 0.17]]) pen.line(k.red, 0.06, [a, b], [c, d]);
    for (const s of [0, 1]) {
      pen.curve(k.red, 0.026, [[-0.3, -0.42 + s * 0.04], [-0.46, -0.52 + s * 0.2], [-0.4, -0.2 + s * 0.36]]);
      pen.line(k.red, 0.034, [0.02 + s * 0.14, -0.06 + s * 0.05], [-0.05 + s * 0.15, 0.08 + s * 0.06]);
    }
    for (const s of [-1, 1]) {
      pen.ball(look.pale, -0.15 + s * 0.095, -0.35, 0.085, 0.095, 0, 0.018);
      pen.disc(look.ink, -0.165 + s * 0.095, -0.34, 0.036);
    }
    pen.disc(look.ink, -0.15, -0.19, 0.05, 0.062);
  } else if (food === 'salmon') {
    pen.blob(k.salmon, [[-0.42, 0.1], [-0.3, -0.22], [0.1, -0.32], [0.44, -0.16], [0.4, 0.16], [0.06, 0.32], [-0.3, 0.28]]);
    for (const x of [-0.28, 0.28]) pen.curve(light(look, k.salmon, 0.6), 0.045, [[x - 0.05, -0.18], [x + 0.03, 0], [x - 0.05, 0.2]]);
    pen.curve(deep(look, k.salmon, 0.55), 0.055, [[-0.38, 0.16], [-0.14, 0.33], [0.08, 0.31], [0.38, 0.17]]);
    smallFace(pen, k.salmon, 0, -0.03, 0.09, mood, 1.6);
  } else if (food === 'octopus') {
    // The sausage raises the alarm
    for (const x of [-0.24, -0.08, 0.08, 0.24]) pen.limb(k.red, [[x * 0.6, 0.02], [x * 1.1, 0.24], [x * 1.75, 0.34], [x * 1.9, 0.24]], [0.085, 0.07, 0.055, 0.03]);
    pen.form(k.red, (c) => {
      c.moveTo(-0.23, 0.14);
      c.bezierCurveTo(-0.3, -0.52, 0.3, -0.52, 0.23, 0.14);
      c.closePath();
    });
    for (const s of [-1, 1]) pen.limb(k.red, [[s * 0.2, -0.04], [s * 0.36, -0.12], [s * 0.38, -0.3]], [0.06, 0.05, 0.04]);
    smallFace(pen, k.red, 0, -0.14, 0.085, 'open', 1.6);
    for (const a of [-2.2, -1.57, -0.94]) pen.line(look.pale, 0.034, polar(0.4, a, 0, -0.1), polar(0.5, a, 0, -0.1));
  } else if (food === 'broccoli') {
    pen.limb(light(look, k.green, 0.45), [[0, 0.4], [0, 0.02]], [0.12, 0.16]);
    pen.form(k.green, (c) => {
      for (const [x, y, r] of [[-0.24, -0.02, 0.16], [0.24, -0.02, 0.16], [-0.14, -0.22, 0.18], [0.14, -0.22, 0.18], [0, -0.04, 0.2]]) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    });
    pen.disc(k.green, 0, -0.1, 0.24, 0.16);
    smallFace(pen, k.green, 0, -0.1, 0.09, mood, 1.6);
  } else if (food === 'onigiri') {
    pen.blob(k.rice, [[0, -0.42], [0.2, -0.24], [0.4, 0.2], [0.26, 0.36], [-0.26, 0.36], [-0.4, 0.2], [-0.2, -0.24]]);
    pen.box(k.nori, -0.15, 0.12, 0.3, 0.245, [0.03, 0.03, 0.01, 0.01]);
    smallFace(pen, k.rice, 0, -0.08, 0.095, mood, 1.6);
  } else if (food === 'lotus') {
    pen.ball(k.root, 0, 0, 0.4, 0.38);
    for (let i = 0; i < 7; i++) pen.disc(deep(look, k.root, 0.45), ...polar(0.26, (i / 7) * TAU - 1.57), 0.066);
    smallFace(pen, k.root, 0, -0.03, 0.062, mood, 1.1);
  } else if (food === 'tomato') {
    for (const [x, y, r] of [[-0.2, 0.12, 0.24], [0.2, -0.08, 0.25]]) {
      pen.ball(k.red, x, y, r);
      for (const a of [-2.3, -1.57, -0.84]) pen.limb(k.leaf, [[x, y - r + 0.03], polar(0.13, a, x, y - r + 0.03)], [0.034, 0.012], 0.012);
      smallFace(pen, k.red, x, y, 0.075, x < 0 ? 'smile' : mood, 1.3);
    }
  } else if (food === 'peas') {
    for (const [y, turn] of [[-0.18, -0.12], [0.16, 0.1]]) pen.at(0, y, 1, (p) => {
      p.blob(k.leaf, [[-0.44, 0], [-0.2, -0.15], [0.2, -0.15], [0.44, 0], [0.2, 0.15], [-0.2, 0.15]]);
      for (const x of [-0.22, 0, 0.22]) p.ball(light(look, k.leaf, 0.35), x, 0, 0.1, 0.1, 0, 0.012);
      smallFace(p, light(look, k.leaf, 0.35), 0, -0.02, 0.04, mood, 0.7);
    }, turn);
  } else if (food === 'fishcake') {
    pen.poly(k.rice, Array.from({ length: 20 }, (_, i): Dot => polar(i % 2 ? 0.4 : 0.34, (i / 20) * TAU)));
    pen.curve(k.shrimp, 0.065, Array.from({ length: 12 }, (_, i): Dot => polar(0.05 + i * 0.018, i * 0.85 + 2.6, 0, 0.0)));
  } else if (food === 'pickle') {
    for (const [x, y] of [[-0.18, -0.14], [0.2, -0.02], [-0.08, 0.2]]) {
      pen.ball(k.egg, x, y, 0.23, 0.22);
      pen.arc(deep(look, k.egg, 0.25), 0.03, x, y, 0.15, 0.4, 2.2);
      smallFace(pen, k.egg, x, y - 0.03, 0.06, mood, 1.05);
    }
  } else for (const [x, y] of [[-0.2, -0.16], [0.2, -0.16], [0, 0.2]]) {
    pen.ball(k.nori, x, y, 0.21, 0.2);
    pen.ball(k.rice, x, y, 0.16, 0.15, 0, 0);
    for (const [a, tone] of [[0, k.salmon], [2.1, k.leaf], [4.2, k.yolk]] as const) pen.disc(tone, ...polar(0.055, a, x, y), 0.05);
  }
}

type Trick = 'rope' | 'climb' | 'pick' | 'stuck' | 'sneak' | 'carry';

/** A small ninja about one unit tall around the hips */
function ninja(pen: Pen, look: Look, suit: string, band: string, trick: Trick, steel: string, loot: string) {
  const skin = look.skins[0];
  const poses: Record<Trick, readonly [Dot, Dot, Dot, Dot, number]> = {
    rope: [[-0.03, -0.86], [0.03, -0.64], [-0.2, 0.28], [0.16, 0.42], 0.1],
    climb: [[-0.3, -0.7], [0.28, -0.52], [-0.28, 0.24], [0.26, 0.4], 0],
    pick: [[-0.06, -0.72], [0.08, -0.52], [-0.1, 0.42], [0.24, 0.3], -0.12],
    stuck: [[-0.46, -0.34], [0.46, -0.3], [-0.36, 0.38], [0.38, 0.36], 0.15],
    sneak: [[0.3, -0.24], [0.4, -0.06], [-0.32, 0.36], [0.2, 0.42], 0.35],
    carry: [[-0.2, -0.86], [0.2, -0.86], [-0.16, 0.44], [0.2, 0.44], 0],
  };
  const [l, r, fl, fr, lean] = poses[trick];
  const neck: Dot = [Math.sin(lean) * 0.36, -0.36];
  if (trick === 'pick') {
    pen.line(steel, 0.05, [0.02, -0.95], [0.02, 0.62]);
    pen.ball(band, 0.02, -0.98, 0.1);
  }
  for (const [i, foot] of [fl, fr].entries()) pen.limb(suit, [[(i ? 1 : -1) * 0.07, 0], elbow([(i ? 1 : -1) * 0.07, 0], foot, 0.26, 0.25, i ? -1 : 1), foot], [0.1, 0.085, 0.07]);
  pen.blob(suit, [[neck[0] - 0.13, neck[1] + 0.02], [neck[0], neck[1] - 0.04], [neck[0] + 0.13, neck[1] + 0.02], [0.15, 0.03], [0, 0.09], [-0.15, 0.03]]);
  pen.limb(band, [[-0.14, -0.03], [0.14, -0.03]], [0.045, 0.045], 0.014);
  // The knot flutters
  pen.limb(band, [[neck[0] - 0.2, -0.62], [neck[0] - 0.42, -0.7], [neck[0] - 0.56, -0.58]], [0.05, 0.05, 0.025]);
  pen.limb(band, [[neck[0] - 0.2, -0.6], [neck[0] - 0.4, -0.54], [neck[0] - 0.48, -0.4]], [0.05, 0.045, 0.02]);
  pen.ball(suit, neck[0], -0.6, 0.27, 0.25);
  pen.box(skin, neck[0] - 0.2, -0.68, 0.4, 0.16, 0.08, 0.014);
  pen.stroke(band, 0.07, (c) => {
    c.moveTo(neck[0] - 0.25, -0.7);
    c.quadraticCurveTo(neck[0], -0.78, neck[0] + 0.25, -0.7);
  });
  const line = distinct(skin, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.disc(line, neck[0] + s * 0.09 + (trick === 'sneak' ? 0.03 : 0), -0.6, 0.036, 0.046);
    if (trick !== 'stuck') pen.line(line, 0.03, [neck[0] + s * 0.14, -0.665], [neck[0] + s * 0.05, -0.645]);
  }
  for (const [i, hand] of [l, r].entries()) {
    const shoulder: Dot = [neck[0] + (i ? 1 : -1) * 0.12, neck[1] + 0.05];
    pen.limb(suit, [shoulder, elbow(shoulder, hand, 0.24, 0.24, hand[1] < -0.5 === (i === 1) ? 1 : -1), hand], [0.075, 0.066, 0.055]);
    pen.ball(skin, ...hand, 0.055, 0.055, 0, 0.016);
  }
  if (trick === 'carry') {
    pen.box(loot, -0.33, -1.24, 0.66, 0.36, 0.14);
    pen.curve(deep(look, loot, 0.3), 0.035, [[0.2, -0.98], [-0.18, -0.97], [-0.2, -1.14], [0.18, -1.14]]);
  }
}

// scheme-mode: semantic
export const ninjaBentoRaid: PatternGenerator = {
  name: 'ninja-bento-raid',
  displayName: 'Ninja Bento Raid',
  description:
    'The ninjas come for the lunch and nobody sees them, except for the shrimp. One is disguised as seaweed, one is stuck to the rice, a sausage octopus raises the alarm, and the plum stays calm.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const kinds = getParam(options, paramDefs, 'foodKinds');
    const raiders = getParam(options, paramDefs, 'raiders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385 * boxSize, 88);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.018);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, LAYOUTS.length);
    const foods = deckOf(rand, 12);
    const [shiftX, shiftY, hue] = rolls(forkRand(rand), 3);

    const tint = (h: number, level: number, plain: number) => (single ? lerpColor(ink, pale, plain) : near(look, h, level));
    const cloths = turned(dyes(look, night ? 0.6 : 0.5), hue * 8);
    const kitchen: Kitchen = {
      look,
      rice: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
      nori: lerpColor(tint(150, 0.2, 0.12), ink, 0.35),
      egg: tint(52, 0.86, 0.86), yolk: tint(46, 0.78, 0.76), salmon: tint(16, 0.62, 0.58), shrimp: tint(8, 0.68, 0.68),
      green: tint(130, 0.4, 0.36), leaf: tint(105, 0.56, 0.5), red: tint(4, 0.48, 0.42), plum: tint(345, 0.42, 0.34), root: tint(38, 0.86, 0.8), purple: tint(290, 0.44, 0.4),
    };
    const { rice, nori } = kitchen;
    const table = night ? lerpColor(bg, near(look, 265, 0.4), 0.36) : lerpColor(bg, near(look, 200, 0.72), 0.55);
    const mark = lerpColor(table, night ? pale : near(look, 215, 0.4), night ? 0.12 : 0.24);
    const steel = near(look, 34, 0.7);
    const lacquers = single ? [0.22, 0.4].map((by) => lerpColor(ink, pale, by)) : [lerpColor(near(look, 2, 0.4), ink, 0.12), lerpColor(ink, near(look, 20, 0.2), 0.3)];

    const [cell, row] = [1.78, 1.42];
    const [w, h] = [1.54, 1.18];
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(table, -hx, -hy, hx * 2, hy * 2);
    ornament(pen, 7, mark, mark, [sx - Math.ceil((hx + sx) / 0.3) * 0.3, sy - Math.ceil((hy + sy) / 0.6) * 0.6, hx, hy], 0.3);

    const boxes = span(-hy, hy, row, sy, 1).flatMap((j) => span(-hx, hx, cell, sx + wrap(j, 2) * cell * 0.5, 1).map((i) => ({ i, j, x: sx + (i + wrap(j, 2) * 0.5) * cell, y: sy + j * row }))).filter(({ x, y }) => see(x, y, 1.35));
    for (const { i, j, x, y } of boxes) {
      const own = rolls(place(i, j), 20);
      const kind = dealt(deck, i + j * 2);
      const lacquer = lacquers[wrap(i + j, 2)];
      pen.at(x, y, 1, (p) => {
        p.flat(withAlpha(ink, 0.26), -w / 2 + 0.04, -h / 2 + 0.07, w, h, 0.12);
        p.box(lacquer, -w / 2, -h / 2, w, h, 0.12, 0.026);
        p.flat(light(look, lacquer, 0.3), -w / 2 + 0.035, -h / 2 + 0.03, w - 0.07, 0.022, 0.01);
        const [iw, ih] = [w - 0.14, h - 0.14];
        LAYOUTS[kind].forEach(([tx, ty, tw, th], k) => {
          const [bx, by, bw, bh] = [-iw / 2 + tx * iw + 0.02, -ih / 2 + ty * ih + 0.02, tw * iw - 0.04, th * ih - 0.04];
          const [cx, cy] = [bx + bw / 2, by + bh / 2];
          const lining = wrap(i + j, 2) ? lerpColor(lacquers[0], ink, 0.35) : light(look, lacquers[1], 0.1);
          p.box(lining, bx, by, bw, bh, 0.045, 0.012);
          if (k === 0) {
            // Rice with sesame, and the calm plum
            p.box(rice, bx + 0.025, by + 0.025, bw - 0.05, bh - 0.05, 0.07, 0.014);
            if (pen.pixel > 40) for (let n = 0; n < 16; n++) {
              const seed = own[n % 20];
              p.disc(deep(look, rice, 0.5), bx + 0.09 + ((n * 0.31 + seed * 0.2) % 1) * (bw - 0.18), by + 0.09 + ((n * 0.61 + seed * 0.1) % 1) * (bh - 0.18), 0.013, 0.008, seed * 3);
            }
            const px = bw > bh ? bx + bw * 0.24 : cx;
            const py = bw > bh ? cy : by + bh * 0.24;
            p.ball(kitchen.plum, px, py, 0.13, 0.12);
            smallFace(p, kitchen.plum, px, py - 0.015, 0.045, 'shut', 0.8);
            return;
          }
          // Food in one row or two, as large as the tray allows
          const long = Math.max(bw, bh) / Math.min(bw, bh);
          const count = long > 1.45 ? 2 : 1;
          const size = Math.min(Math.min(bw, bh) * 1.02, (Math.max(bw, bh) / count) * 1.02);
          for (let n = 0; n < count; n++) {
            const off = (n - (count - 1) / 2) * (Math.max(bw, bh) / count);
            const food = FOODS[wrap(dealt(foods, k + i * 4 + j * 7 + (long > 1.9 ? n : 0)), kinds)];
            // A paper leaf behind
            if (n === 0 && wrap(k + i, 2)) p.poly(kitchen.leaf, [[bx + 0.01, by + bh - 0.02], ...Array.from({ length: 9 }, (_, a): Dot => [bx + 0.01 + (a / 8) * (bw - 0.02), by + bh * (a % 2 ? 0.52 : 0.72)]), [bx + bw - 0.01, by + bh - 0.02]], 0.01);
            p.at(cx + (bw > bh ? off : 0), cy + (bw > bh ? 0 : off), size * 0.94, (q) => morsel(q, kitchen, food, pick(['smile', 'shut', 'laugh', 'puff'] as const, own[(k * 3 + n) % 20])), (own[(k + 7) % 20] - 0.5) * 0.24);
          }
        });
      });
    }
    // The raid comes over everything
    for (const { i, j, x, y } of boxes) {
      const own = rolls(place(i, j, 1), 8);
      const kind = dealt(deck, i + j * 2);
      const [tx, ty, tw, th] = LAYOUTS[kind][0];
      const [iw, ih] = [w - 0.14, h - 0.14];
      const [rx, ry] = [-iw / 2 + (tx + tw / 2) * iw, -ih / 2 + (ty + th / 2) * ih];
      const wide = tw * iw > th * ih;
      const suit = lerpColor(ink, near(look, 230, 0.25), 0.4);
      const band = cloths[wrap(i + j, cloths.length)];
      const loot = kitchen.yolk;
      const raid = (p: Pen, k: number, trick: Trick, px: number, py: number, size: number, turn = 0, flip = false) => {
        if (own[k] < raiders) p.at(px, py, size, (q) => ninja(q, look, suit, band, trick, steel, loot), turn, flip, 0.026);
      };
      const s = own[6] < 0.5 ? -1 : 1;
      pen.at(x, y, 1, (p) => {
        const way = wrap(i + j * 2, 4);
        const [nx, ny] = [rx + (wide ? 0.2 : 0), ry + (wide ? 0.02 : 0.17)];
        if (way === 0) raid(p, 0, 'stuck', nx, ny + 0.02, 0.44, own[5] * 0.5 - 0.25);
        else if (way === 1) {
          // Disguised as seaweed: a sheet with two eyes and two feet
          if (own[0] < raiders) p.at(nx, ny, 1, (q) => {
            for (const e of [-1, 1]) q.limb(suit, [[e * 0.09, 0.12], [e * 0.1, 0.24]], [0.032, 0.028]);
            q.box(nori, -0.21, -0.19, 0.42, 0.36, 0.02, 0.02);
            for (const u of [-0.12, 0, 0.12]) q.line(light(look, nori, 0.25), 0.01, [u, -0.17], [u, 0.15]);
            q.box(look.skins[0], -0.14, -0.1, 0.28, 0.1, 0.05, 0.01);
            for (const e of [-1, 1]) q.disc(distinct(look.skins[0], [ink, pale], 90), e * 0.06, -0.05, 0.023, 0.03);
          }, own[5] * 0.24 - 0.12);
        } else if (way === 2) raid(p, 0, 'sneak', nx, ny, 0.42, 0, own[5] < 0.5);
        else raid(p, 0, 'pick', nx, ny - 0.04, 0.42, 0.14 * s, s < 0);
        // On a rope over the upper rim
        const free = nx > 0.05 ? -1 : nx < -0.05 ? 1 : s;
        const ropeX = free * (0.26 + own[5] * 0.08);
        if (own[1] < raiders) {
          p.curve(deep(look, steel, 0.6), 0.05, [[ropeX, -h / 2 - 0.3], [ropeX + 0.02, -h / 2], [ropeX, -0.02]]);
          p.curve(steel, 0.028, [[ropeX, -h / 2 - 0.3], [ropeX + 0.02, -h / 2], [ropeX, -0.02]]);
        }
        raid(p, 1, 'rope', ropeX, -h / 2 + 0.3, 0.42, 0, s < 0);
        // Climbing the outer wall, or leaving with an egg roll
        if (wrap(i + j, 2)) raid(p, 2, 'climb', (Math.abs(nx) > 0.1 ? free : -s) * 0.52, h / 2 - 0.02, 0.4, s * 0.1);
        else raid(p, 2, 'carry', (Math.abs(nx) > 0.1 ? free : -s) * 0.48, h / 2 + 0.02, 0.4, -s * 0.12);
      });
    }
    ctx.restore();
  },
};
