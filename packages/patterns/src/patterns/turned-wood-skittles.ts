import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'profile', label: 'Profile (plain to ornate)', min: 0.4, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'company', label: 'Company (few to many)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── People, one unit tall, feet at y = 0 ─────────

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'talk';

// ── The lathe. A piece is a list of parts from the foot to the top: kind, height, radius below, radius above, bulge, paint. ─────────

type Kind = 'bead' | 'taper' | 'vase' | 'ball' | 'dome' | 'disc';
type Part = readonly [kind: Kind, high: number, low: number, up?: number, bulge?: number, paint?: number];
interface Piece {
  parts: readonly Part[];
  /** Where the face is, and how wide it is there */
  face?: Dot;
  /** Open at the top, like a cup */
  open?: boolean;
}
const SAG = 0.2;

const PIECES = {
  skittle: { parts: [['taper', 0.05, 0.12, 0.15], ['vase', 0.44, 0.15, 0.085, 0.075], ['disc', 0.035, 0.1, 0.1, 0, 1], ['vase', 0.12, 0.08, 0.075, -0.012], ['disc', 0.035, 0.1, 0.1, 0, 1], ['ball', 0.24, 0.125]], face: [0.79, 0.12] },
  club: { parts: [['disc', 0.04, 0.12], ['vase', 0.36, 0.11, 0.1, 0.1, 0], ['disc', 0.03, 0.12, 0.12, 0, 2], ['taper', 0.16, 0.09, 0.055], ['bead', 0.05, 0.085], ['ball', 0.19, 0.1]], face: [0.74, 0.1] },
  leg: { parts: [['ball', 0.1, 0.07], ['bead', 0.04, 0.075], ['vase', 0.3, 0.05, 0.085, 0.02], ['disc', 0.03, 0.115, 0.115, 0, 2], ['bead', 0.07, 0.105], ['disc', 0.025, 0.07], ['vase', 0.24, 0.075, 0.06, 0.055], ['bead', 0.05, 0.1, 0.1, 0, 1], ['disc', 0.03, 0.075]], face: [0.99, 0.1] },
  lady: { parts: [['disc', 0.06, 0.23], ['bead', 0.05, 0.2, 0.2, 0, 1], ['taper', 0.34, 0.18, 0.07], ['disc', 0.03, 0.1, 0.1, 0, 2], ['vase', 0.16, 0.06, 0.1, 0.025], ['disc', 0.03, 0.125], ['taper', 0.06, 0.055, 0.05], ['ball', 0.2, 0.105], ['taper', 0.09, 0.06, 0.115, 0, 2], ['dome', 0.05, 0.09]], face: [0.83, 0.1] },
  mill: { parts: [['disc', 0.06, 0.2], ['bead', 0.07, 0.19], ['vase', 0.24, 0.16, 0.12, 0.02, 1], ['disc', 0.035, 0.155, 0.155, 0, 3], ['vase', 0.24, 0.11, 0.15, 0.03, 1], ['bead', 0.05, 0.17, 0.17, 0, 3], ['disc', 0.02, 0.11], ['ball', 0.3, 0.17], ['disc', 0.03, 0.07], ['ball', 0.09, 0.05, 0, 0, 3]], face: [0.87, 0.16] },
  cup: { parts: [['disc', 0.04, 0.13], ['taper', 0.05, 0.11, 0.045], ['bead', 0.04, 0.065, 0.065, 0, 1], ['taper', 0.06, 0.04, 0.06], ['vase', 0.17, 0.06, 0.14, 0.05]], open: true, face: [0.44, 0.12] },
  pawn: { parts: [['disc', 0.05, 0.16], ['bead', 0.05, 0.14, 0.14, 0, 2], ['taper', 0.2, 0.12, 0.055], ['disc', 0.03, 0.1], ['ball', 0.23, 0.12]], face: [0.45, 0.115] },
  top: { parts: [['taper', 0.1, 0.012, 0.05], ['taper', 0.16, 0.05, 0.27, 0, 1], ['bead', 0.07, 0.29], ['taper', 0.09, 0.25, 0.09, 0, 2], ['bead', 0.04, 0.09], ['taper', 0.18, 0.035, 0.03], ['ball', 0.08, 0.045]] },
  finial: { parts: [['disc', 0.05, 0.14], ['bead', 0.06, 0.12], ['vase', 0.1, 0.06, 0.1, -0.015], ['disc', 0.03, 0.15, 0.15, 0, 1], ['vase', 0.3, 0.13, 0.02, 0.08], ['ball', 0.07, 0.04]], face: [0.4, 0.14] },
  candle: { parts: [['disc', 0.05, 0.21], ['bead', 0.06, 0.17], ['vase', 0.09, 0.08, 0.05, -0.02], ['bead', 0.06, 0.09, 0.09, 0, 3], ['vase', 0.25, 0.045, 0.06, 0.035], ['bead', 0.05, 0.085, 0.085, 0, 3], ['taper', 0.06, 0.05, 0.13], ['disc', 0.03, 0.14]], open: true, face: [0.4, 0.07] },
  bell: { parts: [['disc', 0.03, 0.2, 0.2, 0, 2], ['vase', 0.24, 0.19, 0.08, -0.02], ['bead', 0.05, 0.09, 0.09, 0, 1], ['vase', 0.22, 0.05, 0.05, 0.03], ['ball', 0.1, 0.065]] },
  baluster: { parts: [['disc', 0.05, 0.15], ['taper', 0.05, 0.12, 0.05], ['vase', 0.26, 0.055, 0.045, 0.08], ['bead', 0.06, 0.09, 0.09, 0, 2], ['vase', 0.26, 0.045, 0.055, 0.08], ['taper', 0.05, 0.05, 0.12], ['disc', 0.05, 0.15]] },
  darner: { parts: [['bead', 0.09, 0.075], ['vase', 0.3, 0.045, 0.035, 0.012], ['disc', 0.03, 0.09, 0.09, 0, 1], ['taper', 0.03, 0.05, 0.22], ['dome', 0.17, 0.235]], face: [0.53, 0.16] },
  spool: { parts: [['disc', 0.06, 0.17], ['taper', 0.03, 0.14, 0.12], ['disc', 0.24, 0.125, 0.125, 0, 1], ['taper', 0.03, 0.12, 0.14], ['disc', 0.06, 0.17]], face: [0.21, 0.12] },
  goblet: { parts: [['disc', 0.04, 0.17], ['taper', 0.05, 0.14, 0.035], ['bead', 0.05, 0.06, 0.06, 0, 3], ['taper', 0.15, 0.032, 0.035], ['bead', 0.05, 0.06, 0.06, 0, 1], ['vase', 0.24, 0.05, 0.15, 0.06]], open: true },
  rings: { parts: [['disc', 0.05, 0.21], ['bead', 0.1, 0.2, 0.2, 0, 1], ['bead', 0.1, 0.175, 0.175, 0, 2], ['bead', 0.1, 0.15, 0.15, 0, 3], ['bead', 0.1, 0.125, 0.125, 0, 1], ['ball', 0.17, 0.085]], face: [0.53, 0.08] },
  pin: { parts: [['ball', 0.09, 0.05], ['vase', 0.1, 0.035, 0.05, 0.012, 1], ['disc', 0.56, 0.12, 0.12], ['vase', 0.1, 0.05, 0.035, 0.012, 1], ['ball', 0.09, 0.05]], face: [0.62, 0.11] },
} satisfies Record<string, Piece>;
type Name = keyof typeof PIECES;

interface Shape {
  samples: Dot[];
  joints: Dot[];
  bands: { from: number; to: number; paint: number }[];
  high: number;
}
/** Radius against height. `ornate` makes the necks thinner and the bellies wider. */
function shapeOf(parts: readonly Part[], ornate: number, fine = 9): Shape {
  const total = parts.reduce((sum, [, high]) => sum + high, 0);
  const mean = parts.reduce((sum, [, high, low, up = low]) => sum + (high * (low + up)) / 2, 0) / total;
  const own = (r: number) => Math.max(0.012, mean + (r - mean) * (0.4 + ornate * 0.6));
  const [samples, joints, bands]: [Dot[], Dot[], Shape['bands']] = [[], [], []];
  let y = 0;
  for (const [kind, high, low, up = low, bulge = 0, paint = 0] of parts) {
    const steps = kind === 'disc' ? 1 : kind === 'taper' ? 1 : fine;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const round = Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2));
      const r = kind === 'bead' ? own(low) * (0.8 + 0.2 * round) : kind === 'ball' ? Math.max(own(low) * 0.3, own(low) * round) : kind === 'dome' ? own(low) * Math.sqrt(Math.max(0, 1 - t * t)) : mix(own(low), own(up), t) + bulge * Math.sin(t * Math.PI) * (0.4 + ornate * 0.6);
      samples.push([y + t * high, Math.max(0.004, r)]);
    }
    joints.push([y, Math.max(samples[samples.length - steps - 1][1], samples[Math.max(0, samples.length - steps - 2)][1])]);
    if (paint) bands.push({ from: y, to: y + high, paint });
    y += high;
  }
  return { samples, joints: joints.slice(1), bands, high: y };
}

interface Finish {
  wood: string;
  paints: readonly string[];
  ornate: number;
  mood?: Mood | null;
  look?: number;
}
function traceTurned(ctx: Ctx, samples: readonly Dot[]) {
  const [foot, last] = [samples[0], samples[samples.length - 1]];
  ctx.moveTo(-foot[1], -foot[0]);
  ctx.quadraticCurveTo(0, -foot[0] + foot[1] * SAG * 2, foot[1], -foot[0]);
  for (const [y, r] of samples) ctx.lineTo(r, -y);
  ctx.quadraticCurveTo(0, -last[0] - last[1] * SAG * 2, -last[1], -last[0]);
  for (let i = samples.length - 1; i >= 0; i--) ctx.lineTo(-samples[i][1], -samples[i][0]);
  ctx.closePath();
}
/** One turned piece, its foot on y = 0 */
function drawTurned(pen: Pen, piece: Piece, { wood, paints, ornate, mood = null, look: turn = 0 }: Finish) {
  const { look } = pen;
  const { samples, joints, bands, high } = shapeOf(piece.parts, ornate, pen.pixel < 70 ? 4 : 9);
  const small = pen.pixel < 70;
  const radius = (y: number) => {
    const i = Math.max(1, samples.findIndex(([at]) => at >= y - 0.0001));
    return samples[i]?.[1] ?? 0.01;
  };
  const body = (c: Ctx) => traceTurned(c, samples);
  /** Between two lines that both follow the outline */
  const stripe = (color: string, a: number, b: number) => pen.form(color, (c) => {
    for (const [y, r] of samples) c.lineTo(a * r, -y + SAG * r * Math.sqrt(1 - a * a));
    for (let i = samples.length - 1; i >= 0; i--) c.lineTo(b * samples[i][1], -samples[i][0] + SAG * samples[i][1] * Math.sqrt(1 - b * b));
    c.closePath();
  }, 0);
  pen.form(wood, body);
  pen.clip(body, () => {
    const grain = deep(look, wood, 0.22);
    for (const [f, w] of small ? [[-0.55, 0.016], [-0.05, 0.016], [0.5, 0.016]] : [[-0.78, 0.014], [-0.46, 0.01], [-0.14, 0.016], [0.1, 0.009], [0.42, 0.014], [0.7, 0.01]]) pen.stroke(grain, w, (c) => {
      for (const [y, r] of samples) c.lineTo((f + Math.sin(y * 9 + f * 7) * 0.05) * r, -y + SAG * r);
    });
    for (const { from, to, paint } of bands) {
      const color = paints[wrap(paint, paints.length)];
      pen.form(color, (c) => {
        const inside = samples.filter(([y]) => y >= from - 0.0001 && y <= to + 0.0001);
        const [a, b] = [inside[0][1], inside[inside.length - 1][1]];
        c.moveTo(-a * 1.05, -from);
        c.quadraticCurveTo(0, -from + a * SAG * 2, a * 1.05, -from);
        c.lineTo(b * 1.3 + 0.01, -to);
        c.quadraticCurveTo(0, -to + b * SAG * 2, -b * 1.3 - 0.01, -to);
        c.closePath();
      }, 0);
      // A row of dots on the wide bands
      if (to - from > 0.12) {
        const middle = (from + to) / 2;
        const r = radius(middle);
        const dot = distinct(color, [look.pale, paints[wrap(paint + 1, paints.length)], look.ink], 80);
        for (const f of [-0.84, -0.44, 0, 0.44, 0.84]) for (const dy of [-0.055, 0.055]) pen.disc(dot, (f + (dy > 0 ? 0.2 : 0)) * r, -middle + dy + SAG * r * Math.sqrt(1 - f * f), 0.02 * (1 - Math.abs(f) * 0.4), 0.02);
      }
    }
    stripe(withAlpha(look.pale, 0.34), -0.74, -0.34);
    stripe(withAlpha(look.ink, 0.17), 0.36, 0.999);
    stripe(withAlpha(look.ink, 0.17), 0.7, 0.999);
    for (const [y, r] of joints) {
      pen.stroke(deep(look, wood, 0.62), 0.014, (c) => {
        c.moveTo(-r, -y);
        c.quadraticCurveTo(0, -y + r * SAG * 2, r, -y);
      });
      if (!small) pen.stroke(withAlpha(look.pale, 0.4), 0.01, (c) => {
        c.moveTo(-r, -y + 0.014);
        c.quadraticCurveTo(0, -y + 0.014 + r * SAG * 2, r, -y + 0.014);
      });
    }
  });
  if (piece.open) {
    const r = samples[samples.length - 1][1];
    pen.ball(deep(look, wood, 0.12), 0, -high, r, r * SAG);
    pen.disc(deep(look, wood, 0.55), 0, -high + 0.004, r * 0.8, r * SAG * 0.74);
  }
  if (mood && piece.face) {
    const [y, r] = piece.face;
    faceOn(pen, 0, -y + r * SAG, r, wood, mood, turn);
  }
}
function faceOn(pen: Pen, x: number, y: number, r: number, wood: string, mood: Mood, turn: number) {
  const { look } = pen;
  const line = distinct(wood, [look.ink, look.pale], 90);
  const s = x + turn * r * 0.34;
  for (const side of [-1, 1]) {
    const ex = s + side * r * 0.36 * (side === Math.sign(turn) ? 0.75 : 1);
    if (mood === 'closed' || mood === 'talk' || mood === 'laugh') pen.arc(line, r * 0.12, ex, y - (mood === 'laugh' ? 0 : r * 0.1), r * 0.15, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, ex, y - r * 0.05, r * 0.11, r * 0.14);
    pen.disc(withAlpha(near(look, 6, 0.5), 0.5), ex + side * r * 0.2, y + r * 0.27, r * 0.15, r * 0.1);
  }
  if (mood === 'open' || mood === 'talk') pen.disc(line, s, y + r * 0.42, r * 0.15, r * 0.19);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.arc(s, y + r * 0.28, r * 0.26, 0, Math.PI);
    c.closePath();
  }, 0);
  else if (mood === 'sour') pen.arc(line, r * 0.11, s, y + r * 0.6, r * 0.2, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, r * 0.11, [s - r * 0.15, y + r * 0.4], [s + r * 0.15, y + r * 0.4]);
  else pen.arc(line, r * 0.11, s, y + r * 0.22, r * 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
}

// ── Things of the workshop ─────────

/** A shaving that curls: a flat band wound up */
function curl(pen: Pen, x: number, y: number, r: number, turn: number, color: string, tail = 1) {
  const { look } = pen;
  const points = Array.from({ length: 26 }, (_, i): Dot => {
    const t = i / 25;
    const [dx, dy] = polar(r * (1 - t * 0.78), turn + t * TAU * 1.7);
    return [x + dx, y + dy];
  });
  const from = polar(r, turn, x, y);
  const start: Dot[] = tail ? [[from[0] - Math.sin(turn) * -r * 1.5 * tail, from[1] - Math.cos(turn) * r * 1.5 * tail]] : [];
  pen.curve(deep(look, color, 0.6), r * 0.46, [...start, ...points]);
  pen.curve(color, r * 0.3, [...start, ...points]);
}
/** Square timber with its rings on top */
function block(pen: Pen, x: number, y: number, w: number, h: number, wood: string) {
  const { look } = pen;
  const [d, up] = [w * 0.28, w * 0.2];
  pen.poly(deep(look, wood, 0.26), [[x + w / 2, y], [x + w / 2 + d, y - up], [x + w / 2 + d, y - h - up], [x + w / 2, y - h]]);
  pen.box(wood, x - w / 2, y - h, w, h);
  for (const [f, k] of [[-0.32, 1], [-0.1, -1], [0.14, 1], [0.34, -1]]) pen.curve(deep(look, wood, 0.2), 0.012, [[x + f * w, y - 0.01], [x + f * w + k * 0.02, y - h * 0.5], [x + f * w, y - h + 0.01]]);
  const top: Dot[] = [[x - w / 2, y - h], [x + w / 2, y - h], [x + w / 2 + d, y - h - up], [x - w / 2 + d, y - h - up]];
  pen.poly(light(look, wood, 0.35), top);
  for (const r of [0.38, 0.24, 0.1]) pen.stroke(deep(look, wood, 0.25), 0.011, (c) => c.ellipse(x + d / 2, y - h - up / 2, w * r, up * r, 0, 0, TAU));
}
function crate(pen: Pen, x: number, y: number, w: number, h: number, wood: string, inside: () => void) {
  const { look } = pen;
  pen.box(deep(look, wood, 0.5), x - w / 2 + 0.02, y - h - 0.05, w - 0.04, h);
  inside();
  for (let i = 0; i < 3; i++) pen.box(i % 2 ? light(look, wood, 0.12) : wood, x - w / 2, y - h + (i * h) / 3, w, h / 3 - 0.012, 0.01);
  for (const side of [-1, 1]) {
    pen.box(deep(look, wood, 0.16), x + side * (w / 2 - 0.035) - 0.035, y - h, 0.07, h, 0.01);
    for (let i = 0; i < 3; i++) pen.disc(look.ink, x + side * (w / 2 - 0.035), y - h + ((i + 0.45) * h) / 3, 0.011);
  }
}
/** The woodworm does the fine work */
function worm(pen: Pen, x: number, y: number, size: number, mirror = false) {
  const { look } = pen;
  const skin = lerpColor(look.pale, near(look, 12, 0.6), 0.4);
  pen.at(x, y, size, (p) => {
    p.disc(look.ink, 0, 0, 0.14, 0.12);
    p.limb(skin, [[0, 0.02], [0.02, -0.16], [0.14, -0.27], [0.26, -0.24]], [0.09, 0.09, 0.09, 0.1]);
    for (const [ax, ay, a] of [[0.0, -0.08, 0.1], [0.03, -0.18, 0.5], [0.12, -0.265, 1.2]]) p.line(deep(look, skin, 0.3), 0.014, polar(0.082, a, ax, ay), polar(0.082, a + Math.PI, ax, ay));
    p.ball(skin, 0.27, -0.27, 0.125, 0.115);
    for (const dx of [0.225, 0.345]) {
      p.form(withAlpha(look.pale, 0.8), (c) => c.ellipse(dx, -0.3, 0.052, 0.052, 0, 0, TAU), 0.02, look.ink);
      p.disc(look.ink, dx + 0.008, -0.295, 0.018);
    }
    p.arc(look.ink, 0.016, 0.3, -0.24, 0.04, 0.2 * Math.PI, 0.8 * Math.PI);
    p.limb(skin, [[0.1, -0.2], [0.2, -0.12], [0.34, -0.12]], [0.034, 0.03, 0.03]);
    p.line(near(look, 28, 0.36), 0.04, [0.3, -0.13], [0.42, -0.1]);
    p.line(look.pale, 0.028, [0.42, -0.1], [0.55, -0.065]);
  }, 0, mirror);
}

// ── What happens on the bench. A story is about 3.2 wide with its middle at x = 0, the front edge is y = 0. ─────────

interface Bench {
  pen: Pen;
  look: Look;
  woods: readonly string[];
  paints: readonly string[];
  size: number;
  ornate: number;
  k: number;
  /** The colour of the shavings */
  shaving: string;
}
interface Way {
  size?: number;
  mood?: Mood | null;
  look?: number;
  turn?: number;
  wood?: number;
  mirror?: boolean;
}
/** Puts a piece on the bench with its shadow */
function put({ pen, look, woods, paints, size, ornate, k }: Bench, name: Name, x: number, y: number, way: Way = {}) {
  const piece: Piece = PIECES[name];
  const s = size * (way.size ?? 1);
  const wood = woods[wrap(k + (way.wood ?? 0), woods.length)];
  const from = wrap(k + (way.wood ?? 0) * 2, paints.length);
  const own = [0, 1, 2, 3].map((n) => paints[wrap(from + n, paints.length)]);
  const wide = piece.parts[0][2];
  pen.poly(withAlpha(look.ink, 0.26), [[x - wide * s * 0.7, y + 0.03 * s], [x + wide * s, y + 0.035 * s], [x + (wide + 0.36) * s, y - 0.12 * s], [x + (wide + 0.2) * s, y - 0.17 * s]], 0);
  pen.at(x, y, s, (p) => drawTurned(p, piece, { wood, paints: own.map((color) => distinct(wood, [color, ...paints], 60)), ornate, mood: way.mood, look: way.mirror ? -(way.look ?? 0) : way.look }), way.turn ?? 0, way.mirror ?? false);
}
const topOf = ({ size, ornate }: Bench, name: Name, own = 1) => shapeOf(PIECES[name].parts, ornate).high * size * own;

type Story = (bench: Bench) => void;
const STORIES: readonly Story[] = [
  // Here comes the ball
  (bench) => {
    const { pen, look, woods, paints, size, k } = bench;
    for (const [n, [x, y, turn, mood]] of ([[0.36, -0.36, 0.05, 'open'], [0.76, -0.38, 0, 'open'], [1.16, -0.36, -0.03, 'sour'], [0.55, -0.2, -0.05, 'open'], [0.98, -0.19, 0.03, 'open'], [0.76, -0.03, 0.02, 'open']] as const).entries()) put(bench, n % 3 === 1 ? 'club' : 'skittle', x, y, { turn, mood, look: -0.6, wood: n, size: 0.94 });
    put(bench, 'skittle', 0.08, -0.03, { turn: -1.12, mood: 'closed', wood: 7, size: 0.92 });
    const ball = woods[wrap(k + 3, woods.length)];
    const [x, r] = [-0.98, 0.27 * size];
    pen.disc(withAlpha(look.ink, 0.26), x + 0.14, -0.05, r, r * 0.24);
    pen.ball(ball, x, -0.08 - r, r);
    pen.clip((c) => c.arc(x, -0.08 - r, r, 0, TAU), () => {
      for (const d of [0.1, 0.18, 0.27, 0.37]) pen.stroke(deep(look, ball, 0.28), 0.016, (c) => c.ellipse(x - 0.05, -0.12 - r, d * size, d * size * 0.72, 0.5, 0, TAU));
      pen.disc(withAlpha(look.pale, 0.4), x - r * 0.4, -0.08 - r * 1.45, r * 0.3, r * 0.2, -0.6);
      pen.form(withAlpha(look.ink, 0.22), (c) => {
        c.arc(x, -0.08 - r, r, -0.5, 2.4);
        c.quadraticCurveTo(x + r * 0.3, -0.08 - r * 0.7, x + Math.cos(-0.5) * r, -0.08 - r + Math.sin(-0.5) * r);
      }, 0);
    });
    for (const [dy, long] of [[0.12, 0.3], [0.3, 0.42], [0.46, 0.26]]) pen.line(paints[wrap(k, paints.length)], 0.032, [x - r - 0.08, -dy], [x - r - 0.08 - long, -dy]);
  },
  // The general inspects the chair legs
  (bench) => {
    const { pen, look, paints, size, k } = bench;
    for (const [n, x] of [-0.35, 0.02, 0.39, 0.76, 1.13].entries()) {
      const crooked = n === 3;
      put(bench, 'leg', x, -0.18, { mood: crooked ? 'closed' : 'calm', look: -0.5, wood: 0, turn: crooked ? 0.16 : 0, size: 0.95 });
      // The square end stays square
      const [s, high] = [size * 0.95, topOf(bench, 'leg', 0.95)];
      pen.at(x + (crooked ? Math.sin(0.16) * high : 0), -0.18 - (crooked ? Math.cos(0.16) * high : high), s, (p) => {
        block(p, -0.015, 0.0, 0.2, 0.22, bench.woods[wrap(k, bench.woods.length)]);
        faceOn(p, -0.02, -0.12, 0.09, bench.woods[wrap(k, bench.woods.length)], crooked ? 'closed' : 'calm', -0.5);
      }, crooked ? 0.16 : 0);
    }
    put(bench, 'mill', -1.0, -0.05, { mood: 'sour', look: 0.6, wood: 2, size: 1.12 });
    pen.at(-1.0, -0.05, size * 1.12, (p) => {
      for (const side of [-1, 1]) {
        p.limb(look.ink, [[0.05 + side * 0.02, -0.81], [0.05 + side * 0.09, -0.79], [0.05 + side * 0.15, -0.85]], [0.022, 0.024, 0.008], 0);
        p.ball(near(look, 46, 0.75), side * 0.16, -0.68, 0.06, 0.035);
        for (const dx of [-0.03, 0, 0.03]) p.line(near(look, 46, 0.7), 0.014, [side * 0.16 + dx, -0.67], [side * 0.16 + dx, -0.61]);
      }
      // A hat with a feather, and medals
      const felt = distinct(paints[0], [look.ink, look.pale], 60);
      p.blob(felt, [[-0.27, -1.0], [-0.12, -1.12], [0, -1.19], [0.12, -1.12], [0.27, -1.0], [0, -1.03]]);
      p.blob(paints[wrap(k + 1, paints.length)], [[0.0, -1.16], [0.03, -1.32], [0.18, -1.36], [0.1, -1.2]]);
      p.disc(near(look, 46, 0.75), 0, -1.09, 0.03);
      for (const [n, dx] of [-0.05, 0.02, 0.09].entries()) {
        p.box(paints[wrap(k + n, paints.length)], dx - 0.018, -0.57, 0.036, 0.05, 0, 0.01);
        p.ball(near(look, 46, 0.78), dx, -0.505, 0.024, 0.024, 0, 0.01);
      }
      p.line(near(look, 28, 0.4), 0.03, [0.22, -0.48], [0.42, -0.3]);
    });
  },
  // The choir of the egg cups
  (bench) => {
    const { pen, look, woods, paints, size, k } = bench;
    block(pen, 0.35, -0.24, 2.0, 0.26, woods[wrap(k + 1, woods.length)]);
    const singer = (x: number, y: number, n: number, own: number) => {
      const high = topOf(bench, 'cup', own);
      const shell = lerpColor(look.pale, woods[0], n % 2 ? 0.26 : 0.06);
      put(bench, 'cup', x, y, { wood: n, size: own });
      const [ex, ey, r] = [x, y - high - 0.075 * size * own, 0.125 * size * own];
      pen.blob(shell, [[ex, ey - r * 1.35], [ex + r * 0.72, ey - r * 0.7], [ex + r, ey + r * 0.16], [ex + r * 0.72, ey + r * 0.62], [ex, ey + r * 0.78], [ex - r * 0.72, ey + r * 0.62], [ex - r, ey + r * 0.16], [ex - r * 0.72, ey - r * 0.7]], 0.02);
      pen.disc(withAlpha(look.ink, 0.12), ex + r * 0.42, ey, r * 0.42, r * 0.8);
      faceOn(pen, ex, ey - r * 0.1, r * 0.92, shell, (['talk', 'open', 'talk', 'open'] as const)[n % 4], -0.35);
      pen.stroke(deep(look, woods[wrap(k + n, woods.length)], 0.5), 0.02, (c) => c.ellipse(ex, y - high, 0.142 * size * own, 0.03 * size * own, 0, 0.05, Math.PI - 0.05));
    };
    for (const [n, x] of [-0.42, -0.02, 0.38, 0.78, 1.18].entries()) singer(x, -0.53, n, 1.05);
    for (const [n, x] of [-0.2, 0.22, 0.64, 1.06].entries()) singer(x, -0.05, n + 2, 1.15);
    put(bench, 'candle', -1.08, -0.05, { mood: 'laugh', look: 0.5, wood: 2, size: 1.1 });
    const top = -0.05 - topOf(bench, 'candle', 1.1);
    pen.box(look.pale, -1.13, top - 0.22, 0.1, 0.23, 0.02);
    pen.blob(near(look, 40, 0.75), [[-1.08, top - 0.42], [-1.03, top - 0.3], [-1.08, top - 0.23], [-1.13, top - 0.3]]);
    pen.line(look.pale, 0.024, [-1.0, top + 0.26], [-0.72, top + 0.06]);
    for (const [x, y, c] of [[-0.62, -1.18, 0], [-0.18, -1.3, 1], [0.34, -1.24, 2], [0.86, -1.32, 0]]) {
      pen.ball(paints[wrap(k + c, paints.length)], x, y, 0.055, 0.042, -0.3, 0);
      pen.line(paints[wrap(k + c, paints.length)], 0.022, [x + 0.045, y - 0.01], [x + 0.045, y - 0.2], [x + 0.12, y - 0.14]);
    }
  },
  // The ladies have their hair done with shavings
  (bench) => {
    const { pen, size, shaving, look, k, paints } = bench;
    for (const [n, [x, y, own, mood, turn]] of ([[-1.0, -0.12, 1.0, 'closed', 0.3], [-0.3, -0.26, 0.95, 'laugh', -0.3], [0.42, -0.12, 1.02, 'smile', 0.3]] as const).entries()) {
      put(bench, 'lady', x, y, { mood, look: turn, wood: n, size: own });
      const [head, s] = [y - 0.845 * size * own, size * own];
      const wigs: readonly (readonly [number, number, number])[] = [[[-0.13, 0.02, 0.06], [0.13, 0.02, 0.06], [-0.15, 0.14, 0.05], [0.15, 0.14, 0.05]], [[-0.1, -0.16, 0.075], [0.09, -0.17, 0.075], [0, -0.28, 0.08], [0.02, -0.42, 0.055]], [[-0.14, -0.02, 0.07], [0.14, -0.02, 0.07]]][n] as never;
      for (const [i, [dx, dy, r]] of wigs.entries()) curl(pen, x + dx * s, head + dy * s, r * s, i * 1.9 + n, n === 1 ? lerpColor(shaving, near(look, 20, 0.6), 0.4) : shaving, 0);
    }
    put(bench, 'pawn', 1.02, -0.06, { mood: 'smile', look: -0.6, wood: 4, size: 1.05 });
    // Comb and mirror
    pen.at(1.02 - 0.27 * size, -0.06 - 0.42 * size, size, (p) => {
      p.box(paints[wrap(k + 1, paints.length)], -0.16, -0.05, 0.2, 0.05, 0.01);
      for (let i = 0; i < 6; i++) p.line(paints[wrap(k + 1, paints.length)], 0.014, [-0.15 + i * 0.034, 0], [-0.15 + i * 0.034, 0.05]);
      p.line(near(look, 28, 0.4), 0.026, [0.02, -0.02], [0.14, 0.02]);
    }, -0.3);
    curl(pen, 1.4, -0.12, 0.13, 0.6, shaving);
  },
  // On the lathe, with chips that fly
  (bench) => {
    const { pen, look, woods, paints, size, shaving, k } = bench;
    const iron = lerpColor(near(look, 210, 0.36), look.ink, 0.2);
    pen.disc(withAlpha(look.ink, 0.24), 0.1, -0.06, 1.5, 0.1);
    pen.box(iron, -1.36, -0.34, 2.7, 0.15, 0.03);
    for (const x of [-1.2, 1.02]) pen.poly(iron, [[x, -0.2], [x + 0.2, -0.2], [x + 0.28, -0.02], [x - 0.08, -0.02]]);
    pen.box(light(look, iron, 0.2), -1.3, -0.98, 0.5, 0.66, [0.12, 0.05, 0.02, 0.02]);
    pen.box(light(look, iron, 0.2), 0.98, -0.82, 0.3, 0.5, [0.05, 0.1, 0.02, 0.02]);
    const y = -0.68;
    pen.poly(look.pale, [[0.98, y - 0.05], [0.82, y], [0.98, y + 0.05]]);
    pen.box(near(look, 44, 0.65), -0.82, y - 0.09, 0.1, 0.18, 0.02);
    const wood = woods[wrap(k + 1, woods.length)];
    pen.at(-0.72, y, 1.55, (p) => {
      // Still square where the chisel has not been
      drawTurned(p, { parts: [['disc', 0.06, 0.15], ['bead', 0.07, 0.14], ['vase', 0.24, 0.09, 0.12, 0.05], ['disc', 0.03, 0.15], ['bead', 0.06, 0.13], ['taper', 0.12, 0.08, 0.15], ['disc', 0.42, 0.17]] }, { wood, paints, ornate: bench.ornate });
    }, Math.PI / 2);
    pen.ball(paints[wrap(k, paints.length)], -1.06, -0.66, 0.15);
    pen.disc(look.pale, -1.06, -0.66, 0.05);
    pen.line(near(look, 28, 0.4), 0.05, [0.3, -0.22], [0.16, -0.36]);
    pen.line(look.pale, 0.04, [0.16, -0.36], [0.05, -0.5]);
    for (const [n, [x, up, r, a]] of ([[0.05, -1.02, 0.11, 1.2], [0.32, -1.24, 0.14, 0.4], [-0.24, -1.2, 0.1, 2.6], [0.62, -1.06, 0.09, 0.2], [0.02, -1.42, 0.09, 1.9]] as const).entries()) curl(pen, x, up, r, a, n % 2 ? shaving : lerpColor(shaving, wood, 0.3), 1);
    put(bench, 'pawn', 0.42, -0.02, { mood: 'open', look: -0.4, wood: 3, size: 0.95 });
    worm(pen, 1.12, -0.82 - 0.02 * size, 0.8, true);
  },
  // From the block to the lady, the worm does the last part
  (bench) => {
    const { pen, look, woods, k, size, shaving } = bench;
    const wood = woods[wrap(k + 1, woods.length)];
    block(pen, -1.12, -0.1, 0.42, 0.98 * size, wood);
    for (const [y, a] of [[0.62, 1], [0.66, -1]]) pen.arc(deep(look, wood, 0.6), 0.024, -1.12 + a * 0.08, -0.1 - y * size, 0.04, 0.1 * Math.PI, 0.9 * Math.PI);
    // Half out of the timber
    put(bench, 'lady', -0.36, -0.1, { mood: 'open', wood: 1, size: 1.05 });
    const low = 0.48 * size * 1.05;
    block(pen, -0.36, -0.02, 0.5, low + 0.06, wood);
    pen.ball(wood, -0.33, -0.08 - low - 0.045, 0.09, 0.028);
    put(bench, 'lady', 0.4, -0.1, { mood: 'smile', look: 0.4, wood: 1, size: 1.05 });
    block(pen, 1.12, -0.06, 0.5, 0.44, woods[wrap(k + 2, woods.length)]);
    worm(pen, 1.06, -0.3, 1.0, true);
    for (const [x, r, a] of [[0.06, 0.1, 0.5], [0.72, 0.08, 2.1], [-0.74, 0.11, 1.2]]) curl(pen, x, -0.06, r, a, shaving);
  },
  // The tops dance
  (bench) => {
    const { pen, paints, k, shaving, look, size } = bench;
    for (const [n, [x, y, own, turn]] of ([[-0.98, -0.12, 1.15, -0.16], [-0.2, -0.3, 1.0, 0.12], [0.5, -0.08, 1.3, 0.1]] as const).entries()) {
      for (const [r, a] of [[0.42, 0.6], [0.52, 0.4]]) pen.stroke(withAlpha(look.pale, a), 0.024, (c) => c.ellipse(x, y - 0.26 * size * own, r * own * size, r * 0.24 * own * size, turn, 0.4 + n, 2.6 + n));
      put(bench, 'top', x, y, { size: own, turn, wood: n });
    }
    put(bench, 'finial', 1.18, -0.24, { mood: 'laugh', look: -0.5, wood: 2, size: 1.2, turn: -0.06 });
    put(bench, 'bell', -1.42, -0.32, { wood: 3, size: 1.1, turn: 0.12 });
    curl(pen, -0.58, -0.07, 0.12, 1.4, shaving);
    curl(pen, 1.02, -0.05, 0.1, 0.3, paints[wrap(k, paints.length)]);
  },
  // A rolling pin makes a good seesaw
  (bench) => {
    const { pen, woods, k, look } = bench;
    put(bench, 'spool', 0.0, -0.08, { mood: 'sour', wood: 2, size: 1.0 });
    const y = -0.08 - topOf(bench, 'spool') - 0.04;
    pen.at(0, y, 1, (p) => {
      const plank = woods[wrap(k + 1, woods.length)];
      p.box(plank, -1.3, -0.05, 2.6, 0.09, 0.03);
      for (const x of [-1.0, -0.4, 0.3, 0.9]) p.line(deep(look, plank, 0.25), 0.012, [x, -0.01], [x + 0.26, 0.0]);
      const upright = { ...bench, pen: p };
      put(upright, 'mill', -1.02, -0.05, { mood: 'laugh', wood: 3, size: 0.9 });
      put(upright, 'pawn', 0.76, -0.05, { mood: 'open', wood: 0, size: 0.95, look: -0.3 });
      put(upright, 'pawn', 1.12, -0.05, { mood: 'laugh', wood: 2, size: 0.85, look: -0.3 });
    }, -0.13);
    put(bench, 'rings', 0.52, -0.02, { mood: 'smile', wood: 1, size: 0.95, look: -0.5 });
    put(bench, 'darner', -0.5, -0.0, { mood: 'open', wood: 4, size: 0.8, look: 0.4 });
  },
];
const FRIENDS: readonly Name[] = ['goblet', 'skittle', 'bell', 'rings', 'baluster', 'pawn', 'finial', 'darner', 'candle', 'club', 'spool', 'lady', 'leg', 'top', 'mill', 'cup', 'pin'];

// scheme-mode: semantic
export const turnedWoodSkittles: PatternGenerator = {
  name: 'turned-wood-skittles',
  displayName: 'Turned Wood Skittles',
  description:
    'Wood from the lathe comes to life on the workbench: skittles wait for the ball, a pepper mill who is a general inspects the chair legs, egg cups sing in a choir, ladies wear shavings as curls, some are still in the block and a woodworm does the fine work.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'pieceSize');
    const ornate = getParam(options, paramDefs, 'profile');
    const company = getParam(options, paramDefs, 'company');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.272, 76);
    const setup = forkRand(rand);
    const [slideX, slideY, firstHue, firstWood] = rolls(setup, 4);
    const order = rolls(setup, STORIES.length).map((roll, i) => [roll, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.3, 1.86];
    const [offX, offY] = [(slideX - 0.5) * across * 4, (slideY - 0.5) * 0.6 + 0.82];

    const paints = single ? [0.2, 0.5, 0.86, 0.34].map((t) => lerpColor(ink, pale, t)) : look.brights.map((color) => toned(look, color, Math.max(0.36, Math.min(0.68, Math.log(lightness(color)) / Math.log(21)))));
    const timber = lerpColor(near(look, 42, 0.62), near(look, 12, 0.5), 0.3);
    const woods = !single ? [lerpColor(near(look, 40, 0.74), pale, 0.3), lerpColor(toned(look, timber, 0.6), pale, 0.1), lerpColor(near(look, 42, 0.84), pale, 0.42), toned(look, lerpColor(timber, near(look, 12, 0.4), 0.35), 0.4), lerpColor(toned(look, timber, 0.7), pale, 0.16)] : [0.86, 0.68, 0.94, 0.56, 0.78].map((t) => lerpColor(ink, pale, t));
    // The wall takes a colour that wood stands out from
    const cool = look.brights.filter((color) => {
      const [r, , b] = hexToRgb(color);
      return b > r * 0.75;
    });
    const wallHue = cool.length > 0 ? pick(cool, firstHue) : near(look, 215, 0.3);
    const wall = single ? lerpColor(ink, pale, 0.24) : lerpColor(toned(look, wallHue, 0.27), ink, night ? 0.22 : 0.06);
    const shaving = lerpColor(woods[2], pale, 0.4);
    const top = single ? lerpColor(ink, pale, 0.48) : lerpColor(toned(look, timber, 0.42), wall, 0.2);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + row * across * 0.5;
      const edge = base - 0.46;
      const [first, last] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      pen.flat(wall, -halfX, base - down + 0.14, halfX * 2, down);
      const plank = lerpColor(wall, ink, 0.22);
      for (let i = first * 6; i <= last * 6; i++) pen.line(plank, 0.02, [shift + (i * across) / 6, base - down + 0.14], [shift + (i * across) / 6, edge]);
      // Tools on the wall
      const metal = lerpColor(wall, pale, 0.42);
      const handle = lerpColor(wall, woods[1], 0.55);
      for (let i = first; i <= last; i++) {
        const x = shift + i * across + across * 0.5;
        pen.line(lerpColor(wall, ink, 0.4), 0.03, [x - 0.62, edge - 1.2], [x + 0.62, edge - 1.2]);
        for (const [n, dx] of [-0.5, -0.3, -0.1, 0.1, 0.3, 0.5].entries()) {
          pen.box(handle, x + dx - 0.035, edge - 1.18, 0.07, 0.26, 0.03, 0.012);
          pen.poly(metal, [[x + dx - 0.02, edge - 0.92], [x + dx + 0.02, edge - 0.92], [x + dx + 0.03 + (n % 3) * 0.01, edge - 0.66], [x + dx - 0.03, edge - 0.62 - (n % 2) * 0.05]], 0.01);
        }
      }
      // Stock at the back: crates and pieces that wait
      for (let i = first; i <= last; i++) {
        const x = shift + i * across;
        const own = placeAt(row, i, 1);
        const [crateRoll, ...stock] = rolls(own, 12);
        if (x < -halfX - across * 1.25 || x > halfX + across * 0.65) continue;
        const back: Bench = { pen, look, woods: woods.map((color) => lerpColor(color, wall, 0.42)), paints: paints.map((color) => lerpColor(color, wall, 0.4)), size: 0.92, ornate, k: i * 3 + row, shaving };
        for (let n = 0; n < 9; n++) {
          if (stock[n] > 0.35 + company * 0.5) continue;
          put(back, FRIENDS[wrap(n * 5 + i * 3 + row * 7 + Math.floor(stock[n] * 3), FRIENDS.length)], x - 1.5 + n * 0.37, edge + 0.06, { size: 0.84 + stock[n + 2] * 0.24, wood: n });
        }
        const cx = x + across * 0.5 + (crateRoll - 0.5) * 0.3;
        const boards = lerpColor(woods[3], wall, 0.3);
        crate(pen, cx, edge + 0.12, 0.86, 0.42, boards, () => {
          for (const [n, dx] of [-0.26, 0.02, 0.28].entries()) put({ ...back, woods, paints }, FRIENDS[wrap(n * 4 + i + row * 5, FRIENDS.length)], cx + dx, edge + 0.0, { size: 0.86, wood: n, turn: (n - 1) * 0.2 });
        });
      }
      // The bench
      pen.box(top, -halfX - 0.1, edge + 0.02, halfX * 2 + 0.2, 0.5, 0);
      for (let i = first * 4; i <= last * 4; i++) pen.curve(deep(look, top, 0.22), 0.014, [[shift + (i * across) / 4, edge + 0.1 + wrap(i * 3, 5) * 0.075], [shift + (i * across) / 4 + 0.34, edge + 0.12 + wrap(i * 3, 5) * 0.075], [shift + (i * across) / 4 + 0.62, edge + 0.1 + wrap(i * 3, 5) * 0.075]]);
      for (let i = first; i <= last; i++) {
        const x = shift + i * across;
        const [here, wood, bits, bitSize] = rolls(placeAt(row, i, 2), 4);
        if (x < -halfX - across * 0.75 || x > halfX + across * 0.75) continue;
        const k = i * 3 + row * 5 + Math.floor(firstWood * 5) + Math.floor(wood * 2) + 60;
        const bench = (p: Pen): Bench => ({ pen: p, look, woods, paints, size, ornate, k, shaving });
        // Shavings between the groups
        for (const [n, dx] of [-0.24, 0.02, 0.26].entries()) curl(pen, x + across / 2 + dx, base - 0.1 - (n % 2) * 0.13, 0.08 + bitSize * 0.05, bits * 6 + n * 2.1, n === 1 ? lerpColor(shaving, woods[1], 0.45) : shaving);
        pen.at(x, base - 0.05, 1, (p) => {
          if (here < 0.35 + company) STORIES[order[wrap(i + row * 3, order.length)]](bench(p));
          else for (const [n, dx] of [-0.9, -0.1, 0.75].entries()) put(bench(p), FRIENDS[wrap(k + n * 5, FRIENDS.length)], dx, -0.12 + (n % 2) * 0.1, { wood: n, size: 1.05, mood: n === 1 ? 'smile' : null });
        });
      }
      // Its front edge, with drawers
      const front = deep(look, top, 0.38);
      pen.box(front, -halfX - 0.1, base + 0.04, halfX * 2 + 0.2, 0.12, 0);
      for (let i = first * 5; i <= last * 5; i++) pen.disc(near(look, 44, 0.7), shift + (i * across) / 5, base + 0.1, 0.026);
    }
    ctx.restore();
  },
};
