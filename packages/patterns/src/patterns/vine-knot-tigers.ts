import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vineSize', label: 'Vine Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tigers', label: 'Tigers', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'leafKinds', label: 'Leaf Kinds', min: 1, max: 6, step: 1, defaultValue: 5 },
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

interface Tones {
  /** A colour near a hue at a brightness from ink (0) to pale (1) */
  tone: (hue: number, level: number) => string;
  /** Grey steps between ink and pale */
  by: (level: number) => string;
  line: string;
  white: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  return {
    tone: (hue, level) => (single ? by(level) : near(look, hue, level)),
    by,
    line: single ? ink : lerpColor(ink, near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
  };
}

type Trace = (ctx: Ctx) => void;
type Box = readonly [number, number, number, number];
type Beast = 'cat' | 'lion' | 'tiger' | 'bear' | 'mouse' | 'rabbit' | 'dog' | 'fox' | 'pig' | 'goat' | 'sheep' | 'monkey' | 'giraffe' | 'yak' | 'zebra' | 'donkey';

interface Hide {
  base: string;
  mark: string;
  belly: string;
  pink: string;
}

type Feel = 'awake' | 'happy' | 'sleep' | 'cross' | 'gape';

interface Build {
  ear: 'point' | 'round' | 'long' | 'side' | 'flop';
  big?: number;
  face?: 'long';
  nose?: 'snout';
}

const BUILDS: Record<Beast, Build> = {
  cat: { ear: 'point' },
  lion: { ear: 'round' },
  tiger: { ear: 'round' },
  bear: { ear: 'round' },
  mouse: { ear: 'round', big: 1.7 },
  rabbit: { ear: 'long' },
  dog: { ear: 'flop' },
  fox: { ear: 'point', big: 1.15 },
  pig: { ear: 'point', big: 0.8, nose: 'snout' },
  goat: { ear: 'side', face: 'long' },
  sheep: { ear: 'side', face: 'long' },
  monkey: { ear: 'round' },
  giraffe: { ear: 'side', face: 'long' },
  yak: { ear: 'side', face: 'long' },
  zebra: { ear: 'point', big: 0.9, face: 'long' },
  donkey: { ear: 'long', big: 0.85, face: 'long' },
};

/** Seen from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, { base, mark, belly, pink }: Hide, feel: Feel) {
  const { look } = pen;
  const { ear, big = 1, face, nose } = BUILDS[kind];
  const long = face === 'long';
  const wide = long ? 0.74 : 1;
  if (kind === 'lion') for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, 0, 0.04), 0.42);
  if (kind === 'sheep') for (let i = 0; i < 9; i++) pen.ball(belly, ...polar(0.82, Math.PI * (0.9 + i * 0.15), 0, -0.2), 0.36);
  for (const s of [-1, 1]) {
    if (kind === 'goat') pen.limb(belly, [[s * 0.28, -0.7], [s * 0.5, -1.35], [s * 1.02, -1.6]], [0.2, 0.15, 0.05]);
    if (kind === 'yak') pen.limb(belly, [[s * 0.5, -0.72], [s * 1.25, -0.8], [s * 1.5, -1.4], [s * 1.25, -1.75]], [0.2, 0.18, 0.12, 0.04]);
    if (kind === 'giraffe') {
      pen.limb(base, [[s * 0.28, -0.7], [s * 0.34, -1.4]], [0.12, 0.1]);
      pen.ball(mark, s * 0.34, -1.45, 0.17);
    }
    if (ear === 'point') {
      pen.poly(kind === 'pig' ? pink : base, [[s * 0.16 * wide, -0.7], [s * 0.8 * wide * big, -0.95 - 0.5 * big], [s * 1 * wide, -0.2]]);
      pen.facet(kind === 'pig' ? base : pink, [s * 0.42 * wide, -0.76], [s * 0.74 * wide * big, -0.75 - 0.4 * big], [s * 0.82 * wide, -0.5]);
    } else if (ear === 'round') {
      pen.ball(base, s * 0.76 * (big > 1 ? 1.15 : 1), -0.72, 0.38 * big);
      pen.disc(pink, s * 0.76 * (big > 1 ? 1.15 : 1), -0.7, 0.22 * big);
    } else if (ear === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.46, -1.4 * big], [s * 0.62, -2.1 * big]], [0.2, 0.28, 0.12]);
      pen.limb(pink, [[s * 0.4, -0.8], [s * 0.47, -1.4 * big], [s * 0.6, -1.95 * big]], [0.08, 0.14, 0.05], 0);
    } else if (ear === 'side') {
      pen.limb(base, [[s * 0.6, -0.46], [s * 1.02, -0.42], [s * 1.36, -0.2]], [0.13, 0.22, 0.07]);
      pen.limb(pink, [[s * 0.8, -0.42], [s * 1.2, -0.28]], [0.09, 0.05], 0);
    }
  }
  const skull: Dot[] = long
    ? [[0, -0.92], [0.5, -0.8], [0.74, -0.3], [0.56, 0.3], [0.5, 0.86], [0, 1.08], [-0.5, 0.86], [-0.56, 0.3], [-0.74, -0.3], [-0.5, -0.8]]
    : [[0, -0.9], [0.62, -0.76], [1.02, -0.18], [1.02, 0.28], [0.68, 0.76], [0, 0.92], [-0.68, 0.76], [-1.02, 0.28], [-1.02, -0.18], [-0.62, -0.76]];
  const trace: Trace = (c) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tiger') {
      for (const x of [-0.34, 0, 0.34]) pen.limb(mark, [[x * 1.2, -1], [x * 0.7, -0.36]], [0.13, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.02, 0.36]) pen.limb(mark, [[s * 1.12, y - 0.06], [s * 0.66, y + 0.06]], [0.12, 0.03], 0);
    }
    if (kind === 'zebra') for (const y of [-0.8, -0.46, -0.12]) for (const s of [-1, 1]) pen.limb(mark, [[s * 0.9, y - 0.16], [s * 0.12, y + 0.08]], [0.11, 0.03], 0);
    if (kind === 'giraffe') for (const [x, y] of [[-0.5, -0.5], [0.46, -0.6], [0, -0.7], [-0.6, 0.02], [0.6, 0]]) pen.disc(mark, x, y, 0.19, 0.16);
    if (kind === 'monkey') {
      for (const s of [-1, 1]) pen.disc(belly, s * 0.32, -0.1, 0.42, 0.44);
      pen.disc(belly, 0, 0.42, 0.7, 0.48);
    }
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(belly, s * 0.7, 0.6, 0.62, 0.52, s * -0.5);
    if (kind === 'dog') pen.disc(mark, 0.5, -0.26, 0.5, 0.62);
    if (long) pen.disc(kind === 'zebra' ? mark : belly, 0, 0.86, 0.62, 0.42);
  });
  if (ear === 'flop') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.56, -0.8], [s * 1.02, -0.62], [s * 1.26, 0.24], [s * 1, 0.5], [s * 0.78, 0]]);
  if (kind === 'yak') for (const x of [-0.36, 0, 0.36]) pen.limb(mark, [[x * 0.5, -0.95], [x, -0.5], [x * 1.15, -0.12]], [0.18, 0.2, 0.05], 0.04);
  if (kind === 'sheep') for (const x of [-0.34, 0.02, 0.36]) pen.ball(belly, x, -0.78, 0.3);
  // Eyes
  const under = kind === 'monkey' ? belly : base;
  const dark = distinct(under, [look.ink, look.pale], 95);
  const [ex, ey] = long ? [0.36, -0.08] : [0.42, -0.06];
  for (const s of [-1, 1]) {
    const [x, y] = [s * ex, ey];
    if (feel === 'sleep' || feel === 'happy') pen.arc(dark, 0.11, x, y + (feel === 'happy' ? 0.1 : -0.08), 0.18, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(dark, x, y, 0.135, 0.18);
      pen.disc(distinct(dark, [look.pale, look.ink], 95), x - 0.04, y - 0.07, 0.045);
      if (feel === 'cross') pen.line(dark, 0.1, [s * (ex - 0.2), ey - 0.2], [s * (ex + 0.2), ey - 0.36]);
    }
  }
  // Nose and mouth
  if (nose === 'snout') {
    pen.ball(pink, 0, 0.34, 0.42, 0.3, 0, 0.06);
    const hole = distinct(pink, [look.ink, look.pale], 95);
    for (const s of [-1, 1]) pen.disc(hole, s * 0.15, 0.34, 0.06, 0.1);
    pen.arc(dark, 0.08, 0, 0.48, 0.32, 0.25 * Math.PI, 0.75 * Math.PI);
    return;
  }
  if (long) {
    const hole = distinct(kind === 'zebra' ? mark : belly, [look.ink, look.pale], 95);
    for (const s of [-1, 1]) pen.disc(hole, s * 0.18, 0.7, 0.06, 0.08);
    if (feel === 'gape') pen.disc(hole, 0, 0.96, 0.16, 0.12);
    else pen.arc(hole, 0.07, 0, 0.72, 0.24, 0.25 * Math.PI, 0.75 * Math.PI);
    return;
  }
  const lips = kind === 'monkey' || kind === 'fox' ? belly : kind === 'rabbit' || kind === 'mouse' ? base : belly;
  if (kind !== 'monkey') for (const s of [-1, 1]) pen.disc(lips, s * 0.2, 0.4, 0.31, 0.27);
  const lip = distinct(lips, [look.ink, look.pale], 95);
  if (feel === 'gape') pen.disc(lip, 0, 0.6, 0.2, 0.2);
  else pen.curve(lip, 0.075, [[-0.28, 0.46], [-0.13, 0.56], [0, 0.4], [0.13, 0.56], [0.28, 0.46]]);
  pen.disc(kind === 'bear' || kind === 'dog' || kind === 'fox' ? lip : pink, 0, 0.24, 0.18, 0.13);
  if (kind === 'cat' || kind === 'tiger' || kind === 'lion' || kind === 'mouse') for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.52, 0.42 + k * 0.07], [s * 1.12, 0.4 + k * 0.17]);
}

/** Marks of the coat inside the outline of a body */
function coatMarks(pen: Pen, kind: Beast, { mark, belly }: Hide, trace: Trace, [x0, y0, x1, y1]: Box) {
  const [w, h] = [x1 - x0, y1 - y0];
  pen.clip(trace, () => {
    if (kind === 'tiger' || kind === 'zebra') for (let i = 0; i < 6; i++) {
      const x = x0 + (i + 0.5) * (w / 6);
      pen.limb(mark, [[x, y0 - h * 0.1], [x + w * 0.02, y0 + h * 0.3], [x - w * 0.02, y0 + h * 0.62]], [w * 0.045, w * 0.032, w * 0.006], 0);
      pen.limb(mark, [[x + w * 0.08, y1 + h * 0.06], [x + w * 0.09, y0 + h * 0.62]], [w * 0.035, w * 0.006], 0);
    }
    if (kind === 'giraffe') for (let i = 0; i < 12; i++) pen.disc(mark, x0 + w * (0.08 + (i % 4) * 0.28 + (Math.floor(i / 4) % 2) * 0.13), y0 + h * (0.14 + Math.floor(i / 4) * 0.34), w * 0.095, h * 0.13, i);
    if (kind === 'dog') pen.disc(mark, x0 + w * 0.7, y0 + h * 0.2, w * 0.24, h * 0.36);
    if (kind === 'goat') pen.disc(belly, x0 + w * 0.3, y1, w * 0.3, h * 0.3);
  });
}

/** Sits on y = 0 and looks at us; about one unit high */
function beastSits(pen: Pen, kind: Beast, hide: Hide, feel: Feel, paws?: readonly [Dot, Dot], tilt = 0) {
  const { base, mark, belly } = hide;
  if (kind === 'sheep') for (const [x, y, r] of [[-0.2, -0.2, 0.2], [0.2, -0.2, 0.2], [0, -0.14, 0.2], [-0.16, -0.44, 0.17], [0.16, -0.44, 0.17], [0, -0.5, 0.16]]) pen.ball(belly, x, y, r);
  else if (kind !== 'rabbit' && kind !== 'bear' && kind !== 'goat' && kind !== 'pig') {
    const tip = kind === 'lion' || kind === 'fox' ? (kind === 'fox' ? belly : mark) : base;
    const fat = kind === 'fox' ? 1.8 : kind === 'mouse' ? 0.5 : 1;
    pen.limb(base, [[0.18, -0.07], [0.42, -0.06], [0.52, -0.24], [0.46, -0.44]], [0.05 * fat, 0.055 * fat, 0.05 * fat, 0.036 * fat]);
    if (tip !== base) pen.ball(tip, 0.46, -0.45, 0.07);
  }
  for (const s of [-1, 1]) pen.ball(base, s * 0.21, -0.08, 0.13, 0.09);
  const body: Dot[] = [[-0.14, -0.62], [0.14, -0.62], [0.27, -0.26], [0.26, -0.02], [0, 0.02], [-0.26, -0.02], [-0.27, -0.26]];
  const trace: Trace = (c) => traceSmooth(c, body);
  if (kind !== 'sheep') {
    pen.form(base, trace);
    pen.clip(trace, () => pen.disc(lerpColor(base, belly, 0.7), 0, -0.2, 0.15, 0.24));
    if (kind !== 'goat') coatMarks(pen, kind, hide, trace, [-0.28, -0.6, 0.28, 0]);
  }
  for (const [i, s] of [-1, 1].entries()) {
    const to = paws?.[i] ?? [s * 0.09, -0.03];
    const from: Dot = [s * 0.15, -0.5];
    pen.limb(base, paws ? [from, elbow(from, to, 0.2, 0.2, -s), to] : [[s * 0.13, -0.42], to], paws ? [0.07, 0.055, 0.05] : [0.07, 0.055]);
    pen.ball(kind === 'goat' || kind === 'pig' ? mark : base, to[0], to[1], 0.062, 0.05);
  }
  pen.at(Math.sin(tilt) * 0.2, -0.76, kind === 'mouse' ? 0.24 : 0.265, (p) => beastHead(p, kind, hide, feel), tilt, false, 0.095);
}

interface Plume {
  body: string;
  wing: string;
  belly: string;
  beak: string;
}

type Bird = 'parrot' | 'goose' | 'crow' | 'hen' | 'pecker';

/** Looks to the left, feet at (0, 0), about one unit high */
function birdStands(pen: Pen, kind: Bird, { body, wing, belly, beak }: Plume, open = false, legs = 0.12) {
  const { look } = pen;
  const dark = distinct(body, [look.ink, look.pale], 95);
  const y = -legs;
  const tall = kind === 'goose' ? 0.3 : 0;
  for (const x of [-0.05, 0.08]) {
    pen.line(beak, 0.035, [x, y - 0.08], [x, -0.015]);
    pen.line(beak, 0.035, [x - 0.08, 0], [x + 0.03, 0]);
  }
  if (kind === 'parrot' || kind === 'pecker') pen.limb(wing, [[0.18, y - 0.2], [0.34, y + 0.06], [0.42, y + 0.3]], [0.1, 0.075, 0.03]);
  else if (kind === 'hen') for (const t of [0, 1, 2]) pen.limb(t % 2 ? wing : body, [[0.2, y - 0.3], [0.42, y - 0.44 - t * 0.08], [0.5 - t * 0.06, y - 0.6 - t * 0.06]], [0.08, 0.075, 0.03]);
  else pen.poly(wing, [[0.24, y - 0.3], [0.56, y - 0.36], [0.5, y - 0.16], [0.2, y - 0.08]]);
  if (tall) pen.limb(body, [[-0.18, y - 0.2], [-0.24, y - 0.5], [-0.2, y - 0.78]], [0.13, 0.075, 0.075]);
  const upright = kind === 'parrot' || kind === 'pecker';
  const shape: Dot[] = upright ? [[-0.14, y - 0.62], [0.08, y - 0.66], [0.22, y - 0.34], [0.2, y - 0.08], [0, y], [-0.2, y - 0.12], [-0.24, y - 0.4]] : [[-0.26, y - 0.4], [0, y - 0.42], [0.3, y - 0.36], [0.3, y - 0.14], [0.04, y], [-0.22, y - 0.08], [-0.34, y - 0.26]];
  pen.blob(body, shape);
  pen.clip((c) => traceSmooth(c, shape), () => pen.disc(belly, -0.22, y - 0.18, 0.18, 0.3));
  pen.blob(wing, upright ? [[0, y - 0.52], [0.2, y - 0.4], [0.24, y - 0.06], [0.14, y + 0.02], [0, y - 0.2]] : [[-0.1, y - 0.36], [0.16, y - 0.36], [0.4, y - 0.22], [0.1, y - 0.12], [-0.08, y - 0.2]]);
  const [hx, hy, r] = tall ? [-0.2, y - 0.86, 0.12] : upright ? [-0.06, y - 0.72, 0.2] : [-0.26, y - 0.52, 0.15];
  if (kind === 'hen') for (const t of [-1, 0, 1]) pen.ball(beak, hx + t * 0.07, hy - 0.15, 0.06);
  if (kind === 'pecker') pen.poly(beak, [[hx - 0.12, hy - 0.12], [hx + 0.02, hy - 0.4], [hx + 0.2, hy - 0.02]]);
  if (kind === 'parrot') for (const t of [0, 1, 2]) pen.limb(t % 2 ? belly : wing, [[hx + 0.04, hy - 0.12], [hx + 0.12 + t * 0.05, hy - 0.34 + t * 0.07]], [0.05, 0.025]);
  const gape = open ? 0.09 : 0;
  if (kind === 'parrot') {
    pen.blob(beak, [[hx - 0.1, hy - 0.1], [hx - 0.28, hy - 0.06], [hx - 0.3, hy + 0.12], [hx - 0.2, hy + 0.04], [hx - 0.08, hy + 0.05]]);
    if (open) pen.blob(beak, [[hx - 0.08, hy + 0.08], [hx - 0.2, hy + 0.15], [hx - 0.08, hy + 0.16]]);
  } else {
    const far = kind === 'pecker' ? 0.42 : tall ? 0.26 : 0.24;
    pen.poly(beak, [[hx - r * 0.7, hy - 0.05], [hx - r - far * 0.8, hy + 0.02 - gape], [hx - r * 0.7, hy + 0.04]]);
    if (open) pen.poly(beak, [[hx - r * 0.7, hy + 0.02], [hx - r - far * 0.6, hy + 0.06 + gape], [hx - r * 0.6, hy + 0.09]]);
  }
  pen.ball(body, hx, hy, r);
  if (kind === 'parrot') pen.disc(belly, hx - 0.06, hy, 0.1, 0.11);
  pen.disc(kind === 'parrot' ? distinct(belly, [look.ink, look.pale], 95) : dark, hx - 0.05, hy - 0.02, 0.034, 0.042);
}

/** The usual colours of an animal, as far as the palette has them */
function hideOf(kind: Beast, { tone, by, white }: Tones, look: Look, roll = 0): Hide {
  const pink = look.single ? by(0.6) : tone(355, 0.68);
  const cream = lerpColor(white, tone(40, 0.82), look.single ? 0 : 0.35);
  const dark = lerpColor(look.ink, tone(25, 0.3), 0.3);
  const plain = (base: string, mark: string, belly = cream): Hide => ({ base, mark, belly, pink });
  switch (kind) {
    case 'lion': return plain(tone(40, 0.7), tone(22, 0.4));
    case 'tiger': return plain(tone(28, 0.62), dark);
    case 'bear': return plain(tone(24, roll < 0.5 ? 0.36 : 0.5), dark);
    case 'mouse': return plain(by(roll < 0.5 ? 0.6 : 0.74), dark);
    case 'rabbit': return plain(roll < 0.5 ? cream : by(0.6), dark, white);
    case 'dog': return plain(roll < 0.5 ? cream : tone(32, 0.62), tone(22, 0.32), white);
    case 'fox': return plain(tone(20, 0.54), dark, white);
    case 'pig': return plain(tone(355, 0.74), tone(350, 0.5), pink);
    case 'goat': return plain(roll < 0.5 ? white : by(0.68), dark, tone(40, 0.6));
    case 'sheep': return plain(dark, dark, white);
    case 'monkey': return plain(tone(24, 0.36), dark, lerpColor(tone(30, 0.76), white, 0.2));
    case 'giraffe': return plain(tone(44, 0.74), tone(24, 0.42));
    case 'yak': return plain(roll < 0.6 ? tone(22, 0.26) : by(0.72), roll < 0.6 ? tone(22, 0.4) : white, cream);
    case 'zebra': return plain(white, look.ink, white);
    case 'donkey': return plain(by(0.52), by(0.3), white);
    default: return plain(roll < 0.35 ? tone(28, 0.6) : roll < 0.7 ? dark : by(0.62), dark, white);
  }
}

/** A leaf that grows to the right from (0, 0), one unit long */
function jungleLeaf(pen: Pen, kind: number, color: string, vein: string) {
  if (kind === 0) {
    // Heart with holes
    pen.blob(color, [[0, 0], [0.06, -0.34], [0.4, -0.42], [0.78, -0.22], [1, 0], [0.78, 0.22], [0.4, 0.42], [0.06, 0.34]]);
    for (const [x, y] of [[0.36, -0.2], [0.6, -0.12], [0.36, 0.2], [0.6, 0.12]]) pen.disc(vein, x, y, 0.08, 0.035, y > 0 ? 0.5 : -0.5);
  } else if (kind === 1) {
    // Fan of fingers
    for (const a of [-1.1, -0.7, -0.35, 0, 0.35, 0.7, 1.1]) pen.limb(color, [[0.05, 0], polar(0.5, a), polar(0.95 - Math.abs(a) * 0.15, a)], [0.05, 0.1, 0.02]);
  } else if (kind === 2) {
    // Fern
    pen.line(color, 0.06, [0, 0], [0.95, 0]);
    for (let i = 0; i < 6; i++) for (const s of [-1, 1]) pen.limb(color, [[0.12 + i * 0.14, 0], [0.24 + i * 0.13, s * (0.34 - i * 0.045)]], [0.055, 0.025], 0.02);
  } else if (kind === 3) {
    pen.blob(color, [[0, 0], [0.3, -0.24], [0.7, -0.2], [1.04, 0], [0.7, 0.2], [0.3, 0.24]]);
  } else if (kind === 4) {
    // Slit leaf
    pen.poly(color, [[0, -0.02], [0.14, -0.36], [0.28, -0.14], [0.4, -0.42], [0.5, -0.12], [0.66, -0.36], [0.72, -0.08], [1, 0], [0.72, 0.08], [0.66, 0.36], [0.5, 0.12], [0.4, 0.42], [0.28, 0.14], [0.14, 0.36]]);
  } else pen.blob(color, [[0, 0], [0.24, -0.36], [0.56, -0.4], [0.8, -0.26], [0.84, 0], [0.8, 0.26], [0.56, 0.4], [0.24, 0.36]]);
  if (kind !== 1 && kind !== 2) {
    pen.line(vein, 0.035, [0.04, 0], [0.86, 0]);
    if (kind !== 0) for (const x of [0.25, 0.45, 0.62]) for (const s of [-1, 1]) pen.line(vein, 0.022, [x, 0], [x + 0.14, s * 0.15]);
  }
}

/** Stripes across a limb */
function ringed(pen: Pen, color: string, points: readonly Dot[], widths: readonly number[], every: number) {
  const spots = sampleLimb(points, widths, 8);
  for (let i = 2; i < spots.length - 1; i += every) {
    const [[x0, y0], [x1, y1, w]] = [spots[i - 1], spots[i]];
    const a = Math.atan2(y1 - y0, x1 - x0) + Math.PI / 2;
    pen.line(color, w * 0.62, [x1 + Math.cos(a) * w * 0.86, y1 + Math.sin(a) * w * 0.86], [x1 - Math.cos(a) * w * 0.86, y1 - Math.sin(a) * w * 0.86]);
  }
}

// scheme-mode: semantic — bg tints the jungle, greens for vines and leaves, warm tones for tigers
export const vineKnotTigers: PatternGenerator = {
  name: 'vine-knot-tigers',
  displayName: 'Vine Knot Tigers',
  description:
    'The tigers sleep in the vines, and in the morning nobody knows whose tail it is: one pulls and wakes himself, two are tied together and pretend that it is friendship, and a parrot sells advice.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const vineSize = getParam(options, paramDefs, 'vineSize');
    const tigers = getParam(options, paramDefs, 'tigers');
    const leafKinds = Math.round(getParam(options, paramDefs, 'leafKinds'));

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const tones = tonesOf(look);
    const { tone, by, line, white } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 100);
    const [slideX, slideY, firstTale, firstLeaf, firstGuest] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const cell = 1.18;
    const [offX, offY] = [(slideX - 0.5) * cell, (slideY - 0.5) * cell];

    const jungle = single ? lerpColor(bg, night ? white : ink, night ? 0.08 : 0.8) : lerpColor(tone(165, 0.22), ink, 0.45);
    const far = single ? lerpColor(jungle, night ? white : by(0.5), 0.12) : lerpColor(jungle, tone(160, 0.36), 0.45);
    const vine = single ? by(0.42) : tone(140, 0.42);
    const vineLight = single ? by(0.56) : lerpColor(tone(95, 0.6), vine, 0.35);
    const vineDark = lerpColor(vine, ink, 0.55);
    const greens = single ? [by(0.52), by(0.36), by(0.62)] : [tone(130, 0.52), tone(165, 0.44), tone(80, 0.62)];
    const tiger: Hide = single ? { base: by(0.9), mark: ink, belly: white, pink: by(0.6) } : { ...hideOf('tiger', tones, look), base: tone(28, 0.64) };
    const amber: Hide = single ? { base: by(0.76), mark: ink, belly: white, pink: by(0.5) } : { ...tiger, base: tone(40, 0.74) };
    const snowy: Hide = { ...tiger, base: white, belly: single ? by(0.85) : lerpColor(white, tone(40, 0.8), 0.3) };
    const bright = single ? [by(0.9), by(0.7), by(0.5)] : look.brights;

    pen.flat(jungle, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cells: { i: number; j: number; x: number; y: number }[] = [];
    for (let j = Math.floor((-halfY - offY) / cell) - 1; j * cell + offY - cell < halfY; j++) for (let i = Math.floor((-halfX - offX) / cell) - 1; i * cell + offX - cell < halfX; i++) cells.push({ i, j, x: i * cell + offX, y: j * cell + offY });

    // Quiet leaves far behind
    for (const { i, j, x, y } of cells) for (let k = 0; k < 5; k++) {
      const [a, b, turn, kind] = rolls(leafAt(i, j, k), 4);
      pen.at(x + (a - 0.5) * cell, y + (b - 0.5) * cell, 0.34, (p) => jungleLeaf(p, kind < 0.5 ? 3 : 1, far, jungle), turn * TAU, false, 0);
    }

    // ── The vines: every loop goes over and under its four neighbours ─────────
    const r = cell * 0.565;
    const wide = 0.075 * vineSize;
    const cross = Math.acos(0.5 / 0.565);
    const strand = (cx: number, cy: number, from: number, to: number) => {
      const path = (color: string, w: number, far2 = r) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = w;
        ctx.lineCap = 'butt';
        ctx.beginPath();
        ctx.arc(cx, cy, far2, from, to);
        ctx.stroke();
      };
      path(vineDark, wide * 2 + 0.036);
      path(vine, wide * 2);
      path(vineLight, wide * 0.42, r + wide * 0.4);
      path(lerpColor(vine, vineDark, 0.5), wide * 0.3, r - wide * 0.62);
    };
    for (const { x, y } of cells) strand(x + cell / 2, y + cell / 2, 0, TAU);
    for (const { x, y } of cells) for (let k = 0; k < 4; k++) strand(x + cell / 2, y + cell / 2, k * (Math.PI / 2) + cross - 0.24, k * (Math.PI / 2) + cross + 0.24);

    // Leaves on the crossings
    for (const { i, j, x, y } of cells) for (let k = 0; k < 4; k++) {
      const [a, size, kindRoll] = rolls(leafAt(i, j, 10 + k), 3);
      const kind = Math.floor((wrap(k + i * 2 + j + Math.floor(firstLeaf * 6), 6) * leafKinds) / 6);
      const turn = k * (Math.PI / 2) + 0.785 + (a - 0.5) * 0.7;
      const color = greens[wrap(k + i + j + Math.floor(kindRoll * 2), 3)];
      pen.at(x + Math.cos(turn) * 0.05, y + Math.sin(turn) * 0.05, mix(0.26, 0.36, size), (p) => jungleLeaf(p, kind, color, lerpColor(color, ink, 0.36)), turn, false, 0.04);
    }

    // ── Tigers in the loops, other animals on the crossings ─────────
    const paws = (p: Pen, hide: Hide, spots: readonly Dot[]) => {
      for (const [px, py] of spots) {
        p.ball(hide.base, px, py, 0.075, 0.065);
        for (const t of [-0.026, 0.026]) p.line(hide.mark, 0.014, [px + t, py + 0.02], [px + t, py + 0.055]);
      }
    };
    const tail = (p: Pen, hide: Hide, points: readonly Dot[], fat = 0.05) => {
      const widths = points.map((_, n) => fat - (n / points.length) * fat * 0.2);
      p.limb(hide.base, points, widths);
      ringed(p, hide.mark, points, widths, 4);
      const end = points[points.length - 1];
      p.ball(hide.mark, end[0], end[1], fat * 0.95);
    };
    for (const { i, j, x, y } of cells) {
      const own = rolls(cellAt(i, j), 8);
      const [cx, cy] = [x + cell / 2, y + cell / 2];
      const n = wrap(i + j * 2 + Math.floor(firstTale * 4), 4);
      const hides = [tiger, amber, tiger, snowy];
      const hide = hides[wrap(i * 3 + j, 4)];
      if (own[0] < tigers) pen.at(cx, cy, 1, (p) => {
        const over = () => strand(0, 0, cross + 0.24, Math.PI / 2 - cross - 0.2);
        if (n === 0) {
          // Asleep, with a tail that runs through two loops
          tail(p, hide, [[0.24, 0.02], [0.44, -0.14], [0.62, 0.06], [0.5, 0.36], [0.62, 0.56]]);
          p.at(0.02, 0.2, 0.98, (q) => {
            const body: Dot[] = [[-0.42, -0.2], [-0.1, -0.4], [0.28, -0.36], [0.44, -0.12], [0.3, 0.08], [-0.2, 0.1], [-0.44, 0.02]];
            q.blob(hide.base, body);
            coatMarks(q, 'tiger', hide, (c) => traceSmooth(c, body), [-0.2, -0.4, 0.44, 0.1]);
          });
          over();
          p.at(-0.2, 0.14, 0.27, (q) => beastHead(q, 'tiger', hide, 'sleep'), -0.2, false, 0.09);
          paws(p, hide, [[-0.02, 0.36], [0.2, 0.36]]);
          for (const [k, s] of [0.022, 0.034, 0.048].entries()) p.stroke(white, 0.015, (c) => c.arc(0.06 + k * 0.1, -0.22 - k * 0.09, s, 0, TAU));
        } else if (n === 1) {
          // He pulls at a tail, and it is his own
          const body: Dot[] = [[-0.14, -0.24], [0.14, -0.24], [0.27, 0.12], [0.24, 0.38], [0, 0.42], [-0.24, 0.38], [-0.27, 0.12]];
          tail(p, hide, [[0.2, 0.3], [0.5, 0.42], [0.62, 0.1], [0.5, -0.2], [0.28, -0.08], [0.1, 0.08], [-0.2, 0.04], [-0.42, 0.14]]);
          p.blob(hide.base, body);
          p.clip((c) => traceSmooth(c, body), () => p.disc(hide.belly, 0, 0.16, 0.13, 0.24));
          coatMarks(p, 'tiger', { ...hide }, (c) => traceSmooth(c, body), [-0.3, -0.24, 0.3, 0.4]);
          over();
          paws(p, hide, [[-0.12, 0.42], [0.12, 0.42]]);
          tail(p, hide, [[0.5, -0.2], [0.28, -0.1], [0.08, 0.06], [-0.16, 0.04], [-0.42, 0.14]]);
          for (const [from, to] of [[[-0.15, -0.14], [-0.16, 0.05]], [[0.15, -0.14], [0.12, 0.05]]] as const) {
            p.limb(hide.base, [from, elbow(from, to, 0.13, 0.13, from[0] < 0 ? 1 : -1), to], [0.065, 0.055, 0.05]);
            p.ball(hide.base, to[0], to[1], 0.066);
          }
          p.at(0, -0.34, 0.27, (q) => beastHead(q, 'tiger', hide, 'gape'), 0.08, false, 0.09);
          for (const a of [-2.4, -1.9, -1.2, -0.7]) p.line(white, 0.02, polar(0.44, a, 0, -0.3), polar(0.52, a, 0, -0.3));
        } else if (n === 2) {
          // Two are tied together and call it friendship
          const other = hides[wrap(i * 3 + j + 1, 4)] === hide ? amber : hides[wrap(i * 3 + j + 1, 4)];
          for (const [s, coat] of [[-1, hide], [1, other]] as const) p.at(s * 0.21, 0.42, 0.86, (q) => {
            const body: Dot[] = [[-0.13, -0.62], [0.13, -0.62], [0.25, -0.26], [0.24, -0.02], [0, 0.02], [-0.24, -0.02], [-0.25, -0.26]];
            q.blob(coat.base, body);
            coatMarks(q, 'tiger', coat, (c) => traceSmooth(c, body), [-0.27, -0.6, 0.27, 0]);
          });
          tail(p, hide, [[-0.3, 0.34], [-0.5, 0.2], [-0.4, 0], [0, 0.12], [0.4, 0.02], [0.5, -0.14]]);
          tail(p, other, [[0.3, 0.34], [0.5, 0.26], [0.42, 0.14], [0.04, 0.04], [-0.38, 0.14], [-0.54, -0.04]]);
          p.ball(hide.base, 0.02, 0.09, 0.09, 0.075);
          p.line(other.mark, 0.03, [-0.03, 0.04], [0.07, 0.14]);
          over();
          p.at(-0.2, -0.22, 0.25, (q) => beastHead(q, 'tiger', hide, 'happy'), 0.16, false, 0.09);
          p.at(0.21, -0.22, 0.25, (q) => beastHead(q, 'tiger', other, 'happy'), -0.16, false, 0.09);
          paws(p, hide, [[-0.27, 0.42], [-0.12, 0.42]]);
          paws(p, other, [[0.12, 0.42], [0.27, 0.42]]);
        } else {
          // Hangs over the vine and wonders
          tail(p, hide, [[0.2, 0.2], [0.44, 0.3], [0.56, 0.54], [0.4, 0.66], [0.3, 0.52]]);
          const body: Dot[] = [[-0.3, 0.04], [0, -0.06], [0.32, 0.04], [0.36, 0.26], [0.1, 0.36], [-0.2, 0.34], [-0.36, 0.22]];
          p.blob(hide.base, body);
          coatMarks(p, 'tiger', hide, (c) => traceSmooth(c, body), [-0.3, -0.04, 0.38, 0.36]);
          over();
          for (const fx of [-0.24, 0.02]) {
            p.limb(hide.base, [[fx, 0.2], [fx - 0.01, 0.44], [fx, 0.58]], [0.075, 0.062, 0.056]);
            for (const fy of [0.34, 0.46]) p.line(hide.mark, 0.03, [fx - 0.05, fy], [fx + 0.03, fy + 0.01]);
            p.ball(hide.base, fx, 0.6, 0.075, 0.06);
          }
          p.at(-0.14, -0.06, 0.28, (q) => beastHead(q, 'tiger', hide, 'awake'), -0.16, false, 0.09);
          p.curve(white, 0.02, Array.from({ length: 14 }, (_, k) => polar(0.012 + k * 0.007, k * 0.8, 0.26, -0.26)));
        }
      });
    }
    for (const { i, j, x, y } of cells) {
      const own = rolls(cellAt(i, j, 1), 6);
      if (rolls(cellAt(i, j), 1)[0] >= tigers) {
        // An empty loop has a flower in it
        const petal = bright[Math.floor(own[1] * bright.length)];
        const [fx, fy] = [x + cell / 2, y + cell / 2 + 0.06];
        for (const a of [0.5, 2.6, 4.7]) pen.at(fx, fy, 0.4, (p) => jungleLeaf(p, 3, greens[1], jungle), a, false, 0.03);
        for (let k = 0; k < 6; k++) pen.ball(petal, ...polar(0.14, k * 1.047, fx, fy), 0.1);
        pen.ball(distinct(petal, [tone(46, 0.8), white, line], 90), fx, fy, 0.09);
      }
      const g = wrap(i * 2 + j + Math.floor(firstGuest * 5), 5);
      if (g === 0 || (g === 3 && own[0] < 0.6)) {
        // The parrot sells advice, a word for a nut
        const body = bright[Math.floor(own[1] * bright.length)];
        const wing = distinct(body, [bright[wrap(Math.floor(own[2] * bright.length) + 1, bright.length)], white, line], 90);
        pen.at(x, y + 0.02, 0.44, (p) => birdStands(p, 'parrot', { body, wing, belly: distinct(body, [tone(48, 0.82), white, line], 90), beak: distinct(body, [line, white], 80) }, true), 0, own[3] < 0.5, 0.026);
        const s = own[3] < 0.5 ? 1 : -1;
        const bx = x - s * 0.14;
        pen.blob(white, [[bx - 0.15, y - 0.52], [bx, y - 0.61], [bx + 0.15, y - 0.52], [bx + 0.04, y - 0.44], [bx + s * 0.03, y - 0.38], [bx - s * 0.05, y - 0.44]], 0.01);
        pen.limb(tiger.base, [[bx - 0.08, y - 0.51], [bx - 0.02, y - 0.55], [bx + 0.03, y - 0.5], [bx + 0.09, y - 0.54]], [0.019, 0.019, 0.019, 0.014], 0.006);
      } else if (g === 1) {
        const hide = hideOf('monkey', tones, look);
        pen.at(x, y + 0.1, 0.48, (p) => beastSits(p, 'monkey', hide, 'happy', [[-0.16, -0.7], [0.2, -0.3]], -0.12), 0, own[3] < 0.5, 0.024);
      } else if (g === 2) {
        // A frog keeps out of it
        const skin = single ? by(0.7) : tone(90, 0.68);
        pen.at(x, y + 0.02, 0.3, (p) => {
          for (const s of [-1, 1]) p.limb(skin, [[s * 0.2, -0.1], [s * 0.5, -0.2], [s * 0.42, 0]], [0.12, 0.1, 0.08]);
          p.ball(skin, 0, -0.2, 0.36, 0.26);
          for (const s of [-1, 1]) {
            p.ball(skin, s * 0.22, -0.44, 0.13);
            p.disc(line, s * 0.22, -0.44, 0.065, 0.08);
          }
          p.arc(line, 0.04, 0, -0.32, 0.22, 0.2, Math.PI - 0.2);
        }, 0, false, 0.04);
      } else if (g === 3) {
        const hide = hideOf('mouse', tones, look, own[4]);
        pen.at(x, y + 0.04, 0.36, (p) => beastSits(p, 'mouse', hide, 'awake'), 0, false, 0.028);
      }
    }
    ctx.restore();
  },
};
