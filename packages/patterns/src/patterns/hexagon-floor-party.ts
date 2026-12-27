import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'borderDesigns', label: 'Border Designs', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

interface Floor {
  stock: Stock;
  /** The three tones of the tiles, pale, middle and strong */
  tones: readonly [string, string, string];
  joint: string;
  shade: string;
}

// ── Six sided tiles, one from the middle to a corner, with a corner on top ─────────

const ACROSS = Math.sqrt(3);
const DOWN = 1.5;
const corner = (i: number, r = 1): Dot => polar(r, (i / 6) * TAU - Math.PI / 2);
const middle = (i: number, r = 1): Dot => polar((r * ACROSS) / 2, ((i + 0.5) / 6) * TAU - Math.PI / 2);
const hexagon = (r: number) => Array.from({ length: 6 }, (_, i) => corner(i, r));

/** Borders and stars. Every one uses the tones `b` and `c` on a tile of tone `a`. */
const DESIGNS: readonly ((pen: Pen, a: string, b: string, c: string) => void)[] = [
  // A star between two lines
  (pen, a, b, c) => {
    pen.facet(b, ...hexagon(0.84));
    pen.facet(a, ...hexagon(0.72));
    pen.facet(c, ...Array.from({ length: 24 }, (_, i) => polar(i % 2 ? 0.36 : 0.62, (i / 24) * TAU - Math.PI / 2)));
    pen.disc(a, 0, 0, 0.14);
  },
  // A pinwheel of twelve
  (pen, _, b, c) => {
    for (let i = 0; i < 6; i++) {
      pen.facet(b, [0, 0], corner(i, 0.88), middle(i, 0.88));
      pen.facet(c, [0, 0], middle(i, 0.88), corner(i + 1, 0.88));
    }
    pen.disc(b, 0, 0, 0.16);
  },
  // A flower with six petals
  (pen, _, b, c) => {
    for (let i = 0; i < 6; i++) {
      pen.disc(b, ...corner(i, 0.42), 0.3, 0.15, (i / 6) * TAU - Math.PI / 2);
      pen.facet(c, middle(i, 0.92), middle(i, 0.7), corner(i, 0.86), corner(i + 1, 0.86));
    }
    pen.disc(c, 0, 0, 0.16);
  },
  // Teeth along the rim
  (pen, a, b, c) => {
    pen.facet(b, ...hexagon(0.88));
    pen.facet(a, ...Array.from({ length: 36 }, (_, i) => {
      const side = Math.floor(i / 6);
      const [p, q] = [corner(side, i % 2 ? 0.8 : 0.62), corner(side + 1, i % 2 ? 0.8 : 0.62)];
      return between(p, q, (i % 6) / 6);
    }));
    pen.facet(c, ...hexagon(0.3));
  },
  // Three rhombs, a box or a hole
  (pen, _, b, c) => {
    pen.facet(b, corner(0, 0.86), corner(1, 0.86), [0, 0], corner(5, 0.86));
    pen.facet(c, corner(1, 0.86), corner(2, 0.86), corner(3, 0.86), [0, 0]);
  },
  // Rings
  (pen, a, b, c) => {
    pen.facet(b, ...hexagon(0.86));
    pen.facet(a, ...hexagon(0.66));
    pen.facet(c, ...hexagon(0.46));
    pen.facet(a, ...hexagon(0.24));
  },
];

/** This one is loose, and it has a face for its stories */
function gossip(pen: Pen, { tones, shade, stock }: Floor, joint: string, talks: number) {
  const { look } = pen;
  pen.facet(joint, ...hexagon(0.97));
  pen.at(0.04, -0.05, 1, (p) => {
    p.at(0.05, 0.09, 1, (q) => q.facet(shade, ...hexagon(0.93)));
    const face = distinct(tones[1], [stock.gold, tones[0], look.pale], 45);
    p.facet(face, ...hexagon(0.93));
    const dark = distinct(face, [look.ink, look.pale], 110);
    for (const s of [-1, 1]) {
      p.ball(look.pale, s * 0.27, -0.18, 0.17, 0.19, 0, 0.03);
      p.disc(look.ink, s * 0.27 + (talks ? 0.05 : -0.05), -0.16, 0.085);
      p.disc(withAlpha(stock.red, 0.5), s * 0.5, 0.12, 0.12, 0.08);
    }
    p.curve(dark, 0.05, [[-0.42, -0.46], [-0.27, -0.52], [-0.14, -0.45]]);
    p.curve(dark, 0.05, [[0.42, -0.5], [0.27, -0.56], [0.14, -0.47]]);
    p.blob(dark, [[-0.24, 0.16], [0, 0.2], [0.24, 0.14], [0.16, 0.42], [-0.06, 0.48]], 0);
    p.disc(stock.red, 0.02, 0.4, 0.11, 0.06);
  }, 0.09);
}

// ── Guests, seen from above. They look along -y and are about one long. ─────────

interface Guest {
  body: string;
  cloth: string;
  mark: string;
  dark: string;
}
/** Legs and arms in the middle of a step */
const legs = (pen: Pen, color: string, swing: number, count: number, r: number) => {
  for (let i = 0; i < count; i++) for (const s of [-1, 1]) {
    const y = -0.18 + (i * 0.42) / Math.max(1, count - 1);
    const lift = ((i + (s > 0 ? 1 : 0)) % 2 ? 0.1 : -0.1) * swing;
    pen.line(color, 0.045, [s * r * 0.6, y], [s * (r + 0.12), y + lift], [s * (r + 0.2), y + lift * 2 + 0.05]);
  }
};
const feelers = (pen: Pen, color: string, y: number) => {
  for (const s of [-1, 1]) {
    pen.curve(color, 0.03, [[s * 0.05, y], [s * 0.1, y - 0.14], [s * 0.2, y - 0.2]]);
    pen.disc(color, s * 0.2, y - 0.2, 0.034);
  }
};
const eyes = (pen: Pen, y: number, gap: number, r = 0.05) => {
  for (const s of [-1, 1]) {
    pen.ball(pen.look.pale, s * gap, y, r, r, 0, 0.012);
    pen.disc(pen.look.ink, s * gap, y - r * 0.25, r * 0.5);
  }
};
const GUESTS: readonly ((pen: Pen, guest: Guest, stock: Stock) => void)[] = [
  // Ladybird in a good coat
  (pen, { body, dark, mark }) => {
    legs(pen, dark, 1, 3, 0.27);
    feelers(pen, dark, -0.4);
    pen.ball(dark, 0, -0.32, 0.17, 0.13);
    pen.ball(body, 0, 0.02, 0.31, 0.34);
    pen.line(dark, 0.034, [0, -0.3], [0, 0.35]);
    for (const [x, y, r] of [[0.15, -0.1, 0.06], [0.17, 0.12, 0.055], [0.08, 0.24, 0.045]]) for (const s of [-1, 1]) pen.disc(dark, s * x, y, r);
    eyes(pen, -0.38, 0.09, 0.045);
    for (const s of [-1, 1]) pen.poly(mark, [[0, -0.23], [s * 0.13, -0.29], [s * 0.13, -0.17]], 0.014);
  },
  // Mouse in a skirt that turns
  (pen, { body, cloth, mark, dark }) => {
    pen.curve(body, 0.05, [[0.05, 0.3], [0.2, 0.5], [0.02, 0.6], [0.14, 0.74]]);
    const skirt = Array.from({ length: 16 }, (_, i) => polar(i % 2 ? 0.44 : 0.36, (i / 16) * TAU, 0, 0.08));
    pen.blob(cloth, skirt);
    pen.arc(mark, 0.04, 0, 0.08, 0.32, 0, TAU);
    for (let i = 0; i < 8; i++) pen.line(deep(pen.look, cloth, 0.25), 0.02, polar(0.15, (i / 8) * TAU, 0, 0.08), polar(0.29, (i / 8) * TAU, 0, 0.08));
    for (const s of [-1, 1]) pen.limb(body, [[s * 0.12, -0.08], [s * 0.34, -0.18], [s * 0.4, -0.36]], [0.05, 0.042, 0.04], 0.018);
    pen.ball(cloth, 0, 0.02, 0.17, 0.15);
    for (const s of [-1, 1]) pen.ball(light(pen.look, body, 0.3), s * 0.15, -0.16, 0.115, 0.115, 0, 0.018);
    pen.blob(body, [[0, -0.5], [0.12, -0.34], [0.16, -0.18], [0, -0.08], [-0.16, -0.18], [-0.12, -0.34]]);
    pen.disc(dark, 0, -0.49, 0.035);
    eyes(pen, -0.32, 0.075, 0.036);
  },
  // Ant with a bow tie
  (pen, { dark, mark, cloth }) => {
    legs(pen, dark, 1.4, 3, 0.16);
    feelers(pen, dark, -0.42);
    pen.ball(dark, 0, 0.24, 0.17, 0.23);
    pen.ball(cloth, 0, 0.0, 0.12, 0.13);
    pen.ball(dark, 0, -0.29, 0.15, 0.16);
    for (const s of [-1, 1]) pen.poly(mark, [[0, -0.12], [s * 0.15, -0.19], [s * 0.15, -0.05]], 0.014);
    eyes(pen, -0.34, 0.075, 0.042);
  },
  // Beetle in stripes
  (pen, { body, cloth, mark, dark }) => {
    legs(pen, dark, 1, 3, 0.24);
    for (const s of [-1, 1]) pen.curve(dark, 0.04, [[s * 0.06, -0.46], [s * 0.17, -0.58], [s * 0.05, -0.66]]);
    const back = (c: Ctx) => c.ellipse(0, 0.08, 0.28, 0.38, 0, 0, TAU);
    pen.form(cloth, back);
    pen.clip(back, () => {
      for (const y of [-0.14, 0.06, 0.26]) pen.flat(mark, -0.4, y, 0.8, 0.085);
    });
    pen.line(dark, 0.024, [0, -0.28], [0, 0.45]);
    pen.ball(body, 0, -0.36, 0.17, 0.14);
    eyes(pen, -0.42, 0.09, 0.042);
  },
  // Butterfly, overdressed
  (pen, { cloth, mark, dark, body }) => {
    for (const s of [-1, 1]) {
      pen.blob(cloth, [[s * 0.04, -0.12], [s * 0.3, -0.46], [s * 0.54, -0.3], [s * 0.36, 0], [s * 0.05, 0.04]]);
      pen.blob(body, [[s * 0.04, 0.02], [s * 0.34, 0.08], [s * 0.38, 0.32], [s * 0.18, 0.38], [s * 0.04, 0.16]]);
      pen.disc(mark, s * 0.36, -0.26, 0.085);
      pen.disc(mark, s * 0.25, 0.22, 0.06);
    }
    feelers(pen, dark, -0.3);
    pen.limb(dark, [[0, -0.2], [0, 0.3]], [0.065, 0.045]);
    pen.ball(dark, 0, -0.26, 0.095);
    eyes(pen, -0.29, 0.05, 0.034);
  },
  // Snail with a patent shell
  (pen, { body, cloth, mark, dark }) => {
    pen.limb(body, [[-0.06, 0.46], [0.02, 0.1], [0, -0.42]], [0.05, 0.15, 0.13]);
    for (const s of [-1, 1]) {
      pen.line(body, 0.045, [s * 0.06, -0.46], [s * 0.12, -0.62]);
      pen.disc(dark, s * 0.12, -0.63, 0.045);
    }
    pen.ball(cloth, 0.03, 0.06, 0.27);
    pen.stroke(mark, 0.05, (c) => {
      for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.012 + i * 0.0083, i * 0.5, 0.03, 0.06));
    });
  },
];

/** Has danced since Friday and will not stop now */
function crumb(pen: Pen, { stock }: Floor) {
  const { look } = pen;
  const crust = distinct(stock.stone, [lerpColor(stock.gold, stock.wood, 0.35), stock.gold], 20);
  const limb = look.ink;
  for (const s of [-1, 1]) {
    pen.line(limb, 0.045, [s * 0.2, 0.02], [s * 0.42, s * 0.1], [s * 0.46, s * 0.1 - 0.2]);
    pen.line(limb, 0.045, [s * 0.1, 0.18], [s * 0.18, 0.4], [s * 0.34, 0.42]);
  }
  pen.blob(crust, [[-0.26, -0.06], [-0.14, -0.3], [0.06, -0.24], [0.24, -0.32], [0.3, -0.02], [0.18, 0.2], [0, 0.18], [-0.18, 0.26]]);
  for (const [x, y] of [[-0.14, -0.18], [0.2, -0.2], [0.16, 0.1], [-0.16, 0.12]]) pen.disc(deep(look, crust, 0.35), x, y, 0.026);
  eyes(pen, -0.05, 0.09, 0.055);
  pen.arc(look.ink, 0.024, 0, 0.03, 0.055, 0.3, Math.PI - 0.3);
}

/** The mop, from above: nobody wants to be near it */
function mop(pen: Pen, { stock, shade }: Floor) {
  const { look } = pen;
  pen.at(0.06, 0.1, 1, (p) => {
    p.disc(shade, 0, 0, 0.6, 0.6);
    p.line(shade, 0.12, [0, 0], [1.9, 1.2]);
  });
  const yarn = lerpColor(look.pale, look.ink, look.night ? 0.2 : 0.06);
  for (let i = 0; i < 18; i++) {
    const t = (i / 18) * TAU;
    pen.limb(i % 2 ? yarn : lerpColor(yarn, look.ink, 0.16), [polar(0.08, t), polar(0.4, t + 0.14), polar(0.62 + (i % 3) * 0.05, t - 0.06)], [0.05, 0.075, 0.06], 0.018);
  }
  pen.ball(stock.red, 0, 0, 0.19);
  pen.limb(stock.red, [[0, 0], [1.85, 1.1]], [0.062, 0.062], 0.024);
  pen.limb(light(look, stock.red, 0.6), [[1.3, 0.77], [1.45, 0.86]], [0.062, 0.062], 0);
}

// scheme-mode: semantic — three calm tints of the scheme are the tiles, foregrounds are the dance clothes
export const hexagonFloorParty: PatternGenerator = {
  name: 'hexagon-floor-party',
  displayName: 'Hexagon Floor Party',
  description:
    'The old floor of six sided tiles holds a party, and every tile has invited its six neighbours: beetles, mice and snails dance, a crumb has not stopped since Friday, the mop is feared, and one loose tile tells everything.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const designs = Math.round(getParam(options, paramDefs, 'borderDesigns'));
    const dancers = getParam(options, paramDefs, 'dancers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.125, 32) * tileSize;
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, DESIGNS.length);
    const guests = deckOf(rand, GUESTS.length);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);

    const h = [205, 150, 20, 285][Math.floor(hue * 4)];
    const tones: Floor['tones'] = night
      ? [lerpColor(tone(h, 0.34, 0.34), bg, 0.25), lerpColor(tone(h, 0.24, 0.22), bg, 0.35), lerpColor(tone(h, 0.16, 0.12), bg, 0.35)]
      : [lerpColor(pale, bg, 0.5), lerpColor(tone(h, 0.76, 0.86), bg, 0.25), lerpColor(tone(h, 0.56, 0.7), bg, 0.1)];
    const joint = night ? deep(look, tones[2], 0.6) : lerpColor(tones[2], ink, 0.35);
    const floor: Floor = { stock, tones, joint, shade: withAlpha(ink, night ? 0.5 : 0.24) };
    pen.flat(joint, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const start = Math.floor(first * 90);
    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * DOWN];

    interface Tile {
      x: number;
      y: number;
      row: number;
      /** Steps along the row, straight down the slanted axis */
      q: number;
    }
    const tiles: Tile[] = [];
    for (const row of repeats(offY, DOWN, hy, 3)) {
      const shift = offX + wrap(row, 2) * (ACROSS / 2);
      for (const col of repeats(shift, ACROSS, hx, 3.6)) tiles.push({ x: shift + col * ACROSS, y: offY + row * DOWN, row, q: col - Math.floor(row / 2) });
    }
    /** Three classes, so that no tile lies beside one of its own */
    const classOf = ({ q, row }: Tile) => wrap(q - row, 3);
    const roleOf = ({ q, row }: Tile) => wrap(q * 2 + row * 7 + start, 23);
    const body = 1 - Math.max(0.04, 0.9 / unit);
    for (const tile of tiles) {
      const { x, y, q, row } = tile;
      if (!see(x, y, 1.05)) continue;
      const kind = classOf(tile);
      const role = roleOf(tile);
      pen.at(x, y, 1, (p) => {
        if (role === 5) {
          gossip(p, floor, joint, wrap(q, 2));
          return;
        }
        const [a, b, c] = [[tones[0], tones[1], tones[2]], [tones[1], tones[0], tones[2]], [tones[2], tones[0], tones[1]]][kind];
        p.facet(a, ...hexagon(body));
        DESIGNS[deck[kind * 2 + wrap(q + row, 2)] % designs](p, a, b, c);
        if (unit > 40 && night === false) p.line(withAlpha(pale, 0.5), 0.03, corner(5, 0.93), corner(0, 0.93));
      });
    }

    const mops = tiles.filter((tile) => roleOf(tile) === 14);
    for (const { x, y } of mops) if (see(x, y, 2.4)) pen.at(x, y, 1, (p) => mop(p, floor), 0.12);
    const feared = ({ x, y }: Tile) => mops.find((m) => Math.hypot(m.x - x, m.y - y) < 1.9);
    for (const tile of tiles) {
      const { x, y, q, row } = tile;
      const role = roleOf(tile);
      if (role === 5 || role === 14 || !see(x, y, 1.1)) continue;
      const [own, turn, dx, dy] = rolls(place(q, row), 4);
      const danger = feared(tile);
      if (role === 9 || role === 20) {
        // Lamplight for the crumb
        pen.disc(withAlpha(light(look, stock.gold, 0.4), night ? 0.3 : 0.6), x, y, 0.72);
        pen.at(x + 0.05, y + 0.1, 1, (p) => p.disc(floor.shade, 0, 0.06, 0.34, 0.26));
        pen.at(x, y, 1.15, (p) => crumb(p, floor), (turn - 0.5) * 0.8);
        continue;
      }
      if (own >= dancers * 0.8 || wrap(q + row * 2, 7) === 0) {
        // Confetti lies where nobody dances
        if (unit > 30) for (let k = 0; k < 3; k++) pen.at(x + Math.cos(k * 2.1 + turn * 6) * 0.5, y + Math.sin(k * 2.1 + turn * 6) * 0.5, 1, (p) => p.flat(poolAt(stock, q + row + k), -0.06, -0.03, 0.12, 0.06), k + dx * 3);
        continue;
      }
      const n = q * 3 + row * 5 + start;
      const ground = tones[classOf(tile)];
      const cloth = distinct(ground, [poolAt(stock, n), poolAt(stock, n + 2), ink, pale], 90);
      const [coat] = stock.coats[wrap(n, stock.coats.length)];
      const guest: Guest = {
        body: distinct(ground, [wrap(n, 6) === 0 ? stock.red : coat, stock.red, ink, pale], 60),
        cloth,
        mark: distinct(cloth, [pale, stock.gold, ink], 90),
        dark: night ? lerpColor(ink, pale, 0.62) : ink,
      };
      const kind = guests[wrap(q * 2 + row * 3, 6)];
      // Away from the mop, everybody else as the music says
      const angle = danger ? Math.atan2(y - danger.y, x - danger.x) + Math.PI / 2 : turn * TAU;
      const [px, py] = [x + (dx - 0.5) * 0.3, y + (dy - 0.5) * 0.3];
      pen.disc(floor.shade, px + 0.06, py + 0.1, 0.36, 0.34);
      pen.at(px, py, 1.12, (p) => GUESTS[kind](p, guest, stock), angle);
      if (!danger && unit > 40) for (const s of [-1, 1]) pen.arc(withAlpha(night ? pale : ink, 0.55), 0.028, px, py, 0.72, angle + (s > 0 ? -0.35 : Math.PI - 0.35), angle + (s > 0 ? 0.35 : Math.PI + 0.35));
    }
    ctx.restore();
  },
};
