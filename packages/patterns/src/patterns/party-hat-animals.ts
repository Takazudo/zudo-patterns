import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hatSize', label: 'Hat Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'party', label: 'Party (garlands, cake and trumpets)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const fract = (value: number) => value - Math.floor(value);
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

// ── Hats. A cone of height one that stands on y = 0. ─────────

const HAT_KINDS = 16;
const HAT_HALF = 0.37;
/** Half the width of the cone at a height from 0 to 1 */
const hatWidth = (h: number) => HAT_HALF * (1 - h);

/** A line around the cone at one height, bent like its rim */
const around = (h: number, dy = 0): Dot[] => [[-hatWidth(h) - 0.02, -h + dy], [0, -h + dy + 0.16 * (1 - h)], [hatWidth(h) + 0.02, -h + dy]];

function hatPattern(pen: Pen, kind: number, a: string, b: string) {
  const ring = (color: string, h: number, wide: number) => pen.stroke(color, wide, (c) => {
    const [from, by, to] = around(h);
    c.moveTo(...from);
    c.quadraticCurveTo(by[0], by[1] + 0.06, ...to);
  });
  /** A spot on the cone: `u` from -1 to 1 across it, `h` its height */
  const spot = (u: number, h: number): Dot => [u * hatWidth(h), -h + 0.11 * (1 - h) * (1 - u * u)];
  const zigzag = (color: string, h: number, high: number, teeth: number, wide: number) => pen.line(color, wide, ...Array.from({ length: teeth * 2 + 1 }, (_, i) => spot(-1.1 + (i / teeth) * 1.1, h + (i % 2 ? high : 0))));
  if (kind === 0) for (const h of [0.02, 0.27, 0.52, 0.77]) ring(a, h, 0.115);
  if (kind === 1) for (const [i, h] of [0.06, 0.3, 0.54, 0.78].entries()) zigzag(i % 2 ? b : a, h, 0.12, 5 - i, 0.07);
  if (kind === 2) for (let j = 0; j < 5; j++) for (let i = -2; i <= 2; i++) pen.disc(j % 2 ? b : a, ...spot((i + (j % 2) * 0.5) * 0.42, 0.06 + j * 0.18), 0.052 - j * 0.004);
  if (kind === 3) for (let i = 0; i < 6; i++) {
    const h = -0.12 + i * 0.2;
    pen.stroke(i % 2 ? b : a, 0.1, (c) => {
      c.moveTo(-hatWidth(h) - 0.05, -h);
      c.quadraticCurveTo(0, -h + 0.02, hatWidth(h + 0.3) + 0.05, -h - 0.26);
    });
  }
  if (kind === 4) for (let j = 0; j < 6; j++) for (let i = -2; i <= 2; i++) {
    const [u, h] = [(i + (j % 2) * 0.5) * 0.66, 0.04 + j * 0.15];
    pen.facet((i + j) % 2 ? b : a, spot(u, h + 0.15), spot(u + 0.33, h), spot(u, h - 0.15), spot(u - 0.33, h));
  }
  if (kind === 5) for (let i = -2; i <= 2; i++) pen.facet(i % 2 ? b : a, [0, -1], spot(i * 0.4 - 0.1, -0.02), spot(i * 0.4 + 0.1, -0.02));
  if (kind === 6) for (let i = 0; i < 5; i++) pen.line(i % 2 ? b : a, 0.075, spot(-1.1, 0.2 + i * 0.19), spot(0, i * 0.19 - 0.02), spot(1.1, 0.2 + i * 0.19));
  if (kind === 7) for (const [u, h, r] of [[-0.45, 0.16, 0.1], [0.5, 0.22, 0.08], [0, 0.38, 0.1], [-0.3, 0.56, 0.06], [0.35, 0.62, 0.06], [0, 0.76, 0.045]]) {
    const [x, y] = spot(u, h);
    pen.facet(r > 0.07 ? a : b, ...Array.from({ length: 10 }, (_, k) => polar(k % 2 ? r * 0.45 : r, (k / 10) * TAU - Math.PI / 2, x, y)));
  }
  if (kind === 8) for (let j = 0; j < 6; j++) for (let i = -2; i < 2; i++) if ((i + j) % 2 === 0) pen.facet(a, spot(i * 0.5, j * 0.16), spot(i * 0.5 + 0.5, j * 0.16), spot(i * 0.5 + 0.5, j * 0.16 + 0.16), spot(i * 0.5, j * 0.16 + 0.16));
  if (kind === 9) for (let j = 5; j >= 0; j--) for (let i = -2; i <= 2; i++) {
    const [x, y] = spot((i + (j % 2) * 0.5) * 0.5, 0.02 + j * 0.15);
    pen.ball((i + j) % 2 ? a : b, x, y - 0.05, 0.1 - j * 0.009, 0.1, 0, 0.018);
  }
  if (kind === 10) pen.facet(a, [0, -1], [0, 0.2], [0.6, 0.2]);
  if (kind === 10) for (const s of [-1, 1]) for (const h of [0.14, 0.4, 0.64]) pen.disc(s < 0 ? a : b, ...spot(s * 0.5, h), 0.055 - h * 0.03);
  if (kind === 11) for (const [j, h] of [0, 0.3, 0.6].entries()) for (let i = -3 + j; i < 3 - j; i++) {
    const w = 1 / (3 - j);
    pen.facet((i + j) % 2 ? b : a, spot(i * w, h), spot((i + 1) * w, h), spot((i + 0.5) * w, h + 0.22));
  }
  if (kind === 12) for (const [i, h] of [0.1, 0.34, 0.58, 0.8].entries()) pen.curve(i % 2 ? b : a, 0.07, Array.from({ length: 9 }, (_, k) => spot(-1.1 + (k / 8) * 2.2, h + (k % 2 ? 0.035 : -0.035))));
  if (kind === 13) for (const [r, color] of [[0.3, a], [0.2, b], [0.1, a]] as const) pen.disc(color, 0, -0.24, r, r);
  if (kind === 13) for (const h of [0.66, 0.84]) ring(b, h, 0.06);
  if (kind === 14) for (let j = 0; j < 5; j++) for (let i = -2; i <= 2; i++) {
    const [x, y] = spot((i + (j % 2) * 0.5) * 0.44, 0.06 + j * 0.18);
    pen.line((i + j) % 3 ? a : b, 0.04, polar(0.045, i * 2 + j, x, y), polar(-0.045, i * 2 + j, x, y));
  }
  if (kind === 15) for (const [x, y, s] of [[-0.12, -0.12, 0.15], [0.12, -0.36, 0.11], [-0.03, -0.62, 0.07]]) pen.form(a, (c) => {
    c.moveTo(x, y + s * 0.7);
    c.bezierCurveTo(x - s * 1.3, y - s * 0.2, x - s * 0.6, y - s, x, y - s * 0.35);
    c.bezierCurveTo(x + s * 0.6, y - s, x + s * 1.3, y - s * 0.2, x, y + s * 0.7);
  }, 0);
}

/** Cone with one of sixteen designs and something on top */
function partyHat(pen: Pen, kind: number, colors: readonly string[], roll: number) {
  const { look } = pen;
  const first = Math.floor(roll * colors.length);
  const base = colors[first];
  const a = distinct(base, [colors[(first + 1) % colors.length], colors[(first + 3) % colors.length], look.pale, look.ink], 90);
  const b = distinct(base, [look.pale, ...colors, look.ink], 90);
  const cone = (c: Ctx) => {
    c.moveTo(0, -1);
    c.lineTo(HAT_HALF, 0);
    c.quadraticCurveTo(0, 0.22, -HAT_HALF, 0);
    c.closePath();
  };
  pen.form(base, cone);
  pen.clip(cone, () => {
    hatPattern(pen, kind, a, b);
    pen.facet(withAlpha(look.ink, 0.16), [0, -1], [HAT_HALF * 0.42, 0.2], [HAT_HALF + 0.1, 0.2]);
  });
  const top = Math.floor(fract(roll * 7.3) * 4);
  if (top === 0) for (let i = 0; i < 9; i++) pen.disc(i % 2 ? b : a, ...polar(0.075, (i / 8) * TAU, 0, -1.02), 0.062);
  else if (top === 1) for (let i = 0; i < 7; i++) pen.limb(i % 2 ? b : a, [[0, -0.97], polar(0.16, -Math.PI * (0.1 + (i / 6) * 0.8), 0, -1.0), polar(0.24, -Math.PI * ((i / 6) * 1.1 - 0.05), 0, -0.96)], [0.018, 0.024, 0.012], 0);
  else if (top === 2) pen.poly(b, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.07 : 0.15, (k / 10) * TAU - Math.PI / 2, 0, -1.07)));
  else pen.ball(a, 0, -1.04, 0.105);
  // A fringe or a band closes the rim
  if (fract(roll * 3.7) < 0.55) for (let i = 0; i < 8; i++) {
    const u = -0.92 + (i / 7) * 1.84;
    pen.ball(b, u * HAT_HALF, 0.11 * (1 - u * u) - 0.005, 0.062, 0.062, 0, 0.02);
  } else pen.stroke(a, 0.07, (c) => {
    c.moveTo(-HAT_HALF + 0.01, -0.03);
    c.quadraticCurveTo(0, 0.18, HAT_HALF - 0.01, -0.03);
  });
}

// ── Heads with a radius of about one, looking at us ─────────

type Mood3 = 'dot' | 'happy' | 'wink';
interface Coats {
  gold: string;
  rust: string;
  grey: string;
  violet: string;
  pink: string;
  green: string;
  white: string;
  dark: string;
  fox: string;
  blue: string;
}

function eyePair(pen: Pen, x: number, y: number, mood: Mood3, on: string, size = 0.13) {
  const color = distinct(on, [pen.look.ink, pen.look.pale], 95);
  // Pale discs in a dark face would stare, so a dark face always laughs
  const laughs = mood === 'happy' || color === pen.look.pale;
  for (const s of [-1, 1]) {
    if (laughs || (mood === 'wink' && s > 0)) pen.arc(color, 0.1, s * x, y + 0.08, size * 1.3, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.disc(color, s * x, y, size, size * 1.18);
      pen.disc(distinct(color, [pen.look.pale, pen.look.ink]), s * x - size * 0.3, y - size * 0.42, size * 0.34);
    }
  }
}

function smile(pen: Pen, y: number, wide: number, on: string, open = false) {
  const color = distinct(on, [pen.look.ink, pen.look.pale], 95);
  if (open) pen.form(lerpColor(color, near(pen.look, 4, 0.4), 0.45), (c) => {
    c.moveTo(-wide, y);
    c.quadraticCurveTo(0, y + 0.1, wide, y);
    c.quadraticCurveTo(0, y + wide * 1.7, -wide, y);
  }, 0.05, color);
  else pen.stroke(color, 0.085, (c) => {
    c.moveTo(-wide, y);
    c.quadraticCurveTo(0, y + wide * 0.95, wide, y);
  });
}

function blush(pen: Pen, x: number, y: number, on: string) {
  for (const s of [-1, 1]) pen.disc(lerpColor(on, near(pen.look, 6, 0.5), 0.36), s * x, y, 0.2, 0.14);
}

interface Guest {
  /** Where the hat sits on the head */
  hat: Dot;
  /** Size of the hat beside others, and its turn */
  wide?: number;
  turn?: number;
  coat: keyof Coats;
  belly?: keyof Coats;
  mouth: Dot;
  /** Drawn before the body, such as a mane */
  behind?: (pen: Pen, coats: Coats) => void;
  face: (pen: Pen, coats: Coats, mood: Mood3) => void;
}

const both = (draw: (s: -1 | 1) => void) => {
  draw(-1);
  draw(1);
};

const GUESTS: readonly Guest[] = [
  { // Lion
    hat: [0, -0.98], coat: 'gold', belly: 'gold', mouth: [0.2, 0.6],
    behind: (pen, { rust }) => {
      for (let i = 0; i < 13; i++) pen.ball(rust, ...polar(1.08, (i / 13) * TAU + 0.2, 0, 0.02), 0.42);
      pen.disc(rust, 0, 0, 1.2);
    },
    face: (pen, { gold, white, rust }, mood) => {
      both((s) => pen.ball(gold, s * 0.78, -0.7, 0.27));
      pen.ball(gold, 0, 0, 0.94, 0.92);
      both((s) => pen.disc(white, s * 0.21, 0.42, 0.29, 0.24));
      pen.blob(lerpColor(rust, pen.look.ink, 0.35), [[-0.2, 0.16], [0.2, 0.16], [0, 0.4]], 0);
      eyePair(pen, 0.4, -0.08, mood, gold);
      smile(pen, 0.5, 0.26, white, true);
      both((s) => [0, 1].forEach((k) => pen.disc(pen.look.ink, s * (0.3 + k * 0.1), 0.38 + k * 0.08, 0.025)));
    },
  },
  { // Elephant
    hat: [0, -0.86], coat: 'grey', mouth: [0.8, 0.9],
    behind: (pen, { grey, pink }) => both((s) => {
      pen.blob(grey, [[s * 0.6, -0.6], [s * 1.3, -0.95], [s * 1.82, -0.35], [s * 1.68, 0.5], [s * 1.1, 0.72], [s * 0.7, 0.4]]);
      pen.blob(lerpColor(grey, pink, 0.5), [[s * 0.85, -0.4], [s * 1.3, -0.65], [s * 1.58, -0.25], [s * 1.45, 0.32], [s * 1.05, 0.45]], 0);
    }),
    face: (pen, { grey, white }, mood) => {
      pen.blob(grey, [[0, -0.98], [0.62, -0.8], [0.86, -0.1], [0.6, 0.55], [0, 0.72], [-0.6, 0.55], [-0.86, -0.1], [-0.62, -0.8]]);
      both((s) => pen.limb(white, [[s * 0.42, 0.45], [s * 0.6, 0.82]], [0.1, 0.035]));
      pen.limb(grey, [[0, 0.1], [0.02, 0.75], [0.3, 1.2], [0.75, 1.12], [0.82, 0.8]], [0.3, 0.25, 0.2, 0.17, 0.15]);
      for (const [x, y, w] of [[0.01, 0.42, 0.18], [0.04, 0.66, 0.16], [0.14, 0.9, 0.14]]) pen.line(lerpColor(grey, pen.look.ink, 0.35), 0.05, [x - w, y + 0.02], [x + w, y - 0.02]);
      eyePair(pen, 0.46, -0.12, mood, grey);
      blush(pen, 0.62, 0.2, grey);
    },
  },
  { // Pig
    hat: [0, -0.86], coat: 'pink', mouth: [0.25, 0.66],
    face: (pen, { pink }, mood) => {
      both((s) => pen.blob(lerpColor(pink, pen.look.ink, 0.12), [[s * 0.4, -0.72], [s * 0.86, -1.12], [s * 1.1, -0.56], [s * 0.92, -0.24]]));
      pen.ball(pink, 0, 0, 0.98, 0.9);
      const nose = lerpColor(pink, near(pen.look, 4, 0.45), 0.35);
      eyePair(pen, 0.46, -0.16, mood, pink);
      pen.ball(nose, 0, 0.24, 0.4, 0.29);
      both((s) => pen.disc(pen.look.ink, s * 0.15, 0.24, 0.07, 0.11));
      smile(pen, 0.6, 0.24, pink);
    },
  },
  { // Penguin
    hat: [0, -0.88], coat: 'dark', belly: 'white', mouth: [0.05, 0.3],
    face: (pen, { dark, white, gold }, mood) => {
      pen.ball(dark, 0, 0, 0.94, 0.94);
      pen.form(white, (c) => {
        c.moveTo(0, 0.8);
        c.bezierCurveTo(-1.05, 0.7, -0.86, -0.75, -0.28, -0.5);
        c.quadraticCurveTo(0, -0.38, 0, -0.16);
        c.quadraticCurveTo(0, -0.38, 0.28, -0.5);
        c.bezierCurveTo(0.86, -0.75, 1.05, 0.7, 0, 0.8);
      }, 0);
      eyePair(pen, 0.36, -0.1, mood, white);
      blush(pen, 0.5, 0.2, white);
      pen.blob(gold, [[-0.24, 0.12], [0, 0], [0.24, 0.12], [0, 0.44]]);
      pen.line(lerpColor(gold, pen.look.ink, 0.5), 0.05, [-0.17, 0.17], [0, 0.22], [0.17, 0.17]);
    },
  },
  { // Zebra
    hat: [0, -1.02], wide: 0.9, coat: 'white', mouth: [0.2, 0.9],
    behind: (pen, { white, dark }) => both((s) => {
      pen.blob(white, [[s * 0.4, -0.8], [s * 0.62, -1.4], [s * 0.96, -1.16], [s * 0.8, -0.6]]);
      pen.blob(dark, [[s * 0.56, -0.9], [s * 0.66, -1.2], [s * 0.82, -1.06], [s * 0.72, -0.74]], 0);
    }),
    face: (pen, { white, dark }, mood) => {
      const skull: Dot[] = [[0, -1.02], [0.62, -0.86], [0.78, -0.3], [0.56, 0.4], [0.58, 0.9], [0, 1.12], [-0.58, 0.9], [-0.56, 0.4], [-0.78, -0.3], [-0.62, -0.86]];
      pen.blob(white, skull);
      pen.clip((c) => traceSmooth(c, skull), () => {
        for (let i = 0; i < 6; i++) both((s) => pen.limb(dark, [[s * 1.0, -0.95 + i * 0.27], [s * 0.6, -0.86 + i * 0.27], [s * (0.24 + (i % 2) * 0.08), -0.68 + i * 0.25]], [0.075, 0.065, 0.01], 0));
        pen.limb(dark, [[0, -1.1], [0, -0.3]], [0.1, 0.01], 0);
        pen.disc(dark, 0, 1.05, 0.72, 0.5);
      });
      both((s) => pen.disc(white, s * 0.4, -0.2, 0.2, 0.24));
      eyePair(pen, 0.4, -0.18, mood, white, 0.14);
      both((s) => pen.disc(pen.look.pale, s * 0.2, 0.74, 0.055, 0.08));
      smile(pen, 0.9, 0.2, dark);
    },
  },
  { // Hippo
    hat: [0, -0.82], coat: 'violet', mouth: [0.4, 0.95],
    face: (pen, { violet, white, pink }, mood) => {
      both((s) => {
        pen.ball(violet, s * 0.64, -0.8, 0.2, 0.24);
        pen.disc(pink, s * 0.64, -0.78, 0.09, 0.12);
      });
      pen.ball(violet, 0, -0.18, 0.8, 0.74);
      const lip = lerpColor(violet, pen.look.pale, 0.16);
      both((s) => pen.box(white, s * 0.36 - 0.11, 0.78, 0.22, 0.3, 0.05));
      pen.blob(lip, [[-0.62, 0.06], [0, 0.12], [0.62, 0.06], [1.08, 0.5], [0.8, 0.92], [0, 0.98], [-0.8, 0.92], [-1.08, 0.5]]);
      both((s) => pen.disc(lerpColor(violet, pen.look.ink, 0.6), s * 0.38, 0.32, 0.12, 0.09, s * 0.4));
      eyePair(pen, 0.36, -0.28, mood, violet);
      smile(pen, 0.6, 0.6, lip);
    },
  },
  { // Koala
    hat: [0, -0.84], coat: 'grey', belly: 'white', mouth: [0.3, 0.62],
    face: (pen, { grey, white, dark }, mood) => {
      both((s) => {
        for (let i = 0; i < 7; i++) pen.ball(grey, ...polar(0.36, i * 0.9, s * 0.98, -0.5), 0.2);
        pen.disc(grey, s * 0.98, -0.5, 0.44);
        pen.disc(white, s * 0.98, -0.46, 0.27);
      });
      pen.ball(grey, 0, 0, 0.94, 0.88);
      pen.ball(dark, 0, 0.12, 0.23, 0.37);
      pen.disc(pen.look.pale, -0.08, -0.08, 0.05, 0.09);
      eyePair(pen, 0.48, -0.14, mood, grey);
      blush(pen, 0.62, 0.22, grey);
      smile(pen, 0.58, 0.2, grey);
    },
  },
  { // Frog
    hat: [0, -0.62], coat: 'green', belly: 'white', mouth: [0.5, 0.5],
    face: (pen, { green, white, gold }, mood) => {
      pen.blob(green, [[0, -0.66], [0.6, -0.72], [1.14, -0.1], [1.02, 0.5], [0, 0.8], [-1.02, 0.5], [-1.14, -0.1], [-0.6, -0.72]]);
      pen.disc(lerpColor(green, white, 0.6), 0, 0.56, 0.72, 0.2);
      both((s) => {
        pen.ball(green, s * 0.62, -0.66, 0.36);
        pen.ball(gold, s * 0.62, -0.7, 0.23, 0.23, 0, 0.06);
      });
      eyePair(pen, 0.62, -0.7, mood, gold, 0.12);
      smile(pen, 0.14, 0.78, green);
      blush(pen, 0.8, 0.12, green);
    },
  },
  { // Rabbit
    hat: [0, -0.86], wide: 0.86, coat: 'white', mouth: [0.2, 0.56],
    behind: (pen, { white, pink }) => both((s) => {
      pen.limb(white, [[s * 0.46, -0.5], [s * 0.78, -1.3], [s * 0.96, -2.05]], [0.24, 0.3, 0.15]);
      pen.limb(pink, [[s * 0.56, -0.8], [s * 0.79, -1.35], [s * 0.93, -1.9]], [0.1, 0.15, 0.06], 0);
    }),
    face: (pen, { white, pink, dark }, mood) => {
      pen.blob(white, [[0, -0.9], [0.66, -0.7], [0.92, 0.1], [0.68, 0.68], [0, 0.84], [-0.68, 0.68], [-0.92, 0.1], [-0.66, -0.7]]);
      eyePair(pen, 0.42, -0.1, mood, white);
      blush(pen, 0.6, 0.24, white);
      pen.box(pen.look.pale, -0.12, 0.48, 0.24, 0.24, 0.05, 0.05);
      pen.line(dark, 0.04, [0, 0.5], [0, 0.7]);
      pen.blob(pink, [[-0.14, 0.17], [0.14, 0.17], [0, 0.33]], 0.05);
      both((s) => pen.arc(dark, 0.07, s * 0.15, 0.36, 0.15, s < 0 ? 0.1 : Math.PI * 0.35, s < 0 ? Math.PI * 0.65 : Math.PI * 0.9));
    },
  },
  { // Sheep
    hat: [0, -1.0], coat: 'white', mouth: [0.2, 0.62],
    behind: (pen, { white }) => {
      for (let i = 0; i < 10; i++) pen.ball(white, ...polar(0.82, (i / 10) * TAU, 0, -0.12), 0.38);
    },
    face: (pen, { white, dark, pink }, mood) => {
      const skin = lerpColor(dark, white, 0.1);
      both((s) => pen.blob(skin, [[s * 0.5, -0.2], [s * 1.12, -0.18], [s * 1.2, 0.08], [s * 0.62, 0.12]]));
      pen.blob(skin, [[0, -0.6], [0.52, -0.42], [0.54, 0.28], [0.3, 0.8], [-0.3, 0.8], [-0.54, 0.28], [-0.52, -0.42]]);
      for (const x of [-0.42, 0, 0.42]) pen.disc(white, x, -0.6, 0.31, 0.27);
      eyePair(pen, 0.27, 0.0, mood, skin, 0.12);
      pen.blob(pink, [[-0.12, 0.44], [0.12, 0.44], [0, 0.57]], 0);
      smile(pen, 0.6, 0.14, skin);
    },
  },
  { // Fox
    hat: [0, -0.8], wide: 0.92, coat: 'fox', belly: 'white', mouth: [0.1, 0.72],
    face: (pen, { fox, white, dark }, mood) => {
      both((s) => {
        pen.poly(fox, [[s * 0.24, -0.72], [s * 0.86, -1.42], [s * 0.98, -0.3]]);
        pen.facet(dark, [s * 0.68, -1.0], [s * 0.84, -1.3], [s * 0.9, -0.82]);
      });
      pen.blob(fox, [[0, -0.84], [0.64, -0.66], [1.05, 0.05], [0.62, 0.5], [0, 0.88], [-0.62, 0.5], [-1.05, 0.05], [-0.64, -0.66]]);
      both((s) => pen.blob(white, [[s * 0.06, 0.8], [s * 0.12, 0.3], [s * 0.5, 0.05], [s * 1.0, 0.08], [s * 0.6, 0.48]], 0));
      eyePair(pen, 0.42, -0.1, mood, fox);
      pen.ball(dark, 0, 0.66, 0.15, 0.12, 0, 0);
      smile(pen, 0.8, 0.12, white);
    },
  },
  { // Crocodile, from the side
    hat: [-0.36, -0.72], coat: 'green', belly: 'white', mouth: [2.0, 0.36],
    face: (pen, { green, white, gold, pink }, mood) => {
      pen.blob(pink, [[0.1, 0.5], [1.7, 0.42], [1.9, 0.62], [0.2, 0.9]], 0);
      pen.blob(green, [[-0.5, 0.35], [0.4, 0.6], [1.3, 0.78], [1.98, 0.66], [2.0, 0.9], [1.2, 1.06], [0.1, 0.98], [-0.6, 0.8]]);
      for (let i = 0; i < 6; i++) pen.facet(white, [0.72 + i * 0.22, 0.76 + i * 0.006], [0.83 + i * 0.22, 0.54], [0.93 + i * 0.22, 0.78]);
      pen.blob(green, [[-0.86, 0.1], [-0.7, -0.62], [-0.1, -0.86], [0.42, -0.5], [1.1, -0.14], [1.8, -0.22], [2.16, 0.06], [2.05, 0.4], [1.3, 0.44], [0.3, 0.44], [-0.6, 0.62]]);
      for (let i = 0; i < 6; i++) pen.facet(white, [0.66 + i * 0.24, 0.4], [0.77 + i * 0.24, 0.66], [0.88 + i * 0.24, 0.4]);
      pen.ball(green, 0.0, -0.62, 0.34);
      pen.ball(gold, 0.04, -0.64, 0.22, 0.22, 0, 0.06);
      if (mood === 'happy') pen.arc(pen.look.ink, 0.1, 0.04, -0.58, 0.13, Math.PI * 1.1, Math.PI * 1.9);
      else pen.disc(pen.look.ink, 0.1, -0.64, 0.09, 0.14);
      pen.disc(lerpColor(green, pen.look.ink, 0.6), 1.92, -0.04, 0.07);
      for (const [x, y] of [[-0.4, 0.05], [-0.1, 0.2], [0.4, 0.05], [0.8, 0.16], [-0.5, 0.36]]) pen.disc(lerpColor(green, pen.look.ink, 0.3), x, y, 0.08, 0.06);
    },
  },
  { // Flamingo, from the side
    hat: [0.02, -0.9], wide: 0.86, coat: 'pink', mouth: [1.0, 0.9],
    behind: (pen, { pink }) => pen.limb(pink, [[0.1, 2.4], [-0.75, 1.7], [-0.7, 0.8], [-0.15, 0.05]], [0.4, 0.3, 0.26, 0.3]),
    face: (pen, { pink, white, dark }, mood) => {
      pen.ball(pink, 0, -0.1, 0.72, 0.7);
      pen.blob(white, [[0.52, -0.4], [1.1, -0.18], [1.42, 0.32], [1.2, 0.42], [0.56, 0.34]]);
      pen.blob(dark, [[1.02, 0.02], [1.38, 0.2], [1.42, 0.62], [1.18, 0.98], [1.0, 0.92], [1.08, 0.5]]);
      const ink = distinct(pink, [pen.look.ink, pen.look.pale], 95);
      if (mood === 'dot') {
        pen.ball(white, 0.2, -0.22, 0.2, 0.2, 0, 0.05);
        pen.disc(pen.look.ink, 0.24, -0.22, 0.1);
      } else pen.arc(ink, 0.1, 0.2, -0.14, 0.17, Math.PI * 1.1, Math.PI * 1.9);
    },
  },
  { // Toucan, from the side
    hat: [-0.1, -0.86], coat: 'dark', belly: 'white', mouth: [1.4, 0.5],
    face: (pen, { dark, white, gold, rust, blue }, mood) => {
      pen.ball(dark, -0.06, 0, 0.84, 0.86);
      pen.disc(white, 0.12, 0.3, 0.56, 0.5);
      pen.ball(blue, 0.16, -0.2, 0.26, 0.26, 0, 0);
      const ink = distinct(blue, [pen.look.ink, pen.look.pale], 95);
      if (mood === 'dot') pen.disc(ink, 0.18, -0.2, 0.12);
      else pen.arc(ink, 0.09, 0.18, -0.13, 0.15, Math.PI * 1.1, Math.PI * 1.9);
      const bill: Dot[] = [[0.5, -0.42], [1.2, -0.56], [1.9, -0.2], [2.02, 0.4], [1.8, 0.34], [1.3, 0.3], [0.56, 0.28]];
      pen.blob(gold, bill);
      pen.clip((c) => traceSmooth(c, bill), () => {
        pen.disc(rust, 2.0, 0.24, 0.34, 0.4);
        pen.line(lerpColor(gold, pen.look.ink, 0.5), 0.05, [0.5, 0.02], [1.2, -0.06], [1.9, 0.16]);
        for (const x of [0.76, 1.0, 1.24]) pen.line(rust, 0.05, [x, -0.6], [x + 0.06, -0.18]);
      });
    },
  },
];

// ── What the party needs ─────────

/** A paper trumpet that starts at the mouth and points along +x */
function trumpet(pen: Pen, a: string, b: string, long: number) {
  const cone: Dot[] = [[0, -0.02], [long, -long * 0.3], [long, long * 0.3], [0, 0.02]];
  pen.poly(a, cone);
  pen.clip((c) => cone.forEach((point) => c.lineTo(...point)), () => [0.34, 0.62, 0.9].forEach((t) => pen.line(b, long * 0.1, [long * t, -long], [long * t, long])));
  pen.ball(lerpColor(a, pen.look.ink, 0.45), long, 0, long * 0.07, long * 0.3);
  for (const y of [-0.5, 0, 0.5]) pen.line(b, 0.014, [long * 1.2, y * long * 0.6], [long * 1.42, y * long * 0.95]);
}

function cake(pen: Pen, colors: readonly string[], shift: number) {
  const { look } = pen;
  const [a, b, c] = [0, 1, 2].map((i) => colors[(i + shift) % colors.length]);
  const cream = lerpColor(look.pale, near(look, 40, 0.8), look.single ? 0 : 0.18);
  pen.box(lerpColor(look.pale, look.ink, 0.2), -0.25, -0.03, 0.5, 0.03, 0.01);
  for (const [w, y, h, color] of [[0.4, -0.15, 0.12, a], [0.28, -0.26, 0.11, b], [0.16, -0.35, 0.09, c]] as const) {
    pen.box(color, -w / 2, y, w, h, 0.015);
    const drops = Math.round(w / 0.04);
    pen.form(cream, (ctx) => {
      ctx.moveTo(-w / 2, y);
      ctx.lineTo(w / 2, y);
      for (let i = drops; i > 0; i--) ctx.quadraticCurveTo((i - 0.5) * (w / drops) - w / 2, y + 0.045 + (i % 2) * 0.035, (i - 1) * (w / drops) - w / 2, y + 0.012);
      ctx.closePath();
    });
  }
  for (const x of [-0.05, 0, 0.05]) {
    pen.line(distinct(cream, [near(look, 6, 0.45), look.ink], 80), 0.014, [x, -0.35], [x, -0.42]);
    pen.disc(near(look, 46, 0.86), x, -0.445, 0.011, 0.02);
  }
}

function snail(pen: Pen, coats: Coats, hat: (pen: Pen) => void) {
  const { look } = pen;
  pen.at(0.02, -0.34, 0.34, hat, 0.06, false, 0.03);
  pen.limb(coats.gold, [[0.2, -0.035], [-0.06, -0.035], [-0.22, -0.06], [-0.27, -0.2]], [0.014, 0.035, 0.045, 0.05]);
  for (const x of [-0.31, -0.24]) {
    pen.limb(coats.gold, [[x + 0.02, -0.22], [x, -0.31]], [0.012, 0.01]);
    pen.disc(look.ink, x, -0.32, 0.018);
  }
  pen.arc(look.ink, 0.012, -0.28, -0.19, 0.025, 0.2, Math.PI - 0.2);
  pen.ball(coats.rust, 0.02, -0.19, 0.17);
  const swirl = Array.from({ length: 22 }, (_, i) => polar(0.15 - i * 0.0065, i * 0.62 + 0.6, 0.02, -0.19));
  pen.curve(lerpColor(coats.rust, look.pale, 0.6), 0.022, swirl);
}

/** It wears its hat at the wrong end */
function snake(pen: Pen, coats: Coats, stripe: string, hat: (pen: Pen) => void) {
  const { look } = pen;
  const spine: Dot[] = [[-0.34, -0.26], [-0.3, -0.06], [-0.12, -0.05], [0, -0.17], [0.12, -0.06], [0.27, -0.05], [0.34, -0.2], [0.33, -0.34]];
  pen.at(0.33, -0.33, 0.27, hat, 0.08, false, 0.035);
  pen.limb(coats.green, spine, [0.045, 0.045, 0.05, 0.05, 0.048, 0.04, 0.03, 0.018]);
  for (const [i, [x, y]] of sampleLimb(spine, [1], 5).entries()) if (i > 3 && i % 3 === 0 && i < 32) pen.disc(stripe, x, y, 0.02);
  pen.blob(coats.green, [[-0.42, -0.35], [-0.34, -0.38], [-0.27, -0.31], [-0.32, -0.23], [-0.44, -0.25], [-0.48, -0.3]]);
  pen.disc(look.ink, -0.38, -0.32, 0.016);
  pen.arc(look.ink, 0.012, -0.42, -0.29, 0.035, 0.3, Math.PI * 0.7);
}

/** Nobody knows who asked it to come */
function cactus(pen: Pen, coats: Coats, pot: string, hat: (pen: Pen) => void) {
  const { look } = pen;
  const { green } = coats;
  pen.at(0.0, -0.53, 0.32, hat, -0.1, false, 0.03);
  for (const [s, y, up] of [[-1, -0.27, 0.17], [1, -0.32, 0.2]]) pen.limb(green, [[s * 0.06, y], [s * 0.17, y - 0.01], [s * 0.18, y - up]], [0.04, 0.042, 0.038]);
  pen.limb(green, [[0, -0.12], [0, -0.48]], [0.095, 0.085]);
  for (const x of [-0.05, 0, 0.05]) for (let i = 0; i < 4; i++) if (i !== 2) pen.line(lerpColor(green, look.pale, 0.6), 0.009, [x - 0.01, -0.18 - i * 0.1], [x + 0.01, -0.195 - i * 0.1]);
  for (const s of [-1, 1]) {
    pen.arc(look.ink, 0.013, s * 0.036, -0.375, 0.018, Math.PI * 1.1, Math.PI * 1.9);
    pen.disc(near(look, 6, 0.5), s * 0.06, -0.345, 0.014);
  }
  pen.arc(look.ink, 0.013, 0, -0.36, 0.03, 0.2 * Math.PI, 0.8 * Math.PI);
  pen.poly(pot, [[-0.12, -0.15], [0.12, -0.15], [0.09, 0], [-0.09, 0]]);
  pen.box(lerpColor(pot, look.pale, 0.25), -0.14, -0.18, 0.28, 0.05, 0.012);
}

/** Eight arms, eight hats */
function octopus(pen: Pen, color: string, hat: (pen: Pen, k: number) => void) {
  const { look } = pen;
  const tips: readonly Dot[] = [[0.6, -0.07], [0.67, -0.4], [0.53, -0.72], [0.3, -0.98]];
  for (const [i, [x, y]] of tips.entries()) both((s) => {
    pen.at(s * x, y - 0.015, 0.32, (h) => hat(h, i * 2 + (s > 0 ? 1 : 0)), s * [0.12, 0.3, 0.2, 0.08][i], false, 0.032);
    const mid: Dot = [[0.34, -0.03], [0.46, -0.2], [0.38, -0.4], [0.25, -0.6]][i] as unknown as Dot;
    pen.limb(i % 2 ? lerpColor(color, look.ink, 0.14) : color, [[s * 0.1, -0.24], [s * mid[0], mid[1]], [s * x, y]], [0.09, 0.055, 0.026]);
    for (const t of [0.3, 0.55, 0.8]) pen.disc(lerpColor(color, look.pale, 0.55), ...between([s * mid[0], mid[1]], [s * x, y], t), 0.014 - t * 0.005);
  });
  pen.blob(color, [[0, -0.88], [0.22, -0.8], [0.28, -0.58], [0.19, -0.36], [0.2, -0.16], [0, -0.1], [-0.2, -0.16], [-0.19, -0.36], [-0.28, -0.58], [-0.22, -0.8]]);
  for (const [x, y, r] of [[-0.12, -0.74, 0.03], [0.1, -0.79, 0.022], [0.17, -0.68, 0.03], [-0.19, -0.6, 0.02]]) pen.disc(lerpColor(color, look.pale, 0.3), x, y, r);
  pen.at(0, -0.45, 0.2, (face) => {
    eyePair(face, 0.42, 0, 'dot', color, 0.17);
    blush(face, 0.72, 0.34, color);
    smile(face, 0.36, 0.24, color, true);
  });
}

function mouseWithHat(pen: Pen, grey: string, pink: string, hat: (pen: Pen) => void) {
  const { look } = pen;
  pen.curve(pink, 0.014, [[-0.03, -0.03], [-0.12, 0.02], [-0.16, -0.06]]);
  pen.blob(grey, [[0, -0.16], [0.055, -0.07], [0.04, 0], [-0.04, 0], [-0.055, -0.07]]);
  both((s) => {
    pen.limb(grey, [[s * 0.03, -0.11], [s * 0.08, -0.2], [0.02, -0.27]], [0.016, 0.014, 0.012]);
    pen.ball(grey, s * 0.055, -0.225, 0.034);
    pen.disc(pink, s * 0.055, -0.225, 0.02);
  });
  pen.ball(grey, 0, -0.185, 0.052, 0.046);
  both((s) => pen.disc(look.ink, s * 0.018, -0.19, 0.008));
  pen.disc(pink, 0, -0.17, 0.009);
  pen.at(0.02, -0.29, 0.3, hat, 0.5, false, 0.032);
}

// scheme-mode: semantic — bg tints the walls, foregrounds for hats, coats and cloths
export const partyHatAnimals: PatternGenerator = {
  name: 'party-hat-animals',
  displayName: 'Party Hat Animals',
  description:
    'Animals at a birthday who wear nothing but pointed hats: a giraffe needs a ladder for his, an octopus has eight, a snail puts one on its house, a snake wears it at the wrong end, and a cactus has a good time.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hatSize = getParam(options, paramDefs, 'hatSize');
    const guests = getParam(options, paramDefs, 'guests');
    const party = getParam(options, paramDefs, 'party');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 60);
    const [slideX, slideY, firstGuest, firstHat, firstHue, strideRoll] = rolls(forkRand(rand), 6);
    const stride = pick([3, 5, 9, 11], strideRoll);
    const frontAt = forkPlaces(rand);
    const backAt = forkPlaces(rand);
    const tableAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.1;
    const [across, down] = [0.8, 1.52];
    const [offX, offY] = [(slideX - 0.5) * across, 0.66 + (slideY - 0.5) * 0.2];

    const white = lerpColor(pale, near(look, 42, 0.8), single ? 0 : 0.12);
    const coats: Coats = {
      gold: lerpColor(near(look, 42, 0.72), pale, 0.12),
      rust: near(look, 20, 0.4),
      grey: lerpColor(lerpColor(ink, pale, 0.62), near(look, 215, 0.6), 0.35),
      violet: lerpColor(near(look, 300, 0.5), lerpColor(ink, pale, 0.5), 0.3),
      pink: lerpColor(near(look, 4, 0.64), pale, 0.42),
      green: near(look, 130, 0.5),
      white,
      dark: lerpColor(ink, near(look, 220, 0.3), night ? 0.55 : 0.2),
      fox: near(look, 18, 0.55),
      blue: near(look, 205, 0.6),
    };
    const brights = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => toned(look, color, Math.max(0.38, Math.min(0.72, night ? 0.66 : 0.52))));
    const hatColors = single ? [ink, look.brights[1], pale, look.brights[0]] : [...new Set([...look.brights, white])].filter((color) => contrastRatio(color, night ? ink : pale) > 1.02);
    const kindAt = (serial: number) => wrap(serial * 5 + Math.floor(firstHat * HAT_KINDS), HAT_KINDS);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const table = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = table + 0.28 - down;
      const hue = brights[wrap(row + Math.floor(firstHue * 7), brights.length)];
      const clothHue = brights[wrap(row + 2 + Math.floor(firstHue * 7), brights.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.45), 0.15) : lerpColor(bg, hue, single ? 0.13 : 0.26);
      const wallMark = lerpColor(wall, night ? hue : pale, night ? 0.16 : 0.36);
      pen.flat(wall, -reach, top, reach * 2, down);
      // Wallpaper of standing diamonds
      const tile = 0.4;
      pen.clip((c) => c.rect(-reach, top, reach * 2, down), () => { for (let i = Math.floor((-halfX - shift) / tile) - 1; i * tile + shift < halfX + tile; i++) for (let j = 0; j < 3; j++) {
        const [x, y] = [shift + (i + (j % 2) * 0.5) * tile, top + 0.12 + j * 0.42];
        pen.facet(wallMark, [x, y - 0.38], [x + tile * 0.42, y], [x, y + 0.38], [x - tile * 0.42, y]);
        pen.facet(wall, [x, y - 0.18], [x + tile * 0.2, y], [x, y + 0.18], [x - tile * 0.2, y]);
      } });

      const from = Math.floor((-halfX - 0.9 - shift) / across);
      const to = Math.ceil((halfX + 0.9 - shift) / across);
      // Garlands of pennants
      const string = lerpColor(ink, wall, 0.1);
      for (let col = from; col <= to; col++) {
        const [x0, x1] = [shift + col * across, shift + (col + 1) * across];
        const [sag, first, there] = rolls(airAt(row, col, 0), 3);
        const hang = (t: number): Dot => [mix(x0, x1, t), top + 0.05 + (0.12 + sag * 0.08) * 4 * t * (1 - t)];
        pen.stroke(night ? lerpColor(string, pale, 0.5) : string, 0.012, (c) => {
          for (let k = 0; k <= 8; k++) c.lineTo(...hang(k / 8));
        });
        for (let k = 0; k < 5; k++) {
          if (there > party * 1.2) break;
          const [a, b] = [hang(k / 5 + 0.02), hang((k + 1) / 5 - 0.02)];
          pen.poly(hatColors[(k + Math.floor(first * 7)) % hatColors.length], [a, b, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.16]], 0.01);
        }
        // Confetti
        for (let k = 0; k < 10; k++) {
          const [cx, cy, turn, tint, falls] = rolls(airAt(row, col, 10 + k), 5);
          if (falls > party) continue;
          const [x, y] = [mix(x0, x1, cx), top + 0.1 + cy * 1.0];
          const color = pick(hatColors, tint);
          if (k % 3 === 0) pen.disc(color, x, y, 0.017);
          else if (k % 3 === 1) pen.facet(color, ...[0, 1, 2].map((n) => polar(0.028, turn * TAU + n * 2.1, x, y)));
          else pen.curve(color, 0.013, [0, 1, 2, 3].map((n): Dot => [x + n * 0.02, y + (n % 2 ? 0.018 : -0.018)]));
        }
      }

      const guest = (which: Guest, x: number, y: number, r: number, own: Rand, serial: number, mirror: boolean, play: boolean) => {
        const [mood, hatRoll, tilt, arm] = rolls(own, 4);
        const coat = coats[which.coat];
        pen.at(x, y, r, (p) => {
          which.behind?.(p, coats);
          // Shoulders, belly and arms
          const body: Dot[] = [[0, 0.6], [0.62, 0.86], [1.0, 1.5], [1.08, 2.6], [-1.08, 2.6], [-1.0, 1.5], [-0.62, 0.86]];
          p.blob(coat, body);
          if (which.belly) p.disc(coats[which.belly], 0, 2.05, 0.62, 0.95);
          if (which.coat === 'white' && which.wide) p.clip((c) => traceSmooth(c, body), () => [0, 1, 2, 3].forEach((i) => both((s) => p.limb(lerpColor(coats.dark, coat, which.wide === 0.86 ? 1 : 0), [[s * 1.2, 1.1 + i * 0.34], [s * 0.6, 1.2 + i * 0.34], [s * 0.2, 1.36 + i * 0.32]], [0.09, 0.08, 0.01], 0))));
          p.limb(coat, [[-0.82, 1.2], [-1.15, 1.75], [-0.7, 2.05]], [0.24, 0.21, 0.19]);
          p.limb(p.look.ink, [[-0.5, -0.4], [-0.72, 0.3], [0, 0.86], [0.72, 0.3], [0.5, -0.4]], [0.012, 0.012, 0.012, 0.012, 0.012], 0);
          which.face(p, coats, mood < 0.45 ? 'dot' : mood < 0.85 ? 'happy' : 'wink');
          p.at(which.hat[0], which.hat[1] + 0.12, 2.25 * hatSize * (which.wide ?? 1), (h) => partyHat(h, kindAt(serial), hatColors, hatRoll), (which.turn ?? 0) + (tilt - 0.5) * 0.3, false, 0.03);
          const wave: Dot = arm < 0.5 ? [1.35, 0.5] : [0.75, 2.05];
          if (play) {
            const [mx, my] = which.mouth;
            p.at(mx, my, 1, (t) => trumpet(t, pick(hatColors, hatRoll), distinct(pick(hatColors, hatRoll), [pale, ink]), 1.05), -0.1 - arm * 0.45, false, 0.05);
            p.limb(coat, [[0.82, 1.2], [1.1, 1.3], [mx + 0.45, my + 0.12]], [0.24, 0.2, 0.17]);
          } else p.limb(coat, [[0.82, 1.2], [1.2, 1.4], wave], [0.24, 0.21, 0.19]);
        }, 0, mirror, 0.055);
      };

      const special = (col: number) => wrap(col + row * 2 + Math.floor(firstGuest * 6), 6);
      const speciesAt = (serial: number) => GUESTS[wrap(serial * stride + Math.floor(firstGuest * GUESTS.length), GUESTS.length)];
      // The back row
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const own = backAt(row, col);
        const [there, flip, play] = rolls(own, 3);
        if (special(col) === 0 || special(col) === 5) continue;
        if (special(col) === 2) {
          // The giraffe, and the mouse that brings his hat
          const neck: Dot[] = [[x + 0.02, table], [x + 0.03, table - 0.5], [x - 0.03, table - 0.86]];
          pen.limb(coats.rust, neck.map(([a, b]): Dot => [a + 0.075, b]), [0.075, 0.05, 0.04]);
          pen.limb(coats.gold, neck, [0.13, 0.09, 0.075]);
          for (const [i, [a, b, r]] of ([[0, 0.12, 0.05], [0.06, 0.24, 0.04], [-0.04, 0.3, 0.045], [0.05, 0.42, 0.04], [-0.03, 0.5, 0.036], [0.04, 0.6, 0.034], [-0.02, 0.7, 0.03]] as const).entries()) pen.blob(coats.rust, [0, 1, 2, 3, 4].map((k) => polar(r * (k % 2 ? 1.15 : 0.9), k * 1.26 + i, x + a, table - b)), 0);
          pen.at(x - 0.04, table - 0.95, 0.14, (head) => {
            both((s) => {
              head.limb(coats.gold, [[s * 0.3, -0.7], [s * 0.42, -1.28]], [0.1, 0.09]);
              head.ball(coats.rust, s * 0.43, -1.36, 0.17);
              head.blob(coats.gold, [[s * 0.6, -0.5], [s * 1.35, -0.72], [s * 1.2, -0.28], [s * 0.7, -0.16]]);
            });
            head.blob(coats.gold, [[0, -0.9], [0.62, -0.66], [0.66, 0], [0.54, 0.7], [0, 1.0], [-0.54, 0.7], [-0.66, 0], [-0.62, -0.66]]);
            head.blob(lerpColor(coats.gold, pale, 0.55), [[0, 0.24], [0.5, 0.42], [0.46, 0.8], [0, 0.98], [-0.46, 0.8], [-0.5, 0.42]], 0);
            eyePair(head, 0.36, -0.2, 'dot', coats.gold, 0.13);
            both((s) => head.disc(coats.rust, s * 0.16, 0.5, 0.05));
            smile(head, 0.68, 0.2, pale);
          }, 0, false, 0.08);
          const wood = lerpColor(near(look, 30, 0.45), ink, 0.1);
          const rung = (t: number, s: number): Dot => [x + mix(0.42, 0.18, t) + s * 0.055, table - t * 0.98];
          for (const s of [-1, 1]) pen.line(wood, 0.024, rung(0, s), rung(1, s));
          for (let k = 1; k < 9; k++) pen.line(wood, 0.018, rung(k / 9, -1), rung(k / 9, 1));
          pen.at(...rung(0.8, 0), 1.0, (m) => mouseWithHat(m, coats.grey, coats.pink, (h) => partyHat(h, kindAt(col + 3), hatColors, flip)));
          continue;
        }
        if (there > guests) continue;
        guest(speciesAt(col * 2 + 1 + row * 5), x, table - 0.72, 0.165, own, col * 2 + 1 + row * 7, flip < 0.5, play < party * 0.45);
      }
      // The front row
      for (const eight of [false, true]) for (let col = from; col <= to; col++) {
        if ((special(col) === 0) !== eight) continue;
        const own = frontAt(row, col);
        const [flip, play] = rolls(own, 2);
        const x = shift + col * across;
        if (eight) {
          pen.at(x, table, 1, (p) => octopus(p, lerpColor(near(look, 350, 0.5), near(look, 12, 0.5), 0.4), (h, k) => partyHat(h, kindAt(col + k), hatColors, fract(flip + k * 0.29))));
          continue;
        }
        guest(speciesAt(col * 2 + row * 5), x, table - 0.4, 0.195, own, col * 2 + row * 7, flip < 0.5, play < party * 0.5);
      }

      // The long table with a zigzag hem
      const cloth = night ? toned(look, clothHue, 0.5) : lerpColor(clothHue, ink, 0.05);
      const clothMark = distinct(cloth, [white, ink], 90);
      pen.box(lerpColor(cloth, pale, 0.25), -reach, table - 0.035, reach * 2, 0.05);
      pen.flat(cloth, -reach, table + 0.012, reach * 2, 0.28);
      for (let i = Math.floor((-halfX - shift) / 0.2) - 1; i * 0.2 + shift < halfX + 0.2; i++) {
        const x = shift + i * 0.2;
        pen.facet(clothMark, [x, table + 0.268], [x + 0.2, table + 0.268], [x + 0.1, table + 0.13]);
        pen.disc(clothMark, x, table + 0.1, 0.02);
        pen.facet(cloth, [x + 0.06, table + 0.27], [x + 0.14, table + 0.27], [x + 0.1, table + 0.21]);
      }

      // On the table
      for (let col = from; col <= to; col++) {
        const [there, tint, tilt] = rolls(tableAt(row, col), 3);
        const x = shift + (col + 0.5) * across;
        const y = table - 0.012;
        const hat = (h: Pen) => partyHat(h, kindAt(col * 3 + 2), hatColors, tint);
        const what = special(col);
        if (what === 1) pen.at(x, y, 0.92, (p) => snake(p, coats, near(look, 48, 0.8), hat), 0, tint < 0.5);
        else if (what === 3) pen.at(x, y, 1, (p) => cactus(p, coats, near(look, 14, 0.45), hat), 0, tint < 0.5);
        else if (what === 4) pen.at(x, y, 0.95, (p) => snail(p, coats, hat), 0, tint < 0.5);
        else if (what === 2 && there < party * 1.3) pen.at(x - 0.02, y, 0.86, (p) => cake(p, hatColors, Math.floor(tint * 5)));
        else if (what === 2 || what === 5 || what === 0 ? false : there < party) {
          // A triangle of cake and a cup
          const color = pick(hatColors, tint);
          pen.box(lerpColor(pale, ink, 0.16), x + 0.06, y - 0.02, 0.24, 0.02, 0.008);
          pen.poly(lerpColor(white, coats.gold, 0.4), [[x + 0.08, y - 0.02], [x + 0.28, y - 0.02], [x + 0.28, y - 0.13]]);
          pen.poly(color, [[x + 0.06, y - 0.02], [x + 0.28, y - 0.15], [x + 0.28, y - 0.115], [x + 0.13, y - 0.02]]);
          pen.poly(pick(hatColors, tilt), [[x - 0.2, y - 0.16], [x - 0.06, y - 0.16], [x - 0.085, y], [x - 0.175, y]]);
          pen.line(distinct(cloth, [pale, ink]), 0.013, [x - 0.12, y - 0.15], [x - 0.09, y - 0.27], [x - 0.04, y - 0.29]);
        }
      }
    }
    ctx.restore();
  },
};
