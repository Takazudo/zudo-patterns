import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'robotSize', label: 'Robot Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plasterDesigns', label: 'Plaster Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'patients', label: 'Patients', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  ) {}
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Poses, for figures one tall that stand on y = 0 ─────────

/** Coats of animals as light and dark pairs, in the tints of the palette */
function coatsOf(look: Look): readonly (readonly [string, string])[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  if (single) return [[by(0.62), by(0.9)], [by(0.34), by(0.72)], [by(0.86), by(0.98)], [by(0.2), by(0.6)], [by(0.5), by(0.84)]];
  const cream = lerpColor(near(look, 40, 0.86), pale, 0.45);
  return [[near(look, 26, 0.52), cream], [lerpColor(by(0.56), near(look, 30, 0.5), 0.2), lerpColor(by(0.86), cream, 0.4)], [cream, pale], [lerpColor(near(look, 22, 0.28), ink, 0.2), near(look, 32, 0.7)], [lerpColor(near(look, 34, 0.72), pale, 0.1), cream]];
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

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** The colours of a scene by their use */
interface Stock {
  white: string;
  line: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  wood: string;
  stone: string;
  pool: readonly string[];
  coats: readonly (readonly [string, string])[];
}

function stockOf(look: Look, tone: Tone): Stock {
  const { ink, pale } = look;
  const [red, gold, blue, green] = [tone(6, 0.54, 0.46), tone(45, 0.76, 0.8), tone(210, 0.44, 0.32), tone(150, 0.48, 0.54)];
  return {
    white: pale,
    line: toned(look, ink, 0.08),
    gold,
    red,
    blue,
    green,
    wood: tone(28, 0.44, 0.4),
    stone: lerpColor(ink, pale, 0.52),
    pool: [red, gold, blue, tone(330, 0.68, 0.64), green, tone(285, 0.46, 0.24), tone(24, 0.64, 0.7)],
    coats: coatsOf(look),
  };
}
const poolAt = ({ pool }: Stock, n: number) => pool[wrap(n, pool.length)];

interface Ward {
  stock: Stock;
  tone: Tone;
  wall: string;
  steel: string;
  dark: string;
  /** Glass of screens and lamps */
  glow: string;
  designs: number;
}

// ── Plasters. They always lie crossed like an X. ─────────

/** One strip along x, two long, with a soft pad in the middle */
function strip(pen: Pen, design: number, base: string, mark: string) {
  const { look } = pen;
  const shape = (c: Ctx) => c.roundRect(-1, -0.32, 2, 0.64, 0.32);
  pen.form(base, shape, 0.09);
  if (pen.pixel > 9) pen.clip(shape, () => {
    if (design === 0) for (const x of [-0.8, -0.52, 0.52, 0.8]) for (const y of [-0.13, 0.13]) pen.disc(mark, x, y, 0.07);
    else if (design === 1) for (const x of [-0.86, -0.58, 0.58, 0.86]) pen.flat(mark, x - 0.07, -0.4, 0.14, 0.8);
    else if (design === 2) for (const s of [-1, 1]) pen.poly(mark, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.09 : 0.21, k * 0.628 - 1.57, s * 0.67, 0)), 0);
    else if (design === 3) for (const s of [-1, 1]) pen.line(mark, 0.1, [s * 0.44, 0.14], [s * 0.58, -0.14], [s * 0.72, 0.14], [s * 0.86, -0.14], [s, 0.14]);
    else if (design === 4) for (const s of [-1, 1]) {
      pen.disc(mark, s * 0.67, 0, 0.19);
      pen.disc(base, s * 0.67, 0, 0.09);
    } else if (design === 5) for (const y of [-0.16, 0.16]) pen.flat(mark, -1, y - 0.055, 2, 0.11);
    else if (design === 6) for (const x of [-0.85, -0.6, 0.6, 0.85]) pen.facet(mark, [x - 0.12, 0], [x, -0.2], [x + 0.12, 0], [x, 0.2]);
    else for (const s of [-1, 1]) for (let k = 0; k < 4; k++) pen.disc(mark, ...polar(0.1, k * 1.571 + 0.78, s * 0.68, 0), 0.08);
  });
  const pad = light(look, base, 0.6);
  pen.flat(pad, -0.34, -0.23, 0.68, 0.46, 0.08);
  if (pen.pixel > 14) for (const [x, y] of [[-0.18, -0.09], [0, 0.07], [0.18, -0.09]]) pen.disc(deep(look, pad, 0.3), x, y, 0.035);
}
/** Two of them, one across the other. `size` is the length of a strip, `behind` what it sticks on. */
function crossed(pen: Pen, { stock, designs }: Ward, n: number, x: number, y: number, size: number, behind: string, turn = 0) {
  const { look } = pen;
  const { pool } = stock;
  // Every design has colours of its own
  const design = wrap(n * 5, 8) % designs;
  const base = distinct(behind, [pool[wrap(design * 3 + 1, 7)], pool[wrap(design + 3, 7)], ...pool, look.pale, look.ink], 120);
  const mark = distinct(base, [look.pale, stock.gold, look.ink], 110);
  for (const a of [-0.785, 0.785]) pen.at(x, y, size / 2, (p) => strip(p, design, base, mark), a + turn);
}

// ── Parts of robots ─────────

const bolts = (pen: Pen, color: string, ...spots: Dot[]) => {
  if (pen.pixel > 60) for (const [x, y] of spots) {
    pen.disc(color, x, y, 0.024);
    pen.line(pen.look.ink, 0.01, [x - 0.012, y - 0.012], [x + 0.012, y + 0.012]);
  }
};
/** Lamps that look, by mood: 0 glad, 1 pained, 2 asleep, 3 proud */
function gaze(pen: Pen, ward: Ward, behind: string, x: number, y: number, gap: number, r: number, mood: number) {
  const { look } = pen;
  const dark = distinct(behind, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    if (mood === 2) pen.arc(dark, 0.028, x + s * gap, y - r * 0.4, r * 0.9, 0.2, Math.PI - 0.2);
    else {
      pen.ball(ward.glow, x + s * gap, y, r, r, 0, 0.022);
      pen.disc(look.ink, x + s * gap + (mood === 3 ? r * 0.3 : 0), y - (mood === 1 ? r * 0.25 : 0), r * 0.46);
      if (mood === 1) pen.line(dark, 0.028, [x + s * gap - r, y - r * (s < 0 ? 1.1 : 1.6)], [x + s * gap + r, y - r * (s < 0 ? 1.6 : 1.1)]);
    }
  }
  const my = y + r * 1.9;
  if (mood === 1) pen.line(dark, 0.026, ...[-2, -1, 0, 1, 2].map((k): Dot => [x + k * gap * 0.4, my + (k % 2 ? 0.02 : -0.012)]));
  else if (mood === 2) pen.disc(dark, x, my, 0.02, 0.026);
  else if (mood === 3) pen.box(look.pale, x - gap * 0.8, my - 0.03, gap * 1.6, 0.06, 0.02, 0.018);
  else pen.arc(dark, 0.028, x, my - 0.06, gap * 0.8, 0.3, Math.PI - 0.3);
}
/** A bendy arm with a gripper */
function arm(pen: Pen, ward: Ward, from: Dot, mid: Dot, to: Dot) {
  pen.limb(ward.steel, [from, mid, to], [0.035, 0.032, 0.032]);
  const turn = Math.atan2(to[1] - mid[1], to[0] - mid[0]);
  pen.arc(ward.dark, 0.045, ...polar(0.07, turn, ...to), 0.055, turn + 0.7, turn + TAU - 0.7);
}
function legs(pen: Pen, ward: Ward, y: number, gap: number, shoe: string) {
  for (const s of [-1, 1]) {
    pen.limb(ward.steel, [[s * gap, y], [s * gap, -0.06]], [0.035, 0.035]);
    pen.form(shoe, (c) => {
      c.moveTo(s * gap - 0.09, 0);
      c.quadraticCurveTo(s * gap - 0.09, -0.11, s * gap, -0.11);
      c.quadraticCurveTo(s * gap + 0.09, -0.11, s * gap + 0.09, 0);
      c.closePath();
    });
  }
}
function wheels(pen: Pen, ward: Ward, xs: readonly number[], r: number) {
  for (const x of xs) {
    pen.ball(ward.dark, x, -r, r);
    pen.disc(ward.steel, x, -r, r * 0.42);
  }
}
const antenna = (pen: Pen, ward: Ward, x: number, y: number, tip: string) => {
  pen.line(ward.dark, 0.03, [x, y], [x, y - 0.13]);
  pen.ball(tip, x, y - 0.15, 0.045);
};
function dial(pen: Pen, ward: Ward, x: number, y: number, r: number, turn: number) {
  pen.ball(pen.look.pale, x, y, r, r, 0, 0.022);
  pen.line(ward.dark, 0.022, [x, y], polar(r * 0.75, turn, x, y));
}

// ── The patients, about one tall on y = 0 ─────────

interface Case {
  body: string;
  trim: string;
  mood: number;
  n: number;
}
type Robot = (pen: Pen, ward: Ward, own: Case) => void;

const ROBOTS: readonly Robot[] = [
  (p, w, { body, trim, n }) => { // The toaster, with one on each side
    legs(p, w, -0.2, 0.2, trim);
    for (const s of [-1, 1]) arm(p, w, [s * 0.36, -0.42], [s * 0.52, -0.36], [s * 0.5, -0.62]);
    for (const x of [-0.13, 0.13]) p.box(w.tone(34, 0.72, 0.8), x - 0.12, -0.92, 0.24, 0.3, 0.07);
    p.box(body, -0.4, -0.74, 0.8, 0.58, [0.2, 0.2, 0.08, 0.08]);
    p.flat(light(p.look, body, 0.4), -0.32, -0.7, 0.46, 0.04, 0.02);
    gaze(p, w, body, 0, -0.52, 0.12, 0.07, 0);
    for (const s of [-1, 1]) crossed(p, w, n + (s > 0 ? 3 : 0), s * 0.3, -0.29, 0.27, body);
  },
  (p, w, { body, trim, mood, n }) => { // A kettle, still warm
    legs(p, w, -0.2, 0.17, trim);
    p.stroke(w.dark, 0.06, (c) => c.arc(0, -0.66, 0.3, Math.PI, TAU));
    p.poly(body, [[0.26, -0.36], [0.56, -0.66], [0.6, -0.54], [0.32, -0.2]]);
    arm(p, w, [-0.32, -0.4], [-0.5, -0.34], [-0.48, -0.58]);
    p.blob(body, [[-0.2, -0.72], [0.2, -0.72], [0.38, -0.38], [0.3, -0.14], [-0.3, -0.14], [-0.38, -0.38]]);
    p.box(trim, -0.17, -0.8, 0.34, 0.09, 0.04);
    p.ball(w.dark, 0, -0.84, 0.05);
    gaze(p, w, body, 0.02, -0.5, 0.12, 0.065, mood);
    crossed(p, w, n, -0.2, -0.25, 0.28, body);
  },
  (p, w, { body, trim, mood, n }) => { // The classic, a box on a box
    legs(p, w, -0.18, 0.15, trim);
    arm(p, w, [-0.28, -0.5], [-0.46, -0.4], [-0.4, -0.22]);
    arm(p, w, [0.28, -0.5], [0.48, -0.54], [0.46, -0.78]);
    p.box(body, -0.3, -0.58, 0.6, 0.44, 0.05);
    antenna(p, w, 0, -0.98, trim);
    p.box(trim, -0.26, -0.98, 0.52, 0.37, 0.07);
    for (const s of [-1, 1]) p.box(w.dark, s * 0.3 - 0.04, -0.86, 0.08, 0.14, 0.03);
    gaze(p, w, trim, 0, -0.84, 0.11, 0.065, mood);
    dial(p, w, 0.16, -0.44, 0.07, n);
    bolts(p, w.steel, [-0.25, -0.53], [0.25, -0.19], [-0.25, -0.19]);
    crossed(p, w, n, -0.1, -0.36, 0.32, body);
  },
  (p, w, { body, trim, mood, n }) => { // Washing machine with a dizzy window
    wheels(p, w, [-0.24, 0.24], 0.07);
    for (const s of [-1, 1]) arm(p, w, [s * 0.34, -0.5], [s * 0.5, -0.4], [s * 0.42, -0.24]);
    p.box(body, -0.36, -0.96, 0.72, 0.86, 0.07);
    p.flat(trim, -0.33, -0.93, 0.66, 0.16, 0.03);
    dial(p, w, 0.22, -0.85, 0.05, n * 2);
    p.ball(w.dark, 0, -0.42, 0.24);
    p.ball(w.glow, 0, -0.42, 0.19);
    p.clip((c) => c.ellipse(0, -0.42, 0.19, 0.19, 0, 0, TAU), () => p.blob(w.tone(205, 0.6, 0.5), [[-0.3, -0.38], [-0.1, -0.44], [0.06, -0.34], [0.3, -0.4], [0.2, -0.1], [-0.2, -0.1]], 0));
    gaze(p, w, body, -0.06, -0.72, 0.09, 0.045, mood);
    crossed(p, w, n, 0.18, -0.24, 0.28, body, 0.2);
  },
  (p, w, { body, trim, mood, n }) => { // A round one on one wheel
    wheels(p, w, [0], 0.11);
    for (const s of [-1, 1]) p.line(w.dark, 0.035, [s * 0.05, -0.12], [s * 0.13, -0.28]);
    for (const s of [-1, 1]) arm(p, w, [s * 0.32, -0.5], [s * 0.5, -0.6], [s * 0.46, -0.84]);
    p.ball(body, 0, -0.52, 0.36);
    p.form(trim, (c) => {
      c.arc(0, -0.52, 0.36, Math.PI * 1.12, Math.PI * 1.88);
      c.closePath();
    });
    antenna(p, w, 0, -0.87, w.stock.gold);
    gaze(p, w, body, 0, -0.52, 0.13, 0.08, mood);
    crossed(p, w, n, 0.2, -0.3, 0.27, body);
  },
  (p, w, { body, trim, mood, n }) => { // Alarm clock with a headache
    legs(p, w, -0.2, 0.17, trim);
    for (const s of [-1, 1]) {
      arm(p, w, [s * 0.33, -0.48], [s * 0.5, -0.56], [s * 0.4, -0.8]);
      p.form(trim, (c) => {
        c.arc(s * 0.2, -0.86, 0.14, Math.PI + s * 0.4, TAU + s * 0.4);
        c.closePath();
      });
    }
    p.ball(body, 0, -0.5, 0.38);
    p.ball(p.look.pale, 0, -0.5, 0.29, 0.29, 0, 0.022);
    for (let k = 0; k < 12; k++) p.line(w.dark, 0.018, polar(0.24, k * 0.5236, 0, -0.5), polar(0.27, k * 0.5236, 0, -0.5));
    gaze(p, w, p.look.pale, 0, -0.52, 0.1, 0.05, mood);
    crossed(p, w, n, 0.02, -0.89, 0.24, w.wall);
    crossed(p, w, n + 2, -0.27, -0.27, 0.22, body);
  },
  (p, w, { body, trim, mood, n }) => { // A tall locker with a stiff neck
    legs(p, w, -0.16, 0.12, trim);
    arm(p, w, [-0.22, -0.5], [-0.4, -0.42], [-0.38, -0.64]);
    arm(p, w, [0.22, -0.5], [0.38, -0.36], [0.3, -0.2]);
    p.box(body, -0.24, -0.7, 0.48, 0.58, 0.04);
    for (const y of [-0.76, -0.72, -0.68]) p.limb(w.steel, [[-0.1, y], [0.1, y]], [0.028, 0.028]);
    p.at(0, -0.79, 1, (h) => {
      h.form(trim, (c) => {
        c.moveTo(-0.2, 0);
        c.bezierCurveTo(-0.24, -0.38, 0.24, -0.38, 0.2, 0);
        c.closePath();
      });
      gaze(h, w, trim, 0, -0.14, 0.085, 0.052, mood);
    }, 0.2);
    for (const y of [-0.6, -0.55]) p.line(deep(p.look, body, 0.5), 0.02, [-0.16, y], [0.02, y]);
    bolts(p, w.steel, [0.18, -0.64], [0.18, -0.18], [-0.18, -0.18]);
    crossed(p, w, n, 0.02, -0.36, 0.34, body);
  },
  (p, w, { body, trim, mood, n }) => { // A wireless that hums
    legs(p, w, -0.18, 0.22, trim);
    antenna(p, w, 0.28, -0.76, trim);
    for (const s of [-1, 1]) arm(p, w, [s * 0.4, -0.44], [s * 0.54, -0.34], [s * 0.48, -0.18]);
    p.box(body, -0.44, -0.78, 0.88, 0.62, 0.14);
    p.box(light(p.look, body, 0.45), -0.36, -0.46, 0.44, 0.24, 0.05, 0.02);
    for (let k = 0; k < 5; k++) p.line(deep(p.look, body, 0.3), 0.016, [-0.3 + k * 0.08, -0.43], [-0.3 + k * 0.08, -0.25]);
    gaze(p, w, body, -0.12, -0.62, 0.12, 0.06, mood);
    dial(p, w, 0.24, -0.64, 0.075, n);
    crossed(p, w, n, 0.22, -0.34, 0.3, body);
  },
  (p, w, { body, trim, mood, n }) => { // Hoover, sniffing
    wheels(p, w, [-0.26, 0.14], 0.1);
    p.stroke(w.dark, 0.1, (c) => {
      c.moveTo(0.2, -0.42);
      c.bezierCurveTo(0.6, -1.06, 0.66, -0.5, 0.46, -0.08);
    });
    p.stroke(w.steel, 0.06, (c) => {
      c.moveTo(0.2, -0.42);
      c.bezierCurveTo(0.6, -1.06, 0.66, -0.5, 0.46, -0.08);
    });
    p.poly(trim, [[0.36, -0.1], [0.54, -0.1], [0.62, 0], [0.28, 0]]);
    p.form(body, (c) => {
      c.moveTo(-0.42, -0.14);
      c.bezierCurveTo(-0.48, -0.86, 0.3, -0.9, 0.34, -0.14);
      c.closePath();
    });
    p.box(trim, -0.45, -0.2, 0.82, 0.09, 0.04);
    gaze(p, w, body, 0.04, -0.46, 0.11, 0.07, mood);
    crossed(p, w, n, -0.22, -0.46, 0.3, body);
  },
  (p, w, { body, trim, mood, n }) => { // Desk lamp, faint
    p.box(trim, -0.26, -0.12, 0.52, 0.12, 0.06);
    p.limb(w.steel, [[0, -0.12], [-0.18, -0.42], [0.08, -0.68]], [0.035, 0.035, 0.035]);
    p.ball(w.dark, -0.18, -0.42, 0.055);
    p.at(0.1, -0.72, 1, (h) => {
      h.facet(withAlpha(w.glow, 0.5), [-0.28, 0.12], [0.28, 0.12], [0.42, 0.52], [-0.42, 0.52]);
      h.ball(w.glow, 0, 0.13, 0.12);
      h.form(body, (c) => {
        c.moveTo(-0.32, 0.14);
        c.quadraticCurveTo(-0.26, -0.26, 0, -0.26);
        c.quadraticCurveTo(0.26, -0.26, 0.32, 0.14);
        c.closePath();
      });
      gaze(h, w, body, 0, -0.03, 0.1, 0.055, mood);
      crossed(h, w, n, 0.02, -0.25, 0.24, w.wall);
    }, 0.34);
    crossed(p, w, n + 1, -0.16, -0.26, 0.22, w.wall);
  },
  (p, w, { body, trim, mood, n }) => { // Television on a stick
    legs(p, w, -0.12, 0.16, trim);
    p.poly(w.steel, [[-0.14, -0.4], [0.14, -0.4], [0.22, -0.12], [-0.22, -0.12]]);
    for (const s of [-1, 1]) {
      p.line(w.dark, 0.026, [0, -0.92], [s * 0.18, -1.08]);
      arm(p, w, [s * 0.16, -0.32], [s * 0.36, -0.22], [s * 0.42, -0.4]);
    }
    p.box(body, -0.4, -0.94, 0.8, 0.56, 0.1);
    p.box(w.dark, -0.32, -0.88, 0.5, 0.43, 0.1, 0.02);
    gaze(p, w, w.dark, -0.07, -0.71, 0.11, 0.06, mood);
    for (const y of [-0.8, -0.68]) p.ball(trim, 0.29, y, 0.045, 0.045, 0, 0.016);
    crossed(p, w, n, 0.27, -0.5, 0.27, body);
  },
  (p, w, { body, trim, mood, n }) => { // Pepper mill, taller than it was
    legs(p, w, -0.14, 0.12, trim);
    for (const s of [-1, 1]) arm(p, w, [s * 0.18, -0.46], [s * 0.4, -0.5], [s * 0.36, -0.74]);
    p.poly(body, [[-0.17, -0.62], [0.17, -0.62], [0.25, -0.12], [-0.25, -0.12]]);
    p.limb(trim, [[-0.2, -0.62], [0.2, -0.62]], [0.045, 0.045]);
    p.form(trim, (c) => {
      c.moveTo(-0.22, -0.66);
      c.bezierCurveTo(-0.26, -1.1, 0.26, -1.1, 0.22, -0.66);
      c.closePath();
    });
    p.line(w.dark, 0.035, [0, -0.98], [0, -1.06], [0.2, -1.06]);
    p.ball(w.stock.gold, 0.22, -1.08, 0.045);
    gaze(p, w, trim, 0, -0.82, 0.095, 0.055, mood);
    crossed(p, w, n, 0, -0.36, 0.32, body);
  },
];

/** The nurse is a tin opener, and always has the next pair ready */
function nurse(pen: Pen, ward: Ward, n: number) {
  const { look } = pen;
  const { steel, dark, stock } = ward;
  const handle = distinct(ward.wall, [stock.blue, stock.green, look.ink], 80);
  for (const s of [-1, 1]) {
    pen.limb(handle, [[s * 0.03, -0.44], [s * 0.1, -0.2], [s * 0.13, -0.02]], [0.05, 0.065, 0.055]);
    pen.disc(stock.line, s * 0.14, -0.02, 0.08, 0.035);
  }
  arm(pen, ward, [-0.08, -0.52], [-0.28, -0.46], [-0.3, -0.24]);
  arm(pen, ward, [0.08, -0.52], [0.26, -0.56], [0.36, -0.72]);
  pen.blob(steel, [[-0.13, -0.44], [-0.17, -0.72], [0, -0.86], [0.17, -0.72], [0.13, -0.44], [0, -0.38]]);
  pen.poly(steel, [[-0.13, -0.66], [-0.34, -0.72], [-0.2, -0.54]]);
  // Its gear wheel is the apron pocket
  pen.poly(dark, Array.from({ length: 20 }, (_, k) => polar(k % 2 ? 0.075 : 0.1, k * 0.314, 0, -0.48)), 0.014);
  pen.disc(stock.gold, 0, -0.48, 0.035);
  gaze(pen, ward, steel, 0.02, -0.7, 0.07, 0.045, 0);
  pen.box(look.pale, -0.13, -0.98, 0.26, 0.14, 0.03);
  crossed(pen, ward, n + 2, 0, -0.91, 0.15, look.pale);
  crossed(pen, ward, n, 0.44, -0.82, 0.38, ward.wall, 0.2);
}

/** Somebody has reached the moon */
function moon(pen: Pen, ward: Ward, n: number) {
  const { look } = pen;
  const face = distinct(ward.wall, [ward.tone(48, 0.84, 0.84), look.pale, look.ink], 60);
  pen.form(face, (c) => {
    c.arc(0, -0.54, 0.46, 0.9, 0.9 + Math.PI * 1.36);
    c.bezierCurveTo(-0.06, -0.86, -0.1, -0.3, 0.29, -0.18);
    c.closePath();
  });
  const dark = distinct(face, [look.ink, look.pale], 90);
  for (const [x, y, r] of [[-0.34, -0.42, 0.05], [-0.14, -0.2, 0.06], [-0.2, -0.86, 0.04]]) pen.disc(deep(look, face, 0.16), x, y, r);
  pen.arc(dark, 0.03, -0.2, -0.66, 0.06, 0.1, Math.PI - 0.1);
  pen.arc(dark, 0.03, -0.12, -0.46, 0.09, 0.3, Math.PI - 0.8);
  crossed(pen, ward, n, -0.32, -0.62, 0.36, face, 0.1);
  // The ladder is still there
  for (const s of [0, 0.15]) pen.line(ward.dark, 0.032, [0.16 + s, 0], [0.04 + s, -0.62]);
  for (let k = 1; k < 6; k++) pen.line(ward.dark, 0.026, [0.17 - k * 0.022, -k * 0.105], [0.31 - k * 0.022, -k * 0.105]);
  for (const [x, y] of [[0.34, -0.86], [0.42, -0.44]]) pen.poly(face, Array.from({ length: 8 }, (_, k) => polar(k % 2 ? 0.03 : 0.075, k * 0.785, x, y)), 0.014);
}

// ── What the patients lie, stand and roll on ─────────

function trolley(pen: Pen, ward: Ward, n: number, sleeper: Robot, own: Case) {
  const { look } = pen;
  const { stock, steel, dark } = ward;
  for (const x of [-0.44, 0.44]) {
    pen.line(steel, 0.045, [x, -0.32], [x, -0.1]);
    wheels(pen, ward, [x], 0.065);
  }
  pen.line(steel, 0.04, [-0.44, -0.18], [0.44, -0.18]);
  pen.line(steel, 0.05, [-0.6, -0.34], [-0.66, -0.76]);
  pen.box(look.pale, -0.56, -0.62, 0.34, 0.24, 0.1);
  pen.at(0.1, -0.36, 0.72, (p) => sleeper(p, ward, own), 0.02);
  const cover = distinct(own.body, [poolAt(stock, n + 2), poolAt(stock, n + 5), look.ink], 90);
  const shape = (c: Ctx) => {
    c.moveTo(-0.34, -0.5);
    c.quadraticCurveTo(0.1, -0.62, 0.6, -0.5);
    c.lineTo(0.62, -0.24);
    c.lineTo(-0.36, -0.24);
    c.closePath();
  };
  pen.form(cover, shape);
  pen.clip(shape, () => {
    for (let i = 0; i < 6; i++) pen.at(-0.28 + i * 0.17, -0.38, 1, (p) => {
      for (const s of [-1, 1]) p.line(light(look, cover, 0.5), 0.028, [-0.035 * s, -0.035], [0.035 * s, 0.035]);
    });
  });
  pen.box(steel, -0.64, -0.36, 1.28, 0.055, 0.025);
  pen.disc(dark, -0.66, -0.78, 0.035);
}
function drip(pen: Pen, ward: Ward, x: number, n: number) {
  const { steel, stock, dark } = ward;
  pen.line(steel, 0.035, [x, 0], [x, -1.12], [x + 0.12, -1.12]);
  pen.line(steel, 0.035, [x - 0.12, 0], [x + 0.12, 0]);
  const oil = distinct(ward.wall, [poolAt(stock, n), poolAt(stock, n + 2), pen.look.ink], 80);
  pen.box(pen.look.pale, x + 0.04, -1.08, 0.18, 0.26, 0.05, 0.02);
  pen.flat(oil, x + 0.055, -0.98, 0.15, 0.145, 0.04);
  pen.curve(dark, 0.02, [[x + 0.13, -0.82], [x + 0.15, -0.6], [x + 0.04, -0.46], [x - 0.12, -0.5]]);
}

const WIDE = 1.38;
const HIGH = 1.4;

// scheme-mode: semantic — bg tints the wall, foregrounds the robots and their plasters
export const plasterRobotHospital: PatternGenerator = {
  name: 'plaster-robot-hospital',
  displayName: 'Plaster Robot Hospital',
  description:
    'The robots have discovered plasters and want the crossed kind most of all: the toaster wears one on each side, the nurse is a tin opener, a lamp and a hoover wait on trolleys, and somebody has even stuck one on the moon.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const robotSize = getParam(options, paramDefs, 'robotSize');
    const designs = Math.round(getParam(options, paramDefs, 'plasterDesigns'));
    const patients = getParam(options, paramDefs, 'patients');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.23, 50);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const order = deckOf(rand, ROBOTS.length);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const wall = lerpColor(tone([195, 150, 285, 40][Math.floor(hue * 4)], night ? 0.3 : 0.74, night ? 0.18 : 0.84), bg, night ? 0.35 : 0.2);
    const ward: Ward = { stock, tone, wall, steel: lerpColor(ink, pale, night ? 0.74 : 0.66), dark: lerpColor(ink, pale, night ? 0.3 : 0.16), glow: tone(50, 0.92, 0.94), designs };
    const [tileA, tileB] = [wall, night ? light(look, wall, 0.07) : light(look, wall, 0.18)];
    pen.flat(tileA, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const start = Math.floor(first * 90);

    const cells: { col: number; row: number; x: number; y: number }[] = [];
    for (const row of repeats(offY, HIGH, hy, HIGH)) for (const col of repeats(offX + wrap(row, 2) * WIDE * 0.5, WIDE, hx, WIDE)) cells.push({ col, row, x: offX + (col + wrap(row, 2) * 0.5) * WIDE, y: offY + row * HIGH });
    // Glazed tiles, and on every second one the same crossed sign, very pale
    const tile = WIDE / 4;
    const [across, down] = [repeats(offX, tile, hx), repeats(offY, tile, hy)];
    for (const j of down) for (const i of across) if (wrap(i + j, 2)) pen.flat(tileB, offX + i * tile, offY + j * tile, tile, tile);
    const sewn = night ? light(look, wall, 0.17) : light(look, wall, 0.32);
    if (unit > 34) pen.stroke(sewn, 0.075, (c) => {
      for (const j of down) for (const i of across) if (!wrap(i + j, 2)) for (const s of [-1, 1]) {
        const [x, y] = [offX + (i + 0.5) * tile, offY + (j + 0.5) * tile];
        c.moveTo(x - s * 0.07, y - 0.07);
        c.lineTo(x + s * 0.07, y + 0.07);
      }
    });

    for (const { col, row, x, y } of cells) {
      // The floor of a place lies a little above the lower corner
      const ground = y + 0.5;
      if (!see(x, y, 1)) continue;
      const own = rolls(place(row, col), 5);
      const n = col * 5 + row * 3 + start;
      const shade = lerpColor(wall, ink, night ? 0.45 : 0.2);
      const kind = wrap(col * 2 + row * 3 + start, 7);
      if (kind === 0 || own[0] >= patients) {
        // The sign everybody wants, and larger than anybody
        if (kind === 0 && wrap(col + row, 2) === 0) pen.at(x, ground - 0.02, robotSize, (p) => moon(p, ward, n));
        else crossed(pen, ward, n, x, y, 1.12 * robotSize, wall, (own[1] - 0.5) * 0.3);
        continue;
      }
      pen.disc(shade, x, ground + 0.01, 0.5 * robotSize, 0.06);
      pen.at(x, ground, robotSize, (p) => {
        if (kind === 3) {
          nurse(p, ward, n);
          return;
        }
        const body = distinct(wall, [poolAt(stock, n * 2 + row), poolAt(stock, n * 2 + 3), ...stock.pool, pale, ink], 80);
        const mine: Case = { body, trim: distinct(body, [poolAt(stock, n + 1), poolAt(stock, n + 4), pale, ink], 90), mood: wrap(n + Math.floor(own[2] * 2), 4), n };
        const robot = ROBOTS[kind === 5 && wrap(col + row, 2) ? 0 : dealt(order, col * 3 + row * 5)];
        if (own[3] < 0.3) trolley(p, ward, n, robot, mine);
        else {
          if (own[3] > 0.72) drip(p, ward, own[4] < 0.5 ? -0.56 : 0.5, n);
          robot(p, ward, mine);
        }
      });
    }
    ctx.restore();
  },
};
