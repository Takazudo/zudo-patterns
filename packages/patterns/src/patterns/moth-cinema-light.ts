import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mothSize', label: 'Moth Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lightCones', label: 'Light Cones', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'rows', label: 'Rows', min: 1, max: 3, step: 1, defaultValue: 2 },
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

interface Wings {
  upper: string;
  lower: string;
  mark: string;
  spot: string;
  body: string;
  /** Eight plans of the wings */
  plan: number;
}

const UPPER: readonly (readonly Dot[])[] = [
  [[0.08, -0.12], [0.5, -0.62], [1.02, -0.7], [1.08, -0.3], [0.72, 0.1], [0.1, 0.14]],
  [[0.08, -0.12], [0.44, -0.8], [0.84, -0.92], [1, -0.4], [0.8, 0.08], [0.1, 0.12]],
  [[0.08, -0.1], [0.62, -0.5], [1.2, -0.54], [1.12, -0.12], [0.66, 0.16], [0.1, 0.14]],
];
const LOWER: readonly (readonly Dot[])[] = [
  [[0.08, 0.06], [0.7, 0.04], [0.92, 0.36], [0.66, 0.74], [0.24, 0.6]],
  [[0.08, 0.06], [0.72, 0.06], [0.78, 0.44], [0.62, 0.84], [0.52, 1.26], [0.4, 0.8], [0.16, 0.56]],
  [[0.08, 0.06], [0.76, 0.12], [0.84, 0.5], [0.5, 0.7], [0.2, 0.56]],
];

/** Wings, spread. Radius about one. */
function wings(pen: Pen, { upper, lower, mark, spot, plan }: Wings, fold = 1) {
  const { ctx } = pen;
  const [up, low] = [UPPER[plan % 3], LOWER[(plan + (plan > 4 ? 1 : 0)) % 3]];
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.scale(s * fold, 1);
    const lowTrace: Trace = (c) => traceSmooth(c, low);
    pen.form(lower, lowTrace);
    pen.clip(lowTrace, () => {
      if (plan % 4 === 0) {
        pen.disc(mark, 0.58, 0.4, 0.2);
        pen.disc(spot, 0.58, 0.4, 0.1);
      } else if (plan % 4 === 1) for (const r of [0.44, 0.7]) pen.arc(mark, 0.1, 0.05, 0.05, r, 0, 1.6);
      else if (plan % 4 === 2) for (const a of [0.25, 0.65, 1.05]) pen.line(mark, 0.09, polar(0.3, a), polar(1, a));
      else pen.arc(mark, 0.22, 0.05, 0.05, 0.86, 0, 1.6);
    });
    const upTrace: Trace = (c) => traceSmooth(c, up);
    pen.form(upper, upTrace);
    pen.clip(upTrace, () => {
      if (plan === 0) {
        pen.disc(mark, 0.7, -0.36, 0.25);
        pen.disc(upper, 0.7, -0.36, 0.17);
        pen.disc(spot, 0.7, -0.36, 0.1);
      } else if (plan === 1) for (const r of [0.45, 0.72, 1]) pen.arc(r === 0.72 ? spot : mark, 0.11, 0, 0.1, r, -1.6, 0.2);
      else if (plan === 2) for (let i = 0; i < 4; i++) pen.disc(i % 2 ? spot : mark, 0.36 + i * 0.22, -0.2 - i * 0.09, 0.09 + i * 0.012);
      else if (plan === 3) {
        pen.arc(mark, 0.3, 0, 0.05, 1.12, -1.6, 0.3);
        for (let i = 0; i < 6; i++) pen.disc(spot, ...polar(1.08, -1.05 + i * 0.2, 0, 0.05), 0.05);
      } else if (plan === 4) for (const a of [-0.95, -0.6, -0.25]) pen.line(mark, 0.11, polar(0.28, a), polar(1.3, a));
      else if (plan === 5) {
        pen.facet(mark, [0.2, -0.1], [0.66, -0.62], [0.72, -0.1]);
        pen.facet(spot, [0.76, -0.1], [0.74, -0.66], [1.16, -0.3]);
      } else if (plan === 6) for (let i = 0; i < 4; i++) pen.curve(i % 2 ? spot : mark, 0.1, [[0.2 + i * 0.26, -1], [0.3 + i * 0.26, -0.6], [0.2 + i * 0.26, -0.3], [0.3 + i * 0.26, 0.2]]);
      else {
        pen.disc(mark, 0.3, -0.06, 0.34);
        pen.disc(spot, 0.3, -0.06, 0.2);
        pen.disc(mark, 0.98, -0.5, 0.2);
      }
    });
    ctx.restore();
  }
}

type Air = 'bliss' | 'cry' | 'back' | 'gaze' | 'cross';
/** Body with a furry collar, feelers and a face */
function mothBody(pen: Pen, moth: Wings, air: Air, tear: string) {
  const { look } = pen;
  const { body, spot } = moth;
  const fur = lerpColor(body, look.pale, 0.35);
  const dark = distinct(body, [look.ink, look.pale], 95);
  pen.limb(body, [[0, 0.02], [0, 0.34], [0, 0.66]], [0.15, 0.15, 0.06]);
  for (const y of [0.24, 0.38, 0.52]) pen.line(lerpColor(body, dark, 0.4), 0.045, [-0.12, y], [0.12, y]);
  for (const s of [-1, 1]) {
    pen.curve(spot, 0.045, [[s * 0.08, -0.5], [s * 0.24, -0.78], [s * 0.44, -0.86]]);
    for (const t of [0.3, 0.6, 0.9]) {
      const [x, y] = [s * (0.08 + t * 0.36), -0.5 - t * 0.38];
      pen.line(spot, 0.035, [x, y], [x + s * 0.1, y + 0.03]);
      pen.line(spot, 0.035, [x, y], [x + s * 0.01, y - 0.1]);
    }
  }
  for (const [x, y] of [[-0.17, -0.04], [0.17, -0.04], [-0.09, 0.05], [0.09, 0.05], [0, 0]]) pen.ball(fur, x, y, 0.12);
  pen.ball(body, 0, -0.32, 0.27, 0.26);
  if (air === 'back') {
    for (const x of [-0.1, 0, 0.1]) pen.line(fur, 0.05, [x, -0.5], [x * 1.5, -0.34]);
    return;
  }
  for (const s of [-1, 1]) {
    if (air === 'gaze') {
      pen.disc(dark, s * 0.11, -0.34, 0.05, 0.075);
      pen.disc(distinct(dark, [look.pale, look.ink], 95), s * 0.11 - 0.014, -0.37, 0.019);
    } else if (air === 'cross') {
      pen.disc(dark, s * 0.11, -0.32, 0.04, 0.05);
      pen.line(dark, 0.04, [s * 0.04, -0.4], [s * 0.18, -0.46]);
    } else pen.arc(dark, 0.042, s * 0.11, air === 'cry' ? -0.38 : -0.31, 0.065, air === 'cry' ? 0.1 : Math.PI + 0.1, air === 'cry' ? Math.PI - 0.1 : TAU - 0.1);
    if (air === 'cry') for (const [dx, dy] of [[0.13, -0.24], [0.19, -0.1], [0.23, 0.08]]) pen.blob(tear, [[s * dx, dy - 0.07], [s * dx + 0.04, dy + 0.02], [s * dx, dy + 0.05], [s * dx - 0.04, dy + 0.02]], 0.014);
  }
  if (air === 'cry') pen.disc(dark, 0, -0.19, 0.055, 0.045);
  else if (air === 'cross') pen.line(dark, 0.036, [-0.05, -0.2], [0.05, -0.2]);
  else pen.arc(dark, 0.036, 0, -0.27, 0.09, 0.2 * Math.PI, 0.8 * Math.PI);
}

/** A tub of popcorn; the opening is at y = 0 */
function popcorn(pen: Pen, color: string, white: string, corn: string) {
  for (const [x, y] of [[-0.2, -0.04], [0.02, -0.12], [0.22, -0.03], [-0.08, -0.03], [0.12, -0.02]]) pen.ball(corn, x, y, 0.13, 0.11);
  const cup: Trace = (c) => {
    c.moveTo(-0.34, 0);
    c.lineTo(0.34, 0);
    c.lineTo(0.25, 0.6);
    c.lineTo(-0.25, 0.6);
    c.closePath();
  };
  pen.form(white, cup);
  pen.clip(cup, () => {
    for (const x of [-0.3, -0.06, 0.18]) pen.flat(color, x, 0, 0.12, 0.7);
  });
}

function glowWorm(pen: Pen, body: string, lit: string, glow: string) {
  const dark = distinct(body, [pen.look.ink, pen.look.pale], 95);
  pen.disc(withAlpha(glow, 0.2), 0.62, -0.1, 0.72);
  pen.disc(withAlpha(glow, 0.32), 0.62, -0.1, 0.46);
  for (const [i, x] of [0.62, 0.34, 0.08].entries()) pen.ball(i === 0 ? lit : i === 1 ? lerpColor(body, lit, 0.4) : body, x, [-0.12, 0.02, 0.02][i], [0.27, 0.22, 0.2][i]);
  pen.ball(body, -0.24, -0.1, 0.24);
  for (const s of [-1, 1]) {
    pen.disc(dark, -0.27 + s * 0.09, -0.14, 0.035, 0.05);
    pen.curve(dark, 0.03, [[-0.24 + s * 0.08, -0.32], [-0.24 + s * 0.14, -0.44], [-0.24 + s * 0.2, -0.46]]);
  }
  pen.arc(dark, 0.035, -0.27, 0.06, 0.07, Math.PI * 1.15, Math.PI * 1.85);
}

// scheme-mode: semantic — bg tints the hall, foregrounds for wings, warm tones for light and seats
export const mothCinemaLight: PatternGenerator = {
  name: 'moth-cinema-light',
  displayName: 'Moth Cinema Light',
  description:
    'For the moths the film is only the lamp: a whole row sits with its back to the screen, one cries at every light, a glow-worm is thrown out as a disturbance, and popcorn is taken for a star.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mothSize = getParam(options, paramDefs, 'mothSize');
    const lightCones = getParam(options, paramDefs, 'lightCones');
    const rows = Math.round(getParam(options, paramDefs, 'rows'));

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { tone, by, line, white } = tonesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 104);
    const [slideX, slideY, firstWing, firstFilm] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const dustAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const hall = single ? by(night ? 0.06 : 0.14) : lerpColor(tone(260, 0.16), ink, 0.35);
    const wall = lerpColor(hall, single ? by(0.4) : tone(330, 0.36), 0.3);
    const lit = single ? white : tone(46, 0.86);
    const amber = single ? by(0.8) : tone(40, 0.72);
    const red = single ? by(0.42) : tone(4, 0.42);
    const redDark = lerpColor(red, ink, 0.42);
    const redLight = lerpColor(red, white, 0.18);
    const gold = single ? by(0.66) : tone(42, 0.62);
    const sky = single ? by(0.62) : tone(200, 0.6);
    const corn = lerpColor(white, amber, 0.35);
    const strong = single ? [by(0.86), by(0.5), by(0.7), by(0.34)] : [...look.brights.map((color) => toned(look, color, 0.58)), tone(44, 0.76), tone(205, 0.52), tone(20, 0.62)];
    const wingsOf = (k: number): Wings => {
      const upper = strong[wrap(k, strong.length)];
      const mark = distinct(upper, [strong[wrap(k * 3 + 2, strong.length)], white, line], 100);
      return {
        upper, mark,
        lower: distinct(mark, [lerpColor(strong[wrap(k + 1, strong.length)], white, 0.25), white, line], 60),
        spot: distinct(mark, [white, line, amber], 100),
        body: distinct(upper, [k % 3 ? by(0.72) : by(0.3), white, line], 60),
        plan: wrap(k + Math.floor(firstWing * 8), 8),
      };
    };

    pen.flat(hall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // One hall is a screen wall with a projector, a cone and rows of seats. Halls lie above each other.
    const seatDown = 0.54;
    const down = 1.06 + rows * seatDown;
    const across = 2.7;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.3 - 0.62];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.4 < halfY; row++) {
      const y = row * down + offY;
      if (y + down + 0.6 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const firstCol = Math.floor((-halfX - shift) / across) - 1;
      const cols = Array.from({ length: Math.ceil((halfX * 2) / across) + 3 }, (_, i) => firstCol + i).filter((col) => Math.abs(shift + col * across) < halfX + across);
      // Wall with panels and curtains
      pen.flat(wall, -halfX - 0.1, y - 0.28, halfX * 2 + 0.2, 1.06);
      pen.flat(gold, -halfX - 0.1, y - 0.3, halfX * 2 + 0.2, 0.035);
      pen.flat(redDark, -halfX - 0.1, y + 0.78, halfX * 2 + 0.2, down - 1.04);
      for (const col of cols) {
        const x = shift + col * across;
        // The screen with a film nobody sees
        const film = wrap(col + row + Math.floor(firstFilm * 3), 3);
        const [sx, sy, sw, sh] = [x + 0.72, y - 0.14, 1.12, 0.72];
        pen.box(gold, sx - 0.05, sy - 0.05, sw + 0.1, sh + 0.1, 0.03);
        const screen: Trace = (c) => c.rect(sx, sy, sw, sh);
        const paper = lerpColor(lit, sky, 0.3);
        const shade = lerpColor(paper, line, 0.42);
        const black = lerpColor(line, paper, 0.12);
        pen.form(paper, screen, 0);
        pen.clip(screen, () => {
          const [mx, my] = [sx + sw / 2, sy + sh];
          if (film === 0) {
            // A kiss under the moon
            pen.disc(white, mx, sy + 0.24, 0.2);
            for (const s of [-1, 1]) {
              pen.disc(s < 0 ? black : shade, mx + s * 0.15, sy + 0.36, 0.14, 0.15);
              pen.poly(s < 0 ? black : shade, [[mx + s * 0.02, sy + 0.37], [mx + s * 0.05, sy + 0.32], [mx + s * 0.06, sy + 0.42]], 0);
              pen.blob(s < 0 ? black : shade, [[mx + s * 0.12, sy + 0.46], [mx + s * 0.4, sy + 0.56], [mx + s * 0.48, my + 0.1], [mx + s * 0.04, my + 0.1]], 0);
            }
            pen.poly(black, [[mx - 0.32, sy + 0.28], [mx - 0.02, sy + 0.26], [mx - 0.08, sy + 0.23], [mx - 0.1, sy + 0.1], [mx - 0.24, sy + 0.1], [mx - 0.25, sy + 0.24]], 0);
          } else if (film === 1) {
            // A ship in heavy seas
            pen.poly(black, [[mx - 0.3, sy + 0.4], [mx + 0.32, sy + 0.4], [mx + 0.22, sy + 0.56], [mx - 0.2, sy + 0.56]], 0);
            for (const [ax, h] of [[-0.12, 0.3], [0.12, 0.24]]) {
              pen.line(black, 0.02, [mx + ax, sy + 0.4], [mx + ax, sy + 0.06]);
              pen.blob(shade, [[mx + ax + 0.01, sy + 0.38 - h], [mx + ax + 0.18, sy + 0.24], [mx + ax + 0.01, sy + 0.36]], 0);
            }
            for (let i = -1; i < 7; i++) for (const k of [0, 1]) pen.disc(k ? black : shade, sx + i * 0.2 + k * 0.1, my - 0.06 + k * 0.07, 0.13, 0.1);
          } else {
            // A long car in the desert
            pen.disc(white, sx + 0.24, sy + 0.2, 0.11);
            pen.poly(shade, [[sx, my - 0.18], [sx + 0.3, my - 0.4], [sx + 0.5, my - 0.4], [sx + 0.66, my - 0.18]], 0);
            pen.flat(shade, sx, my - 0.19, sw, 0.2);
            pen.box(black, mx - 0.2, my - 0.3, 0.6, 0.14, 0.05, 0);
            pen.poly(black, [[mx - 0.06, my - 0.28], [mx + 0.02, my - 0.42], [mx + 0.22, my - 0.42], [mx + 0.28, my - 0.28]], 0);
            for (const w of [-0.08, 0.28]) pen.ball(black, mx + w, my - 0.15, 0.065, 0.065, 0, 0.02);
          }
        });
        // A curtain on both sides
        for (const s of [-1, 1]) {
          const cx = s < 0 ? sx - 0.04 : sx + sw + 0.04;
          pen.form(red, (c) => {
            c.moveTo(cx, sy - 0.12);
            c.lineTo(cx + s * 0.24, sy - 0.12);
            c.lineTo(cx + s * 0.22, y + 0.78);
            c.quadraticCurveTo(cx + s * 0.02, y + 0.6, cx + s * 0.13, sy + 0.44);
            c.quadraticCurveTo(cx - s * 0.02, sy + 0.24, cx, sy - 0.12);
          });
          for (const k of [0.1, 0.17]) pen.curve(redDark, 0.014, [[cx + s * k, sy - 0.1], [cx + s * (0.1 + k * 0.4), sy + 0.3], [cx + s * (0.14 + k * 0.3), sy + 0.44], [cx + s * (0.12 + k * 0.5), y + 0.72]]);
          pen.line(gold, 0.034, [cx + s * 0.08, sy + 0.43], [cx + s * 0.24, sy + 0.4]);
        }
      }
      for (const col of cols) {
        // The projector stands on the left and throws its light towards the screen
        const x = shift + col * across;
        const [lx, ly] = [x - 0.62, y + 0.1];
        const cone = (spread: number, color: string, far: number) => pen.facet(color, [lx, ly - 0.06], [lx + far, ly - spread], [lx + far, ly + spread * 1.15], [lx, ly + 0.06]);
        const wide = mix(0.26, 0.5, lightCones);
        cone(wide, withAlpha(amber, 0.3 + lightCones * 0.16), 1.36);
        cone(wide * 0.6, withAlpha(lit, 0.34 + lightCones * 0.2), 1.36);
        for (let i = 0; i < 9; i++) {
          const [u, v, s] = rolls(dustAt(row, col, i), 3);
          pen.disc(lit, lx + 0.25 + u * 1.05, ly + (v - 0.5) * wide * (0.4 + u * 1.2), 0.008 + s * 0.012);
        }
        pen.line(line, 0.05, [lx - 0.22, ly + 0.12], [lx - 0.3, y + 0.78]);
        pen.line(line, 0.05, [lx - 0.2, ly + 0.12], [lx - 0.1, y + 0.78]);
        const case_ = single ? by(0.5) : tone(205, 0.42);
        for (const [rx, r] of [[-0.36, 0.13], [-0.1, 0.11]]) {
          pen.ball(gold, lx + rx, ly - 0.24, r);
          for (let i = 0; i < 5; i++) pen.disc(line, ...polar(r * 0.58, i * 1.257, lx + rx, ly - 0.24), r * 0.2);
        }
        pen.box(case_, lx - 0.44, ly - 0.14, 0.38, 0.28, 0.04);
        pen.box(lerpColor(case_, white, 0.3), lx - 0.38, ly - 0.08, 0.14, 0.06, 0.02, 0.008);
        pen.poly(line, [[lx - 0.06, ly - 0.07], [lx + 0.02, ly - 0.1], [lx + 0.02, ly + 0.1], [lx - 0.06, ly + 0.07]]);
        for (const [r, a] of [[0.26, 0.2], [0.17, 0.35], [0.1, 1]]) pen.disc(withAlpha(lit, a), lx + 0.04, ly, r);

        // Those who go round in the light
        for (let i = 0; i < 4; i++) {
          const [turn, near1, look1] = rolls(cellAt(row, col, i), 3);
          const spots: Dot[] = [[0.3, -0.04], [0.68, -0.25], [0.7, 0.24], [1.04, 0.02]];
          const [dx, dy] = spots[i];
          const moth = wingsOf(col * 5 + row * 3 + i * 2 + 1);
          const size = [0.24, 0.19, 0.21, 0.17][i] * mothSize;
          const [mx, my] = [lx + dx + near1 * 0.05, ly + dy + near1 * 0.04];
          if (i === 0) pen.curve(withAlpha(lit, 0.8), 0.011, [[mx - 0.3, my - 0.34], [mx - 0.02, my - 0.4], [mx + 0.3, my - 0.2], [mx + 0.26, my + 0.14]]);
          pen.at(mx, my, size, (p) => {
            wings(p, moth);
            mothBody(p, moth, look1 < 0.75 ? 'bliss' : 'gaze', sky);
          }, (turn - 0.5) * 1.1 - 0.2, false, 0.05);
        }

        // Popcorn that is taken for a star
        const [px, py] = [x + 0.4, y + 0.62];
        pen.at(px, py, 0.1, (p) => {
          p.disc(withAlpha(lit, 0.28), 0, 0, 1.9);
          for (let i = 0; i < 8; i++) p.line(lit, 0.12, polar(1.25, i * 0.785), polar(1.7, i * 0.785));
          for (const [cx, cy, r] of [[-0.4, -0.3, 0.5], [0.4, -0.4, 0.46], [0.5, 0.3, 0.48], [-0.35, 0.38, 0.46]]) p.ball(corn, cx, cy, r);
          p.disc(corn, 0, 0, 0.6);
          for (const [cx, cy, a] of [[-0.42, -0.3, 2.4], [0.42, -0.36, 3.8], [0.46, 0.3, 5.6], [-0.32, 0.36, 0.8]]) p.arc(amber, 0.1, cx, cy, 0.24, a, a + 1.9);
          p.disc(amber, 0.02, 0, 0.14, 0.2, 0.5);
        }, 0, false, 0.1);
      }

      // ── The seats, row before row ─────────
      const pitch = 0.46;
      for (let r = 0; r < rows; r++) {
        const base = y + 1.18 + r * seatDown;
        const from = shift + (r % 2) * pitch * 0.5;
        const first = Math.floor((-halfX - from) / pitch) - 1;
        // The first row sits with its back to the screen and looks at the lamp, so we see their faces
        for (let i = first; from + (i - 1) * pitch < halfX; i++) {
          const x = from + i * pitch;
          const [who, air, extra] = rolls(seatAt(row, r, i), 3);
          const n = wrap(i + r * 2 + row, 6);
          const moth = wingsOf(i * 2 + r * 3 + row * 5);
          const seat = () => {
            pen.box(redDark, x - 0.2, base - 0.3, 0.4, 0.42, [0.12, 0.12, 0.02, 0.02]);
            pen.box(red, x - 0.18, base - 0.28, 0.36, 0.4, [0.1, 0.1, 0.02, 0.02], 0);
            pen.line(redLight, 0.018, [x - 0.1, base - 0.23], [x + 0.1, base - 0.23]);
            for (const s of [-1, 1]) pen.disc(redDark, x + s * 0.07, base - 0.1, 0.014);
          };
          const backwards = r % 2 === 0;
          if (backwards) seat();
          pen.at(x, base - (backwards ? 0.16 : 0.3), 0.235 * mothSize, (p) => {
            wings(p, moth, 0.86);
            mothBody(p, moth, !backwards ? 'back' : n === 2 ? 'cry' : who < 0.55 ? 'bliss' : air < 0.85 ? 'gaze' : 'cross', sky);
          }, (extra - 0.5) * 0.16, false, 0.05);
          if (!backwards) seat();
          else {
            pen.box(redLight, x - 0.225, base - 0.06, 0.06, 0.22, 0.02);
            pen.box(redLight, x + 0.165, base - 0.06, 0.06, 0.22, 0.02);
            pen.box(red, x - 0.18, base + 0.06, 0.36, 0.12, 0.03);
            if (n === 4) pen.at(x + 0.04, base - 0.07, 0.24, (p) => popcorn(p, tone(205, 0.5), white, corn), 0, false, 0.05);
            if (n === 2) pen.poly(white, [[x - 0.12, base - 0.02], [x - 0.02, base - 0.08], [x + 0.06, base], [x - 0.03, base + 0.08]], 0.009);
          }
        }
      }

      // ── A glow-worm is led out along the wall ─────────
      for (const col of cols) {
        const x = shift + col * across - 1.02;
        pen.at(x, y + 0.74, 0.27, (p) => glowWorm(p, tone(95, 0.5), lit, amber), 0, false, 0.05);
        const usher = wingsOf(col + row * 2 + 4);
        pen.at(x + 0.42, y + 0.56, 0.25 * mothSize, (p) => {
          wings(p, usher, 0.7);
          mothBody(p, usher, 'cross', sky);
          p.box(red, -0.2, -0.68, 0.4, 0.15, 0.04);
          p.line(gold, 0.04, [-0.18, -0.56], [0.18, -0.56]);
          p.limb(usher.body, [[-0.14, 0.02], [-0.44, 0.14], [-0.74, 0.3]], [0.05, 0.045, 0.05]);
        }, 0, false, 0.05);
      }
    }
    ctx.restore();
  },
};
