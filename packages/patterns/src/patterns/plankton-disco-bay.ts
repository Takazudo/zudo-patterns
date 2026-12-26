import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'planktonSize', label: 'Plankton Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glowKinds', label: 'Glow Kinds', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

interface Glow {
  body: string;
  mark: string;
  second: string;
}
type Mien = 'happy' | 'laugh' | 'still' | 'sad';

/** Eyes and mouth around (x, y); `r` is about the width of the face */
function mien(pen: Pen, x: number, y: number, r: number, under: string, mood: Mien) {
  const { look } = pen;
  const dark = distinct(under, [look.ink, look.pale], 95);
  for (const s of [-1, 1]) {
    if (mood === 'laugh') pen.arc(dark, r * 0.15, x + s * r * 0.4, y + r * 0.05, r * 0.2, Math.PI + 0.1, TAU - 0.1);
    else {
      pen.disc(dark, x + s * r * 0.4, y, r * (mood === 'still' ? 0.2 : 0.15), r * (mood === 'still' ? 0.24 : 0.2));
      if (mood === 'still') pen.disc(distinct(dark, [look.pale, look.ink], 95), x + s * r * 0.4 - r * 0.05, y - r * 0.08, r * 0.07);
    }
    if (mood !== 'still') pen.disc(lerpColor(under, look.single ? look.ink : near(look, 8, 0.5), 0.35), x + s * r * 0.72, y + r * 0.36, r * 0.17, r * 0.12);
  }
  if (mood === 'laugh') pen.form(dark, (c) => {
    c.moveTo(x - r * 0.3, y + r * 0.3);
    c.quadraticCurveTo(x, y + r * 0.36, x + r * 0.3, y + r * 0.3);
    c.quadraticCurveTo(x, y + r * 0.86, x - r * 0.3, y + r * 0.3);
  }, 0);
  else if (mood === 'still') pen.line(dark, r * 0.13, [x - r * 0.12, y + r * 0.46], [x + r * 0.12, y + r * 0.46]);
  else if (mood === 'sad') pen.arc(dark, r * 0.14, x, y + r * 0.68, r * 0.24, Math.PI + 0.4, TAU - 0.4);
  else pen.arc(dark, r * 0.14, x, y + r * 0.24, r * 0.26, 0.3, Math.PI - 0.3);
}

/** One of twelve small beings of the sea, with a radius of about one */
function being(pen: Pen, kind: number, { body, mark, second }: Glow, mood: Mien) {
  const ring = (n: number, r: number, draw: (x: number, y: number, a: number, i: number) => void, start = 0) => {
    for (let i = 0; i < n; i++) {
      const a = start + (i / n) * TAU;
      draw(...polar(r, a), a, i);
    }
  };
  if (kind === 0) {
    // A wheel
    pen.ball(mark, 0, 0, 0.95);
    pen.ball(body, 0, 0, 0.8, 0.8, 0, 0);
    ring(16, 0.5, (_, __, a) => pen.line(mark, 0.08, polar(0.52, a), polar(0.85, a)));
    pen.ball(second, 0, 0, 0.52, 0.52, 0, 0.05);
    mien(pen, 0, -0.06, 0.42, second, mood);
  } else if (kind === 1) {
    // A star of rods
    ring(8, 1, (x, y, _, i) => {
      pen.limb(i % 2 ? body : second, [[0, 0], [x * 0.86, y * 0.86]], [0.12, 0.09]);
      pen.ball(i % 2 ? second : body, x * 0.92, y * 0.92, 0.17);
    }, 0.2);
    pen.ball(body, 0, 0, 0.46);
    mien(pen, 0, -0.06, 0.38, body, mood);
  } else if (kind === 2) {
    // A comb: rods side by side
    for (let i = -3; i <= 3; i++) {
      const h = 0.78 - Math.abs(i) * 0.07 + (i % 2 ? 0.1 : 0);
      pen.box(i % 2 ? body : second, i * 0.27 - 0.135, -h, 0.27, h * 2, 0.12);
      for (const s of [-1, 1]) pen.disc(mark, i * 0.27, s * (h - 0.2), 0.07);
    }
    pen.ball(body, 0, 0, 0.46, 0.4, 0, 0.05);
    mien(pen, 0, -0.06, 0.38, body, mood);
  } else if (kind === 3) {
    // A chain of beads
    for (const [i, x] of [-0.84, -0.3, 0.3, 0.84].entries()) {
      const y = i % 2 ? -0.16 : 0.16;
      for (const s of [-1, 1]) pen.line(mark, 0.07, [x, y], [x + s * 0.2, y + s * 0.56]);
      pen.box(i % 2 ? second : body, x - 0.3, y - 0.34, 0.6, 0.68, 0.24);
      if (i !== 1) pen.ball(i % 2 ? body : second, x, y, 0.13, 0.13, 0, 0);
    }
    pen.box(body, -0.68, -0.58, 0.76, 0.84, 0.32);
    mien(pen, -0.3, -0.22, 0.38, body, mood);
  } else if (kind === 4) {
    // Three horns
    pen.limb(body, [[-0.24, 0.2], [-0.62, 0.42], [-0.7, 0.92]], [0.24, 0.14, 0.05]);
    pen.limb(body, [[0.24, 0.2], [0.62, 0.42], [0.7, 0.92]], [0.24, 0.14, 0.05]);
    pen.limb(body, [[0, 0], [0, -0.6], [0.05, -1.15]], [0.4, 0.2, 0.05]);
    pen.ball(body, 0, 0.04, 0.56, 0.5);
    pen.line(second, 0.1, [-0.13, -0.62], [0.13, -0.62]);
    pen.line(second, 0.08, [-0.08, -0.84], [0.1, -0.84]);
    pen.curve(mark, 0.1, [[-0.54, 0.3], [0, 0.46], [0.54, 0.3]]);
    mien(pen, 0, -0.06, 0.4, body, mood);
  } else if (kind === 5) {
    // Long feelers and a tail with a fan
    for (const s of [-1, 1]) {
      pen.curve(second, 0.08, [[s * 0.2, -0.6], [s * 0.7, -0.86], [s * 1.12, -0.5]]);
      pen.line(second, 0.06, [0, 0.66], [s * 0.36, 1.06]);
      for (const y of [0, 0.24]) pen.line(mark, 0.07, [s * 0.3, y], [s * 0.6, y + 0.16]);
    }
    pen.line(second, 0.06, [0, 0.66], [0, 1.12]);
    pen.blob(body, [[0, -0.92], [0.46, -0.56], [0.48, -0.06], [0.26, 0.42], [0, 0.78], [-0.26, 0.42], [-0.48, -0.06], [-0.46, -0.56]]);
    for (const y of [0.18, 0.4]) pen.curve(mark, 0.09, [[-0.34 + y * 0.3, y], [0, y + 0.09], [0.34 - y * 0.3, y]]);
    mien(pen, 0, -0.4, 0.38, body, mood);
  } else if (kind === 6) {
    // A ball with windows and spikes
    ring(12, 1, (x, y) => pen.facet(second, [x * 1.08, y * 1.08], [x * 0.7 - y * 0.12, y * 0.7 + x * 0.12], [x * 0.7 + y * 0.12, y * 0.7 - x * 0.12]));
    pen.ball(body, 0, 0, 0.76);
    ring(9, 0.58, (x, y) => pen.disc(mark, x, y, 0.12), 0.35);
    mien(pen, 0, -0.06, 0.4, body, mood);
  } else if (kind === 7) {
    // A small boat with ribs
    pen.blob(body, [[-1.08, 0], [-0.6, -0.42], [0, -0.52], [0.6, -0.42], [1.08, 0], [0.6, 0.42], [0, 0.52], [-0.6, 0.42]]);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) pen.line(i % 2 ? mark : second, 0.09, [s * (0.46 + i * 0.14), -0.27 + i * 0.045], [s * (0.46 + i * 0.14), 0.27 - i * 0.045]);
    mien(pen, 0, -0.08, 0.4, body, mood);
  } else if (kind === 8) {
    // A small jelly
    for (const [i, x] of [-0.54, -0.18, 0.18, 0.54].entries()) pen.limb(i % 2 ? second : mark, [[x, 0.1], [x + 0.12, 0.44], [x - 0.08, 0.72], [x + 0.06, 1.02]], [0.09, 0.08, 0.07, 0.04]);
    pen.form(body, (c) => {
      c.moveTo(-0.82, 0.24);
      c.bezierCurveTo(-0.9, -1.1, 0.9, -1.1, 0.82, 0.24);
      c.quadraticCurveTo(0.62, 0.06, 0.41, 0.24);
      c.quadraticCurveTo(0.2, 0.06, 0, 0.24);
      c.quadraticCurveTo(-0.2, 0.06, -0.41, 0.24);
      c.quadraticCurveTo(-0.62, 0.06, -0.82, 0.24);
    });
    for (const [x, y, r] of [[-0.4, -0.5, 0.1], [0, -0.62, 0.12], [0.4, -0.5, 0.1]]) pen.disc(second, x, y, r);
    mien(pen, 0, -0.24, 0.42, body, mood);
  } else if (kind === 9) {
    // A bubble with a tail
    pen.curve(second, 0.11, [[0.5, 0.5], [0.92, 0.6], [0.86, 0.96], [1.14, 1.04]]);
    pen.ball(body, 0, 0, 0.84);
    pen.arc(second, 0.1, 0, 0, 0.64, 2.6, 4.2);
    for (const [x, y, r] of [[0.42, 0.42, 0.12], [0.1, 0.62, 0.08], [0.6, 0.06, 0.08]]) pen.disc(mark, x, y, r);
    mien(pen, -0.04, -0.12, 0.44, body, mood);
  } else if (kind === 10) {
    // Three round corners
    pen.blob(body, [[0, -1], [0.34, -0.4], [0.94, 0.46], [0.5, 0.66], [0, 0.5], [-0.5, 0.66], [-0.94, 0.46], [-0.34, -0.4]]);
    for (const [x, y] of [[0, -0.7], [0.7, 0.46], [-0.7, 0.46]]) {
      pen.ball(second, x, y, 0.19, 0.19, 0, 0.04);
      pen.disc(mark, x, y, 0.09);
    }
    mien(pen, 0, 0, 0.36, body, mood);
  } else {
    // A ball with smaller balls inside
    pen.ball(body, 0, 0, 0.92);
    ring(7, 0.66, (x, y, _, i) => {
      pen.ball(i % 2 ? second : mark, x, y, 0.2, 0.2, 0, 0.04);
    }, 0.3);
    mien(pen, 0, -0.06, 0.38, body, mood);
  }
}

// scheme-mode: semantic — the water is always dark, foregrounds glow
export const planktonDiscoBay: PatternGenerator = {
  name: 'plankton-disco-bay',
  displayName: 'Plankton Disco Bay',
  description:
    'The smallest have the largest party. A diatom is the mirror ball, one with eleven arms has nobody to dance with, and when a whale comes in everybody holds still. Afterwards it goes on inside.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const planktonSize = getParam(options, paramDefs, 'planktonSize');
    const glowKinds = Math.round(getParam(options, paramDefs, 'glowKinds'));
    const dancers = getParam(options, paramDefs, 'dancers');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { tone, by, line, white } = tonesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 92);
    const [slideX, slideY, firstColor, firstKind, firstSlot] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const danceAt = forkPlaces(rand);
    const bubbleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [4.9, 2.06];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5];

    const sea = single ? by(0.18) : night ? lerpColor(bg, tone(225, 0.3), 0.5) : tone(222, 0.15);
    const beam = single ? by(0.25) : lerpColor(sea, tone(200, 0.45), 0.22);
    const halo = single ? by(0.36) : lerpColor(sea, tone(200, 0.6), 0.36);
    const bright = single ? [by(0.94), by(0.62), by(0.8), by(0.5)] : look.brights.map((color) => toned(look, color, [0.68, 0.76, 0.62, 0.72][look.brights.indexOf(color) % 4]));
    const gold = single ? by(0.9) : tone(46, 0.8);
    const glowOf = (n: number): Glow => {
      const body = bright[wrap(n, bright.length)];
      const second = distinct(body, [bright[wrap(n + 2, bright.length)], bright[wrap(n + 3, bright.length)], white, ink], 80);
      return { body, second, mark: distinct(body, [single ? by(0.16) : lerpColor(sea, body, 0.15), white, ink], 90) };
    };
    const kindOf = (n: number) => Math.floor((wrap(n * 5 + Math.floor(firstKind * 12), 12) * glowKinds) / 12);

    pen.flat(sea, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const rows: { row: number; y0: number; shift: number; from: number; to: number; m: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY; row++) {
      const m = wrap(row, 2) ? -1 : 1;
      const shift = offX * m + row * 1.1 + firstSlot * across;
      rows.push({ row, y0: row * down + offY, shift, m, from: Math.floor((-halfX - shift) / across) - 1, to: Math.ceil((halfX - shift) / across) + 1 });
    }
    // ── Light beams of the mirror balls ─────────
    for (const { row, y0, shift, from, to, m } of rows) for (let seg = from; seg <= to; seg++) {
      const x = (shift + seg * across) * m;
      if (Math.abs(x) > halfX + 1.9) continue;
      const [turn] = rolls(cellAt(row, seg, 50), 1);
      for (let i = 0; i < 9; i++) {
        const a = ((i + turn) / 9) * TAU;
        pen.facet(beam, [x, y0], polar(1.85, a - 0.15, x, y0), polar(1.85, a + 0.15, x, y0));
      }
    }
    for (const { row, y0 } of rows) for (let i = Math.floor(-halfX / 0.34) - 1; i * 0.34 < halfX + 0.34; i++) {
      const [a, b, r, kind] = rolls(bubbleAt(row, i), 4);
      const [x, y, size] = [(i + a) * 0.34, y0 + (b - 0.5) * down, 0.015 + r * 0.03];
      if (kind < 0.5) pen.disc(halo, x, y, size);
      else pen.arc(halo, 0.012, x, y, size + 0.012, 0, TAU);
    }

    for (const { row, y0, shift, from, to, m } of rows) for (let seg = from; seg <= to; seg++) {
      const own = rolls(cellAt(row, seg), 14);
      const slot = (at: number, reach: number, draw: (p: Pen) => void) => {
        const x = (shift + seg * across + at) * m;
        if (Math.abs(x) <= halfX + reach) pen.at(x, y0, 1, draw, 0, m < 0);
      };
      const dances = (p: Pen, x: number, y: number, size: number, n: number, mood: Mien, turn: number) => {
        p.disc(halo, x, y, size * 1.22);
        p.at(x, y, size * planktonSize, (q) => being(q, kindOf(n + row * 3 + seg), glowOf(n + row + seg * 2 + Math.floor(firstColor * 7)), mood), turn, false, 0.055);
      };
      const hands = (p: Pen, a: Dot, b: Dot, bow: number, color: string) => {
        const [mx, my] = between(a, b, 0.5);
        const points: Dot[] = [a, [mx, my + bow], b];
        p.curve(line, 0.042, points);
        p.curve(color, 0.026, points);
      };

      slot(0, 1.5, (p) => {
        // The mirror ball is a diatom
        const n = 8;
        const places = Array.from({ length: n }, (_, i) => {
          const [far, turn, chance, mood] = rolls(danceAt(row, seg, i), 4);
          const a = ((i + 0.5) / n) * TAU + own[0] * 0.4;
          return { at: [Math.cos(a) * (0.98 + far * 0.08), Math.sin(a) * (0.74 + far * 0.06)] as Dot, turn: (turn - 0.5) * 0.7, on: i % 3 === 0 || chance < dancers, mood };
        });
        places.forEach((place, i) => {
          const next = places[(i + 1) % n];
          if (place.on && next.on) hands(p, place.at, next.at, 0.1, glowOf(i).body);
        });
        p.disc(halo, 0, 0, 0.5);
        const [silver, dim] = single ? [by(0.82), by(0.5)] : [lerpColor(white, tone(205, 0.7), 0.35), tone(205, 0.5)];
        for (let i = 0; i < 18; i++) p.line(silver, 0.022, polar(0.38, (i / 18) * TAU), polar(0.46, (i / 18) * TAU));
        p.ball(silver, 0, 0, 0.38);
        p.clip((c) => c.arc(0, 0, 0.38, 0, TAU), () => {
          for (const [k, r0] of [0.17, 0.275].entries()) {
            const count = 10 + k * 5;
            for (let i = 0; i < count; i++) {
              const [a0, a1] = [((i + 0.12) / count) * TAU, ((i + 0.88) / count) * TAU];
              const color = pick([dim, white, dim, silver, gold, glowOf(i).body], wrap(i * 5 + k * 3 + seg, 12) / 12);
              p.facet(color, polar(r0, a0), polar(r0 + 0.085, a0), polar(r0 + 0.085, a1), polar(r0, a1));
            }
          }
        });
        p.ball(white, 0, 0, 0.165, 0.165, 0, 0.008);
        mien(p, 0, -0.02, 0.13, white, 'happy');
        places.forEach(({ at, turn, on, mood }, i) => {
          if (on) dances(p, at[0], at[1], 0.285, i, mood < 0.5 ? 'laugh' : 'happy', turn);
        });
      });

      slot(1.72, 0.7, (p) => {
        // Eleven arms and nobody to dance with
        const [x, y] = [0.02, -0.5];
        const body = single ? by(0.86) : tone(330, 0.7);
        const tip = single ? by(0.45) : tone(285, 0.5);
        p.disc(halo, x, y, 0.5);
        for (let i = 0; i < 11; i++) {
          const a = (i / 11) * TAU - Math.PI / 2;
          const droop = 0.09 * Math.cos(a);
          p.limb(body, [polar(0.1, a, x, y), polar(0.27, a, x, y), [x + Math.cos(a) * 0.41, y + Math.sin(a) * 0.36 + 0.03 + Math.abs(droop)]], [0.052, 0.042, 0.03]);
          p.ball(tip, x + Math.cos(a) * 0.41, y + Math.sin(a) * 0.36 + 0.03 + Math.abs(droop), 0.042);
        }
        p.ball(body, x, y, 0.2);
        mien(p, x, y - 0.02, 0.17, body, 'sad');
      });

      slot(2.55, 1.4, (p) => {
        // The whale comes in, and the party goes on inside
        const skin = single ? by(0.44) : tone(215, 0.42);
        const belly = single ? by(0.7) : lerpColor(tone(205, 0.72), white, 0.3);
        const mouth = single ? by(0.1) : tone(350, 0.28);
        const lit = single ? by(0.26) : tone(12, 0.44);
        p.at(0.04, 0.42, 1, (w) => {
          w.limb(skin, [[0.6, 0.06], [0.98, -0.08], [1.1, -0.42]], [0.3, 0.15, 0.06]);
          for (const s of [-1, 1]) w.blob(skin, [[1.1, -0.38], [1.1 + s * 0.14, -0.54], [1.1 + s * 0.32, -0.56], [1.1 + s * 0.24, -0.42], [1.12, -0.3]]);
          const body: Trace = (c) => traceSmooth(c, [[-0.72, -0.42], [-0.3, -0.6], [0.24, -0.54], [0.66, -0.26], [0.78, 0.1], [0.5, 0.38], [0, 0.5], [-0.5, 0.52], [-0.8, 0.44], [-0.3, 0.1]]);
          w.form(skin, body);
          // The lower half with its folds
          w.clip(body, () => {
            w.blob(belly, [[-0.9, 0.28], [-0.4, 0.34], [0.1, 0.24], [0.5, 0.28], [0.4, 0.7], [-0.9, 0.7]]);
            for (let i = 0; i < 4; i++) w.curve(skin, 0.018, [[-0.72 + i * 0.05, 0.38 + i * 0.04], [-0.2, 0.42 + i * 0.03], [0.28, 0.3 + i * 0.05]]);
          });
          const gape: Trace = (c) => traceSmooth(c, [[-0.82, -0.36], [-0.44, -0.4], [-0.02, -0.22], [0.12, 0.02], [-0.06, 0.24], [-0.46, 0.36], [-0.84, 0.36], [-0.72, 0]]);
          w.form(mouth, gape);
          w.clip(gape, () => {
            w.disc(lit, -0.34, 0, 0.36, 0.3);
            // Soft baleen, no teeth
            for (let i = 0; i < 17; i++) w.line(i % 2 ? belly : lerpColor(belly, skin, 0.4), 0.04, [-0.8 + i * 0.05, -0.5], [-0.79 + i * 0.05, -0.27 + i * 0.012 + (i % 2) * 0.02]);
          });
          // Inside
          w.line(belly, 0.014, [-0.3, -0.3], [-0.3, -0.14]);
          w.at(-0.3, -0.08, 0.085, (q) => {
            q.ball(white, 0, 0, 1);
            for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if ((i + j) % 2) q.flat(gold, i * 0.5 - 0.22, j * 0.5 - 0.22, 0.44, 0.44);
          }, 0, false, 0.12);
          for (const [i, [x, y]] of ([[-0.56, 0.1], [-0.3, 0.17], [-0.06, 0.06]] as const).entries()) w.at(x, y, 0.115, (q) => being(q, kindOf(i * 2 + row + seg), glowOf(i * 2 + 1 + row), 'laugh'), 0.2 * (i - 1), false, 0.07);
          const dark = distinct(skin, [ink, white], 80);
          w.arc(dark, 0.028, 0.3, -0.2, 0.06, 0.2, Math.PI - 0.2);
          w.blob(skin, [[0.18, 0.18], [0.42, 0.3], [0.44, 0.56], [0.26, 0.5], [0.1, 0.3]]);
          for (const [x, y, r] of [[0.44, -0.24, 0.03], [0.56, -0.12, 0.022], [0.02, -0.48, 0.026], [0.16, -0.42, 0.018]]) w.disc(belly, x, y, r);
        }, 0, false, 0.014);
      });
      // Everybody in front of it holds still
      const still = (at: number, y: number, n: number, chance: number) => {
        if (chance < dancers) slot(at, 0.5, (p) => dances(p, 0, y, 0.24, n, 'still', 0));
      };
      still(1.46, 0.28, 8, own[1]);
      still(1.62, 0.76, 9, own[2]);
      slot(2.66, 0.8, (p) => {
        // A pair
        hands(p, [-0.24, -0.66], [0.24, -0.64], 0.17, glowOf(1).body);
        hands(p, [-0.24, -0.7], [0.24, -0.7], -0.14, glowOf(1).body);
        dances(p, -0.27, -0.66, 0.25, 10, 'laugh', -0.25);
        dances(p, 0.27, -0.64, 0.25, 11, 'happy', 0.25);
      });
      if (own[3] < dancers) slot(3.5, 0.5, (p) => dances(p, 0, -0.6, 0.2, 12, 'laugh', own[4] - 0.5));
      if (own[5] < dancers) slot(3.7, 0.5, (p) => dances(p, 0, 0.84, 0.19, 13, 'happy', own[6] - 0.5));
    }
    ctx.restore();
  },
};
