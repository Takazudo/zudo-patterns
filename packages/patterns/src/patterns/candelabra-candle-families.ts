import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'holderSize', label: 'Holder Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'armDepth', label: 'Arm Depth', min: 2, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'candles', label: 'Candles', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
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

interface Parlour {
  look: Look;
  gold: string;
  shade: string;
  glow: string;
  flame: string;
  heart: string;
  white: string;
  waxes: readonly string[];
}

type Role = 'father' | 'mother' | 'child' | 'baby' | 'old' | 'cold' | 'stubborn';

/** A candle with a face, `high` tall and `wide` wide, on y = 0 */
function candle(pen: Pen, { look, glow, flame, heart, white, waxes }: Parlour, role: Role, tone: number, high: number, wide: number, roll: number) {
  const wax = waxes[wrap(tone, waxes.length)];
  const mark = distinct(wax, [waxes[wrap(tone + 2, waxes.length)], white, look.ink], 80);
  const half = wide / 2;
  const small = pen.pixel * wide < 12;
  // The flame first, so that its glow lies behind the family
  const lean = role === 'stubborn' ? 0.35 : 0;
  pen.line(look.ink, 0.024, [0, -high], [0, -high - 0.07]);
  pen.at(0, -high - 0.05, wide * (role === 'old' ? 0.62 : 1), (p) => {
    const drop = (color: string, k: number, rim?: number) => p.form(color, (c) => {
      c.moveTo(0.05 * k, -1.3 * k);
      c.bezierCurveTo(0.12 * k, -0.86 * k, 0.5 * k, -0.62 * k, 0.4 * k, -0.24 * k);
      c.bezierCurveTo(0.3 * k, 0.06, -0.3 * k, 0.06, -0.4 * k, -0.24 * k);
      c.bezierCurveTo(-0.48 * k, -0.56 * k, -0.1 * k, -0.8 * k, 0.05 * k, -1.3 * k);
    }, rim);
    drop(flame, 1, 0.05);
    drop(glow, 0.6, 0);
    if (role === 'cold') for (const [sx, sy] of [[-0.7, -0.9], [0.75, -1.05], [-0.5, -1.5], [0.55, -1.6], [0.95, -0.5]]) p.poly(glow, Array.from({ length: 8 }, (_, i) => polar(i % 2 ? 0.06 : 0.17, (i / 8) * TAU, sx, sy)), 0);
  }, lean);
  if (role === 'old') pen.blob(light(look, wax, 0.3), [[-half * 1.7, 0], [-half * 1.1, -high * 0.45], [0, -high * 0.3], [half * 1.1, -high * 0.45], [half * 1.7, 0]]);
  const shape = (c: Ctx) => c.roundRect(-half, -high, wide, high, [half * 0.35, half * 0.35, 0, 0]);
  pen.form(wax, shape);
  if (!small) pen.clip(shape, () => {
    const low = -high * 0.42;
    const step = wide * 0.3;
    const way = wrap(tone * 3 + Math.floor(roll * 7), 6);
    if (way === 0) for (let k = 0; k < 9; k++) pen.poly(mark, [[-half, low + k * step], [half, low + (k - 0.8) * step], [half, low + (k - 0.35) * step], [-half, low + (k + 0.45) * step]], 0);
    else if (way === 1) for (let k = 0; k < 5; k++) pen.flat(mark, -half, low + k * step, wide, step * 0.45);
    else if (way === 2) for (let k = 0; k < 12; k++) pen.disc(mark, (((k % 3) - 1) * 0.36 + (Math.floor(k / 3) % 2) * 0.18) * wide, low + Math.floor(k / 3) * step * 0.8 + step * 0.4, wide * 0.08);
    else if (way === 3) for (const k of [-0.3, 0, 0.3]) pen.flat(mark, k * wide - wide * 0.05, low, wide * 0.1, high);
    else if (way === 4) for (let k = 0; k < 4; k++) pen.line(mark, wide * 0.1, [-half, low + k * step], [-half / 2, low + (k - 0.5) * step], [0, low + k * step], [half / 2, low + (k - 0.5) * step], [half, low + k * step]);
    else pen.facet(mark, [-half, low + step * 1.2], [0, low + step * 0.2], [half, low + step * 1.2], [0, low + step * 2.2]);
  });
  // Wax runs over the edge
  const drip = light(look, wax, 0.45);
  pen.form(drip, (c) => {
    c.moveTo(-half * 1.04, -high * 1.01);
    c.lineTo(half * 1.04, -high * 1.01);
    c.lineTo(half * 1.04, -high + wide * 0.26);
    c.quadraticCurveTo(half * 0.8, -high + wide * 0.42, half * 0.56, -high + wide * 0.16);
    c.quadraticCurveTo(0, -high + wide * 0.06, -half * 0.4, -high + wide * 0.18);
    c.quadraticCurveTo(-half * 0.7, -high + wide * 0.6, -half * 1.04, -high + wide * 0.22);
    c.closePath();
  }, 0.01);
  const mood: Mien = role === 'cold' ? 'worried' : role === 'stubborn' ? 'angry' : role === 'old' ? 'sleep' : role === 'baby' ? 'open' : pick(['smile', 'laugh', 'shut', 'open', 'smile'] as const, roll);
  const faceY = role === 'old' ? -high * 0.44 : -high + wide * 0.56;
  smallFace(pen, wax, 0, faceY, wide * 0.21, mood, wide * 3.3);
  if (small) return;
  if (role === 'father') for (const s of [-1, 1]) pen.limb(look.ink, [[0, faceY + wide * 0.17], [s * wide * 0.18, faceY + wide * 0.2], [s * wide * 0.36, faceY + wide * 0.08]], [wide * 0.055, wide * 0.055, wide * 0.015], 0);
  if (role === 'mother') for (const s of [-1, 1]) pen.poly(heart, [[0, faceY + wide * 0.5], [s * wide * 0.32, faceY + wide * 0.34], [s * wide * 0.32, faceY + wide * 0.66]], 0.008);
  if (role === 'old') pen.at(0, faceY, wide * 0.5, (p) => spectacles(p, look.ink, 0, 0, 0.42, 0.3));
  if (role === 'cold') pen.limb(heart, [[-half * 1.1, faceY + wide * 0.5], [half * 1.1, faceY + wide * 0.5]], [wide * 0.12, wide * 0.12]);
}

/** A holder and everything on it; the plate for its family is at (0, 0) */
function holder(pen: Pen, room: Parlour, rolled: Rand, left: number, share: number, tone: number, see: (x: number, y: number, radius: number) => boolean, x: number, y: number, size: number) {
  const { look, gold, shade } = room;
  const own = rolls(rolled, 8);
  const visible = see(x, y, 1.5 * size) && pen.pixel > 9;
  if (left > 1) {
    const kids = [forkRand(rolled), forkRand(rolled)];
    for (const [i, s] of [-1, 1].entries()) {
      if (!visible) continue;
      // The arm swings down and up again
      const arm: Dot[] = [[0, 0.42], [s * 0.36, 0.56], [s * 0.72, 0.4], [s * 0.86, 0.08], [s * 0.86, -0.1]];
      pen.curve(deep(look, gold, 0.72), 0.118, arm);
      pen.curve(gold, 0.085, arm);
      pen.curve(light(look, gold, 0.5), 0.022, arm.map(([ax, ay]): Dot => [ax - s * 0.014, ay - 0.018]));
      pen.curve(deep(look, gold, 0.72), 0.075, [[s * 0.4, 0.52], [s * 0.3, 0.3], [s * 0.42, 0.22], [s * 0.5, 0.32]]);
      pen.curve(gold, 0.045, [[s * 0.4, 0.52], [s * 0.3, 0.3], [s * 0.42, 0.22], [s * 0.5, 0.32]]);
      pen.at(s * 0.86, -0.32, 0.54, (p) => holder(p, room, kids[i], left - 1, share, tone + 3 + i * 2, see, x + s * 0.86 * size, y - 0.32 * size, size * 0.54));
    }
  } else rolls(rolled, 2);
  if (!visible) return;
  // Stem
  pen.box(gold, -0.05, 0, 0.1, 0.5, 0.02);
  pen.ball(gold, 0, 0.24, 0.12, 0.09);
  pen.ball(shade, 0, 0.42, 0.13, 0.11);
  // The family
  const families: readonly (readonly [Role, Role, Role])[] = [
    ['father', 'child', 'mother'], ['old', 'baby', 'mother'], ['mother', 'cold', 'father'], ['child', 'stubborn', 'baby'], ['father', 'baby', 'old'], ['cold', 'mother', 'child'],
  ];
  const family = families[Math.floor(own[0] * 6)];
  const heights: Record<Role, number> = { father: 0.64, mother: 0.55, child: 0.38, baby: 0.29, old: 0.21, cold: 0.36, stubborn: 0.5 };
  const spots: readonly Dot[] = left === 1 ? [[0, 0]] : [[-0.255, 0], [0.255, 0], [0, 0.02]];
  const order = [family[0], family[2], family[1]];
  for (const [k, [px, py]] of spots.entries()) {
    if (k > 0 && own[1 + k] > share * share) continue;
    const role = left === 1 ? pick(['child', 'cold', 'stubborn', 'father', 'baby'] as const, own[4]) : order[k];
    const h = heights[role] * (0.9 + own[4 + k] * 0.24);
    pen.at(px, py, 1, (p) => candle(p, room, role, tone + k, left === 1 ? h * 1.15 : h, role === 'old' ? 0.31 : left === 1 ? 0.3 : 0.26, own[wrap(k + 5, 8)]));
  }
  // Plate
  const wide = left === 1 ? 0.24 : 0.46;
  pen.form(gold, (c) => {
    c.moveTo(-wide, -0.045);
    c.quadraticCurveTo(0, 0.05, wide, -0.045);
    c.quadraticCurveTo(wide * 0.9, 0.12, 0, 0.13);
    c.quadraticCurveTo(-wide * 0.9, 0.12, -wide, -0.045);
  });
  pen.curve(light(look, gold, 0.5), 0.02, [[-wide * 0.8, 0.012], [0, 0.066], [wide * 0.8, 0.012]]);
}

// scheme-mode: semantic
export const candelabraCandleFamilies: PatternGenerator = {
  name: 'candelabra-candle-families',
  displayName: 'Candelabra Candle Families',
  description:
    'On each candle holder stands a family, and each arm carries a smaller holder with a smaller family. The great grandfather is nearly gone, a small one has a cold and sparks, and one refuses to be blown out.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const holderSize = getParam(options, paramDefs, 'holderSize');
    const armDepth = getParam(options, paramDefs, 'armDepth');
    const share = getParam(options, paramDefs, 'candles');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375 * holderSize, 92);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.018);
    const place = forkPlaces(rand);
    const [shiftX, shiftY, hue, tint] = rolls(forkRand(rand), 4);

    const base = [230, 340, 160, 280][Math.floor(tint * 4)];
    const wall = single ? lerpColor(ink, pale, 0.07) : lerpColor(lerpColor(ink, '#000000', 0.1), near(look, base, 0.3), 0.62);
    const paper = lerpColor(wall, pale, 0.075);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const gold = single ? lerpColor(ink, pale, 0.62) : near(look, 44, 0.62);
    const room: Parlour = {
      look, gold, white,
      shade: deep(look, gold, 0.22),
      glow: single ? white : lerpColor(near(look, 48, 0.94), white, 0.4),
      flame: single ? pale : near(look, 30, 0.7),
      heart: single ? lerpColor(ink, pale, 0.3) : near(look, 5, 0.5),
      waxes: single ? [0.95, 0.72, 0.84, 0.5].map((by) => lerpColor(ink, pale, by)) : turned([white, near(look, 5, 0.62), near(look, 205, 0.7), near(look, 48, 0.84), near(look, 158, 0.6), near(look, 330, 0.72)], hue * 6),
    };

    const [cell, row] = [2.96, 1.56];
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(wall, -hx, -hy, hx * 2, hy * 2);
    // A quiet wallpaper of drops
    for (const j of span(-hy, hy, row / 4, sy, 1)) for (const i of span(-hx, hx, cell / 8, sx, 1)) {
      const [x, y] = [sx + (i + wrap(j, 2) * 0.5) * (cell / 8), sy + (j * row) / 4];
      pen.form(paper, (c) => {
        c.moveTo(x, y - 0.11);
        c.quadraticCurveTo(x + 0.1, y + 0.06, x, y + 0.08);
        c.quadraticCurveTo(x - 0.1, y + 0.06, x, y - 0.11);
      }, 0);
    }
    for (const j of span(-hy, hy, row, sy, 1)) {
      const y = sy + j * row;
      const shift = sx + wrap(j, 2) * cell * 0.5;
      for (const i of span(-hx, hx, cell, shift, 1)) {
        const x = shift + i * cell;
        if (!see(x, y, 1.7)) continue;
        // Pale discs of light behind the flames
        for (const [dx, dy, r] of [[0, -0.5, 0.74], [-0.88, -0.56, 0.5], [0.88, -0.56, 0.5]]) {
          pen.disc(withAlpha(room.flame, 0.1), x + dx, y + dy, r);
          pen.disc(withAlpha(room.flame, 0.13), x + dx, y + dy, r * 0.64);
        }
      }
      for (const i of span(-hx, hx, cell, shift, 1)) {
        const x = shift + i * cell;
        if (!see(x, y, 1.7)) continue;
        // Foot
        pen.form(gold, (c) => {
          c.moveTo(x - 0.36, y + 0.86);
          c.quadraticCurveTo(x - 0.3, y + 0.72, x - 0.1, y + 0.7);
          c.quadraticCurveTo(x - 0.03, y + 0.62, x - 0.05, y + 0.46);
          c.lineTo(x + 0.05, y + 0.46);
          c.quadraticCurveTo(x + 0.03, y + 0.62, x + 0.1, y + 0.7);
          c.quadraticCurveTo(x + 0.3, y + 0.72, x + 0.36, y + 0.86);
          c.closePath();
        });
        pen.line(light(look, gold, 0.5), 0.02, [x - 0.24, y + 0.81], [x + 0.24, y + 0.81]);
        pen.at(x, y, 1, (p) => holder(p, room, place(i, j), armDepth, share, i * 2 + j * 3, see, x, y, 1));
      }
    }
    ctx.restore();
  },
};
