import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peelSize', label: 'Peel Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spiralTurns', label: 'Turns of the Spirals', min: 1.5, max: 4, step: 0.25, defaultValue: 2.5 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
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

interface Fruit {
  /** Outside of the peel, its shade, and the pores */
  out: string;
  pore: string;
  /** The white inside */
  pith: string;
  flesh: string;
}

interface Ball {
  floor: string;
  slice: string;
  line: string;
  leaf: string;
  steel: string;
  wood: string;
  red: string;
  fruits: readonly Fruit[];
}

/** A place on the way of a peel: the middle of the band, half its width, and whether its outside looks at us */
type Turned = readonly [x: number, y: number, half: number, front: boolean];

/** A peel that winds around an upright axis at x = 0 */
function winding(turns: number, from: number, to: number, width: number, radius: (t: number) => number, start = 0, slide: (t: number) => number = () => 0): Turned[] {
  const steps = Math.max(20, Math.round(turns * 28));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const a = start + turns * TAU * t;
    const r = radius(t);
    const taper = Math.min(1, 0.45 + t * 7, 0.12 + (1 - t) * 4);
    return [Math.cos(a) * r + slide(t), mix(from, to, t) + Math.sin(a) * r * 0.3, (width / 2) * taper * (0.86 + 0.14 * Math.sin(a)), Math.sin(a) >= 0] as const;
  });
}

/** Draws the far or the near parts of a peel. The near ones show the bright outside. */
function band(pen: Pen, fruit: Fruit, way: readonly Turned[], near: boolean, pores: boolean) {
  const { look } = pen;
  for (let i = 0; i < way.length - 1; ) {
    if (way[i + 1][3] !== near) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < way.length - 1 && way[j + 1][3] === near) j++;
    const part = way.slice(Math.max(0, i - (near ? 0 : 1)), Math.min(way.length, j + (near ? 1 : 2)));
    const trace = (k: number) => (c: Ctx) => {
      part.forEach(([x, y, h]) => c.lineTo(x, y - h * k));
      [...part].reverse().forEach(([x, y, h]) => c.lineTo(x, y + h * k));
      c.closePath();
    };
    pen.form(fruit.pith, trace(1), 0.045, deep(look, fruit.out, 0.72));
    pen.form(near ? fruit.out : lerpColor(fruit.pith, fruit.out, 0.3), trace(0.72), 0);
    if (near && pores) for (let k = 1; k < part.length - 1; k += 2) {
      const [x, y, h] = part[k];
      pen.disc(fruit.pore, x, y + (k % 4 === 1 ? 0.28 : -0.26) * h, 0.017, 0.013);
    }
    i = j;
  }
}

type Feel = 'happy' | 'bliss' | 'sing' | 'shy' | 'proud';

function fruitFace(pen: Pen, fruit: Fruit, ball: Ball, feel: Feel, size = 1) {
  const { look } = pen;
  pen.at(0, 0, size, (p) => {
    const line = distinct(fruit.flesh, [ball.line, look.pale], 90);
    for (const s of [-1, 1]) {
      if (feel === 'bliss') p.arc(line, 0.035, s * 0.14, -0.05, 0.055, 0.1, Math.PI - 0.1);
      else if (feel === 'proud') p.arc(line, 0.035, s * 0.14, -0.02, 0.055, Math.PI + 0.1, TAU - 0.1);
      else p.disc(line, s * 0.14 + (feel === 'shy' ? 0.02 : 0), -0.04 + (feel === 'shy' ? 0.02 : 0), 0.032, 0.045);
      p.disc(lerpColor(fruit.flesh, ball.red, 0.42), s * 0.23, 0.05, 0.05, 0.034);
    }
    if (feel === 'sing') p.disc(line, 0, 0.1, 0.045, 0.06);
    else if (feel === 'shy') p.line(line, 0.03, [-0.03, 0.08], [0.03, 0.09]);
    else p.form(line, (c) => {
      c.moveTo(-0.09, 0.05);
      c.quadraticCurveTo(0, 0.08, 0.09, 0.05);
      c.quadraticCurveTo(0, 0.2, -0.09, 0.05);
    }, 0);
  });
}

/** The peeled fruit: segments, a face, and a last cap of peel as a hat */
function fruitBody(pen: Pen, fruit: Fruit, ball: Ball, feel: Feel, cap = true, oval = 1) {
  pen.ball(fruit.flesh, 0, 0, 0.4 * oval, 0.39);
  const seam = lerpColor(fruit.flesh, fruit.pith, 0.65);
  for (const s of [-1, 1]) for (const k of [0.36, 0.78]) pen.curve(seam, 0.026, [[0, -0.37], [s * 0.4 * k * oval, -0.1], [s * 0.4 * k * oval, 0.14], [0, 0.37]]);
  pen.disc(fruit.flesh, 0, 0.0, 0.27 * oval, 0.17);
  fruitFace(pen, fruit, ball, feel);
  if (cap) {
    pen.form(fruit.pith, (c) => {
      c.moveTo(-0.29 * oval, -0.27);
      c.bezierCurveTo(-0.2, -0.52, 0.2, -0.52, 0.29 * oval, -0.27);
      c.quadraticCurveTo(0, -0.15, -0.29 * oval, -0.27);
    });
    pen.form(fruit.out, (c) => {
      c.moveTo(-0.27 * oval, -0.3);
      c.bezierCurveTo(-0.2, -0.51, 0.2, -0.51, 0.27 * oval, -0.3);
      c.quadraticCurveTo(0, -0.19, -0.27 * oval, -0.3);
    }, 0);
    pen.blob(ball.leaf, [[0.0, -0.44], [0.12, -0.6], [0.32, -0.6], [0.2, -0.46]], 0.024);
  }
}

function limbOf(pen: Pen, color: string, from: Dot, to: Dot, bend: number, foot: string | null) {
  pen.limb(color, [from, elbow(from, to, Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.56, Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.56, bend), to], [0.035, 0.032, 0.03], 0.024);
  if (foot) pen.ball(foot, to[0] + 0.03 * Math.sign(to[0] || 1), to[1] + 0.01, 0.085, 0.05, 0, 0.024);
  else pen.ball(color, to[0], to[1], 0.05, 0.05, 0, 0.024);
}

type Dance = (pen: Pen, ball: Ball, fruit: Fruit, other: Fruit, turns: number, roll: number, pores: boolean) => void;
const FEELS: readonly Feel[] = ['happy', 'bliss', 'sing', 'proud'];

const DANCES: readonly Dance[] = [
  // The peel swings as a skirt
  (pen, ball, fruit, _other, turns, roll, pores) => {
    const way = winding(turns, -0.18, 0.44, 0.25, (t) => 0.42 + t ** 1.3 * 0.62, 0.4 + roll, (t) => Math.sin(t * 5) * 0.05);
    band(pen, fruit, way, false, pores);
    limbOf(pen, ball.line, [-0.1, 0.1], [-0.22, 0.86], 1, ball.red);
    limbOf(pen, ball.line, [0.12, 0.1], [0.34, 0.78], -1, ball.red);
    pen.at(0, -0.28, 1, (p) => fruitBody(p, fruit, ball, pick(FEELS, roll)));
    band(pen, fruit, way, true, pores);
    limbOf(pen, ball.line, [-0.38, -0.26], [-0.72, -0.62], 1, null);
    limbOf(pen, ball.line, [0.38, -0.26], [0.74, -0.52], -1, null);
  },
  // A ribbon in the air
  (pen, ball, fruit, _other, turns, roll, pores) => {
    limbOf(pen, ball.line, [-0.12, 0.3], [-0.42, 0.78], 1, ball.leaf);
    limbOf(pen, ball.line, [0.14, 0.3], [0.2, 0.86], -1, ball.leaf);
    pen.at(0, 0.02, 1, (p) => fruitBody(p, fruit, ball, pick(FEELS, 1 - roll), true, 1.06), -0.12);
    limbOf(pen, ball.line, [-0.4, 0.02], [-0.66, 0.24], -1, null);
    pen.at(0.56, -0.44, 1, (p) => {
      const way = winding(turns + 1, 0, -1.9, 0.21, (t) => 0.1 + Math.sin(t * 2.6) * 0.3, 1.2);
      band(p, fruit, way, false, pores);
      band(p, fruit, way, true, pores);
    }, -1.2 - roll * 0.3);
    limbOf(pen, ball.line, [0.4, 0.0], [0.56, -0.44], 1, null);
  },
  // The bow
  (pen, ball, fruit, _other, turns, roll, pores) => {
    limbOf(pen, ball.line, [0.06, 0.3], [0.12, 0.86], -1, ball.red);
    limbOf(pen, ball.line, [-0.1, 0.3], [-0.3, 0.84], 1, ball.red);
    pen.at(-0.3, -0.02, 1, (p) => {
      const way = winding(turns + 0.5, 0, 1.5, 0.23, (t) => 0.16 + t * 0.28, 2.2);
      band(p, fruit, way, false, pores);
      band(p, fruit, way, true, pores);
    }, 1.9);
    pen.at(0.1, -0.0, 1, (p) => fruitBody(p, fruit, ball, 'bliss'), 0.62 + roll * 0.1);
    limbOf(pen, ball.line, [0.38, 0.22], [0.3, 0.52], -1, null);
    limbOf(pen, ball.line, [-0.26, -0.14], [-0.6, -0.44], 1, null);
  },
  // Two have been twisted together and do not mind
  (pen, ball, fruit, other, turns, roll, pores) => {
    const waltz = (s: number) => winding(turns * 0.7, -0.08, 0.54, 0.17, (t) => 0.72 + t * 0.14, s > 0 ? 0 : Math.PI);
    for (const [f, s] of [[fruit, 1], [other, -1]] as const) band(pen, f, waltz(s), false, pores);
    for (const [f, s] of [[other, -1], [fruit, 1]] as const) {
      limbOf(pen, ball.line, [s * 0.42, 0.1], [s * 0.56, 0.86], s, s > 0 ? ball.red : ball.leaf);
      limbOf(pen, ball.line, [s * 0.28, 0.1], [s * 0.2, 0.84], -s, s > 0 ? ball.red : ball.leaf);
      pen.at(s * 0.36, -0.24 + s * 0.03, 0.9, (p) => fruitBody(p, f, ball, s > 0 ? 'bliss' : pick(FEELS, roll)), -s * 0.12);
      band(pen, f, waltz(s), true, pores);
    }
    limbOf(pen, ball.line, [-0.68, -0.22], [-0.86, -0.6], 1, null);
    limbOf(pen, ball.line, [0.68, -0.2], [0.88, -0.56], -1, null);
  },
  // Head over heels
  (pen, ball, fruit, _other, turns, roll, pores) => {
    const way = winding(turns, 0.0, -0.62, 0.24, (t) => 0.42 + t * 0.4, roll * 2);
    band(pen, fruit, way, false, pores);
    limbOf(pen, ball.line, [-0.12, -0.1], [-0.42, -0.8], 1, ball.leaf);
    limbOf(pen, ball.line, [0.12, -0.1], [0.36, -0.86], -1, ball.leaf);
    pen.at(0, 0.24, 1, (p) => fruitBody(p, fruit, ball, 'happy'), Math.PI + 0.1);
    band(pen, fruit, way, true, pores);
    limbOf(pen, ball.line, [-0.3, 0.46], [-0.4, 0.88], 1, null);
    limbOf(pen, ball.line, [0.3, 0.46], [0.42, 0.88], -1, null);
  },
];

/** The knife has done its work and plays the violin now */
function fiddler(pen: Pen, ball: Ball, fruit: Fruit) {
  const { look } = pen;
  for (const s of [-1, 1]) limbOf(pen, ball.line, [s * 0.08, 0.36], [s * 0.18, 0.88], s, ball.line);
  pen.form(ball.steel, (c) => {
    c.moveTo(-0.17, 0.02);
    c.lineTo(-0.17, -0.62);
    c.quadraticCurveTo(-0.12, -1.0, 0.18, -1.08);
    c.lineTo(0.18, 0.02);
    c.closePath();
  });
  pen.facet(light(look, ball.steel, 0.5), [0.08, -1.02], [0.18, -1.08], [0.18, 0.02], [0.08, 0.02]);
  pen.box(ball.wood, -0.17, 0, 0.35, 0.48, [0.03, 0.03, 0.14, 0.14]);
  for (const y of [0.14, 0.32]) pen.disc(light(look, ball.wood, 0.6), 0, y, 0.035);
  const line = distinct(ball.steel, [ball.line, look.pale], 90);
  for (const s of [-1, 1]) pen.arc(line, 0.032, s * 0.08 - 0.01, -0.5, 0.045, 0.1, Math.PI - 0.1);
  pen.arc(line, 0.03, -0.01, -0.42, 0.06, 0.3, Math.PI - 0.3);
  limbOf(pen, ball.line, [-0.15, -0.12], [-0.56, -0.36], 1, null);
  pen.at(-0.32, -0.3, 1, (p) => {
    p.line(ball.line, 0.05, [-0.3, 0], [0.1, 0]);
    p.blob(fruit.out, [[0.32, 0], [0.26, 0.14], [0.12, 0.09], [0.0, 0.15], [-0.08, 0], [0.0, -0.15], [0.12, -0.09], [0.26, -0.14]]);
    p.line(look.pale, 0.016, [-0.26, 0], [0.26, 0]);
  }, 0.3);
  limbOf(pen, ball.line, [0.16, -0.12], [0.24, -0.42], -1, null);
  pen.line(ball.wood, 0.035, [0.32, -0.36], [-0.42, -0.62]);
}

/** Still too shy to undress */
function mandarin(pen: Pen, ball: Ball, fruit: Fruit) {
  const { look } = pen;
  for (const s of [-1, 1]) limbOf(pen, ball.line, [s * 0.1, 0.5], [s * 0.12, 0.88], 0, ball.red);
  pen.at(0, 0.22, 1, (p) => {
    p.ball(fruit.out, 0, 0, 0.47, 0.39);
    p.disc(light(look, fruit.out, 0.25), -0.2, -0.2, 0.1, 0.06, -0.5);
    for (const [x, y] of [[-0.34, 0.08], [0.32, 0.12], [0.26, -0.2], [-0.24, 0.24], [0.14, 0.28], [-0.06, -0.26], [0.36, -0.06]]) p.disc(fruit.pore, x, y, 0.02);
    p.blob(ball.leaf, [[0.0, -0.36], [0.14, -0.54], [0.36, -0.5], [0.2, -0.38]], 0.024);
    p.line(ball.leaf, 0.05, [0, -0.36], [-0.02, -0.46]);
    fruitFace(p, { ...fruit, flesh: fruit.out }, ball, 'shy', 1.15);
    // One button is enough
    p.line(fruit.pore, 0.022, [0, 0.2], [0, 0.38]);
    for (const y of [0.24, 0.33]) p.disc(look.pale, 0, y, 0.026);
  });
  limbOf(pen, ball.line, [-0.42, 0.24], [-0.14, 0.38], -1, null);
  limbOf(pen, ball.line, [0.42, 0.24], [0.14, 0.38], 1, null);
}

const WIDE = 2.1;
const HIGH = 1.96;

// scheme-mode: semantic — bg tints the dance floor, the fruits look for orange, yellow, green and pink
export const orangePeelDancers: PatternGenerator = {
  name: 'orange-peel-dancers',
  displayName: 'Orange Peel Dancers',
  description:
    'The orange took off its coat in one piece and it has been dancing since: spiral peels swing as skirts and ribbons, one bows, two are twisted together, a knife plays the violin, and a mandarin is still too shy to undress.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const peelSize = getParam(options, paramDefs, 'peelSize');
    const spiralTurns = getParam(options, paramDefs, 'spiralTurns');
    const dancers = getParam(options, paramDefs, 'dancers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.186, 46);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const danceDeck = deckOf(rand, DANCES.length);

    const floor = night ? lerpColor(tone(260, 0.2, 0.16), bg, 0.4) : lerpColor(tone(205, 0.72, 0.8), bg, 0.3);
    const line = night ? lerpColor(tone(230, 0.62, 0.66), pale, 0.3) : lerpColor(tone(250, 0.18, 0.12), ink, 0.4);
    // Few palettes hold an orange, so it is mixed from red and yellow
    const orange = lerpColor(tone(8, 0.56, 0.5), tone(46, 0.76, 0.56), 0.5);
    const rind = (out: string): Fruit => ({ out, pore: deep(look, out, 0.28), pith: lerpColor(pale, out, 0.1), flesh: lerpColor(out, pale, 0.45) });
    const fruit = (hue: number, level: number, plain: number): Fruit => rind(tone(hue, level, plain));
    const ball: Ball = {
      floor,
      slice: night ? light(look, floor, 0.07) : light(look, floor, 0.36),
      line,
      leaf: tone(140, 0.48, 0.42),
      steel: lerpColor(tone(210, 0.72, 0.74), pale, 0.4),
      wood: tone(20, 0.4, 0.34),
      red: tone(4, 0.5, 0.44),
      fruits: [rind(orange), fruit(48, 0.82, 0.8), rind(light(look, orange, 0.14)), fruit(100, 0.62, 0.4), fruit(350, 0.6, 0.64)],
    };
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);
    pen.flat(floor, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const start = Math.floor(first * 60);
    const spots = repeats(offY, HIGH, hy, 1.2).flatMap((row) => {
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      return repeats(shift, WIDE, hx, 1.4).map((col) => {
        const own = rolls(place(row, col), 7);
        return { row, col, own, x: shift + col * WIDE + (own[0] - 0.5) * 0.16, y: offY + row * HIGH + (own[1] - 0.5) * 0.2, n: col * 2 + row * 3 + start };
      });
    });
    // The floor is laid with large pale slices
    for (const { x, y } of spots) {
      pen.arc(ball.slice, 0.09, x, y + 0.1, 0.98, 0, TAU);
      for (let i = 0; i < 9; i++) pen.at(x, y + 0.1, 1, (p) => p.blob(ball.slice, [[0.14, 0], [0.74, -0.2], [0.86, 0], [0.74, 0.2]], 0), (i / 9) * TAU);
    }
    // Pips, leaves and slices between the dancers
    for (const { x, y, own, n } of spots) {
      const [px, py] = [x + WIDE * 0.5 + (own[2] - 0.5) * 0.2, y + 0.24 + (own[3] - 0.5) * 0.3];
      const f = ball.fruits[wrap(n, 5)];
      if (n % 3 === 0) pen.at(px, py, 0.26, (p) => {
        p.form(f.out, (c) => c.arc(0, 0, 1, 0, Math.PI), 0.08);
        p.form(f.pith, (c) => c.arc(0, 0, 0.84, 0, Math.PI), 0);
        for (let i = 0; i < 4; i++) p.facet(f.out, polar(0.12, (i + 0.5) * 0.785), polar(0.72, i * 0.785 + 0.12), polar(0.72, (i + 1) * 0.785 - 0.12));
      }, own[4] * 6);
      else for (let i = 0; i < 3; i++) pen.at(...polar(0.16, i * 2.1 + own[4] * 6, px, py), 0.075, (p) => p.blob(n % 3 === 1 ? lerpColor(f.pith, f.out, 0.35) : ball.leaf, [[0, -1], [0.55, 0.2], [0, 0.7], [-0.55, 0.2]], 0.16), i * 2 + own[5] * 6);
    }
    for (const { x, y, own, n, row, col } of spots) {
      if (!see(x, y, 1.5)) continue;
      const f = ball.fruits[wrap(n + Math.floor(own[2] * 2), 5)];
      const g = ball.fruits[wrap(n + 2, 5)];
      const pores = unit > 52;
      pen.disc(deep(look, floor, night ? 0.4 : 0.16), x, y + 0.92, 0.6, 0.09);
      const special = wrap(col + row * 3 + start, 7);
      const mirror = own[5] < 0.5;
      if (special === 2) pen.at(x, y, 0.98, (p) => fiddler(p, ball, f), 0.06, mirror);
      else if (special === 5 || own[6] > dancers) pen.at(x, y, 0.92, (p) => mandarin(p, ball, ball.fruits[special === 5 ? 0 : wrap(n, 5)]), 0, mirror);
      else pen.at(x, y, 1.06 * peelSize, (p) => DANCES[dealt(danceDeck, n)](p, ball, f, g, spiralTurns, own[4], pores), (own[3] - 0.5) * 0.16, mirror);
    }
    ctx.restore();
  },
};
