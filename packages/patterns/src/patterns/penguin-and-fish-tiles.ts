import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'penguinDesigns', label: 'Penguin Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'fishDesigns', label: 'Fish Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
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
// Penguins and diving fish stand by turns in columns, and every column is half a turn lower than the one before. Three free
// lines make both outlines: the border of two columns, the sole of the penguin and the mouth of the fish. So the flippers fit
// into the waists of the fish, and a beak goes between the feet and the tail of the next column.

/** x, y, and whether the line has a corner here */
type Knot = readonly [number, number, 1?];
/** From one column to the next, and half the height of a penguin with its fish */
const [ALONG, HALF] = [0.86, 1.1];
/** Right side of a penguin from its temple to its beak, on to its heel, and of the fish below it */
const FACE: readonly Knot[] = [[0.2, -0.62], [0.27, -0.555, 1], [0.45, -0.545], [0.6, -0.48]];
const FLANK: readonly Knot[] = [[0.6, -0.48], [0.46, -0.42], [0.31, -0.39, 1], [0.35, -0.3], [0.48, -0.29], [0.63, -0.36], [0.715, -0.31], [0.68, -0.18], [0.56, -0.06], [0.46, 0.03, 1], [0.5, 0.2], [0.49, 0.36], [0.52, 0.47], [0.57, 0.55]];
const SIDE: readonly Knot[] = [[0.57, 0.55, 1], [0.54, 0.66], [0.47, 0.77], [0.3, 0.84], [0.17, 0.9], [0.17, 0.97], [0.3, 1.06], [0.41, 1.2], [0.4, 1.36], [0.3, 1.5], [0.2, 1.58]];
/** From the left foot to the right one: the stub of a tail between them lies in the notch of the fish */
const SOLE: readonly Knot[] = [[-0.26, 0.62], [-0.2, 0.67], [-0.08, 0.67, 1], [0, 0.74], [0.08, 0.67, 1], [0.3, 0.66], [0.47, 0.63], [0.57, 0.55]];
/** Over the head, which is where the fish has its mouth */
const CROWN: readonly Knot[] = [[-0.29, -0.55], [-0.2, -0.68], [0, -0.745], [0.13, -0.71], [0.2, -0.62]];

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
  const [face, flank, side, sole, crown] = [FACE, FLANK, SIDE, SOLE, CROWN].map((knots) => trackOf(knots, steps));
  const moved = (track: readonly Dot[], dx: number, dy: number) => track.map(([x, y]): Dot => [x + dx, y + dy]);
  const turned = (track: readonly Dot[]) => [...track].reverse();
  return {
    // Up along the left side it is the border of the column before
    penguin: [...crown, ...face, ...flank, ...turned(sole), ...turned(moved(face, -ALONG, HALF)), ...turned(moved(side, -ALONG, -HALF))],
    fish: [...sole, ...side, ...turned(moved(crown, 0, HALF * 2)), ...turned(moved(flank, -ALONG, HALF))],
  };
}
const traceOf = (points: readonly Dot[]) => (ctx: Ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

// ── Penguins ─────────

interface Dress {
  coat: string;
  belly: string;
  mark: string;
  extra: string;
  beak: string;
}

function drawPenguin(p: Pen, shape: (c: Ctx) => void, { coat, belly, mark, extra, beak }: Dress, kind: number, mood: number) {
  const { look } = p;
  const { ink, pale } = look;
  p.form(coat, shape, 0);
  p.clip(shape, () => {
    const front: readonly Dot[] = [[0.1, -0.26], [0.34, -0.1], [0.44, 0.2], [0.38, 0.5], [0.12, 0.62], [-0.2, 0.52], [-0.28, 0.2], [-0.16, -0.12]];
    p.blob(belly, front, 0.02);
    p.clip((c) => traceSmooth(c, front), () => {
      if (kind === 1) for (const y of [-0.12, 0.08, 0.28, 0.48]) p.line(mark, 0.085, [-0.4, y], [0.1, y + 0.04], [0.6, y]);
      else if (kind === 2) for (let j = 0; j < 6; j++) for (let i = 0; i < 5; i++) p.disc((i + j) % 3 ? mark : extra, -0.3 + (i + (j % 2) / 2) * 0.19, -0.16 + j * 0.15, 0.045);
      else if (kind === 3) for (const [i, y] of [-0.06, 0.14, 0.34, 0.54].entries()) p.line(i % 2 ? extra : mark, 0.055, ...Array.from({ length: 11 }, (_, k): Dot => [-0.4 + k * 0.1, y + (k % 2) * 0.09]));
      else if (kind === 4) for (const [x, y, r] of [[0.02, 0.14, 0.14], [0.3, 0.34, 0.1], [-0.12, 0.4, 0.09]]) p.disc(mark, x, y, r);
      else if (kind === 5) for (let j = 0; j < 7; j++) for (let i = 0; i < 6; i++) if ((i + j) % 2) p.flat(mark, -0.34 + i * 0.15, -0.3 + j * 0.15, 0.15, 0.15);
    });
    // Feet
    for (const x of [-0.27, 0.32]) p.blob(beak, [[x - 0.17, 0.74], [x - 0.15, 0.61], [x - 0.01, 0.53], [x + 0.15, 0.58], [x + 0.18, 0.74]], 0.022);
    for (const x of [-0.31, -0.22, 0.28, 0.37]) p.line(deep(look, beak, 0.4), 0.018, [x, 0.6], [x, 0.7]);
    // Cheek, then what they wear for dinner
    p.blob(belly, [[-0.02, -0.36], [-0.08, -0.52], [0.06, -0.62], [0.22, -0.56], [0.34, -0.46], [0.24, -0.34]], 0);
    p.blob(beak, [[0.25, -0.6], [0.46, -0.58], [0.66, -0.48], [0.44, -0.4], [0.27, -0.36]], 0.02);
    p.line(deep(look, beak, 0.55), 0.018, [0.3, -0.47], [0.52, -0.478]);
    if (kind === 0 || kind === 2 || kind === 5) {
      p.limb(extra, [[-0.32, -0.3], [0, -0.24], [0.4, -0.32]], [0.065, 0.065, 0.065], 0.02);
      p.limb(extra, [[-0.08, -0.22], [-0.1, 0], [-0.05, 0.14]], [0.055, 0.065, 0.06], 0.02);
      for (const y of [-0.08, 0.04]) p.line(mark, 0.026, [-0.15, y], [-0.05, y]);
    } else if (kind === 6 || kind === 4) {
      p.poly(extra, [[0.1, -0.2], [0.19, -0.2], [0.24, 0.2], [0.15, 0.32], [0.06, 0.2]], 0.02);
      for (const y of [-0.06, 0.06, 0.18]) p.line(mark, 0.026, [0.09, y + 0.03], [0.21, y - 0.03]);
      p.ball(extra, 0.145, -0.235, 0.055, 0.045, 0, 0.02);
    } else bow(p, 0.13, -0.22, 1, extra);
    if (kind === 7) for (const y of [0, 0.16, 0.32]) p.disc(mark, 0.14, y, 0.034);
  });
  // Flippers
  for (const line of [[[0.34, -0.12], [0.5, -0.2]], [[-0.34, -0.06], [-0.52, -0.12]]] as const) p.line(light(look, coat, 0.3), 0.026, ...line);
  if (mood === 2) p.arc(distinct(belly, [ink, pale], 80), 0.026, 0.1, -0.5, 0.05, Math.PI + 0.2, TAU - 0.2);
  else {
    p.ball(pale, 0.1, -0.51, 0.06, 0.066, 0, 0.016);
    p.disc(ink, 0.118, -0.505, 0.036, 0.042);
    p.disc(pale, 0.13, -0.52, 0.012);
  }
  p.disc(lerpColor(belly, near(look, 6, 0.6), 0.5), 0.06, -0.4, 0.045, 0.03);
}

function bow(p: Pen, x: number, y: number, s: number, color: string) {
  for (const d of [-1, 1]) p.poly(color, [[x, y], [x + d * 0.14 * s, y - 0.075 * s], [x + d * 0.14 * s, y + 0.075 * s]], 0.02);
  p.ball(deep(p.look, color, 0.2), x, y, 0.036 * s, 0.04 * s, 0, 0.018);
}

/** A mouth that is too full to speak */
function mouthful(p: Pen, color: string) {
  const { look } = p;
  p.blob(color, [[0.36, -0.68], [0.45, -0.62], [0.5, -0.47], [0.44, -0.33], [0.36, -0.29], [0.33, -0.46]], 0.02);
  p.poly(color, [[0.37, -0.65], [0.26, -0.76], [0.46, -0.77]], 0.02);
  p.disc(look.pale, 0.41, -0.37, 0.026);
  p.disc(look.ink, 0.41, -0.365, 0.015);
}

// ── Fish, nose down ─────────

function drawFish(p: Pen, shape: (c: Ctx) => void, { coat, belly, mark, extra }: Dress, kind: number, mood: number, tie: string | null) {
  const { look } = p;
  const { ink, pale } = look;
  p.form(coat, shape, 0);
  p.clip(shape, () => {
    if (kind === 0) for (let j = 0; j < 4; j++) for (let i = 0; i < 6; i++) p.arc(mark, 0.026, -0.46 + (i + (j % 2) / 2) * 0.18, 0.96 + j * 0.095, 0.085, 0.1, Math.PI - 0.1); // Scales
    else if (kind === 1) for (const [i, y] of [0.98, 1.1, 1.22].entries()) p.line(i % 2 ? extra : mark, 0.06, [-0.6, y - 0.04], [0, y + 0.05], [0.6, y - 0.04]);
    else if (kind === 2) for (const [x, y, r] of [[-0.28, 1.14, 0.06], [-0.08, 1.02, 0.055], [0.02, 1.18, 0.07], [0.2, 1.06, 0.05], [0.3, 1.2, 0.05], [-0.17, 1.27, 0.035]]) p.disc(r > 0.055 ? extra : mark, x, y, r);
    else if (kind === 3) for (const x of [-0.32, -0.16, 0, 0.16, 0.32]) p.line(Math.abs(x) === 0.16 ? extra : mark, 0.05, [x, 0.9], [x, 1.3]);
    else if (kind === 4) for (const y of [1, 1.13, 1.26]) p.line(mark, 0.045, ...Array.from({ length: 12 }, (_, k): Dot => [-0.5 + k * 0.09, y + (k % 2) * 0.07]));
    else if (kind === 5) for (let j = 0; j < 4; j++) for (let i = 0; i < 8; i++) { if ((i + j) % 2) p.flat(mark, -0.48 + i * 0.12, 0.88 + j * 0.12, 0.12, 0.12); }
    else if (kind === 6) for (const [x, y] of [[-0.2, 1.12], [0.16, 1.08]]) { // Flowers
      for (let k = 0; k < 6; k++) p.disc(mark, ...polar(0.075, k * 1.047, x, y), 0.046);
      p.disc(extra, x, y, 0.038);
    } else { // One broad saddle
      p.flat(mark, -0.6, 1.0, 1.2, 0.2);
      p.flat(extra, -0.6, 1.07, 1.2, 0.05);
    }
    // Face
    p.blob(belly, [[-0.6, 1.4], [-0.3, 1.31], [0, 1.28], [0.3, 1.31], [0.6, 1.4], [0.3, 1.7], [-0.3, 1.7]], 0.02);
    // Fins, and the tail with its rays
    for (const s of [-1, 1]) p.blob(extra, [[s * 0.2, 1.25], [s * 0.34, 1.08], [s * 0.4, 1.14], [s * 0.36, 1.28]], 0.02);
    p.blob(extra, [[-0.6, 0.5], [0.6, 0.5], [0.62, 0.74], [0.2, 0.88], [0, 0.93], [-0.2, 0.88], [-0.62, 0.74]], 0.02);
    for (const x of [-0.36, -0.22, -0.08, 0.08, 0.22, 0.36]) p.line(deep(look, extra, 0.45), 0.024, [x * 0.45, 0.87], [x * 1.05, 0.72]);
  });
  const line = distinct(belly, [ink, pale], 90);
  for (const s of [-1, 1]) {
    p.ball(pale, s * 0.19, 1.4, 0.065, 0.065, 0, 0.016);
    p.disc(ink, s * 0.18 + 0.01, 1.41, 0.038);
    if (mood === 1) p.line(line, 0.026, [s * 0.1, 1.33], [s * 0.26, 1.31]);
  }
  if (mood !== 1) p.curve(line, 0.022, [[-0.07, 1.41], [0, 1.385], [0.07, 1.41]]);
  if (tie) bow(p, 0, 1.24, 1.15, tie);
}

// scheme-mode: semantic — the dark end dresses the penguins, foregrounds are the fish and the scarves
export const penguinAndFishTiles: PatternGenerator = {
  name: 'penguin-and-fish-tiles',
  displayName: 'Penguin and Fish Tiles',
  description:
    'Penguins in scarves and ties and fish that dive fit together without a gap. One with a full beak says nothing, one fish wears the bow tie, and in some rows they have changed clothes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const penguinDesigns = Math.round(getParam(options, paramDefs, 'penguinDesigns'));
    const fishDesigns = Math.round(getParam(options, paramDefs, 'fishDesigns'));
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 52) * tileSize;
    const [slideX, slideY, first, second] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const suits = deckOf(rand, 8);
    const skins = deckOf(rand, 8);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const { penguin, fish } = outlines(unit > 110 ? 8 : unit > 60 ? 5 : 3);
    const [penguinShape, fishShape] = [traceOf(penguin), traceOf(fish)];

    const few = fewHues(look);
    const strong = (n: number) => (few ? toned(look, look.brights[0], [0.7, 0.42, 0.84, 0.56][wrap(n, 4)]) : stock.pool[wrap(n, 7)]);
    const blacks = [light(look, ink, 0.09), few ? light(look, ink, 0.2) : lerpColor(ink, near(look, 220, 0.3), 0.6), few ? light(look, ink, 0.14) : lerpColor(ink, near(look, 280, 0.26), 0.55)];
    const beak = tone(32, 0.66, 0.66);

    const [hx, hy] = [width / 2 / unit, height / 2 / unit];
    const [x0, y0] = [(slideX - 0.5) * ALONG, (slideY - 0.5) * HALF * 2];
    const start = [Math.floor(first * 70), Math.floor(second * 70)];
    const tiles: { x: number; y: number; n: number; m: number; row: number; col: number }[] = [];
    for (const col of repeats(x0, ALONG, hx, 0.75)) {
      const from = y0 + wrap(col, 2) * HALF;
      for (const row of repeats(from, HALF * 2, hy, 1.65)) {
        const y = from + row * HALF * 2;
        const step = Math.floor(col / 2);
        if (y - 0.8 < hy && y + 1.7 > -hy) tiles.push({ x: x0 + col * ALONG, y, row, col, n: step * 3 + wrap(col, 2) * 5 + row * 2 + start[0], m: step * 2 + wrap(col, 2) * 3 + row * 3 + start[1] });
      }
    }
    for (const { x, y, n, m, row, col } of tiles) {
      const own = rolls(place(row, col), 3);
      const swapped = wrap(row * 2 + wrap(col, 2) + start[0], 5) === 0;
      pen.at(x, y, 1, (p) => {
        const black = blacks[wrap(n, 3)];
        const bright = strong(n);
        const coat = swapped ? strong(m + 4) : black;
        const belly = swapped ? light(look, coat, 0.55) : pale;
        drawPenguin(p, penguinShape, {
          coat, belly,
          mark: distinct(belly, [strong(n + 2), strong(n + 3), ink], 75),
          extra: distinct(belly, [bright, strong(n + 1), ink], 75),
          beak: distinct(belly, [beak, deep(look, beak, 0.3), ink], 50),
        }, swapped ? [2, 3, 1][wrap(n, 3)] % penguinDesigns : suits[wrap(n, 8) % penguinDesigns], own[0] < 0.25 ? 2 : 0);
        const skin = swapped ? black : strong(m);
        const face = swapped ? pale : light(look, skin, 0.5);
        const tie = swapped || wrap(m, 11) === 4;
        drawFish(p, fishShape, {
          coat: skin, belly: face, beak,
          mark: distinct(skin, [pale, strong(m + 3), ink], 95),
          extra: distinct(skin, [swapped ? pale : strong(m + 2), strong(m + 5), pale, ink], 60),
        }, swapped ? 7 : skins[wrap(m, 8) % fishDesigns], own[1] < 0.3 ? 1 : 0, tie ? distinct(skin, [stock.red, stock.gold, pale], 70) : null);
      });
    }
    // Clear dark joints round everybody
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(0.042, 1.4 / unit);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const { x, y } of tiles) for (const list of [penguin, fish]) {
      list.forEach(([px, py], i) => (i ? ctx.lineTo(x + px, y + py) : ctx.moveTo(x + px, y + py)));
      ctx.closePath();
    }
    ctx.stroke();
    for (const { x, y, n, m } of tiles) if (wrap(n + m, 7) === 2) pen.at(x, y, 1, (p) => mouthful(p, strong(n + 4)));
    ctx.restore();
  },
};
