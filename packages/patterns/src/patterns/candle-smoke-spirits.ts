import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'smokeSize', label: 'Smoke Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curl', label: 'Curl', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'candles', label: 'Candles (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
  shade: string;
}

type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';

/** Fur with its marks and a tone on the side away from the light */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.026, 0.02, 0.003], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.026, 0.02, 0.003], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, Array.from({ length: 7 }, (_, i): Dot => polar(1 + (i % 2 ? 0.16 : -0.12), (i / 7) * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    screenTone(pen, fur.shade, [x0, y0, x1, y1], (x, y) => ((y - y0) / h - 0.42) * 0.62 + ((x - x0) / w - 0.5) * 0.34);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  const base = far ? lerpColor(fur.base, fur.line, 0.2) : fur.base;
  pen.limb(base, points, widths);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    pen.line(far ? deep(pen.look, fur.mark, 0.2) : fur.mark, 0.032, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], tail ? [x - Math.cos(a) * r * 0.92, y - Math.sin(a) * r * 0.92] : [x + Math.cos(a) * r * 0.1, y + Math.sin(a) * r * 0.1]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * (tail ? 0.72 : 0.7));
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.17, fur.line);
    for (const k of [0.45, 0.95]) p.line(fur.tips === fur.line ? pen.look.pale : fur.line, 0.13, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    const tone = kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base;
    pen.form(tone, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const skull: Dot[] = [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
    screenTone(pen, fur.shade, [-1.2, -0.2, 1.2, 0.9], (x, y) => (y - 0.2) * 0.62 + x * 0.2, 0.1);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.1, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.095, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.22, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.03, look.ink);
  pen.curve(lip, 0.055, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(withAlpha(look.ink, 0.85), 0.03, [s * 0.62, 0.34 + k * 0.09], [s * 1.5, 0.3 + k * 0.24]);
}

const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, 0.07);

/** One of eight coats */
function furOf(look: Look, k: number): Fur {
  const { ink, pale } = look;
  const line = lerpColor(ink, look.brights[0], 0.06);
  const orange = lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5);
  const [dark, grey] = [lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
  const cream = lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.3);
  const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
  const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
  const coats: readonly Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
    { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
    { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
    { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
    { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
    { base: dark, mark: dark, second: dark, belly: dark, tips: dark, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
    { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
    { base: pale, mark: pale, second: pale, belly: pale, tips: pale, kind: 'plain' },
  ];
  const coat = coats[wrap(k, coats.length)];
  const clear = contrastRatio(coat.base, line) >= 1.6;
  return {
    ...coat,
    eye: near(look, 62, 0.84),
    pink: look.single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66),
    line: clear ? line : lerpColor(ink, pale, 0.52),
    shade: clear ? withAlpha(line, 0.36) : withAlpha(pale, 0.22),
  };
}

function catSit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
  furLimb(pen, fur, [[0.22, -0.08], [0.5, -0.03], [0.68, -0.14], [0.6, -0.3]], [0.06, 0.06, 0.055, 0.03], true);
  pelt(pen, fur, [[0, -0.74], [0.18, -0.64], [0.28, -0.4], [0.35, -0.12], [0.26, 0], [-0.26, 0], [-0.35, -0.12], [-0.28, -0.4], [-0.18, -0.64]], [-0.36, -0.76, 0.36, 0.02], false, () => {
    if (fur.belly !== fur.base) pen.disc(fur.belly, 0, -0.42, 0.13, 0.24);
  });
  for (const s of [-1, 1]) {
    pen.curve(fur.line, 0.012, [[s * 0.2, -0.27], [s * 0.31, -0.18], [s * 0.3, -0.05]]);
    paw(pen, fur, s * 0.25, -0.035, 0.05);
  }
  if (push) {
    furLimb(pen, fur, [[0.06, -0.44], [0.07, -0.24], [0.06, -0.06]], [0.07, 0.056, 0.052]);
    paw(pen, fur, 0.05, -0.035);
    furLimb(pen, fur, [[-0.12, -0.56], [-0.34, -0.5], [-0.52, -0.6]], [0.075, 0.06, 0.055]);
    paw(pen, fur, -0.54, -0.61, 0.058, 3.4);
  } else for (const s of [-1, 1]) {
    furLimb(pen, fur, [[s * 0.09, -0.46], [s * 0.085, -0.24], [s * 0.075, -0.06]], [0.066, 0.056, 0.052]);
    paw(pen, fur, s * 0.07 - 0.01, -0.035);
  }
  headAt(pen, fur, push ? -0.03 : 0, -0.84, 0.215, mood, push ? -0.12 : 0, push ? [-0.9, 0.4] : [0, 0]);
}

// ── Smoke. A spirit stands over its wick at (0, 0) and is about one unit high. ─────────

interface Smoke {
  pen: Pen;
  look: Look;
  /** Clear tones for heads and hands */
  main: string;
  high: string;
  low: string;
  /** See-through tones: ribbons get darker where they lie over each other */
  soft: string;
  dim: string;
  ink: string;
  cheek: string;
  /** How far every loose end rolls up, 0 to 1 */
  curl: number;
}

/** A line that runs along `lead` and rolls up at its end. `way` is 1 for clockwise. */
function rolled(lead: readonly Dot[], r: number, way: 1 | -1, turns: number): Dot[] {
  const [a, b] = [lead[lead.length - 2], lead[lead.length - 1]];
  const from = Math.atan2(b[1] - a[1], b[0] - a[0]) - (way * Math.PI) / 2;
  const [cx, cy] = [b[0] - Math.cos(from) * r, b[1] - Math.sin(from) * r];
  const steps = Math.max(3, Math.round(turns * 8));
  return [...lead, ...Array.from({ length: steps }, (_, i): Dot => {
    const t = (i + 1) / steps;
    return polar(r * (1 - t * 0.74), from + way * t * turns * TAU, cx, cy);
  })];
}
/** Swells from thin to `w`, and ends thin */
const swell = (count: number, w: number, start = 0.2, end = 0.12) => Array.from({ length: count }, (_, i) => {
  const t = i / (count - 1);
  return w * (t < 0.45 ? mix(start, 1, t / 0.45) : mix(1, end, (t - 0.45) / 0.55));
});
const lock = (s: Smoke, color: string, lead: readonly Dot[], r: number, way: 1 | -1, w: number, start = 0.6) => {
  const line = rolled(lead, r, way, 0.4 + s.curl * 1.2);
  s.pen.limb(color, line, swell(line.length, w, start, 0.28), 0);
};

/** The first thin thread over the wick, which widens and folds */
function thread(s: Smoke, to: Dot, w: number, sway = 0.05) {
  const mid = to[1] * 0.5;
  s.pen.limb(s.dim, [[0, 0], [-sway, mid * 0.5], [sway * 1.1, mid * 1.2], [to[0] + w * 0.4, to[1]]], [0.005, 0.009, 0.02, w * 0.8], 0);
  s.pen.limb(s.soft, [[0, 0], [sway, mid * 0.5], [-sway, mid * 1.2], to], [0.006, 0.012, 0.022, w], 0);
}

type Look4 = 'calm' | 'laugh' | 'sleep' | 'yawn' | 'wink' | 'sing';
type Hair = 'swirl' | 'waves' | 'tufts' | 'bun' | 'none';
/** A head with a small face, turned a little to `way`, and hair that is smoke as well */
function face(s: Smoke, x: number, y: number, r: number, mood: Look4, way = 0, tilt = 0, hair: Hair = 'none') {
  s.pen.at(x, y, r, (p) => {
    const { ink, cheek } = s;
    const own: Smoke = { ...s, pen: p };
    if (hair === 'waves') for (const side of [-1, 1] as const) lock(own, s.low, [[side * 0.5, -0.7], [side * 1.2, -0.3], [side * 1.05, 0.5], [side * 1.3, 1]], 0.26, side === 1 ? -1 : 1, 0.36);
    if (hair === 'bun') lock(own, s.low, [[-0.2, -0.8], [-0.7, -1.3], [-0.1, -1.6]], 0.34, 1, 0.3);
    p.blob(s.high, [[0, -1], [0.72, -0.76], [0.98, 0], [0.74, 0.72], [0, 1.02], [-0.74, 0.72], [-0.98, 0], [-0.72, -0.76]], 0);
    // The side away from the light
    p.form(withAlpha(s.main, 0.55), (c) => {
      c.moveTo(0.74, -0.72);
      c.bezierCurveTo(1.34, 0.1, 0.72, 1.28, -0.52, 0.86);
      c.bezierCurveTo(0.42, 0.96, 0.98, 0.1, 0.74, -0.72);
    }, 0);
    if (hair === 'swirl') {
      // Like cream on a cake
      lock(own, s.low, [[-0.62, -0.86], [0.1, -1.36], [0.36, -1.75], [0.12, -2.02]], 0.2, -1, 0.34, 1);
      p.limb(s.main, [[-0.78, -0.72], [-0.1, -1.24], [0.5, -1.16]], [0.12, 0.3, 0.14], 0);
      p.limb(s.low, [[-0.98, -0.12], [-0.72, -0.74], [0.1, -0.86], [0.84, -0.62], [0.98, -0.2]], [0.08, 0.26, 0.24, 0.24, 0.06], 0);
    } else if (hair === 'waves' || hair === 'bun') {
      p.limb(s.low, [[-1.02, 0.1], [-0.8, -0.62], [0, -0.94], [0.8, -0.62], [1.02, 0.1]], [0.12, 0.28, 0.24, 0.28, 0.12], 0);
      p.limb(s.main, [[-0.7, -0.78], [0, -1.06], [0.62, -0.84]], [0.05, 0.1, 0.05], 0);
    } else if (hair === 'tufts') for (const side of [-1, 1] as const) lock(own, s.low, [[side * 0.86, 0.2], [side * 1.08, -0.1], [side * 1.36, -0.24]], 0.2, side === 1 ? -1 : 1, 0.24, 1);
    const cx = way * 0.3;
    for (const side of [-1, 1]) {
      const ex = cx + side * 0.36;
      if (mood === 'calm' || (mood === 'wink' && side > 0)) p.disc(ink, ex, 0, 0.095, 0.13);
      else if (mood === 'laugh' || mood === 'sing') p.arc(ink, 0.1, ex, 0.1, 0.14, Math.PI * 1.08, Math.PI * 1.92);
      else p.arc(ink, 0.1, ex, -0.04, 0.14, Math.PI * 0.08, Math.PI * 0.92);
      p.disc(cheek, cx + side * 0.62, 0.34, 0.19, 0.13);
    }
    if (mood === 'laugh') p.form(ink, (c) => {
      c.moveTo(cx - 0.26, 0.34);
      c.quadraticCurveTo(cx, 0.42, cx + 0.26, 0.34);
      c.quadraticCurveTo(cx, 0.88, cx - 0.26, 0.34);
    }, 0);
    else if (mood === 'yawn') {
      p.disc(ink, cx, 0.54, 0.25, 0.32);
      p.disc(cheek, cx, 0.7, 0.16, 0.12);
    } else if (mood === 'sing') p.disc(ink, cx, 0.48, 0.14, 0.17);
    else p.arc(ink, 0.095, cx, 0.26, 0.2, 0.18 * Math.PI, 0.82 * Math.PI);
  }, tilt);
}

/** A robe of smoke from the thread to the shoulders: ribbons that lie over each other */
function robe(s: Smoke, spine: readonly Dot[], widths: readonly number[]) {
  const ribbon = (color: string, dx: number, wide: number, turn = 0) => s.pen.limb(color, spine.map(([x, y], i): Dot => [x + widths[i] * (dx + turn * (i % 2 ? 1 : -1)), y]), widths.map((w, i) => w * (i === 0 ? 0.7 : wide)), 0);
  ribbon(s.dim, 0.42, 0.66, 0.12);
  ribbon(s.soft, -0.36, 0.7, 0.1);
  ribbon(s.soft, 0.08, 0.52, -0.2);
}
/** An arm that ends in a small rolled hand */
const arm = (s: Smoke, points: readonly Dot[], way: 1 | -1, front = true) => {
  const line = rolled(points, 0.018, way, 0.75);
  s.pen.limb(front ? s.main : s.low, line, line.map((_, i) => mix(0.03, 0.012, i / (line.length - 1))), 0);
};

type Spirit = (s: Smoke) => void;
const SPIRITS: readonly Spirit[] = [
  (s) => { // Yawns and stretches
    lock(s, s.dim, [[0.04, -0.24], [0.2, -0.24], [0.32, -0.36]], 0.06, -1, 0.045);
    thread(s, [0, -0.24], 0.07);
    arm(s, [[-0.05, -0.56], [-0.2, -0.64], [-0.21, -0.86]], 1, false);
    robe(s, [[0, -0.22], [0.05, -0.34], [-0.03, -0.46], [0.01, -0.59]], [0.06, 0.14, 0.12, 0.07]);
    lock(s, s.soft, [[-0.04, -0.3], [-0.16, -0.22], [-0.28, -0.26]], 0.055, 1, 0.045);
    face(s, 0.02, -0.7, 0.108, 'yawn', 0, 0.08, 'swirl');
    arm(s, [[0.06, -0.56], [0.23, -0.62], [0.27, -0.84]], -1);
  },
  (s) => { // Two who dance round each other
    const other: Smoke = { ...s, main: s.low, high: lerpColor(s.high, s.main, 0.35), low: lerpColor(s.low, s.ink, 0.3), soft: s.dim };
    lock(s, s.dim, [[0, -0.22], [-0.2, -0.18], [-0.32, -0.26]], 0.055, 1, 0.04);
    s.pen.limb(s.dim, [[0, 0], [-0.05, -0.1], [0.06, -0.2], [-0.04, -0.3], [-0.1, -0.38]], [0.006, 0.014, 0.022, 0.032, 0.05], 0);
    s.pen.limb(s.soft, [[0, 0], [0.05, -0.1], [-0.06, -0.2], [0.05, -0.3], [0.11, -0.38]], [0.006, 0.014, 0.022, 0.032, 0.05], 0);
    arm(other, [[0.12, -0.58], [0.02, -0.67], [-0.07, -0.61]], -1, false);
    robe(other, [[-0.07, -0.34], [-0.21, -0.42], [-0.18, -0.52], [-0.14, -0.62]], [0.04, 0.115, 0.095, 0.054]);
    robe(s, [[0.08, -0.34], [0.23, -0.4], [0.19, -0.52], [0.15, -0.63]], [0.04, 0.125, 0.1, 0.056]);
    lock(s, s.soft, [[0.24, -0.38], [0.36, -0.32], [0.43, -0.39]], 0.045, -1, 0.034);
    lock(other, other.soft, [[-0.24, -0.4], [-0.34, -0.36], [-0.42, -0.43]], 0.042, 1, 0.032);
    face(other, -0.13, -0.73, 0.088, 'laugh', 0.7, 0.16, 'bun');
    face(s, 0.15, -0.75, 0.09, 'laugh', -0.7, -0.14, 'swirl');
    arm(other, [[-0.17, -0.59], [-0.1, -0.5], [0.02, -0.5], [0.1, -0.54]], -1);
    arm(s, [[0.19, -0.6], [0.32, -0.66], [0.34, -0.78]], -1);
  },
  (s) => { // A lady with a train
    lock(s, s.dim, [[-0.02, -0.26], [0.18, -0.16], [0.36, -0.22], [0.48, -0.17]], 0.055, -1, 0.07);
    thread(s, [-0.02, -0.2], 0.06, 0.04);
    lock(s, s.soft, [[0, -0.32], [0.16, -0.26], [0.32, -0.33], [0.44, -0.29]], 0.055, -1, 0.066);
    robe(s, [[-0.02, -0.18], [0.04, -0.3], [-0.01, -0.44], [-0.04, -0.53], [-0.03, -0.63]], [0.05, 0.155, 0.09, 0.048, 0.062]);
    arm(s, [[-0.07, -0.61], [-0.2, -0.55], [-0.18, -0.44]], -1, false);
    s.pen.limb(s.main, [[-0.03, -0.62], [-0.03, -0.69]], [0.022, 0.022], 0);
    face(s, -0.04, -0.77, 0.09, 'calm', -0.6, -0.06, 'waves');
    // A hat as wide as an evening
    s.pen.disc(s.low, -0.02, -0.845, 0.19, 0.036, -0.12);
    s.pen.blob(s.main, [[-0.1, -0.84], [-0.08, -0.93], [0.02, -0.95], [0.07, -0.88], [0.06, -0.85]], 0);
    lock(s, s.high, [[0.05, -0.87], [0.14, -0.96], [0.23, -0.95]], 0.036, 1, 0.024);
    arm(s, [[0.02, -0.61], [0.15, -0.55], [0.19, -0.64]], -1);
    // Her fan
    s.pen.at(0.2, -0.65, 1, (p) => {
      for (let i = 0; i < 5; i++) p.blob(i % 2 ? s.high : s.low, [[0, 0], polar(0.13, -2.1 + i * 0.28), polar(0.145, -1.96 + i * 0.28), polar(0.13, -1.82 + i * 0.28)], 0);
    }, 0.4);
  },
  (s) => { // A cat of smoke. Its tail is where the smoke comes from.
    const { pen } = s;
    pen.limb(s.soft, [[0, 0], [0.05, -0.08], [-0.08, -0.14], [-0.34, -0.18], [-0.43, -0.34], [-0.38, -0.52], [-0.24, -0.5]], [0.006, 0.012, 0.02, 0.034, 0.046, 0.05, 0.05], 0);
    pen.limb(s.dim, [[0, 0], [-0.04, -0.07], [0.04, -0.15], [-0.22, -0.22], [-0.38, -0.32], [-0.34, -0.5], [-0.2, -0.5]], [0.005, 0.009, 0.016, 0.026, 0.034, 0.04, 0.06], 0);
    lock(s, s.dim, [[-0.3, -0.2], [-0.42, -0.14], [-0.48, -0.2]], 0.03, 1, 0.022);
    for (const [x, foot] of [[-0.17, -0.2], [0.13, 0.1]]) pen.limb(s.low, [[x, -0.46], [foot, -0.36], [foot + 0.05, -0.28]], [0.05, 0.03, 0.016], 0);
    pen.blob(s.main, [[-0.29, -0.46], [-0.24, -0.6], [-0.06, -0.69], [0.13, -0.65], [0.26, -0.56], [0.2, -0.42], [0.02, -0.46], [-0.15, -0.4]], 0);
    pen.blob(withAlpha(s.high, 0.75), [[-0.25, -0.52], [-0.2, -0.6], [-0.06, -0.66], [0.1, -0.63], [0.02, -0.58], [-0.12, -0.52]], 0);
    for (const k of [0, 1, 2]) pen.limb(s.dim, [[-0.16 + k * 0.1, -0.66 - (k === 1 ? 0.02 : 0)], [-0.14 + k * 0.1, -0.59], [-0.17 + k * 0.1, -0.53]], [0.018, 0.016, 0.004], 0);
    for (const [x, foot] of [[-0.22, -0.27], [0.18, 0.21]]) lock(s, s.main, [[x, -0.46], [foot, -0.36], [foot + 0.03, -0.27]], 0.022, x < 0 ? -1 : 1, 0.05, 1.1);
    for (const side of [-1, 1]) pen.blob(s.main, [[0.29 + side * 0.03, -0.78], [0.29 + side * 0.1, -0.89], [0.29 + side * 0.11, -0.74]], 0);
    face(s, 0.29, -0.69, 0.115, 'wink', 0.1, 0.05);
    for (const side of [-1, 1]) for (const k of [-1, 1]) pen.line(s.low, 0.006, [0.3 + side * 0.07, -0.65 + k * 0.012], [0.3 + side * 0.17, -0.645 + k * 0.035]);
  },
  (s) => { // Still shaped like the wish: a bicycle
    const { pen } = s;
    const wheels: readonly Dot[] = [[-0.2, -0.42], [0.22, -0.42]];
    // The smoke runs into the back wheel and goes round with it
    pen.limb(s.soft, [[0, 0], [0.05, -0.08], [-0.1, -0.15], [-0.32, -0.2], [-0.385, -0.32], [-0.356, -0.44]], [0.006, 0.012, 0.02, 0.028, 0.026, 0.02], 0);
    lock(s, s.dim, [[-0.02, -0.12], [0.16, -0.16], [0.34, -0.12]], 0.045, -1, 0.03, 0.3);
    for (const [x, y] of wheels) {
      pen.arc(s.dim, 0.062, x + 0.008, y + 0.006, 0.152, 0, TAU);
      pen.arc(s.main, 0.036, x, y, 0.156, 0, TAU);
      for (let i = 0; i < 6; i++) pen.line(s.low, 0.006, [x, y], polar(0.135, (i / 6) * TAU + 0.3, x, y));
      pen.disc(s.low, x, y, 0.022);
    }
    const [seat, post, bar]: Dot[] = [[-0.08, -0.65], [-0.01, -0.42], [0.16, -0.67]];
    for (const [a, b] of [[wheels[0], post], [post, bar], [seat, bar], [wheels[0], seat], [seat, post], [bar, wheels[1]]]) pen.limb(s.low, [a, between(a, b, 0.5), b], [0.014, 0.018, 0.014], 0);
    pen.limb(s.main, [[-0.16, -0.69], [-0.08, -0.68], [-0.01, -0.67]], [0.028, 0.024, 0.014], 0);
    lock(s, s.main, [[0.16, -0.67], [0.15, -0.76], [0.26, -0.78]], 0.035, 1, 0.024);
    pen.limb(s.main, [post, [0.05, -0.35], [0.09, -0.35]], [0.012, 0.01, 0.014], 0);
    // It knows the way
    face(s, 0.12, -0.79, 0.07, 'laugh', 0.5, 0, 'swirl');
  },
  (s) => { // Plays the horn and blows rings
    const { pen } = s;
    lock(s, s.dim, [[-0.06, -0.24], [-0.24, -0.24], [-0.33, -0.36]], 0.055, 1, 0.045);
    thread(s, [-0.06, -0.22], 0.06);
    robe(s, [[-0.06, -0.2], [-0.12, -0.32], [-0.13, -0.46], [-0.09, -0.58]], [0.05, 0.13, 0.115, 0.062]);
    lock(s, s.soft, [[-0.08, -0.29], [0.06, -0.22], [0.17, -0.26]], 0.05, -1, 0.042);
    face(s, -0.07, -0.69, 0.1, 'sing', 0.9, 0.05, 'tufts');
    // A night cap that hangs
    lock(s, s.low, [[-0.02, -0.79], [-0.12, -0.84], [-0.22, -0.78], [-0.26, -0.68]], 0.026, -1, 0.05, 1.1);
    pen.limb(s.high, [[-0.155, -0.745], [-0.07, -0.785], [0.02, -0.765]], [0.017, 0.02, 0.016], 0);
    const horn = lerpColor(s.high, s.look.pale, 0.3);
    pen.limb(horn, [[0.0, -0.645], [0.13, -0.62], [0.2, -0.61]], [0.007, 0.011, 0.02], 0.007);
    pen.poly(horn, [[0.17, -0.632], [0.26, -0.68], [0.25, -0.52], [0.17, -0.588]], 0.007);
    pen.ball(s.low, 0.257, -0.6, 0.022, 0.08, 0.06, 0.007);
    arm(s, [[-0.1, -0.56], [0.02, -0.53], [0.09, -0.61]], -1);
    [[0.34, -0.63, 0.035], [0.41, -0.74, 0.048], [0.36, -0.89, 0.06]].forEach(([x, y, r], i) => {
      pen.arc(s.dim, r * 0.62, x + 0.006, y + 0.006, r, 0, TAU);
      pen.arc(i % 2 ? s.main : s.low, r * 0.32, x, y, r, 0, TAU);
    });
  },
  (s) => { // Whale, on its way up
    const { pen } = s;
    pen.limb(s.dim, [[0, 0], [-0.04, -0.08], [0.06, -0.16], [0.02, -0.24], [0.2, -0.27], [0.34, -0.42]], [0.005, 0.009, 0.016, 0.024, 0.04, 0.05], 0);
    pen.limb(s.soft, [[0, 0], [0.05, -0.08], [-0.05, -0.17], [0.02, -0.25], [0.18, -0.3], [0.3, -0.44]], [0.006, 0.011, 0.018, 0.03, 0.045, 0.06], 0);
    for (const [x, y, way] of [[0.4, -0.62, 1], [0.46, -0.44, -1]] as const) lock(s, s.low, [[0.28, -0.47], [mix(0.3, x, 0.6), y + 0.03], [x, y]], 0.03, way, 0.045);
    pen.blob(s.low, [[0.34, -0.45], [0.22, -0.64], [0, -0.74], [-0.24, -0.7], [-0.36, -0.54], [-0.3, -0.4], [-0.08, -0.35], [0.14, -0.36]], 0);
    pen.blob(s.main, [[0.31, -0.47], [0.2, -0.63], [0, -0.725], [-0.23, -0.69], [-0.35, -0.55], [-0.24, -0.5], [0, -0.48], [0.16, -0.43]], 0);
    pen.blob(withAlpha(s.high, 0.8), [[0.1, -0.67], [-0.06, -0.71], [-0.24, -0.66], [-0.31, -0.57], [-0.16, -0.62]], 0);
    for (const k of [0, 1, 2]) pen.curve(s.main, 0.008, [[-0.28 + k * 0.05, -0.46 + k * 0.025], [-0.1 + k * 0.04, -0.41 + k * 0.012], [0.08 + k * 0.03, -0.4]]);
    pen.limb(s.low, [[-0.06, -0.46], [-0.02, -0.34], [0.07, -0.29]], [0.045, 0.04, 0.01], 0);
    pen.arc(s.ink, 0.011, -0.2, -0.55, 0.018, Math.PI * 0.05, Math.PI * 0.95);
    pen.disc(s.cheek, -0.25, -0.51, 0.02, 0.014);
    pen.curve(s.ink, 0.009, [[-0.33, -0.5], [-0.26, -0.48], [-0.17, -0.5]]);
    for (const way of [-1, 1] as const) lock(s, way < 0 ? s.soft : s.main, [[-0.12, -0.73], [-0.12 + way * 0.02, -0.83], [-0.12 + way * 0.08, -0.89]], 0.034, way, 0.018);
  },
  (s) => { // Lifts his hat to the neighbours
    lock(s, s.dim, [[0.06, -0.24], [0.22, -0.22], [0.3, -0.33]], 0.055, -1, 0.045);
    thread(s, [0.02, -0.22], 0.07);
    arm(s, [[-0.06, -0.55], [-0.19, -0.47], [-0.13, -0.36]], -1, false);
    robe(s, [[0.02, -0.2], [0, -0.33], [0.02, -0.47], [0, -0.59]], [0.055, 0.135, 0.13, 0.07]);
    lock(s, s.soft, [[-0.04, -0.29], [-0.17, -0.22], [-0.26, -0.27]], 0.05, 1, 0.04);
    face(s, 0, -0.71, 0.108, 'calm', 0.4, 0.1, 'tufts');
    for (const way of [-1, 1] as const) lock(s, s.low, [[0.008, -0.672], [0.008 + way * 0.035, -0.658], [0.008 + way * 0.075, -0.675]], 0.014, way === 1 ? -1 : 1, 0.014, 1);
    arm(s, [[0.06, -0.56], [0.2, -0.6], [0.24, -0.78]], -1);
    s.pen.at(0.2, -0.85, 1, (p) => {
      p.box(s.low, -0.065, -0.13, 0.13, 0.13, [0.02, 0.02, 0, 0], 0);
      p.flat(s.high, -0.065, -0.045, 0.13, 0.024);
      p.disc(s.low, 0, 0.002, 0.115, 0.018);
    }, 0.4);
  },
  (s) => { // Mother and child
    lock(s, s.dim, [[-0.04, -0.24], [-0.24, -0.2], [-0.34, -0.29]], 0.055, 1, 0.045);
    thread(s, [0, -0.2], 0.07);
    robe(s, [[0, -0.18], [0.03, -0.3], [0.01, -0.45], [-0.01, -0.58]], [0.055, 0.15, 0.14, 0.066]);
    lock(s, s.soft, [[0.06, -0.26], [0.2, -0.19], [0.31, -0.24]], 0.05, -1, 0.042);
    face(s, -0.02, -0.7, 0.1, 'sleep', 0.5, 0.16, 'bun');
    const child: Smoke = { ...s, main: s.high, soft: s.high, dim: s.main, high: lerpColor(s.high, s.look.pale, 0.45), low: s.main };
    robe(child, [[0.02, -0.33], [0.07, -0.4], [0.09, -0.47]], [0.03, 0.066, 0.04]);
    face(child, 0.1, -0.53, 0.062, 'laugh', -0.2, 0, 'swirl');
    arm(s, [[-0.08, -0.53], [-0.1, -0.38], [0.04, -0.37], [0.12, -0.4]], -1);
  },
  (s) => { // Shy: it was only going to look
    lock(s, s.dim, [[0.04, -0.2], [0.18, -0.18], [0.26, -0.28]], 0.05, -1, 0.04);
    thread(s, [0, -0.2], 0.06);
    robe(s, [[0, -0.18], [-0.03, -0.3], [0.02, -0.41], [0, -0.51]], [0.05, 0.135, 0.125, 0.062]);
    lock(s, s.soft, [[-0.04, -0.26], [-0.17, -0.19], [-0.27, -0.24]], 0.045, 1, 0.038);
    face(s, 0, -0.63, 0.115, 'sleep', 0, 0, 'swirl');
    // Both hands before the mouth
    arm(s, [[-0.07, -0.49], [-0.16, -0.54], [-0.05, -0.575]], 1);
    arm(s, [[0.07, -0.49], [0.16, -0.54], [0.05, -0.575]], -1);
  },
];

// ── Candles, standing on y = 0 ─────────

interface Wax {
  pen: Pen;
  look: Look;
  line: string;
  tone: string;
  second: string;
  metal: string;
  own: readonly number[];
}
const drips = ({ pen, look, tone }: Wax, w: number, top: number, long: number, own: readonly number[]) => pen.form(light(look, tone, 0.22), (c) => {
  const n = 4;
  c.moveTo(-w, top + 0.015);
  c.quadraticCurveTo(-w, top - 0.012, -w * 0.7, top - 0.01);
  c.lineTo(w * 0.7, top - 0.01);
  c.quadraticCurveTo(w, top - 0.012, w * 1.02, top + 0.015);
  for (let i = n; i > 0; i--) {
    const [x1, x0] = [mix(-w, w, i / n), mix(-w, w, (i - 1) / n)];
    const drop = top + 0.02 + long * (0.25 + 0.75 * own[(i + 3) % own.length]);
    c.lineTo(x1, drop - 0.012);
    c.quadraticCurveTo(x1, drop, (x0 + x1) / 2 + (x1 - x0) * 0.2, drop);
    c.quadraticCurveTo(x0 + (x1 - x0) * 0.3, drop, x0 + (x1 - x0) * 0.22, top + 0.026);
  }
  c.closePath();
});
const stick = (wax: Wax, x: number, y: number, w: number, h: number, long = 0.08) => {
  wax.pen.box(wax.tone, x - w, y - h, w * 2, h, 0.008);
  wax.pen.at(x, y, 1, (p) => drips({ ...wax, pen: p }, w * 1.04, -h, long, wax.own));
};

/** Every design returns the place of its wick. */
const CANDLES: readonly ((wax: Wax) => Dot)[] = [
  (wax) => { // In a candlestick
    const { pen, metal } = wax;
    pen.form(metal, (c) => {
      c.moveTo(-0.1, 0);
      c.quadraticCurveTo(-0.09, -0.03, -0.025, -0.04);
      c.lineTo(-0.018, -0.09);
      c.quadraticCurveTo(-0.045, -0.11, -0.018, -0.13);
      c.lineTo(-0.02, -0.165);
      c.lineTo(-0.055, -0.19);
      c.lineTo(0.055, -0.19);
      c.lineTo(0.02, -0.165);
      c.lineTo(0.018, -0.13);
      c.quadraticCurveTo(0.045, -0.11, 0.018, -0.09);
      c.lineTo(0.025, -0.04);
      c.quadraticCurveTo(0.09, -0.03, 0.1, 0);
      c.closePath();
    });
    stick(wax, 0, -0.185, 0.032, 0.2);
    return [0, -0.385];
  },
  (wax) => { // A thick one with a honeycomb
    const { pen, look, tone } = wax;
    const body = (c: Ctx) => c.roundRect(-0.1, -0.2, 0.2, 0.2, 0.01);
    pen.form(tone, body);
    if (pen.pixel > 110) pen.clip(body, () => {
      for (let j = 0; j < 7; j++) for (let i = -3; i < 4; i++) pen.stroke(deep(look, tone, 0.24), 0.006, (c) => {
        for (let k = 0; k <= 6; k++) c.lineTo(...polar(0.019, (k / 6) * TAU + Math.PI / 6, i * 0.034 + (j % 2) * 0.017, -0.19 + j * 0.029));
      });
    });
    drips(wax, 0.102, -0.2, 0.05, wax.own);
    return [0, -0.205];
  },
  (wax) => { // Twisted, on a saucer with a ring to carry it
    const { pen, tone, second, metal } = wax;
    pen.arc(metal, 0.018, 0.13, -0.035, 0.03, -2.4, 2.4);
    pen.form(metal, (c) => {
      c.moveTo(-0.13, -0.035);
      c.lineTo(0.13, -0.035);
      c.quadraticCurveTo(0.1, 0, 0.06, 0);
      c.lineTo(-0.06, 0);
      c.quadraticCurveTo(-0.1, 0, -0.13, -0.035);
    });
    const body = (c: Ctx) => c.roundRect(-0.036, -0.3, 0.072, 0.268, 0.01);
    pen.form(tone, body);
    pen.clip(body, () => {
      for (let i = 0; i < 7; i++) pen.facet(second, [-0.04, -0.03 - i * 0.05], [0.04, -0.07 - i * 0.05], [0.04, -0.095 - i * 0.05], [-0.04, -0.055 - i * 0.05]);
    });
    return [0, -0.303];
  },
  (wax) => { // In a bottle, with the wax of many evenings
    const { pen, look } = wax;
    const green = near(look, 135, look.night ? 0.4 : 0.44);
    pen.form(green, (c) => {
      c.moveTo(-0.07, 0);
      c.lineTo(-0.075, -0.13);
      c.quadraticCurveTo(-0.07, -0.18, -0.03, -0.2);
      c.lineTo(-0.03, -0.25);
      c.lineTo(0.03, -0.25);
      c.lineTo(0.03, -0.2);
      c.quadraticCurveTo(0.07, -0.18, 0.075, -0.13);
      c.lineTo(0.07, 0);
      c.closePath();
    });
    pen.line(withAlpha(look.pale, 0.7), 0.012, [-0.05, -0.13], [-0.05, -0.05]);
    stick(wax, 0, -0.245, 0.028, 0.13, 0.04);
    pen.at(0, 0, 1, (p) => drips({ ...wax, pen: p }, 0.048, -0.262, 0.15, wax.own));
    return [0, -0.378];
  },
  (wax) => { // For a birthday: striped, in a small cake
    const { pen, look, tone, second } = wax;
    pen.ball(look.pale, 0, -0.004, 0.17, 0.022);
    pen.box(near(look, 26, look.night ? 0.46 : 0.42), -0.12, -0.12, 0.24, 0.112, 0.012);
    pen.form(light(look, near(look, 350, 0.66), 0.3), (c) => {
      c.moveTo(-0.125, -0.115);
      c.quadraticCurveTo(-0.12, -0.14, -0.09, -0.14);
      c.lineTo(0.09, -0.14);
      c.quadraticCurveTo(0.12, -0.14, 0.125, -0.115);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.1 - i * 0.05, i % 2 ? -0.06 : -0.045, 0.075 - i * 0.05, -0.095);
      c.closePath();
    });
    const body = (c: Ctx) => c.roundRect(-0.018, -0.29, 0.036, 0.155, 0.006);
    pen.form(tone, body);
    pen.clip(body, () => {
      for (let i = 0; i < 6; i++) pen.facet(second, [-0.02, -0.14 - i * 0.032], [0.02, -0.158 - i * 0.032], [0.02, -0.172 - i * 0.032], [-0.02, -0.154 - i * 0.032]);
    });
    for (const x of [-0.08, 0.08]) pen.ball(near(look, 4, 0.48), x, -0.15, 0.02);
    return [0, -0.293];
  },
  (wax) => { // In a tea cup
    const { pen, look, second } = wax;
    pen.ball(light(look, second, 0.4), 0, -0.008, 0.15, 0.022);
    pen.arc(second, 0.02, 0.105, -0.08, 0.034, -1.5, 1.5);
    stick(wax, 0, -0.1, 0.042, 0.1, 0.03);
    pen.form(second, (c) => {
      c.moveTo(-0.105, -0.14);
      c.lineTo(0.105, -0.14);
      c.quadraticCurveTo(0.1, -0.03, 0.04, -0.018);
      c.lineTo(-0.04, -0.018);
      c.quadraticCurveTo(-0.1, -0.03, -0.105, -0.14);
    });
    for (const x of [-0.06, 0, 0.06]) pen.disc(light(look, second, 0.6), x, -0.085 + Math.abs(x) * 0.1, 0.015);
    return [0, -0.203];
  },
  (wax) => { // Balls, one on the other
    const { pen, look, tone, second } = wax;
    for (const [i, r] of [[0, 0.075], [1, 0.062], [2, 0.05]]) {
      const y = [-0.07, -0.185, -0.28][i];
      pen.ball(i % 2 ? second : tone, 0, y, r);
      pen.disc(withAlpha(look.pale, 0.6), -r * 0.4, y - r * 0.4, r * 0.22, r * 0.3, 0.6);
    }
    return [0, -0.33];
  },
  (wax) => { // Three arms
    const { pen, metal } = wax;
    pen.stroke(metal, 0.022, (c) => {
      c.moveTo(-0.15, -0.21);
      c.quadraticCurveTo(-0.14, -0.1, 0, -0.1);
      c.quadraticCurveTo(0.14, -0.1, 0.15, -0.21);
    });
    pen.form(metal, (c) => {
      c.moveTo(-0.1, 0);
      c.quadraticCurveTo(-0.06, -0.03, -0.016, -0.04);
      c.lineTo(-0.013, -0.25);
      c.lineTo(0.013, -0.25);
      c.lineTo(0.016, -0.04);
      c.quadraticCurveTo(0.06, -0.03, 0.1, 0);
      c.closePath();
    });
    for (const [x, y] of [[-0.15, -0.21], [0.15, -0.21], [0, -0.25]]) {
      pen.box(metal, x - 0.036, y - 0.02, 0.072, 0.024, 0.005);
      stick(wax, x, y - 0.018, 0.021, x === 0 ? 0.13 : 0.1, 0.04);
      if (x !== 0) pen.line(wax.line, 0.009, [x, y - 0.12], [x + 0.006, y - 0.145]);
    }
    return [0, -0.4];
  },
  (wax) => { // An owl, sorry for its head
    const { pen, look, tone, second } = wax;
    pen.blob(tone, [[0, -0.24], [0.06, -0.24], [0.1, -0.27], [0.105, -0.16], [0.095, -0.03], [0, 0], [-0.095, -0.03], [-0.105, -0.16], [-0.1, -0.27], [-0.06, -0.24]]);
    for (let j = 0; j < 3; j++) for (let i = -1 + (j % 2) * 0.5; i <= 1; i++) pen.arc(deep(look, tone, 0.35), 0.008, i * 0.045, -0.1 + j * 0.03, 0.02, 0.1, Math.PI - 0.1);
    for (const s of [-1, 1]) {
      pen.ball(light(look, second, 0.3), s * 0.042, -0.18, 0.036, 0.036, 0, 0.009);
      pen.arc(look.ink, 0.01, s * 0.042, -0.186, 0.018, 0.1, Math.PI - 0.1);
    }
    pen.poly(near(look, 40, 0.68), [[-0.014, -0.165], [0.014, -0.165], [0, -0.135]], 0.007);
    return [0, -0.243];
  },
];

/** The wick with a last spark */
const wick = ({ pen, look }: Pick<Wax, 'pen' | 'look'>, [x, y]: Dot) => {
  pen.curve(lerpColor(look.ink, look.pale, 0.1), 0.011, [[x, y + 0.004], [x + 0.002, y - 0.018], [x + 0.008, y - 0.03]]);
  pen.disc(withAlpha(near(look, 20, 0.66), 0.4), x + 0.008, y - 0.032, 0.02);
  pen.disc(near(look, 20, 0.66), x + 0.008, y - 0.032, 0.0085);
};

/** The last flame has crossed its arms */
function stubborn({ pen, look }: Pick<Wax, 'pen' | 'look'>, [x, y]: Dot, glow: string) {
  const { ctx } = pen;
  const { pale } = look;
  const halo = ctx.createRadialGradient(x, y - 0.12, 0.03, x, y - 0.12, 0.42);
  halo.addColorStop(0, withAlpha(glow, 0.75));
  halo.addColorStop(1, withAlpha(glow, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(x - 0.45, y - 0.58, 0.9, 0.9);
  pen.at(x, y - 0.01, 0.27, (p) => {
    const [outer, inner] = [lerpColor(near(look, 30, 0.7), pale, 0.08), near(look, 48, 0.9)];
    p.form(outer, (c) => {
      c.moveTo(0.02, 0.02);
      c.bezierCurveTo(-0.44, 0, -0.42, -0.5, -0.2, -0.72);
      c.bezierCurveTo(-0.14, -0.6, -0.1, -0.58, -0.05, -0.62);
      c.bezierCurveTo(-0.06, -0.82, 0.02, -0.98, 0.12, -1.12);
      c.bezierCurveTo(0.1, -0.86, 0.46, -0.62, 0.36, -0.24);
      c.bezierCurveTo(0.32, -0.08, 0.18, 0.02, 0.02, 0.02);
    }, 0.04);
    p.blob(inner, [[0, -0.04], [-0.24, -0.2], [-0.2, -0.46], [0, -0.6], [0.22, -0.46], [0.26, -0.2]], 0);
    for (const s of [-1, 1]) {
      p.disc(look.ink, 0.01 + s * 0.105, -0.46, 0.032, 0.044);
      p.line(look.ink, 0.036, [0.01 + s * 0.05, -0.53], [0.01 + s * 0.17, -0.575]);
    }
    p.arc(look.ink, 0.034, 0.01, -0.29, 0.055, Math.PI * 1.15, Math.PI * 1.85);
    // Elbows out, hands tucked in
    p.limb(outer, [[-0.36, -0.36], [-0.4, -0.13], [-0.1, -0.13], [0.16, -0.23]], [0.03, 0.05, 0.05, 0.04], 0.034);
    p.limb(outer, [[0.4, -0.36], [0.42, -0.12], [0.12, -0.1], [-0.15, -0.21]], [0.03, 0.05, 0.05, 0.04], 0.034);
  });
}

// scheme-mode: semantic — bg for the room, foregrounds tint the smoke and the wax
export const candleSmokeSpirits: PatternGenerator = {
  name: 'candle-smoke-spirits',
  displayName: 'Candle Smoke Spirits',
  description:
    'The candles have just gone out, and small spirits rise from the smoke: one yawns, two dance, a lady trails her train, a cat curls up, one is still a bicycle. A last flame refuses to go to bed.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const smokeSize = getParam(options, paramDefs, 'smokeSize');
    const curl = getParam(options, paramDefs, 'curl');
    const candles = getParam(options, paramDefs, 'candles');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 92);
    const [slideX, slideY, firstSpirit, firstCandle, firstHue, spiritStep] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 7, 9], spiritStep);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.98, 1.46];
    const [offX, offY] = [(slideX - 0.5) * across, 0.56 + (slideY - 0.5) * 0.3];
    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.06);
    const reach = halfX + 0.1;
    const metal = lerpColor(near(look, 44, night ? 0.56 : 0.58), ink, 0.12);
    const wood = night ? toned(look, single ? colors[0] : near(look, 22, 0.4), 0.3) : toned(look, single ? colors[0] : near(look, 22, 0.42), 0.4);
    const glow = lerpColor(near(look, 42, 0.86), pale, 0.2);
    const hueAt = (k: number) => colors[wrap(k + Math.floor(firstHue * colors.length), colors.length)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const top = base + 0.12 - down;
      if (top > halfY || base + 0.2 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wall = night ? toned(look, lerpColor(bg, hueAt(row), 0.35), 0.12) : lerpColor(bg, hueAt(row), single ? 0.06 : 0.14);
      pen.flat(wall, -reach, top, reach * 2, down);
      // Panels in the wall, hardly there
      const panel = night ? lerpColor(wall, pale, 0.045) : lerpColor(wall, ink, 0.045);
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      for (let col = from; col <= to; col++) pen.stroke(panel, 0.012, (c) => c.roundRect(shift + (col - 0.5) * across + 0.05, top + 0.12, across - 0.1, down - 0.34, 0.03));

      // The shelf, with wax that ran over its edge
      pen.box(wood, -reach, base - 0.02, reach * 2, 0.085, 0, 0.012);
      pen.line(lerpColor(wood, pale, 0.3), 0.009, [-reach, base - 0.004], [reach, base - 0.004]);
      pen.flat(withAlpha(line, 0.16), -reach, base + 0.07, reach * 2, 0.05);

      const places = [];
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 12);
        const serial = col + row * 4;
        const at = wrap(serial * stride + Math.floor(firstSpirit * (SPIRITS.length + 1)), SPIRITS.length + 1);
        places.push({ x: shift + col * across, own, serial, at });
      }
      const waxOf = (k: number, own: readonly number[]): Omit<Wax, 'pen'> => ({
        look,
        line,
        own,
        metal,
        tone: k % 3 === 0 ? lerpColor(pale, near(look, 44, 0.8), single ? 0.12 : 0.3) : toned(look, lerpColor(hueAt(k), pale, 0.15), night ? 0.62 : 0.6),
        second: k % 3 === 0 ? toned(look, hueAt(k + 1), 0.52) : lerpColor(pale, hueAt(k), 0.12),
      });
      for (const { x, own, serial, at } of places) {
        const design = (k: number) => CANDLES[wrap(k + Math.floor(firstCandle * CANDLES.length), CANDLES.length)];
        // Neighbours that have no spirit, only a thread of smoke
        [[-0.3, 0.8, 1], [0.32, 0.86, 2], [-0.49, 0.62, 3]].forEach(([dx, size, k]) => {
          if (own[k] > candles * 1.08 || (at === 3 && own[10] < 0.5 === (k === 2))) return;
          pen.at(x + dx + (own[k + 3] - 0.5) * 0.05, base - 0.016, size * (0.88 + own[k + 6] * 0.24), (p) => {
            const wax = { ...waxOf(serial * 3 + k, own), pen: p };
            const [wx, wy] = (k === 3 ? CANDLES[[0, 6, 8][Math.floor(own[8] * 3)]] : design(serial * 4 + k * 2 + 1))(wax);
            const tone = withAlpha(night ? lerpColor(wall, pale, 0.5) : lerpColor(wall, ink, 0.36), 0.6);
            const thin: Dot[] = rolled([[wx + 0.008, wy - 0.035], [wx + 0.03, wy - 0.1], [wx - 0.012, wy - 0.17], [wx + 0.02, wy - 0.24]], 0.024, own[9] < 0.5 ? 1 : -1, 0.3 + curl * 0.9);
            p.limb(tone, thin, swell(thin.length, 0.011, 0.35, 0.3), 0);
            wick(wax, [wx, wy]);
          });
        });
        pen.at(x, base - 0.016, 1, (p) => {
          const wax = { ...waxOf(serial, own), pen: p };
          const top2 = design(serial * 4)(wax);
          if (at === SPIRITS.length) {
            stubborn(wax, top2, glow);
            return;
          }
          const hue = hueAt(serial * 2 + row);
          const [mid, up, dn] = night ? [0.72, 0.9, 0.52] : [0.6, 0.8, 0.44];
          const tint = single ? colors[0] : lerpColor(hue, lerpColor(ink, pale, 0.55), 0.18);
          const [main, low] = [toned(look, tint, mid), toned(look, tint, dn)];
          p.at(top2[0] + 0.008, top2[1] - 0.028, 0.96 * smokeSize, (q) => SPIRITS[at]({
            pen: q,
            look,
            main,
            high: toned(look, lerpColor(tint, pale, 0.2), up),
            low,
            soft: withAlpha(main, 0.62),
            dim: withAlpha(low, night ? 0.5 : 0.42),
            ink,
            cheek: single ? lerpColor(main, ink, 0.2) : lerpColor(near(look, 4, 0.6), main, 0.2),
            curl,
          }), 0, own[10] < 0.5);
          wick(wax, top2);
          // A real cat looks at the cat of smoke
          if (at === 3) p.at(own[10] < 0.5 ? 0.36 : -0.36, 0, 0.36, (cat) => catSit(cat, furOf(look, Math.floor(own[11] * 8)), 'keen'));
        });
      }
    }
    ctx.restore();
  },
};
