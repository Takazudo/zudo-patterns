import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'skinDesigns', label: 'Skin Designs', min: 2, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'leafKinds', label: 'Leaf Kinds', min: 1, max: 5, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.75 }),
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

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

// ── Fourteen skins, over x -0.8 to 1.1 and y -1.05 to 0.1 ─────────

/** Calls `draw` on a staggered grid */
function grid(step: number, draw: (x: number, y: number, n: number) => void, rise = step) {
  for (let j = 0; j * rise < 1.25; j++) for (let i = 0; i * step < 2.1; i++) draw(-0.85 + (i + (j % 2) / 2) * step, -1.08 + j * rise, i + j);
}
type Skin = (p: Pen, mark: string, extra: string) => void;
const SKINS: readonly Skin[] = [
  // Tablecloth
  (p, mark, extra) => {
    for (let i = 0; i < 14; i++) for (let j = 0; j < 9; j++) if ((i + j) % 2) p.flat(mark, -0.85 + i * 0.14, -1.08 + j * 0.14, 0.141, 0.141);
    void extra;
  },
  // Dots
  (p, mark) => grid(0.23, (x, y) => p.disc(mark, x, y, 0.068), 0.15),
  // Bathing stripes
  (p, mark) => {
    for (let i = 0; i < 9; i++) p.flat(mark, -0.8 + i * 0.22, -1.1, 0.11, 1.3);
  },
  // Zigzag
  (p, mark, extra) => {
    for (let j = 0; j < 6; j++) p.line(j % 2 ? extra : mark, 0.07, ...Array.from({ length: 17 }, (_, i): Dot => [-0.85 + i * 0.12, -1.02 + j * 0.19 + (i % 2) * 0.1]));
  },
  // Golf socks
  (p, mark, extra) => {
    grid(0.32, (x, y, n) => p.facet(n % 2 ? mark : extra, [x, y - 0.17], [x + 0.13, y], [x, y + 0.17], [x - 0.13, y]), 0.19);
  },
  // Meadow
  (p, mark, extra) => grid(0.29, (x, y) => {
    for (let k = 0; k < 5; k++) p.disc(mark, ...polar(0.055, k * 1.257, x, y), 0.043);
    p.disc(extra, x, y, 0.035);
  }, 0.2),
  // Brick wall
  (p, mark) => {
    for (let j = 0; j < 9; j++) {
      p.flat(mark, -0.9, -1.06 + j * 0.13, 2.1, 0.028);
      for (let i = 0; i < 8; i++) p.flat(mark, -0.9 + (i + (j % 2) / 2) * 0.27, -1.06 + j * 0.13, 0.028, 0.13);
    }
  },
  // Sea
  (p, mark, extra) => {
    for (let j = 0; j < 6; j++) p.curve(j % 3 === 1 ? extra : mark, 0.075, Array.from({ length: 15 }, (_, i): Dot => [-0.9 + i * 0.15, -1.02 + j * 0.19 + (i % 2) * 0.08]));
  },
  // Somebody else's leopard
  (p, mark, extra) => grid(0.25, (x, y, n) => {
    p.disc(extra, x, y, 0.06, 0.05, n);
    p.arc(mark, 0.04, x, y, 0.066, n, n + 2.2);
    p.arc(mark, 0.04, x, y, 0.066, n + 3, n + 5);
  }, 0.17),
  // Hearts
  (p, mark) => grid(0.27, (x, y) => {
    for (const s of [-1, 1]) p.disc(mark, x + s * 0.034, y - 0.02, 0.047);
    p.facet(mark, [x - 0.077, y], [x + 0.077, y], [x, y + 0.095]);
  }, 0.19),
  // Blanket of the grandmother
  (p, mark, extra) => {
    for (let i = 0; i < 7; i++) p.flat(mark, -0.8 + i * 0.29, -1.1, 0.09, 1.3);
    for (let j = 0; j < 5; j++) p.flat(withAlpha(extra, 0.75), -0.9, -1.0 + j * 0.24, 2.1, 0.08);
    for (let i = 0; i < 7; i++) p.flat(extra, -0.66 + i * 0.29, -1.1, 0.024, 1.3);
  },
  // Hundreds and thousands
  (p, mark, extra) => grid(0.17, (x, y, n) => p.line(n % 3 ? mark : extra, 0.045, polar(0.036, n * 2.4, x, y), polar(-0.036, n * 2.4, x, y)), 0.13),
  // Triangles for the circus
  (p, mark, extra) => {
    for (let j = 0; j < 6; j++) for (let i = 0; i < 10; i++) {
      const [x, y] = [-0.85 + (i + (j % 2) / 2) * 0.22, -1.08 + j * 0.2];
      p.facet((i + j) % 3 ? mark : extra, [x, y + 0.2], [x + 0.11, y], [x + 0.22, y + 0.2]);
    }
  },
  // Soap bubbles
  (p, mark, extra) => grid(0.27, (x, y, n) => {
    p.arc(n % 2 ? mark : extra, 0.034, x, y, n % 2 ? 0.09 : 0.06, 0, TAU);
    p.disc(mark, x + 0.02, y - 0.02, 0.02);
  }, 0.19),
];

interface Coat {
  base: string;
  mark: string;
  extra: string;
  skin: number;
}
const BODY: readonly Dot[] = [
  [-0.68, -0.2], [-0.52, -0.5], [-0.2, -0.72], [0.12, -0.7], [0.32, -0.66], [0.4, -0.86], [0.54, -0.9], [0.74, -0.66], [0.96, -0.48],
  [0.97, -0.37], [0.78, -0.31], [0.56, -0.3], [0.42, -0.24], [0.1, -0.13], [-0.3, -0.13],
];
const TAIL: readonly Dot[] = [
  [-0.56, -0.28], [-0.78, -0.13], [-1.02, -0.17], [-1.14, -0.4], [-1.04, -0.63], [-0.82, -0.66], [-0.71, -0.5], [-0.8, -0.36], [-0.93, -0.42],
];
const TAILWIDTH = [0.15, 0.115, 0.1, 0.09, 0.08, 0.07, 0.058, 0.045, 0.028];
const body = (c: Ctx) => traceSmooth(c, BODY);

/** Sits on y = 0 and looks to the right. `half` is worn at the back when it has been mixed up with the neighbour's. */
function chameleon(p: Pen, coat: Coat, half: Coat, mood: Mood, roll: number) {
  const { look } = p;
  const leg = (x: number, back: boolean) => {
    const color = back ? deep(look, coat.base, 0.28) : coat.base;
    p.limb(color, [[x, -0.24], [x - 0.13, -0.12], [x - 0.04, 0.02]], [0.09, 0.06, 0.05]);
    for (const d of [-0.06, 0.05]) p.limb(color, [[x - 0.04, 0.0], [x - 0.04 + d, 0.1]], [0.045, 0.036], 0.024);
  };
  leg(0.44, true);
  leg(-0.2, true);
  p.limb(half.base, TAIL, TAILWIDTH);
  const spots = sampleLimb(TAIL, TAILWIDTH, 4);
  for (let i = 3; i < spots.length - 3; i += 3) {
    const [a, b, c] = [spots[i - 1], spots[i], spots[i + 1]];
    const turn = Math.atan2(c[1] - a[1], c[0] - a[0]);
    p.line(half.mark, 0.055, [b[0] + Math.sin(turn) * b[2] * 0.7, b[1] - Math.cos(turn) * b[2] * 0.7], [b[0] - Math.sin(turn) * b[2] * 0.7, b[1] + Math.cos(turn) * b[2] * 0.7]);
  }
  p.form(coat.base, body);
  p.clip(body, () => {
    SKINS[coat.skin](p, coat.mark, coat.extra);
    if (half !== coat) {
      const edge: Dot[] = Array.from({ length: 9 }, (_, i) => [-0.06 + (i % 2) * 0.07, -1.1 + i * 0.15]);
      const back = (c: Ctx) => {
        for (const point of edge) c.lineTo(...point);
        c.lineTo(-1, 0.1);
        c.lineTo(-1, -1.1);
        c.closePath();
      };
      p.clip(back, () => {
        p.flat(half.base, -1, -1.1, 1.2, 1.3);
        SKINS[half.skin](p, half.mark, half.extra);
      });
      p.line(look.ink, 0.024, ...edge);
    }
    // Shade under the belly
    p.blob(withAlpha(look.ink, 0.13), [[-0.7, -0.24], [-0.2, -0.24], [0.3, -0.27], [0.62, -0.36], [1, -0.4], [1, 0], [-0.7, 0]], 0);
  });
  // Head: crest and mouth
  p.curve(look.ink, 0.03, [[0.96, -0.42], [0.82, -0.4], [0.68, mood === 'shut' ? -0.42 : -0.47]]);
  leg(0.28, false);
  leg(-0.36, false);
  // Eye like a lamp, which looks where it wants
  p.ball(light(look, coat.base, 0.35), 0.6, -0.6, 0.17, 0.17, 0, 0.026);
  p.ball(look.pale, 0.61, -0.6, 0.115, 0.115, 0, 0.018);
  p.disc(look.ink, ...polar(0.045, roll * TAU, 0.61, -0.6), 0.06);
  p.disc(look.pale, ...polar(0.045, roll * TAU, 0.63, -0.622), 0.018);
}

// ── Leaves: they grow from 0, 0 to the right and are about 0.7 long ─────────

const LEAVES: readonly Dot[][] = [
  [[0, 0], [0.18, -0.17], [0.45, -0.18], [0.74, 0], [0.45, 0.18], [0.18, 0.17]],
  [[0, 0], [0.02, -0.24], [0.26, -0.34], [0.52, -0.2], [0.72, 0], [0.52, 0.2], [0.26, 0.34], [0.02, 0.24]],
  [[0, 0], [0.16, -0.14], [0.2, -0.32], [0.34, -0.16], [0.46, -0.3], [0.54, -0.11], [0.74, 0], [0.54, 0.11], [0.46, 0.3], [0.34, 0.16], [0.2, 0.32], [0.16, 0.14]],
  [[0, 0], [0.12, -0.24], [0.36, -0.3], [0.58, -0.2], [0.64, 0], [0.58, 0.2], [0.36, 0.3], [0.12, 0.24]],
  [[0, 0], [0.24, -0.1], [0.56, -0.09], [0.86, 0], [0.56, 0.09], [0.24, 0.1]],
];
function leaf(p: Pen, kind: number, color: string, vein: string, coat?: Coat) {
  const trace = (c: Ctx) => traceSmooth(c, LEAVES[kind]);
  p.line(vein, 0.045, [-0.12, 0], [0.05, 0]);
  p.form(color, trace);
  if (coat) p.clip(trace, () => p.at(0.3, 0.42, 0.85, (q) => SKINS[coat.skin](q, coat.mark, coat.extra)));
  p.line(vein, 0.026, [0.03, 0], [0.56, 0]);
  if (p.pixel > 45 && !coat) for (const x of [0.16, 0.32]) for (const s of [-1, 1]) p.line(vein, 0.018, [x, 0], [x + 0.1, s * 0.1]);
}

function beetle(p: Pen, shell: string, mark: string, turn: number, lift: number) {
  const { ink, pale } = p.look;
  // Stands on two feet, 0.5 high
  for (const s of [-1, 1]) {
    p.line(ink, 0.03, [s * 0.05, -0.12], [s * 0.07, 0]);
    p.line(ink, 0.026, [s * 0.1, -0.2], [s * 0.17, -0.13]);
    p.curve(ink, 0.02, [[s * 0.03, -0.44], [s * 0.07, -0.52], [s * 0.12, -0.52]]);
    p.curve(ink, 0.028, [[s * 0.1, -0.28], [s * 0.17, -0.34], [s * 0.13, lift]]);
  }
  p.ball(shell, 0, -0.22, 0.13, 0.15);
  p.line(p.look.ink, 0.018, [0, -0.32], [0, -0.08]);
  for (const s of [-1, 1]) for (const y of [-0.27, -0.17]) p.disc(mark, s * 0.065, y, 0.026);
  p.ball(ink, 0, -0.4, 0.09, 0.075, 0, 0);
  for (const s of [-1, 1]) {
    p.disc(pale, s * 0.04, -0.41, 0.03);
    p.disc(ink, s * 0.04 + turn * 0.012, -0.41, 0.014);
  }
}

function brush(p: Pen, wood: string, paint: string) {
  // The tip is at 0, 0, the handle goes up
  p.line(p.look.ink, 0.07, [0, -0.12], [0, -0.44]);
  p.line(wood, 0.042, [0, -0.14], [0, -0.44]);
  p.box(lerpColor(p.look.ink, p.look.pale, 0.65), -0.04, -0.17, 0.08, 0.07, 0, 0.014);
  p.blob(paint, [[-0.05, -0.1], [0.05, -0.1], [0.045, -0.04], [0, 0.01], [-0.045, -0.04]], 0.018);
}

function pot(p: Pen, tin: string, paint: string, label: string) {
  // Hangs from 0, 0
  const { ink } = p.look;
  p.line(ink, 0.02, [0, 0], [0, 0.1]);
  p.stroke(ink, 0.022, (c) => c.arc(0, 0.27, 0.17, Math.PI, 0));
  p.box(tin, -0.18, 0.25, 0.36, 0.32, [0.01, 0.01, 0.04, 0.04]);
  p.flat(label, -0.18, 0.4, 0.36, 0.09);
  p.form(paint, (c) => {
    c.ellipse(0, 0.25, 0.185, 0.05, 0, Math.PI, 0);
    c.lineTo(0.185, 0.33);
    c.arc(0.145, 0.33, 0.04, 0, Math.PI);
    c.lineTo(0.09, 0.42);
    c.arc(0.055, 0.42, 0.035, 0, Math.PI);
    c.lineTo(0.0, 0.31);
    c.lineTo(-0.1, 0.35);
    c.arc(-0.14, 0.35, 0.04, 0, Math.PI);
    c.closePath();
  }, 0.018);
}

const WIDE = 2.24;
const HIGH = 1.62;

// scheme-mode: semantic — bg tints the thicket, green hues colour the leaves, foregrounds the skins
export const chameleonPaintMixups: PatternGenerator = {
  name: 'chameleon-paint-mixups',
  displayName: 'Chameleon Paint Mixups',
  description:
    'Some chameleons have lost their colours in the wash and one has put on the half of its neighbour: one is checked and proud of it, a beetle holds up the right sample, and next to a green one the leaf has turned instead.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const skins = Math.round(getParam(options, paramDefs, 'skinDesigns'));
    const leafKinds = Math.round(getParam(options, paramDefs, 'leafKinds'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 58);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, SKINS.length);
    const leafDeck = deckOf(rand, LEAVES.length);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.032);

    const air = lerpColor(tone([95, 185, 50, 320][Math.floor(hue * 4)], night ? 0.2 : 0.84, night ? 0.1 : 0.93), bg, night ? 0.3 : 0.2);
    const greens = [[0, 0], [0.34, 0], [0, 0.36]].map(([up, down]) => lerpColor(lerpColor(night ? deep(look, stock.green, 0.12) : stock.green, lerpColor(pale, stock.gold, 0.45), up), ink, down));
    const bark = night ? lerpColor(stock.wood, pale, 0.12) : stock.wood;
    pen.flat(air, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const start = Math.floor(first * 84);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.6];

    // A skin has its own colours, so that it is known again on the sample
    const coatOf = (n: number): Coat => {
      const skin = deck[wrap(n, skins)];
      const base = distinct(air, [poolAt(stock, skin * 3 + 1), poolAt(stock, skin * 3 + 2), pale, ink], 80);
      const mark = distinct(base, [skin % 2 ? pale : poolAt(stock, skin * 2), pale, ink], 120);
      return { skin, base, mark, extra: distinct(base, [poolAt(stock, skin * 2 + 5), stock.gold, ink, pale], 90) };
    };
    const rows = repeats(offY, HIGH, hy, HIGH);
    const shiftOf = (row: number) => offX + wrap(row, 2) * WIDE * 0.5;
    const colsOf = (row: number) => repeats(shiftOf(row), WIDE, hx, WIDE);

    // Shadows of leaves far behind
    for (const row of rows) for (const col of colsOf(row)) {
      const own = rolls(place(row, col, 1), 3);
      const n = col + row * 2 + start;
      for (const s of [0, 1]) pen.at(shiftOf(row) + (col + 0.2 + s * 0.45) * WIDE, offY + row * HIGH - 0.95 - s * 0.2, 1.3, (p) => p.blob(lerpColor(air, greens[s], night ? 0.22 : 0.26), LEAVES[leafDeck[wrap(n + s, leafKinds)]], 0), own[s] * TAU);
    }

    for (const row of rows) {
      const y = offY + row * HIGH;
      const cols = colsOf(row).filter((col) => see(shiftOf(row) + col * WIDE, y - 0.3, 1.9));
      const mirror = wrap(row, 2) === 1;
      const side = mirror ? -1 : 1;
      // Twigs with leaves, behind
      for (const col of cols) {
        const n = col * 2 + row * 3 + start;
        const own = rolls(place(row, col, 2), 4);
        const edge = shiftOf(row) + (col + 0.5) * WIDE;
        for (let k = 0; k < 3; k++) {
          const turn = [-2.25, -0.95, -1.6][k] + (own[k] - 0.5) * 0.3;
          const color = greens[wrap(k + n, 3)];
          pen.at(edge + (k - 1) * 0.04, y + 0.06, [0.78, 0.78, 0.92][k], (p) => leaf(p, leafDeck[wrap(n + k, leafKinds)], color, deep(look, color, 0.4)), turn);
        }
      }
      // Branch
      const wave: Dot[] = cols.flatMap((col): Dot[] => [[shiftOf(row) + (col - 0.25) * WIDE, y + 0.09], [shiftOf(row) + (col + 0.25) * WIDE, y + 0.1], [shiftOf(row) + (col + 0.5) * WIDE, y + 0.16]]);
      if (wave.length) {
        pen.curve(deep(look, bark, 0.72), 0.2, wave);
        pen.curve(bark, 0.145, wave);
        pen.curve(light(look, bark, 0.28), 0.035, wave.map(([a, b]): Dot => [a, b - 0.035]));
      }
      const helpers: (() => void)[] = [];
      for (const col of cols) {
        const x = shiftOf(row) + col * WIDE;
        const n = col * 3 + row * 5 + start;
        const own = rolls(place(row, col, 3), 6);
        const event = wrap(col + row * 2 + start, 5);
        const real = coatOf(n);
        const green: Coat = { ...real, base: greens[0], mark: greens[0], extra: greens[0], skin: 1 };
        const washed: Coat = { ...real, base: lerpColor(pale, ink, night ? 0.14 : 0.04), mark: lerpColor(pale, real.base, 0.22), extra: lerpColor(pale, real.base, 0.3) };
        const coat = event === 1 ? washed : event === 3 ? green : real;
        // Below: the leaf that turned, or paint
        pen.at(x + side * 0.42, y + 0.17, 0.98, (p) => pot(p, lerpColor(ink, pale, night ? 0.6 : 0.72), event === 1 ? real.base : poolAt(stock, n), event === 1 ? real.mark : pale));
        if (event === 1) for (const [dx, dy, r] of [[-0.2, 0.32, 0.05], [0.06, 0.26, 0.042], [-0.32, 0.5, 0.036]]) pen.blob(real.base, [[x + side * dx, y + dy - r * 2.2], [x + side * dx + r, y + dy], [x + side * dx, y + dy + r], [x + side * dx - r, y + dy]], 0.018);
        const low = greens[wrap(n + 1, 3)];
        pen.at(x - side * 0.52, y + 0.18, event === 3 ? 1.02 : 0.74, (p) => (event === 3 ? leaf(p, 1, real.base, deep(look, real.base, 0.5), real) : leaf(p, leafDeck[wrap(n + 2, leafKinds)], low, deep(look, low, 0.4))), Math.PI / 2 + side * (event === 3 ? 0.55 : 0.4));

        pen.at(x + side * 0.02, y, animalSize * 0.98, (p) => {
          chameleon(p, coat, event === 2 ? coatOf(n + 3) : coat, event === 1 ? 'shut' : 'smile', own[0]);
          // Somebody has given it a prize
          if (event === 4 || (real.skin === 0 && coat === real)) {
            for (const s of [-1, 1]) p.facet(stock.red, [0.36, -0.2], [0.36 + s * 0.06 - 0.03, 0.03], [0.36 + s * 0.06 + 0.04, 0.0]);
            p.ball(stock.gold, 0.36, -0.24, 0.095, 0.095, 0, 0.022);
            p.disc(light(look, stock.gold, 0.5), 0.36, -0.24, 0.05);
          }
        }, 0, mirror);

        // Help from the insects, in front of all
        helpers.push(() => {
          const shell = distinct(air, [[stock.red, stock.gold, stock.blue][wrap(n, 3)], ink], 70);
          pen.at(x + side * 1.14, y + 0.1, 0.86, (p) => {
            beetle(p, shell, distinct(shell, [ink, pale], 90), -side, own[1] < 0.72 ? -0.58 : -0.4);
            if (own[1] < 0.72) {
              // The right sample
              p.box(real.base, -0.2, -0.93, 0.4, 0.36, 0.02);
              p.clip((c) => c.rect(-0.2, -0.93, 0.4, 0.36), () => p.at(-0.05, -0.35, 0.8, (q) => SKINS[real.skin](q, real.mark, real.extra)));
            } else p.at(0.13, -0.5, 1, (q) => brush(q, bark, real.base), 0.3);
          });
          if (own[2] < 0.62) pen.at(x + side * 0.02, y - 0.73 * animalSize, 0.9, (p) => {
            // A bee paints what is missing
            p.at(0, 0, 0.95, (q) => brush(q, bark, event === 3 ? greens[1] : real.base), 0.5);
            const wing = withAlpha(pale, 0.85);
            for (const s of [-1, 1]) p.ball(wing, 0.24 + s * 0.06, -0.5, 0.06, 0.11, s * 0.5, 0.016);
            p.ball(stock.gold, 0.25, -0.36, 0.14, 0.095, 0, 0.022);
            for (const dx of [0.2, 0.28]) p.line(ink, 0.032, [dx, -0.43], [dx, -0.29]);
            p.disc(ink, 0.14, -0.38, 0.02);
          }, 0, mirror);
        });
      }
      for (const help of helpers) help();
    }
    ctx.restore();
  },
};
