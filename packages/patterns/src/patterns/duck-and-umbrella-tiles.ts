import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'duckDesigns', label: 'Duck Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'umbrellaDesigns', label: 'Umbrella Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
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

// ── Poses, for figures one tall that stand on y = 0 ─────────

/** Coats of animals as light and dark pairs, in the tints of the palette */
function coatsOf(look: Look): readonly (readonly [string, string])[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  if (single) return [[by(0.62), by(0.9)], [by(0.34), by(0.72)], [by(0.86), by(0.98)], [by(0.2), by(0.6)], [by(0.5), by(0.84)]];
  const cream = lerpColor(near(look, 40, 0.86), pale, 0.45);
  return [[near(look, 26, 0.52), cream], [lerpColor(by(0.56), near(look, 30, 0.5), 0.2), lerpColor(by(0.86), cream, 0.4)], [cream, pale], [lerpColor(near(look, 22, 0.28), ink, 0.2), near(look, 32, 0.7)], [lerpColor(near(look, 34, 0.72), pale, 0.1), cream]];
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

// ── The tiling ─────────
// One umbrella and the duck below it repeat along two directions. Five free lines make both outlines, and every line belongs
// to two of them, so there is no gap: the dome lies between two ducks of the row above, the bill of a duck pushes into the
// back of the next one, the tail of that one lies under the bill, and the boots stand on the row below.

/** x, y, and whether the line has a corner here */
type Knot = readonly [number, number, 1?];
/** From one duck to the next, and from one row to the next; every row moves on by half a duck */
const [ALONG, DOWN] = [2, 1.72];
const TIP = 0.98;
/** Left half of the canopy, from the rim to the tip */
const LEFT: readonly Knot[] = [[-0.84, 0], [-0.78, -0.34], [-0.6, -0.66], [-0.3, -0.9], [-0.045, -0.96, 1], [-0.04, -1.08, 1], [0, -TIP - 0.12]];
const RIGHT: readonly Knot[] = [[0, -TIP - 0.12], [0.04, -1.08, 1], [0.045, -0.96, 1], [0.3, -0.9], [0.6, -0.66], [0.78, -0.34], [0.84, 0]];
/** Rim with the handle: above the wing, round the crook, above the head and above the bill */
const UNDER: readonly Knot[] = [
  [-0.84, 0], [-0.74, -0.17], [-0.56, -0.2], [-0.37, -0.03, 1], [-0.37, 0.2], [-0.37, 0.5], [-0.4, 0.57], [-0.46, 0.57], [-0.49, 0.5], [-0.55, 0.46], [-0.61, 0.5],
  [-0.59, 0.62], [-0.48, 0.71], [-0.34, 0.68], [-0.25, 0.54], [-0.25, 0.2], [-0.25, -0.08, 1], [-0.12, -0.38], [0.16, -0.5], [0.44, -0.4], [0.6, -0.12, 1], [0.73, -0.12], [0.84, 0],
];
/** Soles of the duck above, in two parts */
const SOLE_A: readonly Knot[] = [[0.84, 0], [0.92, 0.035], [1, 0.02]];
const SOLE_B: readonly Knot[] = [[1, 0.02], [1.08, 0.035], [1.16, 0]];
/** Bill, throat and breast / back and tail of the next duck */
const FRONT: readonly Knot[] = [[1, 0.02], [1.14, 0.1], [1.25, 0.2], [1.17, 0.27], [1, 0.28], [0.84, 0.34, 1], [0.84, 0.47], [0.95, 0.57], [1, DOWN - TIP - 0.12]];

/** Points close together on a smooth line that keeps its corners */
function trackOf(knots: readonly Knot[], steps: number): Dot[] {
  const track: Dot[] = [];
  let start = 0;
  for (let end = 1; end < knots.length; end++) {
    if (!knots[end][2] && end < knots.length - 1) continue;
    const part = knots.slice(start, end + 1).map(([x, y]): Dot => [x, y]);
    track.push(...sampleLimb(part, [0], steps).slice(0, -1).map(([x, y]): Dot => [x, y]));
    start = end;
  }
  const [x, y] = knots[knots.length - 1];
  return [...track, [x, y]];
}
/** Both outlines, from the same lines */
function outlines(steps: number) {
  const [left, right, under, soleA, soleB, front] = [LEFT, RIGHT, UNDER, SOLE_A, SOLE_B, FRONT].map((knots) => trackOf(knots, steps));
  const moved = (track: readonly Dot[], dx: number, dy: number) => track.map(([x, y]): Dot => [x + dx, y + dy]);
  const turned = (track: readonly Dot[]) => [...track].reverse();
  const half = ALONG / 2;
  return {
    umbrella: [...left, ...right, ...turned(under)],
    duck: [
      ...under, ...soleA, ...front, ...turned(moved(left, half, DOWN)), ...turned(moved(soleB, -half, DOWN)), ...turned(moved(soleA, -half, DOWN)),
      ...turned(moved(right, -half, DOWN)), ...turned(moved(front, -ALONG, 0)), ...moved(soleB, -ALONG, 0),
    ],
  };
}
const traceOf = (points: readonly Dot[]) => (ctx: Ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

// ── Umbrellas ─────────

interface Cloth {
  base: string;
  mark: string;
  extra: string;
}
/** Where the ribs meet the rim */
const RIBS: readonly Dot[] = [[-0.84, 0], [-0.37, -0.03], [0.6, -0.12], [0.84, 0]];

function drawUmbrella(p: Pen, shape: (c: Ctx) => void, { base, mark, extra }: Cloth, kind: number, wood: string, wet: string | null, beaked: boolean) {
  const { look } = p;
  p.form(base, shape, 0);
  p.clip(shape, () => {
    const rib = (x: number, y: number): readonly Dot[] => [[0, -1], [x * 0.62, y - 0.72 + Math.abs(x) * 0.06], [x, y]];
    if (kind === 0) for (let k = 0; k < 4; k++) { // Broad panels
      const [a, b] = [-0.94 + k * 0.5, -0.69 + k * 0.5];
      p.form(mark, (c) => {
        c.moveTo(0, -1);
        c.quadraticCurveTo(a * 0.72, -0.78, a, 0.1);
        c.lineTo(b, 0.1);
        c.quadraticCurveTo(b * 0.72, -0.78, 0, -1);
      }, 0);
    } else if (kind === 1) for (const [x, y, r] of [[-0.55, -0.35, 0.12], [-0.22, -0.68, 0.11], [0.16, -0.72, 0.12], [0.52, -0.5, 0.12], [-0.1, -0.42, 0.08], [0.72, -0.2, 0.08], [-0.74, -0.1, 0.07], [0.38, -0.76, 0.06], [-0.42, -0.62, 0.06]]) p.disc(x > 0.1 && y < -0.45 ? extra : mark, x, y, r); // Dots
    else if (kind === 2) for (const r of [0.86, 0.6, 0.34]) p.arc(r === 0.6 ? extra : mark, 0.12, 0, -1, r, 0, Math.PI); // Rings
    else if (kind === 3) for (let j = 0; j < 7; j++) for (let i = j % 2; i < 12; i += 2) p.flat(mark, -0.96 + i * 0.16, -1.02 + j * 0.16, 0.16, 0.16); // Chessboard
    else if (kind === 4) for (const y of [-0.74, -0.5, -0.26]) p.line(y === -0.5 ? extra : mark, 0.07, ...Array.from({ length: 15 }, (_, i): Dot => [-0.98 + i * 0.14, y + (i % 2) * 0.12])); // Zigzag
    else if (kind === 5) for (const [x, y, r] of [[-0.46, -0.42, 0.15], [0.02, -0.72, 0.15], [0.5, -0.5, 0.15], [-0.72, -0.12, 0.1], [0.76, -0.16, 0.1]]) { // Flowers
      for (let k = 0; k < 6; k++) p.disc(mark, ...polar(r * 0.62, k * 1.047, x, y), r * 0.42);
      p.disc(extra, x, y, r * 0.36);
    } else if (kind === 6) for (let i = -5; i < 9; i++) p.line(i % 3 ? mark : extra, 0.07, [i * 0.2 - 0.3, 0.2], [i * 0.2 + 0.3, -1.1]); // Slanted
    else for (const [x, y, s] of [[-0.48, -0.36, 1], [0.04, -0.68, 1.1], [0.56, -0.4, 1]]) p.at(x, y, s, (q) => { // Small ducks that swim in umbrellas
      q.disc(mark, 0, -0.03, 0.09, 0.06);
      q.disc(mark, 0.07, -0.11, 0.045);
      q.facet(extra, [0.1, -0.12], [0.16, -0.1], [0.1, -0.08]);
      q.form(extra, (c) => {
        c.arc(0, 0.01, 0.14, 0, Math.PI);
        c.closePath();
      }, 0);
    });
    // Ribs, a rim, and the handle
    for (const [x, y] of RIBS.slice(1, 3)) p.curve(deep(look, base, 0.42), 0.022, rib(x, y));
    p.curve(deep(look, base, 0.42), 0.022, rib(0.16, -0.5));
    p.flat(wood, -0.66, -0.06, 0.46, 0.9);
    p.facet(base, [-0.6, -0.2], [0, -0.3], [-0.24, -0.075], [-0.38, -0.02]);
    p.line(light(look, wood, 0.45), 0.02, [-0.335, 0], [-0.335, 0.5]);
    p.flat(wood, -0.1, -1.2, 0.2, 0.235);
    if (wet) for (const [x, y] of [[-0.6, -0.5], [-0.24, -0.86], [0.3, -0.58], [0.66, -0.3], [-0.06, -0.58], [0.34, -0.86], [-0.7, -0.2]]) p.blob(wet, [[x, y - 0.1], [x + 0.048, y + 0.02], [x, y + 0.06], [x - 0.048, y + 0.02]], 0.014);
  });
  if (beaked) { // This handle is a duck itself
    p.disc(look.ink, -0.55, 0.545, 0.02);
    p.poly(distinct(wood, [near(look, 40, 0.76), look.pale], 60), [[-0.6, 0.5], [-0.72, 0.55], [-0.595, 0.6]], 0.014);
  }
}

// ── Ducks ─────────

interface Dress {
  /** Feathers of the head, the coat and its ornament */
  head: string;
  coat: string;
  mark: string;
  extra: string;
  bill: string;
  boot: string;
}

function drawDuck(p: Pen, shape: (c: Ctx) => void, { head, coat, mark, extra, bill, boot }: Dress, kind: number, mood: number, hat: number) {
  const { look } = p;
  const { ink, pale } = look;
  p.form(coat, shape, 0);
  p.clip(shape, () => {
    // Ornament of the coat
    if (kind === 0) for (const y of [0.52, 0.72, 0.92, 1.12]) p.line(mark, 0.085, [-1.3, y - 0.1], [-0.2, y + 0.06], [1.2, y - 0.08]);
    else if (kind === 1) for (let j = 0; j < 6; j++) for (let i = 0; i < 10; i++) p.disc((i + j) % 3 ? mark : extra, -1.12 + (i + (j % 2) / 2) * 0.24, 0.4 + j * 0.17, 0.052);
    else if (kind === 2) for (let j = 0; j < 7; j++) for (let i = 0; i < 9; i++) p.arc(mark, 0.026, -1.1 + (i + (j % 2) / 2) * 0.26, 0.34 + j * 0.13, 0.12, 0.2, Math.PI - 0.2); // Feathers
    else if (kind === 3) { // Raincoat
      p.line(mark, 0.035, [0.34, 0.4], [0.2, 0.8], [0.02, 1.36]);
      for (const [x, y] of [[0.4, 0.56], [0.3, 0.8], [0.18, 1.04]]) p.ball(extra, x, y, 0.045, 0.045, 0, 0.014);
      p.line(mark, 0.035, [-0.5, 0.98], [-0.12, 1.1]);
    } else if (kind === 4) { // Tartan
      for (let i = 0; i < 9; i++) p.flat(withAlpha(mark, 0.5), -1.2 + i * 0.28, 0.2, 0.13, 1.3);
      for (let i = 0; i < 5; i++) p.flat(withAlpha(mark, 0.5), -1.2, 0.36 + i * 0.26, 2.5, 0.12);
      for (let i = 0; i < 9; i++) p.flat(extra, -1.02 + i * 0.28, 0.2, 0.022, 1.3);
    } else if (kind === 5) for (const [i, y] of [0.5, 0.74, 0.98].entries()) p.line(i % 2 ? extra : mark, 0.06, ...Array.from({ length: 18 }, (_, k): Dot => [-1.2 + k * 0.15, y + (k % 2) * 0.11]));
    else { // Sailor
      for (const y of [0.56, 0.7, 0.84, 0.98]) p.flat(mark, -1.2, y, 2.4, 0.055);
      p.facet(extra, [-0.24, 0.24], [0.62, 0.24], [0.42, 0.62], [0.2, 0.44]);
    }
    // Tail, with three feathers
    for (const dy of [0, 0.07]) p.line(deep(look, coat, 0.35), 0.024, [-1.12, 0.4 + dy], [-0.92, 0.46 + dy]);
    // Neck and head
    p.blob(head, [[-0.24, 0.2], [-0.3, -0.2], [0, -0.6], [0.5, -0.6], [0.78, -0.16], [0.92, 0.2], [0.8, 0.38], [0.5, 0.42], [0.1, 0.42]], 0.026);
    // Boots, or bare feet
    p.flat(mood === 3 ? bill : deep(look, boot, 0.16), -0.4, 1.32, 0.8, 0.5);
    p.flat(mood === 3 ? deep(look, bill, 0.1) : boot, 0, 1.32, 0.4, 0.5);
    p.line(ink, 0.026, [0, 1.34], [0, 1.8]);
    p.line(light(look, boot, 0.5), 0.045, [-0.3, 1.34], [0.3, 1.34]);
    if (hat === 0) { // Sou'wester
      p.blob(extra, [[-0.34, -0.16], [-0.1, -0.7], [0.5, -0.7], [0.74, -0.2], [0.3, -0.27], [0, -0.22]], 0.026);
      p.line(deep(look, extra, 0.3), 0.024, [-0.2, -0.28], [0.26, -0.36], [0.64, -0.28]);
    } else if (hat === 1) for (let k = 0; k < 7; k++) p.disc(k % 2 ? extra : mark, -0.2 + k * 0.13, -0.3 - Math.sin((k / 6) * Math.PI) * 0.1, 0.06); // Flowers in a row
    else if (hat === 2) { // Bathing cap
      p.blob(mark, [[-0.4, 0.06], [-0.2, -0.7], [0.5, -0.7], [0.64, -0.24], [0.24, -0.26], [0.02, -0.04]], 0.026);
      for (const [x, y] of [[-0.08, -0.22], [0.12, -0.38], [0.34, -0.38]]) p.disc(extra, x, y, 0.035);
    }
    // Bill
    p.blob(bill, [[0.62, 0.04], [0.8, -0.02], [1.0, 0], [1.3, 0.14], [1.3, 0.32], [0.98, 0.32], [0.72, 0.28], [0.6, 0.16]], 0.026);
  });
  const line = distinct(bill, [ink, pale], 80);
  if (mood === 1) p.curve(line, 0.026, [[0.68, 0.2], [0.86, 0.14], [1.04, 0.19], [1.18, 0.2]]);
  else p.curve(line, 0.026, [[0.66, 0.14], [0.82, 0.2], [1.0, 0.17], [1.2, 0.185]]);
  p.disc(line, 0.94, 0.07, 0.016, 0.011);
  // Eye and cheek
  const dark = distinct(head, [ink, pale], 90);
  p.disc(lerpColor(head, near(look, 6, 0.56), 0.45), 0.42, 0.18, 0.09, 0.06);
  if (mood === 2) p.arc(dark, 0.034, 0.46, -0.1, 0.075, 0.15, Math.PI - 0.15);
  else {
    p.ball(pale, 0.46, -0.07, 0.092, 0.1, 0, 0.018);
    p.disc(ink, 0.485, -0.06, 0.054, 0.064);
    p.disc(pale, 0.505, -0.085, 0.019);
    if (mood === 1) p.line(dark, 0.034, [0.34, -0.2], [0.54, -0.18]);
  }
  // The wing holds the handle
  p.blob(light(look, coat, 0.22), [[0.2, 0.62], [0.04, 0.44], [-0.18, 0.24], [-0.36, 0.14], [-0.47, 0.18], [-0.45, 0.32], [-0.36, 0.42], [-0.2, 0.66], [0.02, 0.8]], 0.028);
  for (const [dx, dy] of [[0, 0], [0.05, 0.085]]) p.line(deep(look, coat, 0.4), 0.02, [-0.43 + dx, 0.24 + dy], [-0.3 + dx, 0.25 + dy]);
}

// scheme-mode: semantic — foregrounds dress the ducks and cover the umbrellas, the dark end draws the joints
export const duckAndUmbrellaTiles: PatternGenerator = {
  name: 'duck-and-umbrella-tiles',
  displayName: 'Duck and Umbrella Tiles',
  description:
    'Ducks do not need umbrellas, but umbrellas need ducks: both fit together without a gap, bill to back and boots on the row below. It rains only in every second row, and one handle has a beak of its own.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const duckDesigns = Math.round(getParam(options, paramDefs, 'duckDesigns'));
    const umbrellaDesigns = Math.round(getParam(options, paramDefs, 'umbrellaDesigns'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19, 40) * tileSize;
    const [slideX, slideY, first, second] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const coats = deckOf(rand, 7);
    const cloths = deckOf(rand, 8);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const { umbrella, duck } = outlines(unit > 90 ? 8 : unit > 50 ? 5 : 3);
    const [umbrellaShape, duckShape] = [traceOf(umbrella), traceOf(duck)];

    const few = fewHues(look);
    const strong = (n: number) => (few ? toned(look, look.brights[0], [0.66, 0.38, 0.8, 0.52][wrap(n, 4)]) : stock.pool[wrap(n, 7)]);
    const soft = (n: number) => light(look, strong(n), few ? 0.55 : 0.5);
    const heads = [pale, tone(48, 0.84, 0.9), single ? toned(look, look.brights[0], 0.78) : tone(150, 0.5, 0.62), light(look, tone(28, 0.6, 0.76), 0.3)];
    const bill = tone(32, 0.7, 0.7);
    const water = light(look, tone(205, 0.7, 0.86), 0.4);

    const [hx, hy] = [width / 2 / unit, height / 2 / unit];
    const [x0, y0] = [(slideX - 0.5) * ALONG, (slideY - 0.5) * DOWN];
    const start = [Math.floor(first * 70), Math.floor(second * 70)];
    const tiles: { x: number; y: number; row: number; col: number }[] = [];
    for (const row of repeats(y0, DOWN, hy, DOWN + 0.2)) for (const col of repeats(x0 + wrap(row, 2) * (ALONG / 2), ALONG, hx, 1.3)) tiles.push({ x: x0 + wrap(row, 2) * (ALONG / 2) + col * ALONG, y: y0 + row * DOWN, row, col });
    const known = tiles.filter(({ y }) => y - TIP - 0.2 < hy && y + DOWN + 0.1 > -hy);
    for (const { x, y, row, col } of known) {
      const own = rolls(place(row, col), 3);
      const rain = wrap(row, 2) === 1;
      const n = col * 2 + row * 3 + start[0];
      const m = col * 3 + row * 2 + start[1];
      pen.at(x, y, 1, (p) => {
        const coat = soft(m);
        const design = coats[wrap(m, 7) % duckDesigns];
        const base = strong(n);
        const dress: Dress = {
          head: distinct(coat, [heads[Math.floor(own[0] * 4)], ...heads], 45),
          coat,
          mark: distinct(coat, [strong(m), strong(m + 2), ink], 70),
          extra: distinct(coat, [strong(m + 3), strong(m + 5), pale, ink], 80),
          bill: distinct(heads[0], [bill, strong(m + 1), ink], 60),
          boot: distinct(coat, [strong(m + 4), strong(m + 1), ink], 80),
        };
        drawDuck(p, duckShape, dress, design, wrap(m * 2 + Math.floor(own[1] * 2), 4), rain ? wrap(m, 2) * 3 : wrap(m, 3) + 1);
        const cloth: Cloth = { base, mark: distinct(base, [pale, soft(n + 2), ink], 90), extra: distinct(base, [strong(n + 3), stock.gold, ink, pale], 90) };
        drawUmbrella(p, umbrellaShape, cloth, cloths[wrap(n, 8) % umbrellaDesigns], distinct(coat, [stock.wood, ink, pale], 90), rain ? water : null, wrap(col * 2 + row, 5) === 2);
      });
    }
    // Clear dark joints round everybody
    ctx.strokeStyle = night ? deep(look, ink, 0.2) : ink;
    ctx.lineWidth = Math.max(0.05, 1.5 / unit);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const { x, y } of known) for (const list of [umbrella, duck]) {
      list.forEach(([px, py], i) => (i ? ctx.lineTo(x + px, y + py) : ctx.moveTo(x + px, y + py)));
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
  },
};
