import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'furTones', label: 'Fur Tones', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'bananaDesigns', label: 'Banana Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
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
// A monkey and the banana it sits on repeat along a row. Every second row is the mirror image and half a step further, so
// a head lies between two bananas of the row above, and its ear and its muzzle press into them. Five free lines make both
// outlines, and every line belongs to two of them.

/** x, y, and whether the line has a corner here */
type Knot = readonly [number, number, 1?];
/** From one monkey to the next, and from one row to the next */
const [ALONG, DOWN] = [1.6, 1.46];
const EDGE = ALONG / 2;
/** Shoulder, ear and back of the head up to the crown */
const NAPE: readonly Knot[] = [[-EDGE, 0.68], [-0.63, 0.65], [-0.5, 0.57], [-0.43, 0.49, 1], [-0.55, 0.46], [-0.62, 0.35], [-0.55, 0.22], [-0.41, 0.24, 1], [-0.34, 0.12], [-0.18, 0.02], [0, 0]];
/** Forehead, muzzle and chin */
const FACE: readonly Knot[] = [[0, 0], [0.2, 0.02], [0.35, 0.12], [0.39, 0.27, 1], [0.52, 0.33], [0.57, 0.45], [0.5, 0.57, 1], [0.62, 0.64], [EDGE, 0.68]];
/** Front of one monkey and back of the next: the knee pushes under the shirt */
const FRONT: readonly Knot[] = [[EDGE, 0.68], [0.7, 0.8], [0.68, 0.94, 1], [0.86, 0.96], [0.94, 1.08], [0.89, 1.21], [EDGE, DOWN - 0.16]];
const SEAT: readonly Knot[] = [[-EDGE, DOWN - 0.16], [-0.6, DOWN - 0.07], [-0.3, DOWN + 0.04], [0, DOWN + 0.07], [0.32, DOWN + 0.02], [0.6, DOWN - 0.09], [EDGE, DOWN - 0.16]];
/** Where two bananas touch */
const TIP: readonly Knot[] = [[EDGE, DOWN - 0.16], [0.815, DOWN - 0.08], [EDGE, DOWN]];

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
/** The outlines of a row, and those of the next one, which looks the other way */
function outlines(steps: number) {
  const [nape, face, front, seat, tip] = [NAPE, FACE, FRONT, SEAT, TIP].map((knots) => trackOf(knots, steps));
  const moved = (track: readonly Dot[], dx: number, dy: number) => track.map(([x, y]): Dot => [x + dx, y + dy]);
  const turned = (track: readonly Dot[]) => [...track].reverse();
  const mirrored = (track: readonly Dot[], dx: number, dy: number) => track.map(([x, y]): Dot => [dx - x, y + dy]);
  const monkey = [...nape, ...face, ...front, ...turned(seat), ...turned(moved(front, -ALONG, 0))];
  const banana = [...seat, ...tip, ...mirrored(face, EDGE, DOWN), ...mirrored(nape, -EDGE, DOWN), ...turned(moved(tip, -ALONG, 0))];
  return { monkey, banana, otherMonkey: mirrored(monkey, EDGE, DOWN), otherBanana: mirrored(banana, EDGE, DOWN) };
}
const traceOf = (points: readonly Dot[]) => (ctx: Ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

// ── Monkeys ─────────

interface Dress {
  fur: string;
  skin: string;
  shirt: string;
  mark: string;
  extra: string;
}

function drawMonkey(p: Pen, shape: (c: Ctx) => void, { fur, skin, shirt, mark, extra }: Dress, kind: number, mood: number, hat: number) {
  const { look } = p;
  const { ink, pale } = look;
  p.form(fur, shape, 0);
  p.clip(shape, () => {
    // Shirt
    const cloth: readonly Dot[] = [[-0.95, 0.66], [-0.5, 0.6], [0, 0.66], [0.55, 0.62], [0.95, 0.66], [0.95, 1.16], [0.4, 1.2], [-0.4, 1.24], [-0.95, 1.2]];
    p.poly(shirt, cloth, 0.024);
    p.clip((c) => {
      cloth.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
      c.closePath();
    }, () => {
      if (kind === 0) for (const y of [0.74, 0.88, 1.02, 1.16]) p.flat(mark, -1, y - 0.035, 2, 0.07);
      else if (kind === 1) for (let j = 0; j < 4; j++) for (let i = 0; i < 9; i++) p.disc((i + j) % 3 ? mark : extra, -0.84 + (i + (j % 2) / 2) * 0.2, 0.72 + j * 0.15, 0.05);
      else if (kind === 2) for (const [i, y] of [0.72, 0.9, 1.08].entries()) p.line(i % 2 ? extra : mark, 0.055, ...Array.from({ length: 16 }, (_, k): Dot => [-0.9 + k * 0.125, y + (k % 2) * 0.1]));
      else if (kind === 3) for (const [x, y] of [[-0.6, 0.86], [-0.2, 1.1], [0.55, 0.8], [0.2, 0.74], [-0.3, 0.76]]) { // Flowers from far away
        for (let k = 0; k < 5; k++) p.disc(mark, ...polar(0.07, k * 1.257, x, y), 0.046);
        p.disc(extra, x, y, 0.034);
      } else if (kind === 4) for (let j = 0; j < 5; j++) for (let i = 0; i < 13; i++) { if ((i + j) % 2) p.flat(mark, -0.92 + i * 0.145, 0.6 + j * 0.13, 0.145, 0.13); }
      else for (let i = 0; i < 9; i++) p.flat(i % 2 ? mark : extra, -0.9 + i * 0.21, 0.5, 0.075, 0.9);
    });
    // Leg, with the knee in the next one's back, and the foot
    p.blob(fur, [[0.05, 1.5], [0.12, 1.2], [0.4, 1.06], [0.7, 0.97], [0.98, 1.02], [0.96, 1.22], [0.72, 1.36], [0.5, 1.5]], 0.024);
    p.blob(skin, [[0.3, 1.55], [0.26, 1.4], [0.42, 1.3], [0.66, 1.32], [0.8, 1.4], [0.6, 1.55]], 0.022);
    for (const x of [0.5, 0.6]) p.line(deep(look, skin, 0.4), 0.018, [x, 1.33], [x + 0.03, 1.39]);
    // Tail, which waves
    p.stroke(deep(look, fur, 0.62), 0.125, (c) => traceSmooth(c, [[-0.24, 1.44], [-0.5, 1.32], [-0.52, 1.1], [-0.34, 1.06], [-0.3, 1.18]], false));
    p.stroke(fur, 0.08, (c) => traceSmooth(c, [[-0.24, 1.44], [-0.5, 1.32], [-0.52, 1.1], [-0.34, 1.06], [-0.3, 1.18]], false));
    // Ear, then the face in the shape of a heart
    p.blob(skin, [[-0.46, 0.28], [-0.55, 0.32], [-0.54, 0.41], [-0.44, 0.44], [-0.4, 0.36]], 0.02);
    p.blob(skin, [[0.12, 0.2], [0.24, 0.13], [0.36, 0.22], [0.38, 0.3], [0.56, 0.36], [0.6, 0.48], [0.48, 0.58], [0.2, 0.6], [0.0, 0.5], [0.0, 0.38], [-0.12, 0.28], [-0.02, 0.14]], 0.022);
    if (hat === 0) { // Cap
      p.blob(extra, [[-0.42, 0.18], [-0.26, -0.05], [0.24, -0.05], [0.42, 0.12], [0, 0.11]], 0.024);
      p.line(deep(look, extra, 0.3), 0.03, [-0.36, 0.15], [0, 0.1], [0.36, 0.1]);
    } else if (hat === 1) for (const [x, y] of [[-0.12, 0.04], [0, 0.0], [0.1, 0.03]]) p.limb(deep(look, fur, 0.35), [[x * 0.6, 0.14], [x, y]], [0.02, 0.028], 0);
  });
  const dark = distinct(skin, [ink, pale], 90);
  // Eyes: they look back at the one behind, or at nobody
  if (mood === 2) for (const x of [0.06, 0.26]) p.arc(dark, 0.03, x, 0.29, 0.05, 0.2, Math.PI - 0.2);
  else for (const [x, r] of [[0.06, 0.066], [0.26, 0.058]] as const) {
    p.ball(pale, x, 0.28, r, r * 1.1, 0, 0.014);
    p.disc(ink, x + (mood === 1 ? 0.022 : -0.02), 0.285, r * 0.58);
  }
  if (mood !== 2) for (const [x0, y0, x1, y1] of mood === 1 ? [[-0.02, 0.17, 0.12, 0.2], [0.2, 0.2, 0.33, 0.16]] : [[-0.02, 0.2, 0.12, 0.17], [0.2, 0.17, 0.33, 0.19]]) p.line(dark, 0.03, [x0, y0], [x1, y1]);
  for (const x of [0.4, 0.46]) p.disc(dark, x, 0.4, 0.014, 0.018);
  if (mood === 0) p.curve(dark, 0.024, [[0.22, 0.5], [0.34, 0.53], [0.48, 0.49]]);
  else p.curve(dark, 0.024, [[0.24, 0.53], [0.34, 0.49], [0.47, 0.51]]);
  // Arms crossed: this can take long
  const hand = (x: number, y: number) => p.ball(skin, x, y, 0.07, 0.06, 0, 0.02);
  p.limb(shirt, [[0.44, 0.76], [0.5, 0.96], [0.22, 0.98]], [0.085, 0.085, 0.07], 0.026);
  p.limb(shirt, [[-0.32, 0.78], [-0.24, 1.02], [0.06, 0.94], [0.26, 0.86]], [0.095, 0.095, 0.085, 0.065], 0.026);
  hand(0.33, 0.83);
}

// ── Bananas ─────────

function drawBanana(p: Pen, shape: (c: Ctx) => void, peel: string, kind: number, extra: string) {
  const { look } = p;
  const { ink, pale } = look;
  const line = deep(look, peel, 0.32);
  p.form(peel, shape, 0);
  const inside = light(look, peel, 0.8);
  p.clip(shape, () => {
    p.blob(light(look, peel, 0.4), [[-0.7, 1.3], [-0.3, 1.5], [0, 1.54], [0.3, 1.49], [0.7, 1.28], [0.35, 1.58], [0, 1.64], [-0.35, 1.6]], 0);
    p.curve(line, 0.024, [[-0.76, 1.36], [-0.4, 1.62], [0, 1.72], [0.4, 1.62], [0.76, 1.36]]);
    p.curve(line, 0.024, [[-0.5, 1.72], [-0.2, 1.86], [0, 1.9], [0.2, 1.86], [0.5, 1.72]]);
    if (kind === 1) for (const [x, y, r] of [[-0.42, 1.54, 0.045], [-0.2, 1.76, 0.06], [0.04, 1.62, 0.035], [0.22, 1.78, 0.05], [0.42, 1.52, 0.045], [-0.06, 1.9, 0.05], [0.08, 2.02, 0.04], [-0.3, 1.64, 0.025]]) p.disc(deep(look, peel, 0.6), x, y, r, r * 0.75); // Leopard
    else if (kind === 3) { // One peel is open
      p.blob(inside, [[-0.34, 1.52], [0, 1.55], [0.32, 1.5], [0.24, 1.76], [0, 1.86], [-0.24, 1.78]], 0.022);
      for (const x of [-0.12, 0.08]) p.curve(deep(look, inside, 0.2), 0.02, [[x - 0.02, 1.6], [x, 1.7], [x + 0.03, 1.79]]);
      for (const s of [-1, 1]) p.blob(light(look, peel, 0.25), [[s * 0.1, 1.94], [s * 0.3, 1.74], [s * 0.36, 1.5], [s * 0.48, 1.62], [s * 0.34, 1.86]], 0.022);
    } else if (kind === 4) { // A sticker of the best quality
      p.ball(extra, 0.02, 1.74, 0.15, 0.115, 0, 0.02);
      p.poly(pale, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.035 : 0.08, (i / 10) * TAU - Math.PI / 2, 0.02, 1.745)), 0);
    } else if (kind === 5) for (const x of [-0.5, -0.26, 0, 0.26, 0.5]) p.line(extra, 0.075, [x * 1.1, 1.3], [x * 0.7, 2.2]); // Pyjamas
    else if (kind === 6) for (const turn of [0.7, -0.7]) { // Plaster, crossed
      p.at(0, 1.74, 1, (q) => {
        q.box(pale, -0.17, -0.05, 0.34, 0.1, 0.05, 0.018);
        q.flat(lerpColor(pale, ink, 0.16), -0.05, -0.035, 0.1, 0.07);
      }, turn);
    }
    // Stem and tip
    p.poly(deep(look, peel, 0.62), [[-0.86, 1.2], [-0.72, 1.26], [-0.7, 1.4], [-0.72, 1.5], [-0.86, 1.52]], 0);
    p.disc(deep(look, peel, 0.62), 0.8, 1.38, 0.06, 0.12);
  });
  if (kind === 2 || kind === 7) { // Wants out of the matter
    for (const s of [-1, 1]) {
      p.ball(pale, s * 0.13, 1.72, 0.075, 0.085, 0, 0.018);
      p.disc(ink, s * 0.13, kind === 2 ? 1.695 : 1.74, 0.04);
      p.line(ink, 0.03, [s * 0.21, kind === 2 ? 1.61 : 1.63], [s * 0.07, kind === 2 ? 1.57 : 1.66]);
    }
    if (kind === 2) p.disc(ink, 0, 1.87, 0.035, 0.045);
    else p.line(ink, 0.028, [-0.07, 1.87], [0.07, 1.86]);
  }
}

// scheme-mode: semantic — golds and greens are the bananas, warm tones the fur, all foregrounds the shirts
export const monkeyAndBananaTiles: PatternGenerator = {
  name: 'monkey-and-banana-tiles',
  displayName: 'Monkey and Banana Tiles',
  description:
    'Monkeys sit on bananas with crossed arms, fit together without a gap, and nobody will move first. Every second row looks the other way, one peel is open, and a banana with a face wants out of the matter.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const furTones = Math.round(getParam(options, paramDefs, 'furTones'));
    const bananaDesigns = Math.round(getParam(options, paramDefs, 'bananaDesigns'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.205, 44) * tileSize;
    const [slideX, slideY, first, second] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const shirts = deckOf(rand, 6);
    const peels = deckOf(rand, 8);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const { monkey, banana } = outlines(unit > 90 ? 8 : unit > 50 ? 5 : 3);
    const [monkeyShape, bananaShape] = [traceOf(monkey), traceOf(banana)];

    const few = fewHues(look);
    const strong = (n: number) => (few ? toned(look, look.brights[0], [0.66, 0.4, 0.82, 0.54][wrap(n, 4)]) : stock.pool[wrap(n, 7)]);
    const brown = (level: number, hue: number, plain: number) => (single || few ? lerpColor(ink, look.brights[0], plain) : lerpColor(near(look, hue, level), ink, 0.12));
    const furs = [brown(0.42, 26, 0.45), brown(0.6, 28, 0.62), lerpColor(ink, pale, 0.34), brown(0.5, 8, 0.3), lerpColor(ink, brown(0.4, 26, 0.6), 0.5), lerpColor(brown(0.72, 38, 0.75), pale, 0.2)];
    const ripe = few ? toned(look, look.brights[0], 0.9) : near(look, 48, 0.8);
    const green = few ? toned(look, look.brights[0], 0.74) : lerpColor(tone(110, 0.7, 0.7), ripe, 0.35);

    const [hx, hy] = [width / 2 / unit, height / 2 / unit];
    const [x0, y0] = [(slideX - 0.5) * ALONG, (slideY - 0.5) * DOWN];
    const start = [Math.floor(first * 70), Math.floor(second * 70)];
    const tiles: { x: number; y: number; row: number; col: number }[] = [];
    for (const row of repeats(y0, DOWN, hy, 2.3)) {
      const y = y0 + row * DOWN;
      if (y - 0.1 > hy || y + 2.3 < -hy) continue;
      const from = x0 + wrap(row, 2) * EDGE;
      for (const col of repeats(from, ALONG, hx, 1.05)) tiles.push({ x: from + col * ALONG, y, row, col });
    }
    for (const { x, y, row, col } of tiles) {
      const own = rolls(place(row, col), 3);
      const n = col * 2 + row * 3 + start[0];
      const m = col * 3 + row * 2 + start[1];
      pen.at(x, y, 1, (p) => {
        const fur = furs[wrap(col * 2 + row * 3 + start[1], 6) % furTones];
        const shirt = distinct(fur, [strong(n), strong(n + 1), strong(n + 3), pale, ink], 80);
        const kind = peels[wrap(m, 8) % bananaDesigns];
        const peel = wrap(m, 5) === 2 ? green : ripe;
        drawBanana(p, bananaShape, peel, kind, distinct(peel, [strong(m), strong(m + 2), ink], 90));
        drawMonkey(p, monkeyShape, {
          fur, shirt,
          skin: distinct(fur, [light(look, single || few ? fur : near(look, 24, 0.7), 0.62), pale, ink], 80),
          mark: distinct(shirt, [pale, strong(n + 2), ink], 90),
          extra: distinct(shirt, [strong(n + 4), stock.gold, pale, ink], 80),
        }, shirts[wrap(n, 6)], Math.floor(own[0] * 3), Math.floor(own[1] * 3));
      }, 0, wrap(row, 2) === 1);
    }
    // Clear dark joints round everybody
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(0.045, 1.4 / unit);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const { x, y, row } of tiles) for (const list of [monkey, banana]) {
      const way = wrap(row, 2) ? -1 : 1;
      list.forEach(([px, py], i) => (i ? ctx.lineTo(x + way * px, y + py) : ctx.moveTo(x + way * px, y + py)));
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
  },
};
