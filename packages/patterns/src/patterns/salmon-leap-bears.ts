import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bearSize', label: 'Bear Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'leaping', label: 'Leaping', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'rapids', label: 'Rapids', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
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

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter. `light` is from 0 to 100. */
function vivid(look: Look, hue: number, light: number): string {
  if (look.single) return toned(look, look.brights[0], light / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, 52), light));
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── The river ─────────

interface River {
  pen: Pen;
  look: Look;
  water: string;
  deepWater: string;
  foam: string;
  mist: string;
  stone: string;
  moss: string;
  fir: string;
  line: string;
  brights: readonly string[];
}

/** White water as one bold shape: many round lobes along a line */
function froth({ pen, foam, line }: Pick<River, 'pen' | 'foam' | 'line'>, spots: readonly (readonly [number, number, number])[], rim = 0.012, tone = foam) {
  pen.form(tone, (c) => {
    for (const [x, y, r] of spots) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  }, rim, line);
}

/** Foam where something stands in the stream: a flat patch with a lobed crest and a wake to both sides */
function splash(river: River, x: number, y: number, w: number, tall = 1) {
  const { pen, foam, mist, water, line } = river;
  const edge = lerpColor(water, line, 0.55);
  const count = Math.max(4, Math.round(w / 0.07));
  pen.form(mist, (c) => c.ellipse(x, y + 0.022, w * 1.24, 0.042 * tall, 0, 0, TAU), 0);
  pen.form(foam, (c) => {
    c.moveTo(x - w * 1.12, y + 0.02);
    for (let i = 0; i < count; i++) {
      const [a, b] = [x + ((i / count) * 2 - 1) * w, x + (((i + 1) / count) * 2 - 1) * w];
      const h = (0.055 + 0.03 * ((i * 7) % 3)) * tall;
      c.bezierCurveTo(a - 0.012, y - h, b + 0.012, y - h, b, y - 0.006 * tall);
    }
    c.quadraticCurveTo(x + w * 1.06, y - 0.02, x + w * 1.12, y + 0.02);
    c.quadraticCurveTo(x + w * 0.5, y + 0.05 * tall, x, y + 0.042 * tall);
    c.quadraticCurveTo(x - w * 0.5, y + 0.05 * tall, x - w * 1.12, y + 0.02);
  }, 0.011, edge);
  for (const s of [-1, 1]) pen.curve(foam, 0.014, [[x + s * w * 1.05, y + 0.045], [x + s * w * 1.32, y + 0.036], [x + s * w * 1.55, y + 0.05]]);
}

function boulder({ pen, look, stone, moss, line }: River, x: number, y: number, w: number, h: number, roll: number, mossy = false) {
  const outline: Dot[] = [[x - w, y], [x - w * (0.86 + roll * 0.1), y - h * 0.55], [x - w * 0.42, y - h * (0.92 + roll * 0.12)], [x + w * (roll - 0.4) * 0.6, y - h * 1.04], [x + w * 0.55, y - h * (0.98 - roll * 0.25)], [x + w * 0.94, y - h * 0.42], [x + w, y], [x, y + h * 0.12]];
  const trace = (c: Ctx) => traceSmooth(c, outline);
  pen.form(stone, trace, 0.012, line);
  pen.clip(trace, () => {
    pen.blob(lerpColor(stone, line, 0.38), [[x - w * 0.2, y + 0.1], [x + w * 0.1, y - h * 0.3], [x + w * 0.62, y - h * 0.6], [x + w * 1.3, y - h * 0.7], [x + w * 1.3, y + 0.2]], 0);
    if (mossy) pen.blob(moss, [[x - w * 1.2, y - h * 1.4], [x + w * 1.1, y - h * 1.4], [x + w * 0.66, y - h * 0.74], [x + w * 0.3, y - h * 0.84], [x + w * 0.02, y - h * 0.62], [x - w * 0.3, y - h * 0.8], [x - w * 0.62, y - h * 0.5], [x - w * 1.1, y - h * 0.4]], 0);
    else pen.blob(lerpColor(stone, look.pale, 0.5), [[x - w * 0.72, y - h * 0.56], [x - w * 0.4, y - h * 0.82], [x, y - h * 0.92], [x - w * 0.3, y - h * 0.7]], 0);
  });
}

function firTree({ pen, look, fir, line }: River, x: number, y: number, h: number) {
  pen.box(lerpColor(near(look, 26, 0.3), line, 0.2), x - h * 0.04, y - h * 0.16, h * 0.08, h * 0.18, 0, 0.01);
  for (const [k, w, tall] of [[0.1, 0.32, 0.4], [0.32, 0.26, 0.36], [0.54, 0.19, 0.44]]) {
    const base = y - h * k;
    pen.form(fir, (c) => {
      c.moveTo(x, base - h * tall);
      c.quadraticCurveTo(x + h * w * 0.3, base - h * tall * 0.4, x + h * w, base);
      for (let i = 3; i > -3; i -= 1.5) c.quadraticCurveTo(x + (h * w * (i - 0.75)) / 3, base + h * 0.05, x + (h * w * (i - 1.5)) / 3, base - h * 0.004);
      c.quadraticCurveTo(x - h * w * 0.3, base - h * tall * 0.4, x, base - h * tall);
    }, 0.012, line);
    pen.curve(lerpColor(fir, look.pale, 0.3), 0.01, [[x - h * w * 0.12, base - h * tall * 0.52], [x - h * w * 0.34, base - h * tall * 0.24], [x - h * w * 0.62, base - h * 0.05]]);
  }
}

// ── Salmon, one unit long, nose to the right ─────────

interface Fish {
  back: string;
  belly: string;
  head: string;
  fin: string;
}

/** `bend` curves the whole body like the leap it is in. */
function salmon(pen: Pen, { back, belly, head, fin }: Fish, line: string, bend: number) {
  const at = (x: number, y: number): Dot => [x, y + bend * (x * x * 1.1 - 0.06)];
  pen.blob(fin, [at(-0.36, 0), at(-0.5, -0.17), at(-0.56, -0.2), at(-0.5, 0), at(-0.56, 0.2), at(-0.49, 0.17)], 0.03);
  pen.blob(fin, [at(-0.06, -0.13), at(-0.12, -0.27), at(0.02, -0.25), at(0.12, -0.13)], 0.03);
  pen.blob(fin, [at(-0.24, 0.08), at(-0.34, 0.21), at(-0.2, 0.19), at(-0.1, 0.1)], 0.03);
  const body: Dot[] = [at(0.52, 0.02), at(0.44, -0.07), at(0.26, -0.135), at(0.02, -0.16), at(-0.22, -0.1), at(-0.39, -0.045), at(-0.43, 0), at(-0.39, 0.045), at(-0.2, 0.11), at(0.04, 0.155), at(0.28, 0.12), at(0.42, 0.08), at(0.47, 0.05)];
  const trace = (c: Ctx) => traceSmooth(c, body);
  pen.form(back, trace, 0.035, line);
  pen.clip(trace, () => {
    pen.blob(belly, [at(0.6, 0.05), at(0.2, 0.03), at(-0.1, 0.05), at(-0.5, 0.02), at(-0.5, 0.3), at(0.6, 0.3)], 0);
    pen.blob(head, [at(0.32, -0.25), at(0.27, -0.05), at(0.3, 0.22), at(0.7, 0.2), at(0.7, -0.2)], 0);
    if (pen.pixel > 34) for (const [x, y] of [[0.14, -0.1], [0.03, -0.06], [-0.05, -0.11], [-0.14, -0.05], [-0.22, -0.07], [0.2, -0.04]]) pen.disc(line, ...at(x, y), 0.015);
  });
  pen.curve(line, 0.022, [at(0.29, -0.09), at(0.25, 0), at(0.29, 0.09)]);
  pen.curve(line, 0.022, [at(0.51, 0.035), at(0.44, 0.03), at(0.39, 0.045)]);
  pen.disc(pen.look.pale, ...at(0.39, -0.03), 0.032);
  pen.disc(line, ...at(0.395, -0.028), 0.018);
  pen.blob(fin, [at(0.2, 0.05), at(0.06, 0.15), at(0.14, 0.17), at(0.25, 0.09)], 0.025);
}

// ── Bears. They stand in the water at y = 0 and are one unit tall. ─────────

interface Coat {
  fur: string;
  low: string;
  high: string;
  snout: string;
  line: string;
}

interface Stand {
  /** Left and right on the picture */
  hands: readonly [Dot, Dot];
  bends?: readonly [number, number];
  look?: number;
  tilt?: number;
  mood?: 'calm' | 'keen' | 'sleep' | 'joy' | 'oh';
  /** 0.85 is a lean one, 1.25 a very round one */
  build?: number;
  /** Size of the head, larger for cubs */
  head?: number;
  shift?: number;
  palms?: boolean;
  hat?: (pen: Pen) => void;
  wear?: (pen: Pen) => void;
  before?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** A head with a radius of one */
function bearHead(pen: Pen, coat: Coat, gaze: number, mood: NonNullable<Stand['mood']>, hat?: (pen: Pen) => void) {
  const { fur, low, high, snout, line } = coat;
  for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.74, -0.72, 0.36);
    pen.disc(low, side * 0.72 + gaze * 0.06, -0.68, 0.19);
  }
  pen.blob(fur, [[0, -0.98], [0.66, -0.78], [1.0, -0.12], [1.06, 0.42], [0.62, 0.82], [0, 0.94], [-0.62, 0.82], [-1.06, 0.42], [-1.0, -0.12], [-0.66, -0.78]]);
  pen.disc(high, gaze * 0.2, -0.52, 0.3, 0.2);
  const [mx, my] = [gaze * 0.34, 0.34];
  pen.ball(snout, mx, my, 0.5, 0.4, 0, 0.05);
  const open = mood === 'sleep' || mood === 'joy' || mood === 'oh';
  if (open) {
    const [w, h] = mood === 'sleep' ? [0.24, 0.27] : mood === 'joy' ? [0.3, 0.2] : [0.15, 0.17];
    pen.form(lerpColor(line, near(pen.look, 0, 0.4), 0.3), (c) => {
      c.moveTo(mx - w, my + 0.14);
      c.quadraticCurveTo(mx, my + 0.02, mx + w, my + 0.14);
      c.bezierCurveTo(mx + w, my + 0.14 + h * 1.5, mx - w, my + 0.14 + h * 1.5, mx - w, my + 0.14);
    }, 0.05);
  } else for (const side of [-1, 1]) pen.arc(line, 0.07, mx + side * 0.13, my + 0.05, 0.15, side > 0 ? 0.25 : 1.1, side > 0 ? 2.0 : 2.9);
  pen.blob(line, [[mx - 0.2, my - 0.23], [mx, my - 0.29], [mx + 0.2, my - 0.23], [mx + 0.09, my - 0.05], [mx - 0.09, my - 0.05]], 0);
  pen.disc(high, mx - 0.07, my - 0.21, 0.06, 0.03);
  for (const side of [-1, 1]) {
    const x = gaze * 0.24 + side * 0.4;
    if (mood === 'sleep' || mood === 'joy') pen.arc(line, 0.09, x, mood === 'sleep' ? -0.18 : -0.06, 0.15, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
    else {
      pen.disc(line, x, -0.1, 0.1, 0.125);
      pen.disc(high, x - 0.03, -0.14, 0.03);
      if (mood === 'keen') pen.line(low, 0.09, [x - side * 0.14, -0.3], [x + side * 0.14, -0.38]);
      if (mood === 'oh') pen.arc(low, 0.08, x, -0.28, 0.15, Math.PI + 0.4, TAU - 0.4);
    }
  }
  hat?.(pen);
}

function paw(pen: Pen, { fur, low, high, line }: Coat, [x, y]: Dot, palm: boolean, up: number) {
  pen.at(x, y, 0.082, (p) => {
    p.ball(fur, 0, 0, 1, 1.02, 0, 0.13);
    if (palm) {
      p.disc(low, 0, 0.24, 0.5, 0.4);
      for (const k of [-0.62, -0.22, 0.22, 0.62]) p.disc(low, k, -0.38 + Math.abs(k) * 0.35, 0.17, 0.2);
    } else for (const k of [-0.5, 0, 0.5]) p.line(line, 0.12, [k, 0.45], [k * 1.15, 0.86]);
    for (const k of palm ? [-0.7, -0.24, 0.24, 0.7] : []) p.line(high, 0.13, [k, -0.86 + Math.abs(k) * 0.3], [k * 1.15, -1.16 + Math.abs(k) * 0.35]);
  }, up);
}

function bear(pen: Pen, coat: Coat, pose: Stand) {
  const { fur, low, high } = coat;
  const { hands, bends = [1, -1], look: gaze = 0, tilt = 0, mood = 'calm', build = 1, head = 1, shift = 0, palms = false, hat, wear, before, held } = pose;
  const b = build;
  const body: Dot[] = [[-0.12, -0.63], [-0.2 * b, -0.55], [-0.27 * b, -0.36], [-0.34 * b, -0.14], [-0.32 * b, 0.04], [0, 0.07], [0.32 * b, 0.04], [0.34 * b, -0.14], [0.27 * b, -0.36], [0.2 * b, -0.55], [0.12, -0.63]].map(([x, y]) => [x + shift * Math.max(0, -y) * 1.4, y] as const);
  const trace = (c: Ctx) => traceSmooth(c, body);
  pen.form(fur, trace);
  pen.clip(trace, () => {
    pen.disc(high, shift * 0.3, -0.1, 0.2 * b, 0.26);
    pen.blob(low, [[0.2 * b, -0.7], [0.23 * b, -0.36], [0.27 * b, -0.1], [0.16 * b, 0.2], [0.6, 0.2], [0.6, -0.6]], 0);
    if (pen.pixel > 90) for (const [x, y] of [[-0.2, -0.32], [-0.24, -0.08], [-0.1, -0.46], [0.12, -0.42], [-0.17, 0.0], [0.02, -0.28]]) for (const k of [0, 1]) pen.curve(low, 0.008, [[x * b + k * 0.026, y], [x * b + 0.006 + k * 0.026, y + 0.03], [x * b - 0.006 + k * 0.026, y + 0.05]]);
  });
  wear?.(pen);
  const top: Dot = [shift * 1.05, -0.74];
  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start: Dot = [side * 0.185 * b + shift * 0.76, -0.5];
    const joint = elbow(start, hands[i], 0.23, 0.22, bends[i]);
    pen.limb(fur, [start, joint, hands[i]], [0.088, 0.082, 0.066]);
    const up = Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]);
    paw(pen, coat, hands[i], palms, palms ? up + Math.PI / 2 : up - Math.PI / 2);
  };
  const above = ([, y]: Dot) => y < -0.72;
  // Raised arms pass behind the head
  for (const i of [0, 1] as const) if (above(hands[i])) arm(i);
  pen.at(top[0], top[1], 0.2 * head, (h) => bearHead(h, coat, gaze, mood, hat), tilt, false, 0.075);
  before?.(pen);
  for (const i of [0, 1] as const) {
    if (!above(hands[i])) arm(i);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, (h) => {
      thing(h);
    });
  }
}

/** On all fours, seen from the side, nose to the right */
function wader(pen: Pen, coat: Coat, down: boolean, mood: NonNullable<Stand['mood']>, more?: (pen: Pen) => void) {
  const { fur, low, high } = coat;
  for (const [x, y] of [[-0.24, 0.03], [0.3, 0.03]]) pen.limb(low, [[x, -0.3], [x + 0.02, y]], [0.1, 0.085]);
  pen.ball(fur, -0.47, -0.42, 0.05);
  const body: Dot[] = [[-0.46, -0.38], [-0.38, -0.56], [-0.12, -0.6], [0.12, -0.62], [0.3, -0.7], [0.46, -0.58], [0.46, -0.3], [0.24, -0.16], [-0.06, -0.13], [-0.36, -0.12], [-0.47, -0.2]];
  const trace = (c: Ctx) => traceSmooth(c, body);
  pen.form(fur, trace);
  pen.clip(trace, () => {
    pen.blob(low, [[-0.6, -0.1], [-0.3, -0.22], [0.1, -0.24], [0.5, -0.3], [0.6, 0.1], [-0.6, 0.1]], 0);
    if (pen.pixel > 90) for (const [x, y] of [[-0.3, -0.44], [-0.1, -0.5], [0.12, -0.44], [0.26, -0.56], [-0.18, -0.34]]) for (const k of [0, 1]) pen.curve(low, 0.008, [[x + k * 0.03, y], [x - 0.012 + k * 0.03, y + 0.022], [x - 0.03 + k * 0.03, y + 0.03]]);
  });
  for (const x of [-0.36, 0.2]) pen.limb(fur, [[x, -0.3], [x - 0.02, 0.03]], [0.12, 0.092]);
  more?.(pen);
  const [hx, hy] = down ? [0.6, -0.36] : [0.58, -0.66];
  pen.limb(fur, [[0.34, -0.5], [hx - 0.04, hy + 0.02]], [0.17, 0.15], 0);
  pen.at(hx, hy, 0.19, (h) => bearHead(h, { ...coat, high }, 0.8, mood), down ? 0.35 : 0, false, 0.075);
}

// ── Scenes, one bear each. The pool is at y = 0. ─────────

interface Spot {
  river: River;
  pen: Pen;
  coat: Coat;
  /** A second coat for a cub */
  young: Coat;
  fish: (x: number, y: number, size: number, turn: number, bend?: number, mirror?: boolean) => void;
  tones: readonly string[];
  metal: string;
  wood: string;
  /** Lemon yellow */
  yellow: string;
}

const SCENES: readonly ((spot: Spot) => void)[] = [
  ({ pen, coat, wood, river, fish }) => { // A landing net, and the salmon that jumps over it
    pen.limb(wood, [[-0.2, -0.1], [0.36, -0.86]], [0.018, 0.018], 0.012);
    bear(pen, coat, { hands: [[-0.1, -0.24], [0.2, -0.64]], bends: [1, 1], look: 0.7, mood: 'keen', shift: 0.06 });
    pen.limb(wood, [[0.12, -0.54], [0.36, -0.86]], [0.018, 0.018], 0.012);
    const bag = (c: Ctx) => {
      c.moveTo(0.3, -0.94);
      c.bezierCurveTo(0.32, -0.6, 0.66, -0.52, 0.72, -0.9);
      c.closePath();
    };
    pen.form(withAlpha(river.foam, 0.3), bag, 0.012, river.line);
    pen.clip(bag, () => {
      for (let i = -8; i < 9; i++) for (const s of [-1, 1]) pen.line(river.line, 0.007, [0.5 + i * 0.055 - 0.2, -0.75 - s * 0.2], [0.5 + i * 0.055 + 0.2, -0.75 + s * 0.2]);
    });
    pen.stroke(wood, 0.036, (c) => c.ellipse(0.51, -0.92, 0.22, 0.06, -0.06, 0, TAU));
    fish(0.56, -1.2, 0.4, 0.2, 0.9);
  },
  ({ pen, coat, metal, river, fish }) => { // The colander is a helmet, just in case
    bear(pen, coat, {
      hands: [[-0.46, -0.66], [0.46, -0.66]], bends: [-1, 1], palms: true, mood: 'oh', build: 1.16,
      hat: (h) => {
        const bowl = (c: Ctx) => {
          c.moveTo(-1.12, -0.42);
          c.bezierCurveTo(-1.1, -1.85, 1.1, -1.85, 1.12, -0.42);
          c.quadraticCurveTo(0, -0.66, -1.12, -0.42);
        };
        for (const s of [-1, 1]) h.stroke(metal, 0.16, (c) => c.arc(s * 1.24, -0.6, 0.2, 0, TAU));
        h.form(metal, bowl);
        h.clip(bowl, () => {
          for (let j = 0; j < 4; j++) for (let i = -3; i <= 3; i++) h.disc(river.line, (i + (j % 2) * 0.5) * 0.3, -0.76 - j * 0.24 + Math.abs(i) * 0.03, 0.068);
          h.curve(lerpColor(metal, river.foam, 0.7), 0.1, [[-0.86, -0.8], [-0.6, -1.2], [-0.2, -1.4]]);
        });
        h.stroke(metal, 0.17, (c) => {
          c.moveTo(-1.16, -0.44);
          c.quadraticCurveTo(0, -0.7, 1.16, -0.44);
        });
        h.stroke(river.line, 0.05, (c) => {
          c.moveTo(-1.16, -0.34);
          c.quadraticCurveTo(0, -0.6, 1.16, -0.34);
        });
      },
    });
    fish(0.02, -1.26, 0.42, -0.3, 0.7);
  },
  ({ pen, coat, river, tones, fish }) => { // Fast asleep, with an open mouth. Perhaps one falls in.
    boulder(river, -0.2, 0.08, 0.44, 0.5, 0.5, true);
    bear(pen, coat, {
      hands: [[-0.2, -0.2], [0.2, -0.2]], bends: [1, -1], build: 1.26, mood: 'sleep', shift: -0.12, tilt: -0.34,
      hat: (h) => {
        h.form(tones[0], (c) => {
          c.moveTo(-1.02, -0.4);
          c.bezierCurveTo(-0.9, -1.6, 0.4, -1.7, 1.02, -0.5);
          c.quadraticCurveTo(0, -0.86, -1.02, -0.4);
        });
        h.limb(tones[0], [[-0.4, -1.2], [-1.2, -1.3], [-1.7, -0.7]], [0.3, 0.2, 0.05]);
        h.ball(river.foam, -1.74, -0.6, 0.22);
        h.stroke(river.foam, 0.2, (c) => {
          c.moveTo(-1.0, -0.44);
          c.quadraticCurveTo(0, -0.86, 1.0, -0.52);
        });
      },
    });
    for (const [x, y, r] of [[0.12, -0.92, 0.022], [0.2, -1.02, 0.032], [0.3, -1.14, 0.042]]) pen.form(withAlpha(river.foam, 0.7), (c) => c.arc(x, y, r, 0, TAU), 0.009, river.line);
    fish(0.52, -0.92, 0.36, 2.7, -0.7, true);
  },
  ({ pen, coat, young, river, fish }) => { // Looks into the water, with a cub on the back
    wader(pen, coat, true, 'keen', (p) => {
      p.at(-0.06, -0.52, 0.46, (cub) => {
        bear(cub, young, { hands: [[-0.2, -0.16], [0.26, -0.34]], bends: [1, 1], look: 0.8, head: 1.3, build: 0.9, mood: 'oh' });
      });
    });
    pen.form(withAlpha(river.foam, 0.4), (c) => c.ellipse(0.7, 0.08, 0.2, 0.045, 0, 0, TAU), 0);
    fish(0.86, 0.06, 0.26, -0.5, 0.6);
  },
  ({ pen, coat, river, wood, tones, yellow }) => { // Has fished for hours, caught a boot
    const rock = river;
    boulder(rock, 0, 0.1, 0.5, 0.36, 0.3);
    pen.at(0, -0.2, 0.92, (seat) => {
      bear(seat, coat, {
        hands: [[0.06, -0.34], [0.22, -0.36]], bends: [1, -1], look: 0.8, build: 1.06, mood: 'calm',
        wear: (w) => {
          for (const x of [-0.15, 0.15]) w.limb(coat.fur, [[x, 0.06], [x * 2.1, 0.16], [x * 2.3, 0.3]], [0.1, 0.09, 0.08]);
          w.form(tones[1], (c) => {
            c.moveTo(-0.19, -0.56);
            c.quadraticCurveTo(-0.3, -0.24, -0.3, -0.1);
            c.lineTo(-0.1, -0.08);
            c.lineTo(-0.06, -0.52);
            c.closePath();
          });
          w.form(tones[1], (c) => {
            c.moveTo(0.19, -0.56);
            c.quadraticCurveTo(0.3, -0.24, 0.3, -0.1);
            c.lineTo(0.12, -0.08);
            c.lineTo(0.08, -0.52);
            c.closePath();
          });
          w.box(lerpColor(tones[1], river.line, 0.25), -0.25, -0.26, 0.12, 0.1, 0.01, 0.01);
        },
        hat: (h) => {
          h.form(yellow, (c) => {
            c.moveTo(-0.74, -0.6);
            c.bezierCurveTo(-0.7, -1.5, 0.7, -1.5, 0.76, -0.64);
            c.lineTo(1.4, -0.3);
            c.quadraticCurveTo(0, -0.84, -1.4, -0.26);
            c.closePath();
          });
          h.line(tones[0], 0.1, [0.3, -1.0], [0.56, -1.36]);
          h.disc(tones[0], 0.3, -0.98, 0.12);
        },
      });
      seat.curve(wood, 0.024, [[0.02, -0.24], [0.3, -0.52], [0.62, -0.92], [0.78, -1.0]]);
      seat.line(river.line, 0.007, [0.78, -1.0], [0.8, -0.42]);
      seat.at(0.8, -0.42, 1, (boot) => {
        boot.form(lerpColor(river.line, river.stone, 0.3), (c) => {
          c.moveTo(-0.045, 0);
          c.lineTo(0.045, 0);
          c.lineTo(0.05, 0.13);
          c.quadraticCurveTo(0.17, 0.13, 0.17, 0.21);
          c.lineTo(-0.05, 0.21);
          c.closePath();
        });
        boot.line(river.foam, 0.014, [-0.045, 0.2], [0.165, 0.2]);
        for (const y of [0.26, 0.32]) boot.disc(river.foam, 0.02 + (y - 0.26) * 0.6, y, 0.012, 0.02);
      }, 0.12);
    });
  },
  ({ pen, coat, river, tones, fish }) => { // The goalkeeper
    const wide = { ...coat };
    bear(pen, wide, {
      hands: [[-0.3, -1.04], [0.46, -0.94]], bends: [1, 1], palms: false, look: 0.6, mood: 'keen', build: 0.92, shift: 0.1,
      wear: (w) => {
        const shirt = (c: Ctx) => traceSmooth(c, [[-0.03, -0.63], [-0.1, -0.52], [-0.19, -0.34], [-0.27, -0.12], [0, -0.06], [0.33, -0.12], [0.32, -0.34], [0.27, -0.52], [0.2, -0.63]]);
        w.form(tones[0], shirt);
        w.clip(shirt, () => {
          for (const y of [-0.44, -0.24]) w.line(river.foam, 0.055, [-0.5, y + 0.03], [0.5, y - 0.03]);
        });
      },
    });
    for (const [x, y, turn] of [[-0.3, -1.04, -0.2], [0.46, -0.94, 0.5]]) pen.at(x, y, 1, (glove) => {
      for (const k of [-0.06, -0.02, 0.02, 0.06]) glove.limb(tones[2], [[k, 0], [k * 1.3, -0.12 + Math.abs(k) * 0.4]], [0.026, 0.024], 0.012);
      glove.limb(tones[2], [[x < 0 ? 0.06 : -0.06, 0.02], [x < 0 ? 0.12 : -0.12, -0.04]], [0.028, 0.024], 0.012);
      glove.ball(tones[2], 0, 0.01, 0.088, 0.08, 0, 0.012);
      glove.box(river.foam, -0.06, 0.06, 0.12, 0.04, 0.01, 0.01);
    }, turn);
    fish(0.16, -1.3, 0.4, 0.1, 0.9);
  },
  ({ pen, coat, river, tones, yellow }) => { // Swimming ring and tinted goggles, not here to work
    bear(pen, coat, {
      hands: [[-0.44, -0.3], [0.46, -0.6]], bends: [-1, -1], look: -0.3, build: 1.2, mood: 'joy', palms: true,
      hat: (h) => {
        h.stroke(tones[1], 0.12, (c) => {
          c.moveTo(-1.0, -0.36);
          c.quadraticCurveTo(0, -0.6, 1.0, -0.36);
        });
        for (const s of [-1, 1]) h.ball(lerpColor(tones[1], river.water, 0.4), s * 0.36 - 0.06, -0.52, 0.32, 0.24, 0, 0.1);
        for (const s of [-1, 1]) h.line(lerpColor(tones[1], river.foam, 0.7), 0.06, [s * 0.36 - 0.18, -0.52], [s * 0.36 - 0.04, -0.62]);
      },
    });
    const band = (c: Ctx) => {
      c.ellipse(0, -0.02, 0.5, 0.17, 0, 0, TAU);
    };
    pen.form(tones[0], (c) => {
      c.moveTo(-0.5, -0.06);
      c.bezierCurveTo(-0.52, 0.2, 0.52, 0.2, 0.5, -0.06);
      c.bezierCurveTo(0.42, 0.06, -0.42, 0.06, -0.5, -0.06);
    });
    pen.clip(band, () => {
      for (const [x, k] of [[-0.42, -0.4], [-0.16, -0.12], [0.16, 0.12], [0.42, 0.4]]) pen.limb(river.foam, [[x, -0.1], [x + k * 0.1, 0.16]], [0.05, 0.05], 0);
    });
    pen.limb(yellow, [[0.36, -0.06], [0.44, -0.2], [0.4, -0.3]], [0.05, 0.034, 0.03]);
    pen.ball(yellow, 0.42, -0.33, 0.06);
    pen.poly(tones[0], [[0.47, -0.36], [0.56, -0.32], [0.47, -0.3]], 0.01);
    pen.disc(river.line, 0.44, -0.345, 0.01);
  },
  ({ pen, coat, young, river, metal, tones, fish }) => { // Mother shows how, and three cubs copy her
    bear(pen, coat, { hands: [[-0.5, -0.76], [0.2, -1.06]], bends: [-1, 1], look: 0.6, palms: true, mood: 'joy', shift: -0.03 });
    [[-0.56, 0.12, 0.44, 0], [0.42, 0.13, 0.46, 1], [0.78, 0.1, 0.4, 2]].forEach(([x, y, size, k]) => {
      pen.at(x, y, size, (cub) => {
        bear(cub, k === 1 ? coat : young, {
          hands: [[-0.5, -0.74], [0.26, -1.08]], bends: [-1, 1], look: k === 2 ? -0.7 : 0.6, palms: true, mood: k === 2 ? 'oh' : 'joy', head: 1.32, build: 0.92,
          hat: k === 1 ? (h) => {
            h.form(metal, (c) => {
              c.moveTo(-0.76, -0.62);
              c.bezierCurveTo(-0.8, -1.5, 0.8, -1.5, 0.76, -0.62);
              c.quadraticCurveTo(0, -0.8, -0.76, -0.62);
            });
            for (const [a, b] of [[-0.3, -0.9], [0, -0.96], [0.3, -0.9], [-0.15, -1.14], [0.15, -1.14]]) h.disc(river.line, a, b, 0.07);
          } : k === 0 ? (h) => {
            h.limb(tones[1], [[-0.8, 0.94], [0, 1.1], [0.8, 0.94]], [0.18, 0.2, 0.18]);
            h.limb(tones[1], [[0.5, 1.06], [0.66, 1.7]], [0.18, 0.2]);
          } : undefined,
        });
      });
      splash(river, x, y + 0.03, size * 0.38, 0.7);
    });
    fish(0.38, -1.24, 0.36, 0.3, 0.9);
  },
  ({ pen, coat, river, tones, fish }) => { // An umbrella works as a bowl
    const [cx, cy] = [0.3, -1.02];
    pen.line(lerpColor(river.line, river.stone, 0.3), 0.026, [0.24, -0.44], [cx, cy + 0.3]);
    bear(pen, coat, { hands: [[-0.36, -0.34], [0.25, -0.56]], bends: [-1, -1], look: 0.5, mood: 'joy', build: 1.1, shift: -0.05 });
    const bowl = (c: Ctx) => {
      c.moveTo(cx - 0.4, cy - 0.04);
      c.bezierCurveTo(cx - 0.36, cy + 0.42, cx + 0.36, cy + 0.42, cx + 0.4, cy - 0.04);
      c.quadraticCurveTo(cx + 0.3, cy + 0.03, cx + 0.2, cy - 0.04);
      c.quadraticCurveTo(cx + 0.1, cy + 0.03, cx, cy - 0.04);
      c.quadraticCurveTo(cx - 0.1, cy + 0.03, cx - 0.2, cy - 0.04);
      c.quadraticCurveTo(cx - 0.3, cy + 0.03, cx - 0.4, cy - 0.04);
    };
    fish(cx + 0.06, cy - 0.12, 0.42, -0.7, 0.5);
    pen.form(tones[1], bowl);
    pen.clip(bowl, () => {
      for (const s of [-1, 1]) pen.form(river.foam, (c) => {
        c.moveTo(cx + s * 0.2, cy - 0.1);
        c.quadraticCurveTo(cx + s * 0.18, cy + 0.2, cx, cy + 0.34);
        c.quadraticCurveTo(cx + s * 0.3, cy + 0.24, cx + s * 0.42, cy - 0.1);
        c.closePath();
      }, 0);
    });
    pen.line(river.line, 0.02, [cx, cy + 0.28], [cx, cy + 0.36]);
    for (const [dx, dy] of [[-0.24, -0.16], [-0.12, -0.26], [0.3, -0.18]]) pen.disc(river.foam, cx + dx, cy + dy, 0.016, 0.024);
  },
  ({ pen, river, tones, wood, yellow }) => { // The otter sells lemon slices
    const [ink, foam] = [river.line, river.foam];
    boulder(river, -0.02, 0.12, 0.6, 0.24, 0.6);
    pen.line(wood, 0.03, [0.02, -0.1], [0.04, -1.04]);
    const fur = lerpColor(near(pen.look, 24, 0.34), ink, 0.1);
    const cream = lerpColor(river.foam, near(pen.look, 36, 0.8), 0.4);
    // Otter behind the counter
    pen.limb(fur, [[-0.2, -0.14], [-0.2, -0.46], [-0.18, -0.6]], [0.15, 0.13, 0.1]);
    pen.limb(cream, [[-0.17, -0.2], [-0.17, -0.5]], [0.08, 0.07], 0);
    pen.at(-0.17, -0.72, 0.15, (h) => {
      for (const s of [-1, 1]) h.ball(fur, s * 0.74, -0.62, 0.24);
      h.ball(fur, 0, 0, 1.04, 0.9);
      h.ball(cream, 0.1, 0.34, 0.62, 0.44, 0, 0.05);
      h.blob(ink, [[-0.06, 0.08], [0.26, 0.08], [0.1, 0.3]], 0);
      for (const s of [-1, 1]) {
        h.disc(ink, 0.1 + s * 0.4, -0.12, 0.1, 0.13);
        for (const k of [0, 1]) h.line(ink, 0.04, [0.1 + s * 0.46, 0.3 + k * 0.14], [0.1 + s * 1.1, 0.2 + k * 0.26]);
      }
      h.arc(ink, 0.07, 0.1, 0.32, 0.2, 0.3, Math.PI - 0.3);
      h.form(foam, (c) => {
        c.moveTo(-0.7, -0.6);
        c.lineTo(-0.62, -1.24);
        c.quadraticCurveTo(0, -1.5, 0.62, -1.24);
        c.lineTo(0.7, -0.6);
        c.quadraticCurveTo(0, -0.84, -0.7, -0.6);
      });
      h.line(tones[0], 0.14, [-0.62, -0.8], [0, -0.96], [0.62, -0.8]);
    }, 0, false, 0.09);
    pen.box(wood, -0.46, -0.3, 0.92, 0.34, 0.02);
    pen.form(foam, (c) => {
      c.moveTo(-0.5, -0.34);
      c.lineTo(0.5, -0.34);
      c.lineTo(0.5, -0.24);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.5 - (i + 0.5) / 6, -0.13, 0.5 - (i + 1) / 6, -0.24);
      c.closePath();
    });
    for (let i = 0; i < 3; i++) pen.flat(tones[i % 2], -0.5 + i * 0.34 + 0.05, -0.34, 0.1, 0.09);
    const slice = (x: number, y: number, r: number) => {
      pen.ball(yellow, x, y, r);
      pen.disc(foam, x, y, r * 0.78);
      for (let i = 0; i < 6; i++) pen.form(yellow, (c) => {
        const a = (i / 6) * TAU + 0.12;
        c.moveTo(...polar(r * 0.12, a + 0.4, x, y));
        c.arc(x, y, r * 0.66, a, a + 0.8);
        c.closePath();
      }, 0);
    };
    for (const [x, y] of [[0.12, -0.38], [0.24, -0.38], [0.36, -0.38], [0.18, -0.46], [0.3, -0.46], [0.24, -0.54]]) pen.ball(yellow, x, y, 0.062, 0.052, x * 3);
    pen.limb(fur, [[-0.08, -0.5], [0.0, -0.42], [-0.04, -0.36]], [0.04, 0.036, 0.034]);
    slice(-0.36, -0.42, 0.1);
    slice(0.1, 0.0, 0.13);
    slice(-0.2, -0.04, 0.09);
    const roof = (c: Ctx) => {
      c.moveTo(-0.56, -0.98);
      c.quadraticCurveTo(-0.3, -1.3, 0.04, -1.32);
      c.quadraticCurveTo(0.4, -1.3, 0.64, -0.98);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.54 - i * 0.2, -0.88, 0.44 - i * 0.2, -0.98);
      c.closePath();
    };
    pen.form(yellow, roof);
    pen.clip(roof, () => {
      for (const i of [0, 2, 4]) pen.form(foam, (c) => {
        c.moveTo(0.04, -1.36);
        c.quadraticCurveTo(-0.46 + i * 0.2, -1.2, -0.56 + i * 0.2, -0.84);
        c.lineTo(-0.36 + i * 0.2, -0.84);
        c.quadraticCurveTo(-0.28 + i * 0.2, -1.2, 0.04, -1.36);
      }, 0);
    });
    pen.ball(tones[0], 0.04, -1.33, 0.03);
  },
  ({ pen, coat, river, tones, fish }) => { // A cook with a book of recipes, too busy to look up
    bear(pen, coat, {
      hands: [[-0.17, -0.34], [0.2, -0.34]], bends: [1, -1], look: 0.1, tilt: 0.06, mood: 'calm', build: 1.14,
      wear: (w) => {
        w.form(river.foam, (c) => {
          c.moveTo(-0.13, -0.5);
          c.lineTo(0.13, -0.5);
          c.quadraticCurveTo(0.16, -0.3, 0.27, -0.24);
          c.lineTo(0.3, 0.1);
          c.lineTo(-0.3, 0.1);
          c.lineTo(-0.27, -0.24);
          c.quadraticCurveTo(-0.16, -0.3, -0.13, -0.5);
        });
        for (const s of [-1, 1]) w.line(river.foam, 0.02, [s * 0.12, -0.5], [s * 0.1, -0.6]);
      },
      hat: (h) => {
        for (const [x, y, r] of [[-0.6, -1.5, 0.48], [0.6, -1.5, 0.48], [0, -1.76, 0.58]]) h.ball(river.foam, x, y, r);
        h.box(river.foam, -0.74, -1.46, 1.48, 0.86, 0.1);
        h.flat(river.foam, -0.64, -1.6, 1.28, 0.4);
        for (const x of [-0.36, 0, 0.36]) h.line(lerpColor(river.foam, river.line, 0.3), 0.05, [x, -1.3], [x, -0.86]);
      },
      before: (w) => {
        for (const s of [-1, 1]) {
          w.poly(tones[0], [[0.02, -0.24], [0.02 + s * 0.24, -0.3], [0.02 + s * 0.26, -0.52], [0.02, -0.46]]);
          w.poly(river.foam, [[0.02, -0.265], [0.02 + s * 0.21, -0.32], [0.02 + s * 0.23, -0.52], [0.02, -0.47]], 0.008);
        }
        w.at(0.13, -0.42, 0.13, (small) => fishSign(small, tones[1]));
        for (const y of [-0.45, -0.41, -0.37]) w.line(river.line, 0.009, [-0.17, y - 0.03], [-0.03 - (y + 0.45) * 0.4, y - 0.005]);
      },
    });
    fish(-0.06, -1.32, 0.38, 0.05, 1);
    fish(0.52, -0.94, 0.3, 0.9, 0.8);
  },
  ({ pen, coat, river, metal, fish }) => { // Two buckets on a stick, and both have the wrong visitors
    bear(pen, coat, { hands: [[-0.32, -0.6], [0.32, -0.6]], bends: [1, -1], look: -0.6, mood: 'oh', build: 0.96 });
    pen.limb(lerpColor(near(pen.look, 28, 0.42), river.line, 0.1), [[-0.62, -0.58], [0, -0.63], [0.62, -0.58]], [0.02, 0.026, 0.02]);
    for (const i of [0, 1] as const) paw(pen, coat, [i ? 0.32 : -0.32, -0.59], false, 0);
    for (const s of [-1, 1]) {
      const x = s * 0.6;
      for (const k of [-1, 1]) pen.line(river.line, 0.009, [x, -0.57], [x + k * 0.13, -0.32]);
      if (s < 0) fish(x + 0.02, -0.42, 0.34, -1.2, 0.5);
      else {
        pen.limb(river.moss, [[x - 0.02, -0.28], [x - 0.02, -0.4]], [0.09, 0.08]);
        for (const k of [-1, 1]) {
          pen.ball(river.moss, x - 0.02 + k * 0.06, -0.48, 0.042);
          pen.disc(river.foam, x - 0.02 + k * 0.06, -0.485, 0.026);
          pen.disc(river.line, x - 0.02 + k * 0.06, -0.485, 0.014);
        }
        pen.arc(river.line, 0.011, x - 0.02, -0.42, 0.05, 0.3, Math.PI - 0.3);
      }
      pen.poly(metal, [[x - 0.14, -0.33], [x + 0.14, -0.33], [x + 0.1, -0.08], [x - 0.1, -0.08]]);
      pen.line(lerpColor(metal, river.line, 0.4), 0.014, [x - 0.13, -0.27], [x + 0.13, -0.27]);
      pen.line(lerpColor(metal, river.foam, 0.6), 0.02, [x - 0.08, -0.24], [x - 0.065, -0.12]);
    }
  },
  ({ pen, coat, young, fish, river }) => { // Walks up the river and wonders where they all are
    wader(pen, coat, false, 'oh');
    fish(0.0, -0.76, 0.36, -0.06, -0.4);
    pen.at(-0.72, 0.12, 0.4, (cub) => wader(cub, young, false, 'oh'));
    splash(river, -0.7, 0.16, 0.18, 0.7);
  },
];

/** A fish as one line, for the cook */
const fishSign = (pen: Pen, color: string) => pen.stroke(color, 0.12, (c) => {
  c.moveTo(-0.7, -0.3);
  c.quadraticCurveTo(0.2, 0.7, 0.7, 0);
  c.quadraticCurveTo(0.2, -0.7, -0.7, 0.3);
});

// scheme-mode: semantic — bg tints the water, foregrounds give fur, fish, firs and things
export const salmonLeapBears: PatternGenerator = {
  name: 'salmon-leap-bears',
  displayName: 'Salmon Leap Bears',
  description:
    'Bears stand in the rapids on salmon day: fish leap in high arcs from bear to bear, past a net, a colander worn as a helmet, a bear asleep with an open mouth, cubs that copy everything and an otter who sells lemon slices.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bearSize = getParam(options, paramDefs, 'bearSize');
    const leaping = getParam(options, paramDefs, 'leaping');
    const rapids = getParam(options, paramDefs, 'rapids');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 62);
    const [slideX, slideY, firstScene, firstCoat, sceneStep, coatStep] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 5, 9, 11], sceneStep);
    const coatStride = pick([1, 2, 4], coatStep);
    const cellAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);
    const waterAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.52, 1.56];
    const [offX, offY] = [(slideX - 0.5) * across, 0.52 + (slideY - 0.5) * 0.3];

    const blue = vivid(look, 205, night ? 30 : 58);
    const water = single ? toned(look, look.brights[0], night ? 0.3 : 0.74) : lerpColor(blue, night ? bg : pale, night ? 0.25 : 0.1);
    const line = lerpColor(ink, single ? look.brights[0] : near(look, 215, 0.2), 0.12);
    const river: River = {
      pen,
      look,
      water,
      deepWater: lerpColor(water, ink, night ? 0.32 : 0.22),
      foam: lerpColor(pale, water, night ? 0.1 : 0.04),
      mist: lerpColor(pale, water, night ? 0.5 : 0.42),
      stone: single ? toned(look, look.brights[0], 0.36) : lerpColor(toned(look, near(look, 230, 0.4), 0.4), lerpColor(ink, pale, 0.42), 0.6),
      moss: single ? toned(look, look.brights[0], 0.55) : near(look, 105, night ? 0.5 : 0.46),
      fir: single ? toned(look, look.brights[0], 0.26) : near(look, 150, night ? 0.36 : 0.3),
      line,
      brights: look.brights,
    };
    const brown = (level: number) => (single ? toned(look, look.brights[0], level) : lerpColor(near(look, 17, level), lerpColor(ink, pale, level), 0.18));
    const furs = [brown(0.36), brown(0.24), lerpColor(ink, pale, 0.1), brown(0.52), lerpColor(brown(0.6), near(look, 42, 0.72), single ? 0 : 0.5), lerpColor(ink, pale, 0.5), brown(0.3)];
    const coatOf = (k: number): Coat => {
      const fur = furs[wrap(k, furs.length)];
      const dark = lightness(fur) < lightness(lerpColor(ink, pale, 0.18));
      return {
        fur,
        low: dark ? lerpColor(fur, pale, 0.12) : lerpColor(fur, line, 0.24),
        high: lerpColor(fur, pale, dark ? 0.26 : 0.24),
        snout: lerpColor(fur, pale, dark ? 0.6 : 0.56),
        line: dark ? lerpColor(ink, '#000000', 0.3) : line,
      };
    };
    const red = single ? toned(look, look.brights[0], 0.44) : near(look, 8, 0.44);
    const pink = single ? toned(look, look.brights[0], 0.78) : lerpColor(near(look, 12, 0.62), pale, 0.15);
    const schools: readonly Fish[] = [
      { back: pink, belly: lerpColor(pale, pink, 0.16), head: lerpColor(pink, near(look, 215, 0.5), single ? 0 : 0.36), fin: lerpColor(pink, line, 0.22) },
      { back: red, belly: lerpColor(red, pale, 0.45), head: single ? toned(look, look.brights[0], 0.24) : near(look, 140, 0.36), fin: lerpColor(red, line, 0.25) },
      { back: lerpColor(near(look, 210, 0.56), pale, 0.1), belly: pale, head: near(look, 210, 0.42), fin: pink },
    ];
    const bright = look.brights.map((color) => toned(look, color, 0.5));
    const tones = [single ? bright[0] : near(look, 4, 0.46), single ? toned(look, look.brights[0], 0.22) : near(look, 150, 0.42), single ? pale : near(look, 46, 0.76)];
    const reach = halfX + 0.2;

    const first = Math.floor((-halfY - offY) / down) - 1;
    const last = Math.ceil((halfY - offY) / down) + 1;
    for (let row = first; row <= last; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5 + wrap(row, 3) * 0.13;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const lipOf = (col: number) => 0.44 + (stoneAt(row, col, 7)() - 0.5) * 0.16;

      // The pool, from the foot of the fall behind to its own lip
      pen.flat(river.water, -reach, ground - 0.5, reach * 2, 1.1);
      for (let col = from; col <= to; col++) {
        const own = waterAt(row, col);
        for (let i = 0; i < 9; i++) {
          const [a, b, c] = [own(), own(), own()];
          const [x, y, w] = [shift + (col + a) * across, ground - 0.36 + b * 0.76, 0.08 + c * 0.16];
          const thick = 0.012 + (y - ground + 0.36) * 0.016;
          pen.curve(i % 3 ? river.deepWater : river.mist, thick, [[x - w, y], [x - w * 0.5, y - 0.016], [x, y], [x + w * 0.5, y - 0.016], [x + w, y]]);
        }
      }
      // Foam at the foot of the fall
      for (let col = from; col <= to; col++) {
        const own = waterAt(row, col, 1);
        const list = Array.from({ length: 12 }, (_, i) => [shift + (col + (i + own() * 0.6) / 12) * across, ground - 0.47 + own() * 0.05, 0.05 + own() * 0.05 * (0.6 + rapids)] as const);
        froth(river, list);
        for (let i = 0; i < 7; i++) {
          const [a, b, c] = [own(), own(), own()];
          if (c < rapids) froth(river, [0, 1, 2, 3].map((k) => [shift + (col + a) * across + (k - 1.5) * 0.05, ground - 0.36 + b * 0.12 + (k % 2) * 0.012, 0.022 + ((k * 5) % 3) * 0.008] as const), 0.009);
        }
      }

      // Stones and firs behind the bears
      for (let col = from; col <= to; col++) {
        const [size, roll, there, treeRoll, tall, side] = rolls(stoneAt(row, col), 6);
        const x = shift + (col + 0.5) * across + (roll - 0.5) * 0.12;
        const y = ground - 0.2;
        if (there < 0.72) {
          boulder(river, x, y, 0.2 + size * 0.12, 0.2 + size * 0.12, roll, treeRoll < 0.6);
          if (treeRoll < 0.6) {
            firTree(river, x - 0.03, y - 0.17 - size * 0.1, 0.62 + tall * 0.3);
            if (tall > 0.35) firTree(river, x + (side < 0.5 ? 0.17 : -0.2), y - 0.13 - size * 0.06, 0.42 + tall * 0.2);
          }
          splash(river, x, y + 0.01, 0.2 + size * 0.12);
        }
      }

      // High arcs behind the bears, from one gap to the next
      for (let col = from; col <= to; col++) {
        const [there, way, high, kindRoll, at] = rolls(cellAt(row, col, 2), 5);
        if (there > leaping * 0.75) continue;
        const [x0, x1] = [shift + (col - 0.5) * across, shift + (col + 0.5) * across];
        const flip = way < 0.5;
        const top = 1.2 + high * 0.16;
        const spot = (t: number): Dot => [flip ? mix(x1, x0, t) : mix(x0, x1, t), ground - 0.04 - top * 4 * t * (1 - t)];
        for (let i = 1; i < 26; i++) pen.disc(river.foam, ...spot(i / 26), 0.013 + 0.007 * (i % 3));
        for (const t of [0.2 + at * 0.12, 0.8 - at * 0.1]) {
          const turn = Math.atan(-top * 4 * (1 - 2 * t) / across);
          pen.at(...spot(t), 0.42, (f) => salmon(f, schools[Math.floor(kindRoll * schools.length)], line, 0.4), flip ? -turn : turn, flip, 0.03);
        }
      }

      // Bears
      for (let col = from; col <= to; col++) {
        const [side, sizeRoll, dy, fishRoll] = rolls(cellAt(row, col), 4);
        const serial = col + row * 5;
        const scene = SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const k = serial * coatStride + Math.floor(firstCoat * furs.length);
        const size = bearSize * (0.92 + sizeRoll * 0.12);
        const [x, y] = [shift + col * across, ground + 0.06 + dy * 0.1];
        const mirror = side < 0.5;
        const kind = schools[Math.floor(fishRoll * schools.length)];
        pen.form(withAlpha(river.deepWater, 0.8), (c) => c.ellipse(x, y + 0.05, 0.5 * size, 0.08, 0, 0, TAU), 0);
        pen.at(x, y, size, (p) => {
          scene({
            river: { ...river, pen: p },
            pen: p,
            coat: coatOf(k),
            young: coatOf(k + 3),
            tones: contrastRatio(coatOf(k).fur, tones[0]) < 1.25 ? [tones[2], tones[1], tones[0]] : tones,
            metal: lerpColor(lerpColor(ink, pale, 0.66), near(look, 215, 0.6), single ? 0 : 0.2),
            wood: single ? toned(look, look.brights[0], 0.6) : near(look, 32, 0.52),
            yellow: single ? toned(look, look.brights[0], 0.84) : near(look, 50, 0.8),
            fish: (fx, fy, length, turn, bend = 0.6, flip = false) => p.at(fx, fy, length, (f) => salmon(f, kind, line, flip ? -bend : bend), turn, false, 0.03),
          });
        }, 0, mirror);
        splash(river, x, y + 0.045, 0.4 * size, 0.9 + rapids * 0.5);
      }

      // Salmon fly from bear to bear
      for (let col = from; col <= to; col++) {
        const own = cellAt(row, col, 1);
        const [there, way, high, kindRoll, second] = rolls(own, 5);
        if (there > 0.35 + leaping * 0.65) continue;
        const [a, b] = [shift + col * across + 0.5, shift + (col + 1) * across - 0.5];
        const reachOut = 0.05;
        const [x0, x1] = way < 0.5 ? [a - reachOut, b + reachOut] : [b + reachOut, a - reachOut];
        const top = (0.86 + high * 0.26) * (0.62 + leaping * 0.5);
        const level = ground + 0.16;
        const spot = (t: number): Dot => [mix(x0, x1, t), level - top * 4 * t * (1 - t)];
        const heading = (t: number) => Math.atan2(-top * 4 * (1 - 2 * t), x1 - x0);
        for (let i = 1; i < 13; i++) {
          const [px, py] = spot(i / 13);
          pen.form(river.foam, (c) => c.arc(px, py, 0.012 + 0.012 * (1 - i / 13), 0, TAU), 0.008, line);
        }
        const kind = schools[Math.floor(kindRoll * schools.length)];
        const stages = second < leaping * 0.8 ? [0.24, 0.78] : [0.36 + second * 0.2];
        for (const t of stages) {
          const [px, py] = spot(t);
          const mirror = x1 < x0;
          pen.at(px, py, 0.4, (f) => salmon(f, kind, line, 0.5), mirror ? heading(t) - Math.PI : heading(t), mirror, 0.03);
        }
        for (const [t, w] of [[0.02, 0.1], [0.98, 0.12]]) {
          const [px] = spot(t);
          for (const s of [-1, -0.3, 0.4, 1]) pen.limb(river.foam, [[px + s * w * 0.4, level], [px + s * w, level - 0.12 + Math.abs(s) * 0.05]], [0.02, 0.008], 0.009);
          splash(river, px, level + 0.01, w, 0.8);
        }
      }

      // The lip and the fall
      const next = ground + down - 0.47;
      const lip = (c: Ctx) => {
        c.moveTo(-reach, next + 0.1);
        for (let col = from - 1; col <= to + 1; col++) {
          const [x, y] = [shift + (col + 0.5) * across, ground + lipOf(col)];
          if (col === from - 1) c.lineTo(x, y);
          else c.bezierCurveTo(x - across * 0.6, ground + lipOf(col - 1) + 0.02, x - across * 0.4, y + 0.02, x, y);
        }
        c.lineTo(reach + across, next + 0.1);
        c.closePath();
      };
      pen.form(river.mist, lip, 0.014, line);
      pen.clip(lip, () => {
        for (let col = from; col <= to; col++) {
          const own = waterAt(row, col, 2);
          for (let i = 0; i < 13; i++) {
            const [a, b, c, d] = [own(), own(), own(), own()];
            const x = shift + (col + (i + a * 0.8) / 13) * across;
            const [y0, y1] = [ground + 0.36 + b * 0.3, next + 0.06 - c * 0.2];
            const w = 0.014 + d * 0.03;
            pen.limb(i % 3 === 0 ? river.water : d < 0.25 + rapids * 0.6 ? river.foam : river.deepWater, [[x, y0], [x + 0.01, mix(y0, y1, 0.5)], [x - 0.006, y1]], [w * 0.6, w, w * 0.8], 0);
          }
        }
        pen.stroke(river.foam, 0.05, (c) => {
          for (let col = from - 1; col <= to + 1; col++) {
            const [x, y] = [shift + (col + 0.5) * across, ground + lipOf(col) + 0.026];
            if (col === from - 1) c.moveTo(x, y);
            else c.bezierCurveTo(x - across * 0.6, ground + lipOf(col - 1) + 0.046, x - across * 0.4, y + 0.02, x, y);
          }
        });
      });
      for (let col = from; col <= to; col++) {
        const [size, roll, there, , , big] = rolls(stoneAt(row, col, 2), 6);
        const x = shift + (col + 0.2 + roll * 0.7) * across;
        if (there < 0.8) {
          const y = ground + 0.6 + big * 0.12;
          const w = 0.12 + size * 0.14;
          boulder(river, x, y, w, w * 1.1, roll, big < 0.3);
          splash(river, x, y + 0.01, w * 1.05, 0.9);
        }
      }
    }
    ctx.restore();
  },
};
