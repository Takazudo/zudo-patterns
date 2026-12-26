import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jellySize', label: 'Jelly Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glowRings', label: 'Glow Rings', min: 1, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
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

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Poses for people ─────────

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Tones of things ─────────

interface Tones {
  by: (level: number) => string;
  white: string;
  gold: string;
  wood: string;
  leaf: string;
  sea: string;
  red: string;
  pink: string;
  sand: string;
  earth: string;
  /** The darkest blue, for nights and holes */
  deep: string;
}

/** What wood, leaves and water look like in this palette */
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, plain = level) => (single ? by(plain) : near(look, hue, level));
  return {
    by,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
    gold: tone(46, 0.72, 0.8),
    wood: tone(26, 0.44, 0.42),
    leaf: tone(140, 0.44, 0.5),
    sea: tone(205, 0.46, 0.4),
    red: tone(8, 0.5, 0.56),
    pink: tone(350, 0.72, 0.76),
    sand: tone(42, 0.84, 0.88),
    earth: tone(22, 0.3, 0.3),
    deep: single ? by(0.12) : lerpColor(near(look, 235, 0.22), ink, 0.3),
  };
}

/** The whole numbers whose places, `step` apart and moved by `off`, can show in the picture */
function places(half: number, off: number, step: number, margin = 0): number[] {
  const from = Math.ceil((-half - margin - off) / step);
  const to = Math.floor((half + margin - off) / step);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

interface Bar {
  look: Look;
  line: string;
  white: string;
  gold: string;
  steel: string;
  crust: string;
  crumb: string;
  shade: string;
  paints: readonly string[];
}

// ── Faces of things ─────────

type Air = 'cool' | 'happy' | 'scared' | 'sing' | 'sleep';

/** A small face about (0, 0), one wide */
function thingFace(pen: Pen, bar: Bar, base: string, air: Air) {
  const dark = distinct(base, [bar.look.ink, bar.look.pale], 100);
  if (air === 'cool') {
    // Sunglasses, because of the jelly
    pen.box(bar.shade, -0.5, -0.2, 0.46, 0.3, [0.06, 0.06, 0.16, 0.16], 0.05);
    pen.box(bar.shade, 0.04, -0.2, 0.46, 0.3, [0.06, 0.06, 0.16, 0.16], 0.05);
    pen.line(bar.line, 0.08, [-0.5, -0.17], [0.5, -0.17]);
    for (const x of [-0.4, 0.14]) pen.line(light(bar.look, bar.shade, 0.6), 0.05, [x, 0], [x + 0.13, -0.12]);
  } else for (const s of [-1, 1]) {
    if (air === 'happy' || air === 'sing') pen.arc(dark, 0.09, s * 0.27, 0, 0.12, Math.PI * 1.1, Math.PI * 1.9);
    else if (air === 'sleep') pen.arc(dark, 0.08, s * 0.27, -0.08, 0.12, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(dark, s * 0.25, -0.04, 0.08, 0.11);
      pen.line(dark, 0.06, [s * 0.14, -0.28], [s * 0.38, -0.2]);
    }
  }
  if (air === 'sing' || air === 'scared') pen.disc(dark, 0, 0.27, air === 'sing' ? 0.15 : 0.09, air === 'sing' ? 0.14 : 0.11);
  else pen.arc(dark, 0.08, 0, 0.12, 0.17, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Thin arms and legs of a thing that is `w` wide and stands on y = 0 */
function limbs(pen: Pen, color: string, w: number, y: number, how: Air, step: number) {
  for (const s of [-1, 1]) {
    pen.line(color, 0.05, [s * w * 0.24, -0.2], [s * w * (0.24 + 0.1 * step), -0.03], [s * w * (0.24 + 0.1 * step) + 0.08, -0.02]);
    const up = how === 'scared' ? -0.22 : how === 'sing' || (how === 'happy' && s > 0) ? -0.3 : 0.18;
    pen.curve(color, 0.05, [[s * w * 0.48, y], [s * (w * 0.5 + 0.14), y + (up > 0 ? 0.1 : -0.02)], [s * (w * 0.5 + (how === 'scared' ? -0.04 : 0.17)), y + up]]);
  }
}

// ── Jellies. They stand on y = 0, about one wide and one high. ─────────

type Glow = readonly [dark: string, mid: string, lit: string];
const JELLIES: readonly ((pen: Pen, tones: Glow, bar: Bar) => void)[] = [
  // Ribbed dome
  (pen, [dark, mid, lit]) => {
    const dome = (c: Ctx) => {
      c.moveTo(-0.5, 0);
      c.bezierCurveTo(-0.5, -0.5, -0.42, -0.92, 0, -0.92);
      c.bezierCurveTo(0.42, -0.92, 0.5, -0.5, 0.5, 0);
      c.closePath();
    };
    pen.form(mid, dome);
    pen.clip(dome, () => {
      for (const x of [-0.36, 0, 0.36]) pen.form(x ? dark : lit, (c) => {
        c.moveTo(x * 1.1 - 0.1, 0);
        c.quadraticCurveTo(x * 0.9 - 0.1, -0.7, x * 0.2, -0.95);
        c.quadraticCurveTo(x * 0.9 + 0.1, -0.7, x * 1.1 + 0.1, 0);
      }, 0);
    });
  },
  // Three storeys
  (pen, [dark, mid, lit]) => {
    for (const [y, w, h, c] of [[0, 0.52, 0.36, dark], [-0.34, 0.39, 0.32, mid], [-0.64, 0.26, 0.28, lit]] as const) {
      pen.box(c, -w, y - h, w * 2, h, [0.12, 0.12, 0.03, 0.03]);
      for (let i = -2; i <= 2; i++) pen.disc(c === lit ? mid : lit, i * w * 0.36, y - h * 0.45, w * 0.1, h * 0.26);
    }
    pen.ball(mid, 0, -0.97, 0.09);
  },
  // A ring mould
  (pen, [dark, mid, lit]) => {
    pen.ball(mid, 0, -0.3, 0.56, 0.32);
    for (let i = 0; i < 7; i++) pen.limb(i % 2 ? dark : lit, [[(i - 3) * 0.06, -0.52], [(i - 3) * 0.155, -0.36], [(i - 3) * 0.15, -0.1]], [0.03, 0.055, 0.04], 0);
    pen.ball(dark, 0, -0.52, 0.2, 0.09);
    pen.ball(lit, 0, -0.62, 0.12);
  },
  // A star castle
  (pen, [dark, mid, lit]) => {
    pen.poly(mid, [[-0.52, 0], [-0.44, -0.5], [-0.54, -0.74], [-0.28, -0.64], [0, -1.02], [0.28, -0.64], [0.54, -0.74], [0.44, -0.5], [0.52, 0]]);
    pen.facet(lit, [-0.52, 0], [-0.44, -0.5], [-0.54, -0.74], [-0.28, -0.64], [-0.26, 0]);
    pen.facet(dark, [0.52, 0], [0.44, -0.5], [0.54, -0.74], [0.28, -0.64], [0.26, 0]);
    pen.facet(lit, [0, -1.02], [0.12, -0.5], [0, 0], [-0.12, -0.5]);
  },
  // A fish
  (pen, [dark, mid, lit], bar) => {
    pen.blob(mid, [[-0.5, -0.02], [-0.56, -0.36], [-0.3, -0.68], [0.1, -0.72], [0.36, -0.44], [0.62, -0.72], [0.62, -0.02], [0, 0.0]]);
    for (const [x, y] of [[-0.06, -0.5], [0.12, -0.4], [-0.06, -0.26], [0.12, -0.16], [0.28, -0.26]]) pen.arc(dark, 0.05, x, y, 0.1, -1, 1.4);
    pen.limb(lit, [[-0.2, -0.64], [-0.12, -0.36], [-0.2, -0.04]], [0.03, 0.05, 0.03], 0);
    pen.disc(bar.line, -0.38, -0.4, 0.05);
    for (const y of [-0.56, -0.36, -0.16]) pen.line(lit, 0.04, [0.44, y + (y + 0.36) * -0.3], [0.56, y]);
  },
  // Jam that has stayed in its jar
  (pen, [dark, mid, lit], bar) => {
    pen.box(dark, -0.38, -0.84, 0.76, 0.84, 0.13);
    pen.flat(mid, -0.32, -0.7, 0.64, 0.64, 0.09);
    pen.flat(lit, -0.27, -0.64, 0.1, 0.5, 0.05);
    for (const [x, y, r] of [[0.02, -0.5, 0.07], [0.18, -0.3, 0.09], [-0.04, -0.2, 0.06]]) pen.disc(lit, x, y, r);
    pen.box(bar.white, -0.42, -0.98, 0.84, 0.18, 0.05);
    for (let i = 0; i < 4; i++) pen.flat(dark, -0.4 + i * 0.2, -0.96, 0.1, 0.14);
  },
  // A hill of cubes
  (pen, [dark, mid, lit]) => {
    for (const [x, y, t] of [[-0.42, 0, 0], [-0.12, 0, 0], [0.18, 0, 0], [-0.27, -0.28, 0.1], [0.05, -0.28, -0.1], [-0.1, -0.56, 0.2]]) pen.at(x + 0.14, y - 0.14, 1, (p) => {
      p.box(mid, -0.14, -0.14, 0.28, 0.28, 0.05);
      p.flat(lit, -0.11, -0.11, 0.22, 0.08, 0.03);
      p.flat(dark, 0.05, -0.02, 0.06, 0.13, 0.02);
    }, t);
  },
  // A wobbling cone
  (pen, [dark, mid, lit]) => {
    pen.limb(dark, [[0, -0.12], [0, -0.121]], [0.5, 0.5].map((r) => r * 0.24));
    for (const [y, w, x, c] of [[-0.12, 0.5, 0, dark], [-0.32, 0.41, 0.03, mid], [-0.51, 0.32, -0.02, lit], [-0.68, 0.23, 0.02, mid], [-0.83, 0.14, 0, lit]] as const) pen.ball(c, x, y, w, 0.125);
    pen.disc(lit, -0.28, -0.14, 0.07, 0.04);
  },
];

// ── Guests. They stand on y = 0 and are about one high. ─────────

interface Guest {
  bar: Bar;
  color: string;
  air: Air;
  roll: number;
}

const toast = (pen: Pen, { bar, air, roll }: Guest) => {
  limbs(pen, bar.crust, 0.66, -0.52, air, roll);
  const slice = (k: number) => (c: Ctx) => {
    c.moveTo(-0.3 * k, -0.18 - (1 - k) * 0.3);
    c.lineTo(-0.31 * k, -0.6);
    c.bezierCurveTo(-0.52 * k, -0.7, -0.42 * k, -1 * (0.5 + k / 2), 0, -0.95 * (0.5 + k / 2));
    c.bezierCurveTo(0.42 * k, -1 * (0.5 + k / 2), 0.52 * k, -0.7, 0.31 * k, -0.6);
    c.lineTo(0.3 * k, -0.18 - (1 - k) * 0.3);
    c.closePath();
  };
  pen.form(bar.crust, slice(1));
  pen.form(bar.crumb, slice(0.84), 0);
  pen.at(0, -0.62, 0.56, (p) => thingFace(p, bar, bar.crumb, air), 0, false, 0.05);
};

const GUESTS: readonly ((pen: Pen, guest: Guest) => void)[] = [
  toast,
  // Spoon with rubber gloves
  (pen, { bar, color, air }) => {
    pen.limb(bar.steel, [[0, -0.5], [0, -0.02]], [0.05, 0.075]);
    for (const s of [-1, 1]) {
      const end: Dot = [s * 0.36, air === 'sing' ? -0.62 : -0.24];
      pen.curve(bar.steel, 0.05, [[0, -0.42], [s * 0.2, -0.36], end]);
      pen.limb(color, [[s * 0.2, -0.37], end], [0.07, 0.075]);
      for (const k of [-1, 0, 1]) pen.limb(color, [end, [end[0] + s * 0.08 + k * 0.03, end[1] + (air === 'sing' ? -0.12 : 0.12) + k * s * 0.04]], [0.035, 0.026]);
    }
    pen.ball(bar.steel, 0, -0.76, 0.25, 0.3);
    pen.disc(light(bar.look, bar.steel, 0.5), 0, -0.74, 0.19, 0.24);
    pen.at(0, -0.74, 0.36, (p) => thingFace(p, bar, bar.white, air), 0, false, 0.05);
  },
  // Fork
  (pen, { bar, color, air, roll }) => {
    limbs(pen, bar.steel, 0.24, -0.48, air, roll);
    pen.limb(bar.steel, [[0, -0.6], [0, -0.14]], [0.07, 0.08]);
    for (const x of [-0.17, -0.057, 0.057, 0.17]) pen.limb(bar.steel, [[x, -0.7], [x, -1.02]], [0.034, 0.026]);
    pen.box(bar.steel, -0.22, -0.8, 0.44, 0.34, [0, 0, 0.18, 0.18]);
    pen.at(0, -0.64, 0.4, (p) => thingFace(p, bar, bar.steel, air), 0, false, 0.05);
    for (const s of [-1, 1]) pen.poly(color, [[0, -0.4], [s * 0.13, -0.47], [s * 0.13, -0.33]]);
  },
  toast,
  // An egg in its cup
  (pen, { bar, color, air }) => {
    pen.ball(bar.white, 0, -0.64, 0.27, 0.35);
    pen.at(0, -0.66, 0.42, (p) => thingFace(p, bar, bar.white, air), 0, false, 0.05);
    pen.form(color, (c) => {
      c.moveTo(-0.3, -0.46);
      c.bezierCurveTo(-0.28, -0.1, 0.28, -0.1, 0.3, -0.46);
      c.quadraticCurveTo(0, -0.36, -0.3, -0.46);
    });
    pen.poly(color, [[-0.07, -0.2], [0.07, -0.2], [0.22, 0], [-0.22, 0]]);
    for (const x of [-0.14, 0, 0.14]) pen.disc(bar.white, x, -0.32 - (x ? 0.01 : -0.02), 0.035);
  },
  // Cheese
  (pen, { bar, air, roll }) => {
    limbs(pen, deep(bar.look, bar.gold, 0.4), 0.6, -0.4, air, roll);
    pen.poly(bar.gold, [[-0.4, -0.18], [-0.4, -0.56], [0.12, -0.86], [0.42, -0.62], [0.42, -0.18]]);
    pen.facet(light(bar.look, bar.gold, 0.45), [-0.4, -0.56], [0.12, -0.86], [0.42, -0.62]);
    for (const [x, y, r] of [[-0.29, -0.27, 0.05], [0.31, -0.5, 0.055], [0.3, -0.27, 0.04]]) pen.disc(deep(bar.look, bar.gold, 0.35), x, y, r);
    pen.at(0, -0.4, 0.42, (p) => thingFace(p, bar, bar.gold, air), 0, false, 0.05);
  },
  // A sardine that reads
  (pen, { bar, color }) => {
    pen.poly(bar.steel, [[-0.02, -0.18], [-0.24, 0], [0.22, 0]]);
    pen.limb(bar.steel, [[0, -0.12], [-0.04, -0.4], [0, -0.7], [0.12, -0.86]], [0.07, 0.17, 0.18, 0.09]);
    pen.limb(light(bar.look, bar.steel, 0.55), [[0.06, -0.24], [0.06, -0.5]], [0.05, 0.08], 0);
    for (const y of [-0.3, -0.42, -0.54]) pen.arc(deep(bar.look, bar.steel, 0.35), 0.025, -0.1, y, 0.06, 1.6, 4.4);
    pen.disc(bar.line, 0.06, -0.76, 0.04, 0.045);
    pen.stroke(bar.gold, 0.03, (c) => c.arc(0.06, -0.76, 0.09, 0, TAU));
    pen.curve(bar.steel, 0.06, [[0.06, -0.5], [0.2, -0.38], [0.32, -0.46]]);
    pen.poly(color, [[0.2, -0.62], [0.38, -0.54], [0.56, -0.62], [0.56, -0.34], [0.38, -0.26], [0.2, -0.34]]);
    for (const s of [-1, 1]) {
      pen.facet(bar.white, [0.38, -0.55], [0.38 + s * 0.15, -0.62], [0.38 + s * 0.15, -0.39], [0.38, -0.31]);
      for (const y of [-0.52, -0.45]) pen.line(bar.steel, 0.018, [0.38 + s * 0.04, y + 0.03], [0.38 + s * 0.12, y]);
    }
  },
  // Teapot
  (pen, { bar, color, air, roll }) => {
    limbs(pen, bar.steel, 0.5, -0.4, 'cool', roll);
    pen.stroke(color, 0.08, (c) => c.arc(-0.36, -0.5, 0.15, 1.2, 5));
    pen.limb(color, [[0.26, -0.4], [0.44, -0.52], [0.5, -0.7]], [0.09, 0.055, 0.045]);
    pen.ball(color, 0, -0.46, 0.35, 0.3);
    pen.box(bar.white, -0.2, -0.78, 0.4, 0.08, 0.04);
    pen.ball(color, 0, -0.84, 0.06);
    pen.at(0, -0.48, 0.44, (p) => thingFace(p, bar, color, air), 0, false, 0.05);
  },
  // A strawberry
  (pen, { bar, color, air, roll }) => {
    limbs(pen, bar.steel, 0.5, -0.5, air, roll);
    pen.blob(color, [[0, -0.82], [0.32, -0.76], [0.32, -0.46], [0, -0.14], [-0.32, -0.46], [-0.32, -0.76]]);
    for (const [x, y] of [[-0.2, -0.4], [0.2, -0.4], [0, -0.26], [-0.1, -0.34], [0.1, -0.34]]) pen.disc(bar.gold, x, y, 0.02, 0.03);
    pen.form(bar.paints[Math.floor(roll * bar.paints.length) % bar.paints.length], starAt(0, -0.82, 0.24, 6, 0.4));
    pen.at(0, -0.6, 0.42, (p) => thingFace(p, bar, color, air), 0, false, 0.05);
  },
];

// scheme-mode: semantic — a dark kitchen from the darkest tone, foregrounds for the glowing jellies
export const electricJellyToast: PatternGenerator = {
  name: 'electric-jelly-toast',
  displayName: 'Electric Jelly Toast',
  description:
    'The jelly glows since somebody left it near the plug: the toast is afraid to sit beside it, a spoon wears rubber gloves, a sardine reads by its light all night, and breakfast in sunglasses is a disco.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jellySize = getParam(options, paramDefs, 'jellySize');
    const glowRings = getParam(options, paramDefs, 'glowRings');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 80);
    const [slideX, slideY, firstJelly, firstColor, firstGuest] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line } = openStage(ctx, options, look, unit, 0.012);
    const { by, white } = tonesOf(look);
    const vivid = single ? [by(0.72), by(0.82), by(0.64)] : look.brights.map((color) => toned(look, color, 0.68));
    const wall = single ? by(0.06) : lerpColor(near(look, 245, 0.14), ink, 0.35);
    const table = single ? by(0.22) : lerpColor(near(look, 265, 0.24), ink, 0.25);
    const bar: Bar = {
      look, line, white, gold: single ? by(0.7) : near(look, 46, 0.72),
      steel: single ? by(0.66) : lerpColor(near(look, 210, 0.66), pale, 0.3),
      crust: single ? by(0.42) : near(look, 26, 0.46),
      crumb: single ? by(0.86) : lerpColor(near(look, 38, 0.8), pale, 0.35),
      shade: single ? by(0.1) : lerpColor(ink, near(look, 280, 0.3), 0.4),
      paints: vivid,
    };

    const across = 1.42;
    const down = 1;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.6];
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const rows = places(halfY, offY, down, 0.95);
    const spots = rows.map((row) => {
      const shift = wrap(row, 2) * across * 0.5 + offX;
      return { row, floor: row * down + offY + 0.4, shift, cols: places(halfX, shift, across, 1) };
    });
    const colorOf = (row: number, col: number) => cycle(vivid, col * 2 + row * 3, firstColor);
    for (const { row, floor, shift, cols } of spots) {
      const [y0, h] = [floor - down + 0.13, down - 0.13];
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX - 0.1, y0, halfX * 2 + 0.2, h + 0.01);
      ctx.clip();
      // Tiles
      for (const i of places(halfX, offX, 0.22, 0.2)) for (let k = 0; k < 4; k++) if (wrap(i + k, 2) === 0) pen.flat(lerpColor(wall, table, 0.35), i * 0.22 + offX, floor - 0.22 * (k + 1), 0.22, 0.22);
      // Light in flat rings
      for (let ring = glowRings; ring > 0; ring--) for (const col of cols) {
        const r = 0.36 + ring * 0.115;
        pen.disc(lerpColor(wall, colorOf(row, col), 0.1 + 0.46 * ((glowRings + 1 - ring) / glowRings) ** 1.2), col * across + shift, floor - 0.34, r * jellySize);
      }
      ctx.restore();
      // The cable that did it
      for (const col of cols) {
        const x = col * across + shift;
        const cord = lerpColor(wall, ink, 0.75);
        pen.curve(single ? by(0.4) : cord, 0.022, [[x + 0.3, floor - 0.02], [x + 0.46, floor - 0.1], [x + 0.62, floor - 0.02], [x + 0.71, floor - 0.12], [x + 0.71, floor - 0.62]]);
        pen.box(bar.white, x + 0.655, floor - 0.72, 0.11, 0.13, 0.02);
        for (const s of [-1, 1]) pen.disc(line, x + 0.71 + s * 0.02, floor - 0.66, 0.009);
      }
      // The table, with a cloth that catches the light
      pen.flat(table, -halfX - 0.1, floor - 0.01, halfX * 2 + 0.2, 0.15);
      for (const col of cols) {
        const x = col * across + shift;
        for (let ring = Math.min(3, glowRings); ring > 0; ring--) pen.disc(lerpColor(table, colorOf(row, col), 0.25 + (3 - ring) * 0.22), x, floor + 0.035, (0.32 + ring * 0.11) * jellySize, 0.02 + ring * 0.013);
      }
      for (const i of places(halfX, offX, 0.13, 0.1)) pen.form(lerpColor(table, wrap(i, 2) ? white : vivid[wrap(row, vivid.length)], wrap(i, 2) ? 0.55 : 0.6), (c) => c.arc(i * 0.13 + offX, floor + 0.1, 0.065, 0, Math.PI), 0);
      pen.flat(lerpColor(table, white, 0.55), -halfX - 0.1, floor + 0.083, halfX * 2 + 0.2, 0.02);
    }
    // A ball for the disco
    for (const { row, floor, shift, cols } of spots) for (const col of cols) {
      const [chance] = rolls(placeAt(row, col, 9), 1);
      if (chance > 0.5) continue;
      const [x, y] = [col * across + shift + 0.71, floor - 0.68];
      pen.line(bar.steel, 0.012, [x, floor - down + 0.1], [x, y]);
      pen.ball(bar.steel, x, y, 0.12);
      pen.clip((c) => c.arc(x, y, 0.118, 0, TAU), () => {
        for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) if ((i + k) % 2) pen.flat(cycle(vivid, i * 2 + k, firstColor), x - 0.12 + i * 0.04, y - 0.12 + k * 0.04, 0.04, 0.04);
      });
      pen.disc(white, x - 0.045, y - 0.05, 0.022);
      for (const [dx, dy, r] of [[-0.24, 0.1, 0.034], [0.26, 0.04, 0.04], [-0.17, 0.27, 0.026], [0.2, 0.25, 0.03]]) pen.at(x + dx, y + dy, r, (p) => p.poly(cycle(vivid, col + Math.round(dx * 9), firstColor), [[0, -1.3], [0.9, 0], [0, 1.3], [-0.9, 0]], 0));
    }
    for (const { row, floor, shift, cols } of spots) for (const col of cols) {
      const x = col * across + shift;
      const own = rolls(placeAt(row, col), 12);
      const color = colorOf(row, col);
      const serial = col + row * 3;
      // A plate and the jelly on it
      pen.ball(bar.white, x, floor + 0.005, 0.37 * jellySize, 0.035);
      pen.at(x, floor - 0.015, 0.62 * jellySize, (p) => cycle(JELLIES, serial, firstJelly)(p, [lerpColor(color, line, 0.3), color, lerpColor(color, white, 0.6)], bar), (own[0] - 0.5) * 0.1, own[1] < 0.5, 0.02);
      for (let i = 0; i < 4; i++) {
        const [dx, dy] = polar(0.42 + own[2 + i] * 0.1, Math.PI * (1.12 + i * 0.25), x, floor - 0.32);
        pen.at(dx, dy, 0.032, (p) => p.poly(lerpColor(color, white, 0.65), [[0, -1.4], [0.3, -0.3], [1.4, 0], [0.3, 0.3], [0, 1.4], [-0.3, 0.3], [-1.4, 0], [-0.3, -0.3]], 0));
      }
      for (const k of [0, 1]) {
        const [come, what, air, tint, size] = rolls(placeAt(row, col, 1 + k), 5);
        if (come > guests) continue;
        const n = wrap(serial * 2 + k + Math.floor(firstGuest * GUESTS.length), GUESTS.length);
        const dyes = distinct(wall, [cycle(vivid, serial + k * 2 + 1, tint), ...vivid, white], 100);
        const mood: Air = GUESTS[n] === toast && k === 0 ? 'scared' : (['cool', 'sing', 'cool', 'happy', 'cool'] as const)[Math.floor(air * 5)];
        const spread = k ? 0.52 : 0.92;
        pen.at(x + spread, floor + 0.02 + k * 0.03, 0.4 + size * 0.07, (p) => GUESTS[n](p, { bar, color: dyes, air: mood, roll: what }), mood === 'scared' ? 0.1 : (air - 0.5) * 0.24, tint < 0.5, 0.028);
      }
    }
    ctx.restore();
  },
};
