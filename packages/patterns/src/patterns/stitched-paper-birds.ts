import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paperDesigns', label: 'Paper Designs', min: 3, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'threadLoops', label: 'Thread Loops', min: 0, max: 3, step: 1, defaultValue: 2 },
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

// ── Papers ─────────

interface Paper {
  base: string;
  mark: string;
  third: string;
  kind: number;
}
type Area = readonly [x: number, y: number, w: number, h: number];

/** Fills an area with printed paper. Nothing on it can be read. */
function printPaper(pen: Pen, { base, mark, third, kind }: Paper, [x, y, w, h]: Area) {
  pen.flat(base, x, y, w, h);
  if (pen.pixel < 34) {
    // Too small for the print: two bands keep the papers apart
    if (kind % 2) for (let k = 0; k * 0.16 < h; k++) pen.flat(mark, x, y + k * 0.16, w, 0.06);
    return;
  }
  const line = (width: number, color: string, ...points: Dot[]) => pen.line(color, width, ...points);
  if (kind === 0) { // Street plan
    for (let i = 0; i * 0.17 < w + h; i++) line(0.026, mark, [x + i * 0.17, y - 0.02], [x + i * 0.17 - h * 0.45, y + h]);
    for (let i = 0; i * 0.15 < h + 0.2; i++) line(0.026, mark, [x, y + i * 0.15], [x + w, y + i * 0.15 + w * 0.18]);
    pen.curve(third, 0.07, [[x, y + h * 0.75], [x + w * 0.35, y + h * 0.5], [x + w * 0.62, y + h * 0.66], [x + w, y + h * 0.3]]);
    pen.facet(light(pen.look, mark, 0.3), [x + w * 0.42, y + h * 0.16], [x + w * 0.62, y + h * 0.2], [x + w * 0.56, y + h * 0.36], [x + w * 0.38, y + h * 0.32]);
  } else if (kind === 1) { // Music
    for (let s = 0; s * 0.24 < h; s++) {
      const top = y + s * 0.24 + 0.03;
      for (let k = 0; k < 4; k++) line(0.009, mark, [x, top + k * 0.036], [x + w, top + k * 0.036]);
      for (let i = 0; i * 0.13 < w; i++) {
        const [nx, ny] = [x + 0.05 + i * 0.13, top + 0.02 + ((i * 7 + s * 3) % 4) * 0.028];
        pen.disc(mark, nx, ny, 0.027, 0.02, -0.4);
        line(0.012, mark, [nx + 0.023, ny], [nx + 0.023, ny - 0.1]);
        if (i % 3 === 0) line(0.022, mark, [nx + 0.023, ny - 0.1], [nx + 0.153, ny - 0.085]);
      }
    }
  } else if (kind === 2) { // Wallpaper with flowers
    for (let j = 0; j * 0.17 < h + 0.1; j++) for (let i = 0; i * 0.2 < w + 0.1; i++) {
      const [cx, cy] = [x + (i + (j % 2) / 2) * 0.2, y + j * 0.17 + 0.05];
      for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.036, k * 1.257, cx, cy), 0.026);
      pen.disc(third, cx, cy, 0.02);
      pen.disc(third, cx + 0.1, cy, 0.012);
    }
  } else if (kind === 3) { // Squared paper
    for (let i = 0; i * 0.075 < w; i++) line(i % 4 ? 0.008 : 0.018, mark, [x + i * 0.075, y], [x + i * 0.075, y + h]);
    for (let i = 0; i * 0.075 < h; i++) line(i % 4 ? 0.008 : 0.018, mark, [x, y + i * 0.075], [x + w, y + i * 0.075]);
  } else if (kind === 4) { // Broad stripes
    for (let i = 0; i * 0.13 < w + h; i++) line(i % 2 ? 0.055 : 0.02, i % 2 ? mark : third, [x + i * 0.13, y], [x + i * 0.13 - h * 0.5, y + h]);
  } else if (kind === 5) { // An old letter
    for (let j = 0; j * 0.085 < h; j++) pen.stroke(mark, 0.016, (c) => {
      for (let i = 0; i * 0.03 < w; i++) if ((i * 5 + j * 3) % 11 > 1) c.lineTo(x + i * 0.03, y + j * 0.085 + 0.04 + Math.sin(i * 1.9 + j) * 0.016);
      else c.moveTo(x + (i + 1) * 0.03, y + j * 0.085 + 0.04);
    });
  } else if (kind === 6) { // Sea chart
    for (let k = 1; k < 7; k++) pen.stroke(mark, k % 3 ? 0.013 : 0.026, (c) => c.ellipse(x + w * 0.4, y + h * 0.5, k * 0.095, k * 0.07, 0.4, 0, TAU));
    pen.disc(third, x + w * 0.4, y + h * 0.5, 0.05, 0.035, 0.4);
    line(0.012, third, [x, y + h], [x + w, y]);
  } else if (kind === 7) { // Kitchen check
    for (let i = 0; i * 0.14 < w; i++) pen.flat(withAlpha(mark, 0.55), x + i * 0.14, y, 0.07, h);
    for (let i = 0; i * 0.14 < h; i++) pen.flat(withAlpha(mark, 0.55), x, y + i * 0.14, w, 0.07);
  } else if (kind === 8) { // Newspaper
    for (let i = 0; i * 0.3 < w; i++) for (let j = 0; j * 0.055 < h; j++) if ((i * 3 + j) % 9 !== 4) line((i + j) % 9 === 5 ? 0.04 : 0.015, mark, [x + i * 0.3 + 0.03, y + j * 0.055], [x + i * 0.3 + ((i + j) % 4 ? 0.26 : 0.18), y + j * 0.055]);
  } else for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.12 < w; i++) pen.disc((i + j) % 3 ? mark : third, x + (i + (j % 2) / 2) * 0.12, y + j * 0.1 + 0.04, 0.03); // Dots
}

// ── Birds from two to four pieces, about one wide, looking to the right, their feet near y = 0.5 ─────────

interface Piece {
  points: readonly Dot[];
  /** Cut straight, like a beak or a tail feather */
  straight?: boolean;
  /** Which of the papers of this bird */
  paper: 0 | 1 | 2;
}
interface Bird {
  pieces: readonly Piece[];
  beak: readonly Dot[];
  eye: Dot;
  /** Where the legs leave the body; none for those in the air */
  legs: readonly Dot[];
  /** Length of the legs */
  tall?: number;
  crest?: readonly Dot[];
  second?: Dot;
}

const BIRDS: readonly Bird[] = [
  { // Robin
    pieces: [
      { paper: 1, points: [[-0.3, 0.02], [-0.66, -0.2], [-0.7, -0.02], [-0.3, 0.22]], straight: true },
      { paper: 0, points: [[-0.36, 0.06], [-0.16, -0.24], [0.08, -0.4], [0.3, -0.42], [0.44, -0.24], [0.4, 0.04], [0.22, 0.28], [-0.08, 0.32], [-0.3, 0.22]] },
      { paper: 2, points: [[0.42, -0.16], [0.4, 0.06], [0.22, 0.27], [0.06, 0.24], [0.12, 0], [0.26, -0.14]] },
      { paper: 1, points: [[-0.44, 0.12], [-0.18, -0.12], [0.08, -0.12], [0.08, 0.08], [-0.12, 0.2]] },
    ],
    beak: [[0.41, -0.33], [0.6, -0.24], [0.42, -0.2]],
    eye: [0.27, -0.27],
    legs: [[-0.02, 0.28], [0.12, 0.28]],
  },
  { // Swallow
    pieces: [
      { paper: 1, points: [[-0.05, -0.06], [-0.26, -0.3], [-0.24, -0.66], [0.02, -0.4], [0.2, -0.1]] },
      { paper: 0, points: [[0.46, -0.16], [0.3, -0.2], [0.02, -0.12], [-0.28, 0.06], [-0.78, 0.18], [-0.44, 0.17], [-0.7, 0.4], [-0.2, 0.18], [0.2, 0.08], [0.44, -0.04]] },
      { paper: 2, points: [[0.14, -0.06], [-0.04, 0.12], [-0.12, 0.52], [-0.36, 0.7], [0.02, 0.5], [0.24, 0.1]] },
    ],
    beak: [[0.42, -0.15], [0.62, -0.08], [0.44, -0.05]],
    eye: [0.34, -0.11],
    legs: [],
  },
  { // Owl
    pieces: [
      { paper: 0, points: [[-0.32, -0.56], [-0.1, -0.47], [0.1, -0.47], [0.32, -0.56], [0.36, -0.2], [0.33, 0.22], [0, 0.4], [-0.33, 0.22], [-0.36, -0.2]] },
      { paper: 2, points: [[0, -0.1], [0.2, -0.04], [0.19, 0.2], [0, 0.32], [-0.19, 0.2], [-0.2, -0.04]] },
      { paper: 1, points: [[-0.34, -0.14], [-0.42, 0.1], [-0.3, 0.34], [-0.2, 0.06]] },
      { paper: 1, points: [[0.34, -0.14], [0.42, 0.1], [0.3, 0.34], [0.2, 0.06]] },
    ],
    beak: [[-0.06, -0.25], [0.06, -0.25], [0, -0.11]],
    eye: [0.15, -0.3],
    second: [-0.15, -0.3],
    legs: [[-0.1, 0.36], [0.1, 0.36]],
  },
  { // Heron
    pieces: [
      { paper: 0, points: [[-0.6, 0.18], [-0.24, -0.16], [0.1, -0.2], [0.24, -0.1], [0.17, -0.42], [0.26, -0.68], [0.42, -0.66], [0.42, -0.54], [0.3, -0.46], [0.36, -0.2], [0.3, 0.06], [0, 0.18]] },
      { paper: 1, points: [[-0.66, 0.24], [-0.3, -0.1], [0.06, -0.12], [0.1, 0.02], [-0.16, 0.16]] },
    ],
    beak: [[0.41, -0.65], [0.8, -0.52], [0.41, -0.55]],
    eye: [0.34, -0.61],
    legs: [[-0.04, 0.15], [0.08, 0.14]],
    tall: 0.4,
    crest: [[0.28, -0.67], [0.08, -0.7], [-0.06, -0.62]],
  },
  { // Duck
    pieces: [
      { paper: 0, points: [[-0.56, -0.12], [-0.4, 0.04], [-0.08, -0.04], [0.14, -0.04], [0.16, -0.26], [0.24, -0.42], [0.42, -0.42], [0.48, -0.26], [0.4, -0.12], [0.42, 0.12], [0.24, 0.3], [-0.2, 0.32], [-0.46, 0.18]] },
      { paper: 2, points: [[0.15, -0.23], [0.23, -0.43], [0.42, -0.43], [0.49, -0.27], [0.42, -0.14], [0.18, -0.12]] },
      { paper: 1, points: [[-0.36, 0.1], [-0.08, 0], [0.16, 0.04], [0.18, 0.18], [-0.06, 0.24]] },
    ],
    beak: [[0.45, -0.32], [0.72, -0.26], [0.7, -0.2], [0.44, -0.18]],
    eye: [0.36, -0.3],
    legs: [[-0.06, 0.29], [0.1, 0.29]],
    tall: 0.14,
  },
  { // Dove, on the wing
    pieces: [
      { paper: 1, points: [[-0.02, -0.02], [-0.2, -0.3], [-0.08, -0.7], [0.1, -0.56], [0.24, -0.2], [0.26, 0]] },
      { paper: 2, points: [[-0.24, 0.08], [-0.74, -0.06], [-0.8, 0.12], [-0.72, 0.3], [-0.24, 0.24]] },
      { paper: 0, points: [[-0.4, 0.16], [-0.06, -0.06], [0.26, -0.16], [0.4, -0.3], [0.56, -0.26], [0.56, -0.1], [0.4, 0.12], [0.1, 0.27], [-0.2, 0.28]] },
      { paper: 1, points: [[0.16, 0], [-0.16, 0.06], [-0.5, 0.42], [-0.3, 0.52], [0.02, 0.4], [0.26, 0.14]] },
    ],
    beak: [[0.55, -0.24], [0.7, -0.17], [0.55, -0.12]],
    eye: [0.47, -0.2],
    legs: [],
  },
  { // Cock
    pieces: [
      { paper: 2, points: [[-0.2, 0.06], [-0.4, -0.12], [-0.42, -0.5], [-0.66, -0.36], [-0.74, 0], [-0.6, 0.26], [-0.3, 0.24]] },
      { paper: 0, points: [[-0.36, 0.1], [-0.1, 0], [0.08, -0.2], [0.14, -0.5], [0.3, -0.56], [0.42, -0.42], [0.4, -0.1], [0.36, 0.14], [0.12, 0.32], [-0.18, 0.3]] },
      { paper: 1, points: [[-0.28, 0.1], [-0.04, 0.02], [0.18, 0.02], [0.14, 0.18], [-0.08, 0.24]] },
    ],
    beak: [[0.39, -0.46], [0.56, -0.38], [0.4, -0.33]],
    eye: [0.3, -0.42],
    legs: [[-0.04, 0.29], [0.1, 0.29]],
    crest: [[0.12, -0.5], [0.08, -0.7], [0.2, -0.6], [0.26, -0.76], [0.32, -0.6], [0.44, -0.66], [0.38, -0.5]],
  },
  { // Toucan
    pieces: [
      { paper: 1, points: [[-0.26, 0.08], [-0.6, 0.38], [-0.46, 0.5], [-0.12, 0.26]], straight: true },
      { paper: 0, points: [[-0.32, 0.12], [-0.16, -0.2], [0.02, -0.46], [0.22, -0.52], [0.36, -0.38], [0.34, -0.1], [0.24, 0.18], [0, 0.32], [-0.24, 0.28]] },
      { paper: 1, points: [[-0.34, 0.22], [-0.16, -0.08], [0.04, -0.08], [0.02, 0.12], [-0.14, 0.24]] },
      { paper: 2, points: [[0.3, -0.42], [0.52, -0.5], [0.78, -0.34], [0.8, -0.14], [0.62, -0.24], [0.33, -0.2]] },
    ],
    beak: [],
    eye: [0.22, -0.36],
    legs: [[0, 0.3], [0.12, 0.27]],
  },
  { // Pheasant
    pieces: [
      { paper: 2, points: [[-0.2, -0.02], [-0.9, -0.42], [-0.96, -0.3], [-0.24, 0.18]], straight: true },
      { paper: 0, points: [[-0.3, 0.04], [0, -0.14], [0.22, -0.2], [0.34, -0.38], [0.48, -0.36], [0.52, -0.22], [0.44, 0], [0.3, 0.22], [0, 0.29], [-0.24, 0.2]] },
      { paper: 1, points: [[-0.3, 0.1], [-0.04, -0.04], [0.18, -0.02], [0.12, 0.14], [-0.1, 0.2]] },
    ],
    beak: [[0.51, -0.32], [0.66, -0.24], [0.51, -0.2]],
    eye: [0.42, -0.28],
    legs: [[0.02, 0.27], [0.14, 0.26]],
    crest: [[0.38, -0.37], [0.24, -0.5], [0.14, -0.48]],
  },
];

interface Desk {
  stock: Stock;
  card: string;
  thread: string;
  shade: string;
  papers: readonly Paper[];
}

/** One cut piece: a flat shadow, print, a pale cut edge, and stitches a little inside of it */
function cutPiece(pen: Pen, desk: Desk, paper: Paper, { points, straight }: Pick<Piece, 'points' | 'straight'>) {
  const { ctx, look } = pen;
  const trace = (list: readonly Dot[]) => (c: Ctx) => {
    if (straight) {
      list.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
      c.closePath();
    } else traceSmooth(c, list);
  };
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs) - 0.05, Math.max(...xs) + 0.05, Math.min(...ys) - 0.05, Math.max(...ys) + 0.05];
  pen.form(desk.shade, trace(points.map(([x, y]): Dot => [x + 0.022, y + 0.03])), 0);
  pen.form(light(look, paper.base, 0.75), trace(points), 0.034, light(look, paper.base, 0.75));
  pen.clip(trace(points), () => printPaper(pen, paper, [x0, y0, x1 - x0, y1 - y0]));
  pen.stroke(deep(look, paper.base, 0.5), 0.01, trace(points));
  const [cx, cy] = [xs.reduce((a, b) => a + b, 0) / xs.length, ys.reduce((a, b) => a + b, 0) / ys.length];
  // Moves every point the same way inwards, so that narrow ends keep their seam
  const inner = points.map(([x, y]): Dot => {
    const far = Math.max(0.001, Math.hypot(x - cx, y - cy));
    const by = Math.min(0.055, far * 0.4) / far;
    return [x + (cx - x) * by, y + (cy - y) * by];
  });
  ctx.save();
  ctx.setLineDash([0.055, 0.045]);
  ctx.lineCap = 'butt';
  ctx.beginPath();
  trace(inner)(ctx);
  ctx.strokeStyle = distinct(paper.base, [desk.thread, look.pale, look.ink], 80);
  ctx.lineWidth = Math.max(0.022, 0.9 / pen.pixel);
  ctx.stroke();
  ctx.restore();
}

function button(pen: Pen, desk: Desk, color: string, x: number, y: number, r: number) {
  const { look } = pen;
  pen.disc(desk.shade, x + 0.02, y + 0.03, r);
  pen.ball(color, x, y, r, r, 0, 0.016);
  pen.arc(deep(look, color, 0.25), 0.012, x, y, r * 0.72, 0, TAU);
  for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pen.disc(look.ink, x + dx * r * 0.25, y + dy * r * 0.25, r * 0.13);
  for (const s of [-1, 1]) pen.line(desk.thread, 0.016, [x - r * 0.25, y - s * r * 0.25], [x + r * 0.25, y + s * r * 0.25]);
}

function drawBird(pen: Pen, desk: Desk, bird: Bird, papers: readonly [Paper, Paper, Paper], n: number) {
  const { look } = pen;
  const [body] = papers;
  const { gold } = desk.stock;
  const line = distinct(desk.card, [look.ink, look.pale], 90);
  for (const [i, [x, y]] of bird.legs.entries()) {
    const foot = y + (bird.tall ?? 0.2);
    pen.line(line, 0.022, [x, y - 0.03], [x + 0.01, foot], [x + 0.09, foot + (i ? 0 : 0.01)]);
    pen.line(line, 0.022, [x + 0.01, foot], [x - 0.05, foot + 0.02]);
  }
  if (bird.crest) {
    if (bird.crest.length > 4) cutPiece(pen, desk, { base: desk.stock.red, mark: gold, third: gold, kind: 10 }, { points: bird.crest, straight: true });
    else pen.curve(desk.thread, 0.03, bird.crest);
  }
  const beak = distinct(desk.card, [gold, desk.stock.red, look.ink], 70);
  if (bird.beak.length) pen.poly(beak, bird.beak, 0.016);
  for (const piece of bird.pieces) cutPiece(pen, desk, papers[piece.paper], piece);
  if (bird.second && bird.beak.length) pen.poly(beak, bird.beak, 0.016);
  for (const [k, spot] of [bird.eye, ...(bird.second ? [bird.second] : [])].entries()) {
    const r = bird.second ? 0.1 : 0.052;
    // A button for an eye
    pen.ball(look.pale, spot[0], spot[1], r, r, 0, 0.014);
    if (n % 5 === 2 && !k) pen.arc(look.ink, 0.024, spot[0], spot[1] - 0.01, r * 0.55, 0.2, Math.PI - 0.2);
    else pen.disc(look.ink, spot[0] + r * 0.16, spot[1], r * 0.56);
  }
  if (n % 6 === 4) button(pen, desk, distinct(body.base, [gold, desk.stock.blue, look.pale], 90), -0.02, 0.1, 0.055);
}

/** The smallest is a stamp with legs */
function stampBird(pen: Pen, desk: Desk, n: number) {
  const { look } = pen;
  const { pool, gold, stone } = desk.stock;
  const color = pool[wrap(n, 7)];
  const line = distinct(desk.card, [look.ink, look.pale], 90);
  for (const x of [-0.08, 0.08]) pen.line(line, 0.022, [x, 0.2], [x, 0.4], [x + 0.08, 0.41]);
  pen.poly(distinct(desk.card, [gold, desk.stock.red, look.ink], 70), [[0.22, -0.16], [0.4, -0.08], [0.22, 0]], 0.016);
  const edge = (c: Ctx) => {
    const step = 0.075;
    c.moveTo(-0.225, -0.3);
    for (let i = 0; i < 6; i++) c.arc(-0.225 + (i + 0.5) * step, -0.3, step * 0.3, Math.PI, 0, true);
    for (let i = 0; i < 7; i++) c.arc(0.225, -0.3 + (i + 0.5) * step, step * 0.3, -Math.PI / 2, Math.PI / 2, true);
    for (let i = 0; i < 6; i++) c.arc(0.225 - (i + 0.5) * step, 0.225, step * 0.3, 0, Math.PI, true);
    for (let i = 0; i < 7; i++) c.arc(-0.225, 0.225 - (i + 0.5) * step, step * 0.3, Math.PI / 2, -Math.PI / 2, true);
    c.closePath();
  };
  pen.at(0.02, 0.03, 1, (p) => p.form(desk.shade, edge, 0));
  pen.form(look.pale, edge, 0.016);
  pen.flat(color, -0.16, -0.235, 0.32, 0.395);
  pen.disc(light(look, color, 0.6), 0.02, -0.08, 0.11);
  pen.disc(look.ink, 0.06, -0.12, 0.026);
  pen.facet(light(look, color, 0.4), [-0.16, 0.16], [-0.04, 0.02], [0.05, 0.1], [0.16, 0], [0.16, 0.16]);
  for (const k of [0, 1, 2]) pen.arc(withAlpha(deep(look, stone, 0.4), 0.8), 0.014, -0.28 - k * 0.04, -0.3, 0.2, -0.5, 1.1);
}

/** A needle, large enough to sit on. Its eye is at the right end. */
function needle(pen: Pen, desk: Desk, x: number, y: number, long: number) {
  const { look } = pen;
  const steel = lerpColor(look.ink, look.pale, look.night ? 0.8 : 0.56);
  pen.limb(desk.shade, [[x - long, y + 0.05], [x + long, y + 0.05]], [0.004, 0.03], 0);
  pen.limb(steel, [[x - long, y], [x + long * 0.6, y], [x + long, y]], [0.004, 0.03, 0.034], 0.018);
  pen.line(desk.card, 0.022, [x + long * 0.8, y], [x + long * 0.94, y]);
  pen.curve(desk.thread, 0.026, [[x + long * 0.87, y], [x + long * 0.9, y + 0.16], [x + long * 1.12, y + 0.1], [x + long * 1.2, y - 0.1]]);
}
function spool(pen: Pen, desk: Desk, x: number, y: number) {
  const { look } = pen;
  const { wood } = desk.stock;
  pen.disc(desk.shade, x + 0.02, y + 0.02, 0.24, 0.07);
  pen.box(desk.thread, x - 0.15, y - 0.34, 0.3, 0.32, 0.05);
  for (let k = 0; k < 6; k++) pen.line(deep(look, desk.thread, 0.24), 0.014, [x - 0.15, y - 0.28 + k * 0.045], [x + 0.15, y - 0.305 + k * 0.045]);
  for (const dy of [-0.4, -0.05]) pen.box(wood, x - 0.22, y + dy, 0.44, 0.085, 0.03);
}

/** Home, at the end of the thread */
function nestBox(pen: Pen, desk: Desk, wall: Paper, roof: Paper) {
  const { look } = pen;
  cutPiece(pen, desk, wall, { points: [[-0.24, 0], [-0.24, -0.46], [0, -0.68], [0.24, -0.46], [0.24, 0]], straight: true });
  cutPiece(pen, desk, roof, { points: [[-0.36, -0.42], [0, -0.82], [0.36, -0.42], [0.28, -0.36], [0, -0.66], [-0.28, -0.36]], straight: true });
  pen.ball(look.ink, 0, -0.32, 0.105, 0.105, 0, 0.03);
  pen.curve(desk.thread, 0.032, [[-0.42, 0], [-0.3, -0.05], [-0.16, -0.24], [0, -0.3]]);
}

const WIDE = 1.36;
const HIGH = 1.16;

// scheme-mode: semantic — bg is the card, foregrounds print the papers, and the red one is the thread
export const stitchedPaperBirds: PatternGenerator = {
  name: 'stitched-paper-birds',
  displayName: 'Stitched Paper Birds',
  description:
    'Birds cut from maps, sheet music and wallpaper are sewn on card with red thread: a wing is a street plan, a needle serves as a perch, the smallest is a stamp with legs, and one follows the thread all the way home.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const designs = Math.round(getParam(options, paramDefs, 'paperDesigns'));
    const loops = Math.round(getParam(options, paramDefs, 'threadLoops'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 54);
    const [slideX, slideY, first, firstPaper] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const order = deckOf(rand, BIRDS.length);
    const prints = deckOf(rand, 10);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);

    const card = night ? lerpColor(bg, tone(220, 0.3, 0.2), 0.4) : lerpColor(bg, tone(40, 0.86, 0.9), 0.35);
    const thread = distinct(card, [tone(4, night ? 0.6 : 0.5, night ? 0.72 : 0.3), pale, ink], 90);
    // Pale papers with coloured print, and coloured ones with pale print
    const calm = fewHues(look) ? 0.45 : 0;
    const papers = prints.map((kind, i): Paper => {
      const [a, b] = [stock.pool[wrap(i * 3 + Math.floor(firstPaper * 7), 7)], stock.pool[wrap(i * 2 + 3, 7)]];
      const paleOne = kind === 0 || kind === 1 || kind === 5 || kind === 8 || kind === 3;
      const base = paleOne ? light(look, a, [0.86, 0.74][i % 2]) : a;
      const mark = paleOne ? (kind === 0 ? light(look, a, 0.2) : distinct(base, [deep(look, a, 0.35), ink, pale], 110)) : distinct(base, [light(look, a, 0.6), pale, ink], 80);
      // With few hues the print steps back, so that the birds keep their outline
      return { base, mark: lerpColor(mark, base, calm), third: distinct(base, [b, stock.gold, ink, pale], 90), kind };
    }).slice(0, designs);
    const desk: Desk = { stock, card, thread, shade: withAlpha(ink, night ? 0.5 : 0.2), papers };
    pen.flat(card, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    // Pin holes of a grid that helped with the sewing
    const hole = night ? light(look, card, 0.16) : deep(look, card, 0.16);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    if (unit > 40) for (const j of repeats(offY, HIGH / 6, hy)) for (const i of repeats(offX, WIDE / 7, hx)) pen.disc(hole, offX + (i * WIDE) / 7, offY + (j * HIGH) / 6, 0.013);

    const start = Math.floor(first * 90);
    const spots: { x: number; y: number; n: number; own: number[]; col: number; row: number; kind: number }[] = [];
    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const line: Dot[] = [];
      for (const col of repeats(shift, WIDE, hx, WIDE * 2)) {
        const own = rolls(place(row, col), 6);
        const [x, y] = [shift + col * WIDE + (own[0] - 0.5) * 0.12, offY + row * HIGH + (own[1] - 0.5) * 0.18 + wrap(col, 2) * 0.1];
        const n = col * 4 + row * 3 + start;
        const kind = wrap(col * 2 + row * 5 + start, 9);
        spots.push({ x, y, n, own, col, row, kind });
        // The thread passes under each pair of feet, and turns in the air between two birds
        line.push([x - 0.3, y + 0.47], [x + 0.22, y + 0.46]);
        const [mx, my, r] = [x + WIDE * 0.52, y + 0.12, 0.13 + own[2] * 0.05];
        for (let k = 0; k < loops; k++) for (let t = 0; t < 6; t++) line.push([mx - 0.06 + k * 0.09 + Math.cos(1.6 - t * 1.047) * r, my + 0.1 + Math.sin(1.6 - t * 1.047) * r * 1.3]);
      }
      if (line.length > 1 && line.some(([x, y]) => see(x, y, 0.4))) {
        pen.at(0.02, 0.035, 1, (p) => p.curve(desk.shade, 0.03, line));
        pen.curve(thread, 0.034, line);
      }
    }
    for (const { x, y, n, own, col, row, kind } of spots) {
      if (!see(x, y, 1)) continue;
      const mirror = own[3] < 0.3;
      if (kind === 4) {
        // The smallest one, and the spool that it guards
        pen.at(x + 0.24, y + 0.06, birdSize, (p) => stampBird(p, desk, n));
        spool(pen, desk, x - 0.28, y + 0.47);
        continue;
      }
      if (kind === 2) {
        // Nearly there
        const at = (k: number) => papers[wrap(n + k, papers.length)];
        pen.at(x + 0.32, y + 0.47, birdSize, (p) => nestBox(p, desk, at(1), at(4)));
        pen.at(x - 0.3, y + 0.17, birdSize * 0.64, (p) => drawBird(p, desk, BIRDS[0], [at(0), at(3), at(5)], n));
        continue;
      }
      const bird = BIRDS[dealt(order, col * 2 + row * 5)];
      const at = (k: number) => papers[wrap(n + k, papers.length)];
      const flying = bird.legs.length === 0;
      const foot = flying ? 0.5 : bird.legs[0][1] + (bird.tall ?? 0.2);
      if (kind === 7 && !flying) needle(pen, desk, x, y + 0.46, 0.62);
      pen.at(x, y + (flying ? -0.06 : 0.47 - foot * birdSize), birdSize, (p) => drawBird(p, desk, bird, [at(0), at(3), at(5)], n), flying ? (own[4] - 0.6) * 0.4 : (own[4] - 0.5) * 0.12, mirror);
      if (kind % 3 === 1) button(pen, desk, stock.pool[wrap(n, 7)], x + WIDE * 0.5, y - 0.36, 0.075 + own[5] * 0.03);
    }
    ctx.restore();
  },
};
