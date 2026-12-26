import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sealSize', label: 'Seal Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ballDesigns', label: 'Ball Designs', min: 2, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'poseKinds', label: 'Pose Kinds', min: 2, max: 9, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.75 }),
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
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

interface Bay {
  stock: Stock;
  sea: string;
  shade: string;
  rock: string;
}

// ── Balls, one in radius ─────────

const BALLS: readonly ((pen: Pen, a: string, b: string, stock: Stock) => void)[] = [
  // Beach ball
  (pen, _, b, stock) => {
    for (const [i, color] of [b, stock.gold, stock.blue].entries()) pen.form(color, (c) => {
      const from = (i * TAU) / 3;
      c.moveTo(-0.2, -0.25);
      c.arc(0, 0, 1.1, from, from + TAU / 6);
      c.closePath();
    }, 0);
    pen.disc(pen.look.pale, -0.2, -0.25, 0.17);
  },
  (pen, _, b) => {
    for (const [x, y, r] of [[-0.4, -0.35, 0.28], [0.4, -0.45, 0.24], [0.15, 0.3, 0.3], [-0.6, 0.45, 0.24], [0.85, 0.1, 0.2]]) pen.disc(b, x, y, r);
  },
  (pen, _, b) => {
    for (const y of [-0.8, -0.18, 0.44]) pen.flat(b, -1, y, 2, 0.32);
  },
  // Star
  (pen, _, b) => pen.facet(b, ...Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.32 : 0.74, (i / 10) * TAU - Math.PI / 2))),
  // Watermelon
  (pen, _, __, stock) => {
    pen.disc(stock.green, 0, 0, 1);
    for (const x of [-0.8, -0.27, 0.27, 0.8]) pen.stroke(light(pen.look, stock.green, 0.5), 0.16, (c) => {
      for (let i = 0; i <= 8; i++) c.lineTo(x * Math.sqrt(Math.max(0, 1 - (i / 4 - 1) ** 2)) + (i % 2 ? 0.07 : -0.07), i / 4 - 1);
    });
  },
  // Tennis
  (pen, _, b) => {
    pen.arc(b, 0.16, -1.15, 0, 0.8, -1.2, 1.2);
    pen.arc(b, 0.16, 1.15, 0, 0.8, 2, 4.3);
  },
  // Checks
  (pen, _, b) => {
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) if ((i + j) % 2) pen.flat(b, i / 2 - 1, j / 2 - 1, 0.5, 0.5);
  },
  // Lollipop
  (pen, _, b) => {
    for (let i = 0; i < 4; i++) pen.form(b, (c) => {
      const t = (i / 4) * TAU;
      c.moveTo(0, 0);
      c.quadraticCurveTo(...polar(0.7, t - 0.5), ...polar(1.1, t));
      c.lineTo(...polar(1.1, t + 0.8));
      c.quadraticCurveTo(...polar(0.7, t + 0.3), 0, 0);
    }, 0);
  },
  // Basket
  (pen, _, b) => {
    pen.line(b, 0.12, [-1, 0], [1, 0]);
    pen.line(b, 0.12, [0, -1], [0, 1]);
    for (const s of [-1, 1]) pen.arc(b, 0.12, s * 1.25, 0, 0.85, s > 0 ? 2 : -1.2, s > 0 ? 4.3 : 1.2);
  },
  // Daisy
  (pen, _, b, stock) => {
    for (let i = 0; i < 6; i++) pen.disc(b, ...polar(0.46, (i / 6) * TAU), 0.27);
    pen.disc(stock.gold, 0, 0, 0.25);
  },
  // A far planet
  (pen, a, b) => {
    pen.disc(b, 0.1, 0.2, 0.95, 0.24, -0.4);
    pen.disc(a, 0.1, 0.14, 0.95, 0.13, -0.4);
    pen.disc(b, -0.3, -0.5, 0.2);
  },
  // Rings
  (pen, a, b) => {
    for (const [r, color] of [[0.74, b], [0.48, a], [0.24, b]] as const) pen.disc(color, 0, 0, r);
  },
];

type BallKind = readonly [design: number, a: string, b: string, turn: number];
function toy(pen: Pen, { stock }: Bay, [design, a, b, turn]: BallKind, x: number, y: number, r: number) {
  pen.at(x, y, r, (p) => {
    p.disc(deep(p.look, a, 0.72), 0, 0, 1 + 0.024 / r);
    p.disc(a, 0, 0, 1);
    if (p.pixel > 4) p.clip((c) => c.arc(0, 0, 1, 0, TAU), () => BALLS[design](p, a, b, stock));
  }, turn);
  pen.disc(withAlpha(pen.look.pale, 0.65), x - r * 0.42, y - r * 0.5, r * 0.2, r * 0.13, -0.6);
}

// ── Seals ─────────

interface Fit {
  /** From the tail to the neck */
  spine: readonly Dot[];
  head: Dot;
  /** Where the nose points, 0 is to the right */
  turn: number;
  /** Shoulder and tip of the near flipper, then of the far one */
  arms: readonly (readonly [Dot, Dot])[];
  /** Where the tail points */
  tail: number;
  mood?: Mood;
  fat?: number;
}

const SIT: Fit = { spine: [[-0.52, -0.09], [-0.24, -0.17], [0.05, -0.29], [0.15, -0.6]], head: [0.17, -0.76], turn: -1.25, arms: [[[0.12, -0.3], [0.3, -0.02]], [[-0.02, -0.28], [-0.12, -0.02]]], tail: Math.PI + 0.25 };
const BACK: Fit = { spine: [[-0.5, -0.36], [-0.24, -0.2], [0.1, -0.2], [0.34, -0.28]], head: [0.46, -0.38], turn: -1.9, arms: [[[0.14, -0.3], [0.13, -0.56]], [[-0.08, -0.3], [-0.12, -0.54]]], tail: -2, mood: 'laugh' };
const HANDS: Fit = { spine: [[-0.2, -0.98], [-0.2, -0.7], [-0.06, -0.4], [0.13, -0.25]], head: [0.28, -0.24], turn: -0.15, arms: [[[0.04, -0.28], [0.14, -0.01]], [[-0.08, -0.32], [-0.16, -0.02]]], tail: -Math.PI / 2 };
const FLAT: Fit = { spine: [[-0.56, -0.12], [-0.26, -0.17], [0.1, -0.18], [0.32, -0.28]], head: [0.44, -0.4], turn: -0.2, arms: [[[0.12, -0.14], [0.28, 0]], [[-0.1, -0.1], [-0.2, 0.01]]], tail: Math.PI, mood: 'laugh' };
const PILLOW: Fit = { spine: [[-0.6, -0.1], [-0.3, -0.18], [0.04, -0.17], [0.2, -0.24]], head: [0.31, -0.34], turn: 0.25, arms: [[[0.06, -0.14], [0.26, -0.06]]], tail: Math.PI, mood: 'sleep' };

function sealHead(pen: Pen, coat: string, belly: string, mood: Mood) {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 100);
  pen.ball(coat, 0, 0, 0.17, 0.155);
  pen.disc(belly, 0.13, 0.035, 0.092, 0.08);
  pen.ball(look.ink, 0.205, 0, 0.034, 0.028, 0.3, 0);
  if (pen.pixel > 45) for (const y of [0.03, 0.07]) pen.line(dark, 0.011, [0.13, y], [0.06, y + 0.07]);
  if (mood === 'sleep' || mood === 'shut') pen.arc(dark, 0.022, 0.03, -0.045, 0.034, 0.2, Math.PI - 0.2);
  else {
    pen.disc(look.pale, 0.03, -0.045, 0.044);
    pen.disc(look.ink, 0.036, -0.045, 0.032);
    pen.disc(look.pale, 0.046, -0.058, 0.011);
  }
  if (mood === 'open') pen.disc(look.ink, 0.16, 0.08, 0.025);
}

function seal(pen: Pen, coat: string, belly: string, fit: Fit, scarf?: string) {
  const { look } = pen;
  const far = deep(look, coat, 0.2);
  const fat = fit.fat ?? 1;
  const { spine } = fit;
  const flipper = (color: string, [from, to]: readonly [Dot, Dot]) => pen.limb(color, [from, between(from, to, 0.6), to], [0.06, 0.068, 0.03]);
  if (fit.arms[1]) flipper(far, fit.arms[1]);
  for (const [dt, color] of [[0.42, far], [-0.32, coat]] as const) pen.limb(color, [spine[0], polar(0.12, fit.tail + dt, ...spine[0]), polar(0.22, fit.tail + dt * 1.3, ...spine[0])], [0.045, 0.06, 0.035]);
  // Two parts, so that the back stays round where the neck rises
  const rump = [spine.slice(0, 3), [0.055, 0.19 * fat, 0.23 * fat]] as const;
  const neck = [[between(spine[1], spine[2], 0.55), spine[2], spine[3], fit.head], [0.2 * fat, 0.225 * fat, 0.165, 0.13]] as const;
  pen.limb(coat, ...rump);
  pen.limb(coat, ...neck);
  pen.limb(coat, ...rump, 0);
  // Belly and the shine of a wet back
  const side = (d: number) => spine.map((point, i): Dot => {
    const [a, b] = [spine[Math.max(0, i - 1)], spine[Math.min(spine.length - 1, i + 1)]];
    const t = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
    return polar([0, 0.11, 0.14, 0.09][i] * d * fat, t, ...point);
  });
  pen.limb(belly, side(0.75).slice(1), [0.03, 0.09, 0.06], 0);
  pen.curve(light(look, coat, 0.55), 0.035, side(-1.2).slice(1), false);
  if (scarf) pen.limb(scarf, [between(spine[3], fit.head, 0.1), between(spine[3], fit.head, 0.35)], [0.155, 0.15], 0.02);
  pen.at(fit.head[0], fit.head[1], 1, (p) => sealHead(p, coat, belly, fit.mood ?? 'smile'), fit.turn);
  flipper(coat, fit.arms[0]);
}
const noseOf = ({ head, turn }: Fit, more = 0.2): Dot => polar(more, turn, ...head);

/** The one who teaches is a ball, and proud of it */
function professor(pen: Pen, bay: Bay) {
  const { look } = pen;
  const { stock } = bay;
  const skin = stock.gold;
  pen.ball(skin, 0, -0.42, 0.42);
  pen.clip((c) => c.arc(0, -0.42, 0.42, 0, TAU), () => {
    for (const s of [-1, 1]) pen.disc(stock.red, s * 0.46, -0.42, 0.2, 0.5);
  });
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.12, -0.48, 0.1, 0.1, 0, 0.026);
    pen.disc(look.ink, s * 0.11, -0.47, 0.042);
    pen.limb(look.ink, [[s * 0.02, -0.29], [s * 0.1, -0.31], [s * 0.18, -0.27]], [0.025, 0.035, 0.008], 0);
  }
  pen.arc(look.ink, 0.024, 0, -0.27, 0.07, 0.4, Math.PI - 0.4);
  const cap = distinct(bay.sea, [look.ink, look.pale], 90);
  pen.poly(cap, [[-0.24, -0.74], [0.24, -0.74], [0.24, -0.88], [-0.24, -0.88]]);
  pen.poly(cap, [[-0.4, -0.9], [0, -1.02], [0.4, -0.9], [0, -0.78]]);
  pen.curve(stock.red, 0.03, [[0, -0.9], [0.3, -0.88], [0.33, -0.7]]);
  pen.ball(stock.red, 0.33, -0.67, 0.035, 0.05, 0, 0.012);
}

function friedEgg(pen: Pen, x: number, y: number, r: number, stock: Stock) {
  pen.blob(pen.look.pale, [[x - r * 1.5, y], [x - r * 0.9, y - r * 0.5], [x, y - r * 0.42], [x + r, y - r * 0.56], [x + r * 1.6, y + r * 0.1], [x + r * 1.1, y + r * 0.62], [x + r * 0.6, y + r * 0.26], [x - r * 0.4, y + r * 0.34], [x - r * 1.1, y + r * 0.5]]);
  pen.ball(stock.gold, x + r * 0.1, y - r * 0.3, r * 0.62, r * 0.5);
  pen.disc(pen.look.pale, x - r * 0.12, y - r * 0.5, r * 0.14, r * 0.09);
}

const WIDE = 1.56;
const HIGH = 1.5;

// scheme-mode: semantic — bg tints the sea, foregrounds the balls, the seals are wet greys and browns
export const sealBallAcademy: PatternGenerator = {
  name: 'seal-ball-academy',
  displayName: 'Seal Ball Academy',
  description:
    'Round, shiny seals study the ball on low rocks: five of them make one tower, one has taken the lesson with a fried egg, a pup has the ball on the wrong end, and the professor is a ball with a face.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'sealSize');
    const designs = Math.round(getParam(options, paramDefs, 'ballDesigns'));
    const poseKinds = Math.round(getParam(options, paramDefs, 'poseKinds'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.225, 58);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, BALLS.length);
    const poses = deckOf(rand, 9);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.024);

    const sea = lerpColor(tone(195, night ? 0.36 : 0.74, night ? 0.16 : 0.86), bg, night ? 0.3 : 0.3);
    const sea2 = night ? light(look, sea, 0.09) : deep(look, sea, 0.1);
    const foam = night ? light(look, sea, 0.62) : light(look, sea, 0.8);
    const rock = lerpColor(lerpColor(ink, pale, night ? 0.36 : 0.66), near(look, 30, 0.5), single ? 0 : 0.2);
    const bay: Bay = { stock, sea, shade: deep(look, rock, 0.25), rock };
    const grey = (level: number, hue: number, by: number) => (single ? lerpColor(ink, pale, level) : lerpColor(lerpColor(ink, pale, level), near(look, hue, 0.4), by));
    const coats = (night ? [grey(0.6, 215, 0.3), grey(0.74, 30, 0.3), grey(0.86, 210, 0.12)] : [grey(0.3, 215, 0.35), grey(0.36, 25, 0.4), grey(0.52, 210, 0.3)]).map((color) => distinct(sea, [color, deep(look, color, 0.45), light(look, color, 0.6)], 50));

    pen.flat(sea, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const start = Math.floor(first * 90);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.4];
    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      // Scallops of foam, one wave for every rock and one between
      const wave = WIDE / 3;
      const scallops = (dy: number, dx: number, color: string, r: number) => pen.form(color, (c) => {
        for (const k of repeats(shift + dx, wave, hx + 0.5)) {
          const x = shift + dx + k * wave;
          c.moveTo(x + wave * r, y + dy);
          c.ellipse(x, y + dy, wave * r, wave * 0.42, 0, 0, Math.PI, true);
        }
      }, 0);
      // Small waves far out
      if (unit > 26) for (const [j, k] of repeats(shift, wave, hx).flatMap((k) => [[0, k], [1, k], [2, k]])) if (wrap(k + j, 3)) {
        const [wx, wy] = [shift + (k + (j % 2) / 2) * wave, y - 1.16 + j * 0.3];
        pen.curve(sea2, 0.034, [[wx - 0.15, wy], [wx - 0.075, wy - 0.05], [wx, wy], [wx + 0.075, wy - 0.05], [wx + 0.15, wy]]);
      }
      scallops(-0.02, 0, foam, 0.52);
      scallops(0.03, 0, sea2, 0.46);
      pen.flat(sea2, -hx - 0.1, y - 0.03, hx * 2 + 0.2, 0.36);
      for (const col of repeats(shift, WIDE, hx, WIDE)) {
        const x = shift + col * WIDE;
        if (!see(x, y - 0.6, 1.15)) continue;
        const own = rolls(place(row, col), 5);
        const n = col * 3 + row * 5 + start;
        const role = wrap(n, 13);
        const coat = coats[wrap(n * 2 + row, coats.length)];
        const belly = light(look, coat, 0.52);
        const ball = (k: number): BallKind => {
          const a = distinct(sea, [poolAt(stock, n + k * 2), poolAt(stock, n + k * 2 + 1), pale, ink], 60);
          return [dealt(deck, wrap(n * 2 + row + k, designs)), a, distinct(a, [pale, poolAt(stock, n + k + 3), ink], 95), (own[0] - 0.5) * 1.2 + k];
        };
        const scarf = own[1] < 0.35 ? distinct(coat, [poolAt(stock, n), poolAt(stock, n + 2), pale], 70) : undefined;
        // The rock
        pen.blob(rock, [[x - 0.7, y + 0.14], [x - 0.62, y - 0.04], [x - 0.3, y - 0.09], [x + 0.1, y - 0.06], [x + 0.46, y - 0.1], [x + 0.68, y + 0.02], [x + 0.72, y + 0.16], [x, y + 0.24]]);
        pen.blob(light(look, rock, 0.35), [[x - 0.56, y - 0.02], [x - 0.3, y - 0.065], [x + 0.1, y - 0.035], [x + 0.44, y - 0.075], [x + 0.2, y + 0.02], [x - 0.3, y + 0.02]], 0);
        pen.at(x, y - 0.03, size, (p) => {
          const student = (fit: Fit, k = 0) => seal(p, k ? coats[wrap(n * 2 + row + k, coats.length)] : coat, k ? light(look, coats[wrap(n * 2 + row + k, coats.length)], 0.52) : belly, fit, k ? undefined : scarf);
          if (role === 2) {
            professor(p, bay);
            return;
          }
          if (role === 6) {
            // Five seals, one tower, one ball
            for (let k = 0; k < 5; k++) p.at(k % 2 ? 0.03 : -0.03, [0, -0.25, -0.485, -0.7, -0.895][k], 0.92 - k * 0.08, (q) => {
              const c = coats[wrap(n + k, coats.length)];
              seal(q, c, light(look, c, 0.52), { ...FLAT, spine: [[-0.5, -0.14], [-0.24, -0.16], [0.1, -0.16], [0.3, -0.19]], head: [0.46, -0.24], turn: -0.1, arms: [[[0.2, -0.16], [0.1, -0.04]]], mood: k === 0 ? 'shut' : 'smile', fat: 0.72 });
            }, 0, k % 2 === 1);
            toy(p, bay, ball(0), 0, -1.23, 0.13);
            return;
          }
          if (role === 10) {
            // The pup: the ball is in balance, only on the other end
            const pup: Fit = { spine: [[-0.42, -0.5], [-0.34, -0.26], [-0.06, -0.2], [0.14, -0.28]], head: [0.24, -0.42], turn: -0.5, arms: [[[0.04, -0.16], [0.18, 0]]], tail: -Math.PI / 2, mood: 'laugh' };
            const white = distinct(sea, [light(look, coat, 0.8), light(look, coat, 0.5), pale, ink], 40);
            toy(p, bay, ball(0), -0.44, -0.94, 0.24);
            seal(p, white, light(look, white, 0.5), pup, stock.red);
            return;
          }
          const pose = role === 4 ? 0 : poses[wrap(col * 2 + row * 3, poseKinds)];
          const [nx, ny] = noseOf(SIT);
          if (pose === 1) {
            student(BACK);
            toy(p, bay, ball(0), 0.01, -0.82, 0.29);
          } else if (pose === 2) {
            toy(p, bay, ball(0), -0.2, -1.27, 0.2);
            student(HANDS);
          } else if (pose === 3) {
            // Five in the air at once
            student({ ...SIT, mood: 'open' });
            for (let k = 0; k < 5; k++) toy(p, bay, ball(k), ...polar(0.52, Math.PI * (1.02 + k * 0.24), -0.06, -0.76), 0.115);
          } else if (pose === 4) {
            // To the front, one on each hand
            p.limb(deep(look, coat, 0.2), [[0, -0.1], [0.3, -0.05], [0.44, -0.12]], [0.12, 0.06, 0.03]);
            for (const s of [-1, 1]) p.limb(coat, [[s * 0.16, -0.42], [s * 0.32, -0.46], [s * 0.45, -0.62]], [0.07, 0.07, 0.035]);
            p.blob(coat, [[0, -0.96], [0.17, -0.86], [0.2, -0.62], [0.32, -0.28], [0.24, -0.02], [0, 0], [-0.24, -0.02], [-0.32, -0.28], [-0.2, -0.62], [-0.17, -0.86]]);
            p.disc(belly, 0, -0.3, 0.19, 0.25);
            p.curve(light(look, coat, 0.55), 0.035, [[-0.24, -0.3], [-0.17, -0.52]]);
            p.disc(belly, 0, -0.71, 0.1, 0.065);
            p.disc(look.ink, 0, -0.745, 0.035, 0.026);
            for (const s of [-1, 1]) {
              p.disc(look.pale, s * 0.085, -0.8, 0.042);
              p.disc(look.ink, s * 0.08, -0.8, 0.03);
              toy(p, bay, ball(s + 1), s * 0.47, -0.82, 0.18);
            }
          } else if (pose === 5) {
            student(FLAT);
            toy(p, bay, ball(0), -0.14, -0.62, 0.27);
          } else if (pose === 6) {
            student(SIT);
            for (const [k, [dy, r]] of [[0.17, 0.18], [0.48, 0.13], [0.7, 0.09]].entries()) toy(p, bay, ball(k), nx + 0.02 + (k % 2) * 0.03, ny - dy, r);
          } else if (pose === 7) {
            // Up on the ball, and still
            toy(p, bay, ball(0), 0, -0.3, 0.31);
            p.at(0, -0.57, 0.72, () => student({ ...SIT, turn: -0.3, mood: 'laugh', arms: [[[0.12, -0.34], [0.42, -0.46]], [[-0.06, -0.34], [-0.36, -0.52]]] }));
          } else if (pose === 8) {
            toy(p, bay, ball(0), 0.45, -0.19, 0.2);
            student(PILLOW);
          } else {
            student(SIT);
            if (role === 4) friedEgg(p, nx + 0.02, ny - 0.03, 0.17, stock);
            else toy(p, bay, ball(0), nx + 0.03, ny - 0.27, 0.29);
          }
        }, 0, role !== 2 && own[2] < 0.45);
        // Foam where the sea meets the rock
        for (let k = 0; k < 6; k++) pen.disc(foam, x - 0.66 + k * 0.264, y + 0.18 + (k % 2) * 0.02, 0.15, 0.065);
        for (let k = 0; k < 5; k++) pen.disc(sea2, x - 0.53 + k * 0.264, y + 0.225, 0.15, 0.06);
      }
    }
    ctx.restore();
  },
};
