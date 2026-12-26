import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'moonSize', label: 'Moon Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'biteMarks', label: 'Bite Marks', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mice', label: 'Mice', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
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

const POSES = {
  sit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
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
  },
  belly(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.5, -0.1], [-0.76, -0.04], [-0.96, -0.12], [-1.02, -0.28]], [0.055, 0.055, 0.05, 0.028], true);
    furLimb(pen, fur, [[-0.24, -0.34], [-0.2, -0.56], [-0.08, -0.62]], [0.1, 0.066, 0.05], false, true);
    furLimb(pen, fur, [[0.34, -0.3], [0.42, -0.5], [0.52, -0.5]], [0.07, 0.054, 0.05], false, true);
    pelt(pen, fur, [[-0.56, -0.04], [-0.6, -0.22], [-0.42, -0.4], [-0.02, -0.46], [0.34, -0.38], [0.54, -0.18], [0.5, 0], [-0.4, 0.01]], [-0.62, -0.47, 0.56, 0.02], true, () => pen.disc(lerpColor(fur.belly, fur.base, 0.12), 0, -0.42, 0.46, 0.17));
    furLimb(pen, fur, [[-0.4, -0.26], [-0.44, -0.54], [-0.3, -0.64]], [0.13, 0.075, 0.054]);
    paw(pen, fur, -0.27, -0.66, 0.058, -0.6);
    furLimb(pen, fur, [[0.2, -0.32], [0.18, -0.54], [0.3, -0.58]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.33, -0.585, 0.056, 0.4);
    headAt(pen, fur, 0.68, -0.27, 0.215, 'happy', 1.75);
  },
};

/** Eight coats for cats */
function furList(look: Look, line: string): Fur[] {
  const { ink, pale, single } = look;
  const [orange, dark, grey] = [lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5), lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
  const cream = lerpColor(pale, near(look, 40, 0.8), single ? 0 : 0.3);
  const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
  const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
  const pink = single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66);
  const coats: Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
    { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
    { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
    { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
    { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
    { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
    { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
    { base: brown, mark: lerpColor(brown, ink, 0.4), second: sand, belly: sand, tips: sand, kind: 'tabby' },
    { base: grey, mark: grey, second: grey, belly: grey, tips: grey, kind: 'plain' },
  ];
  return coats.map((coat) => ({ ...coat, eye: near(look, 62, 0.84), pink, line: coat.base === dark ? lerpColor(ink, pale, 0.45) : line, shade: withAlpha(ink, 0.2) }));
}

// ── Cloth ─────────

const PRINTS = 16;
/** Fills an area with one of sixteen patterns. Clip to the shape first. The repeat never gets smaller than some pixels. */
function print(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, one: string, two: string, size: number) {
  const { ctx } = pen;
  const s = Math.max(size, 5 / pen.pixel);
  pen.flat(one, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (step: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = Math.floor(j0 / step); j * step <= j1; j++) for (let i = Math.floor(i0 / step); i * step <= i1; i++) draw((i + (wrap(j, 2) ? 0.5 : 0)) * s * step, j * s * step, i, j);
  };
  const shape = (points: readonly Dot[]) => {
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
  };
  const k = wrap(kind, PRINTS);
  if (k === 8 || k === 9 || k === 5) {
    // Rings, scales and zigzags are lines
    if (k === 5) for (let j = j0; j <= j1; j++) pen.stroke(two, s * 0.36, (c) => {
      for (let i = i0; i <= i1; i++) c.lineTo(i * s * 0.5 + (x0 + x1) / 4, j * s + (wrap(i, 2) ? s * 0.42 : 0));
    });
    else if (k === 8) each(1.25, (x, y) => pen.arc(two, s * 0.17, x, y, s * 0.36, 0, TAU));
    else for (let j = j0; j * 0.5 <= j1; j++) for (let i = i0; i <= i1; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * s, j * s * 0.5];
      pen.disc(wrap(j, 2) ? two : lerpColor(one, two, 0.3), x, y, s * 0.5);
      pen.arc(one, s * 0.09, x, y, s * 0.48, 0, Math.PI);
    }
    return;
  }
  if (k === 6 || k === 13) {
    const soft = withAlpha(two, 0.5);
    for (let i = i0; i <= i1; i++) pen.flat(soft, i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(soft, x0, j * s, x1 - x0, s * 0.5);
    if (k === 13) {
      for (let i = i0; i <= i1; i++) pen.flat(two, (i + 0.7) * s, y0, s * 0.1, y1 - y0);
      for (let j = j0; j <= j1; j++) pen.flat(two, x0, (j + 0.7) * s, x1 - x0, s * 0.1);
    }
    return;
  }
  ctx.fillStyle = two;
  ctx.beginPath();
  if (k === 0) for (let i = i0; i <= i1; i++) ctx.rect(i * s, y0, s * 0.5, y1 - y0);
  if (k === 1) for (let j = j0; j <= j1; j++) ctx.rect(x0, j * s, x1 - x0, s * 0.5);
  if (k === 2) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2)) ctx.rect(i * s, j * s, s, s);
  if (k === 3) each(0.9, (x, y) => {
    ctx.moveTo(x + s * 0.27, y);
    ctx.arc(x, y, s * 0.27, 0, TAU);
  });
  if (k === 4) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s * 1.6], [(i + 1) * s, (j + 0.5) * s * 1.6], [(i + 0.5) * s, (j + 1) * s * 1.6], [i * s, (j + 0.5) * s * 1.6]]);
  if (k === 7) each(1.4, (x, y) => shape(Array.from({ length: 8 }, (_, n): Dot => polar(s * (n % 2 ? 0.2 : 0.56), (n / 8) * TAU, x, y))));
  if (k === 10) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s], [(i + 1) * s, (j + 1) * s], [i * s, (j + 1) * s]]);
  if (k === 11) each(1.35, (x, y) => {
    for (let n = 0; n < 5; n++) {
      const [a, b] = polar(s * 0.28, n * 1.257 - 1.57, x, y);
      ctx.moveTo(a + s * 0.2, b);
      ctx.arc(a, b, s * 0.2, 0, TAU);
    }
  });
  if (k === 12) for (let i = i0 - (j1 - j0); i <= i1; i++) shape([[i * s, y1], [(i + 0.5) * s, y1], [(i + 0.5) * s + y1 - y0, y0], [i * s + y1 - y0, y0]]);
  if (k === 14) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (wrap(i + j, 2)) for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + t) * s, (j + 0.06) * s, s * 0.18, s * 0.88);
    else for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + 0.06) * s, (j + t) * s, s * 0.88, s * 0.18);
  }
  if (k === 15) each(1.1, (x, y, i) => {
    const turn = wrap(i, 2) ? 0.7 : -0.7;
    ctx.moveTo(...polar(s * 0.5, turn - 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn, x, y), ...polar(s * 0.5, turn + 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn + Math.PI, x, y), ...polar(s * 0.5, turn - 1.57, x, y));
  });
  ctx.fill();
  if (k === 11) each(1.35, (x, y) => pen.disc(one, x, y, s * 0.13));
}
const ringDots = (n: number, r: number, x = 0, y = 0, turn = 0): Dot[] => Array.from({ length: n }, (_, i) => polar(r, turn + (i / n) * TAU, x, y));

// ── A moon with a radius of one. What is gone is a circle with a toothed edge. ─────────

/** How far away the missing part lies, and its radius */
type Gone = readonly [number, number];

/** Returns nothing when the whole moon is eaten */
function moonTrace([far, size]: Gone, turn: number, tooth: number, more = 0): ((c: Ctx) => void) | null {
  const r = size + more;
  const cos = size > 0 ? (1 + far * far - r * r) / (2 * far) : 1;
  if (cos >= 1) return (c) => c.arc(0, 0, 1, 0, TAU);
  if (cos <= -1) return null;
  const open = Math.acos(cos);
  const from = Math.atan2(Math.sin(open), cos - far);
  const span = TAU - from * 2;
  const teeth = Math.max(1, Math.round((span * r) / tooth));
  const [cx, cy] = polar(far, turn);
  return (c) => {
    c.arc(0, 0, 1, turn + open, turn + TAU - open);
    const steps = teeth * 8;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      c.lineTo(...polar(r + tooth * 0.42 * Math.abs(Math.sin(t * teeth * Math.PI)), turn + TAU - from - span * t, cx, cy));
    }
    c.closePath();
  };
}

// ── Mice, one unit tall, look to the right ─────────

interface Mouse {
  fur: string;
  ear: string;
  coat: string;
  trim: string;
  print: number;
  line: string;
  cap: 0 | 1 | 2;
}

type MousePose = { hands: readonly [Dot, Dot]; feet: readonly [Dot, Dot]; nod?: number; eats?: boolean };
const UPRIGHT: MousePose = { hands: [[0.32, -0.42], [0.3, -0.34]], feet: [[-0.06, 0], [0.12, 0]] };
const STRIDE: MousePose = { hands: [[0.3, -0.5], [0.3, -0.38]], feet: [[-0.22, -0.02], [0.2, 0]] };
const REACH: MousePose = { hands: [[0.28, -0.96], [0.42, -0.86]], feet: [[-0.08, 0], [0.1, -0.06]], nod: -0.3 };
const FEAST: MousePose = { hands: [[0.34, -0.56], [0.36, -0.5]], feet: [[0.26, -0.03], [0.32, 0]], eats: true };

function drawMouse(pen: Pen, { fur, ear, coat, trim, print: weave, line, cap }: Mouse, { hands, feet, nod = 0, eats }: MousePose, held?: (pen: Pen) => void) {
  const far = deep(pen.look, fur, 0.2);
  pen.limb(ear, [[-0.18, -0.12], [-0.42, -0.03], [-0.62, -0.14], [-0.6, -0.36]], [0.034, 0.03, 0.024, 0.012]);
  pen.limb(far, [[0.02, -0.48], [0.16, -0.42], hands[0]], [0.06, 0.05, 0.045]);
  for (const [i, foot] of feet.entries()) pen.limb(i ? fur : far, [[i ? 0.08 : -0.08, -0.16], foot, [foot[0] + 0.1, foot[1]]], [0.08, 0.05, 0.035]);
  const body: Dot[] = [[0, -0.64], [0.15, -0.5], [0.23, -0.24], [0.13, -0.05], [-0.14, -0.05], [-0.25, -0.22], [-0.15, -0.5]];
  const trace = (c: Ctx) => traceSmooth(c, body);
  pen.form(coat, trace);
  if (pen.pixel > 24) pen.clip(trace, () => print(pen, weave, [-0.3, -0.7, 0.3, 0], coat, trim, 0.13));
  pen.at(0.02, -0.62, 1, (p) => {
    p.ball(far, 0.14, -0.36, 0.13, 0.15);
    p.blob(fur, [[-0.2, -0.13], [-0.06, -0.32], [0.15, -0.27], [0.4, -0.1], [0.38, -0.02], [0.12, 0.06], [-0.12, 0.03]]);
    p.ball(fur, -0.1, -0.34, 0.155, 0.17);
    p.disc(ear, -0.095, -0.33, 0.1, 0.115);
    p.disc(ear, 0.41, -0.07, 0.045, 0.04);
    p.disc(line, 0.16, -0.17, 0.034, 0.044);
    p.disc(withAlpha(ear, 0.7), 0.1, -0.06, 0.05, 0.035);
    if (eats) p.arc(line, 0.022, 0.24, -0.05, 0.07, 0.2, 2.2);
    else p.arc(line, 0.022, 0.25, -0.07, 0.06, 0.4, 2);
    if (p.pixel > 60) for (const d of [-0.05, 0.03]) p.line(line, 0.01, [0.28, -0.06], [0.44, d + 0.03]);
    if (cap === 1) {
      p.poly(trim, [[-0.08, -0.26], [0.2, -0.27], [-0.02, -0.62], [-0.2, -0.5]]);
      p.ball(coat, -0.2, -0.48, 0.05);
    } else if (cap === 2) {
      p.form(trim, (c) => {
        c.moveTo(-0.06, -0.27);
        c.quadraticCurveTo(0.04, -0.5, 0.2, -0.24);
        c.closePath();
      });
      p.limb(trim, [[0.14, -0.25], [0.3, -0.2]], [0.02, 0.016]);
    }
  }, nod);
  pen.limb(trim, [[-0.13, -0.58], [0.02, -0.53], [0.15, -0.57]], [0.04, 0.045, 0.04]);
  if (held) pen.at(hands[1][0], hands[1][1], 1, held);
  pen.limb(fur, [[-0.02, -0.46], [0.14, -0.34], hands[1]], [0.065, 0.055, 0.048]);
}

type Night = 'full' | 'nibble' | 'third' | 'half' | 'horn' | 'sliver' | 'cream' | 'window';
const NIGHTS: readonly [Night, Gone][] = [
  ['full', [1, 0]],
  ['nibble', [1.02, 0.42]],
  ['third', [0.96, 0.72]],
  ['window', [1.05, 0.3]],
  ['half', [0.78, 0.86]],
  ['horn', [0.5, 0.92]],
  ['sliver', [0.32, 0.96]],
  ['cream', [1, 0]],
];

// scheme-mode: semantic — bg sets the depth of the night, foregrounds for chocolate, roofs and coats
export const chocolateMoonMice: PatternGenerator = {
  name: 'chocolate-moon-mice',
  displayName: 'Chocolate Moon Mice',
  description:
    'The moon is made of chocolate, and only the mice know. A ladder leads up, a bite is missing each night, and that is why it gets thinner. A mouse with a lamp fills the hole with cream, the stars are crumbs, and the cat stays below and wonders.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const moonSize = getParam(options, paramDefs, 'moonSize');
    const biteMarks = getParam(options, paramDefs, 'biteMarks');
    const share = getParam(options, paramDefs, 'mice');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstNight, firstHue] = rolls(forkRand(rand), 4);
    const moonAt = forkPlaces(rand);
    const crumbAt = forkPlaces(rand);
    const roofAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.35, 74);

    const colors = single ? [toned(look, look.brights[0], 0.42), toned(look, look.brights[0], 0.68)] : look.brights.map((color) => toned(look, color, 0.54));
    const tone = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const line = lerpColor(ink, colors[0], 0.06);
    const gold = single ? toned(look, colors[0], 0.84) : near(look, 44, 0.76);
    const cream = lerpColor(pale, gold, 0.12);
    const sky = night ? tone(236, 0.17) : lerpColor(tone(236, 0.7), tone(280, 0.72), 0.3);
    const glow = [0.16, 0.36, 0.62].map((by) => lerpColor(sky, night ? gold : cream, by * (night ? 0.62 : 1)));
    const cocoa = (hue: number, warm: number, level: number) => lerpColor(tone(hue, level), lerpColor(ink, pale, level), warm);
    // Surface, thick layer, inner layer
    const bars: readonly (readonly [string, string, string])[] = [
      [cocoa(24, 0.12, 0.44), cocoa(18, 0.2, 0.24), cream],
      [cocoa(16, 0.2, 0.28), cream, cocoa(24, 0.12, 0.5)],
      [lerpColor(cream, tone(36, 0.7), 0.24), cocoa(18, 0.2, 0.28), cocoa(28, 0.1, 0.56)],
      [lerpColor(tone(350, 0.6), cocoa(16, 0, 0.5), 0.24), cocoa(16, 0.2, 0.26), cream],
    ];
    const hue = (n: number) => colors[wrap(n + Math.floor(firstHue * 7), colors.length)];
    const furs = furList(look, line);
    const mouseFurs = [lerpColor(ink, pale, 0.62), pale, tone(28, 0.56), lerpColor(ink, pale, 0.4), lerpColor(tone(24, 0.62), pale, 0.4)];

    const down = 2.74;
    const step = 2.3;
    const offY = (slideY - 0.5) * down + 1.3;
    /** Height of a roof over the ground */
    const ridge = (k: number, row: number) => 0.54 + wrap(k * 3 + row, 4) * 0.045;
    pen.flat(sky, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top - 0.2 > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX * 8 + row * 3.41) * step;
      pen.flat(sky, -halfX, top, halfX * 2, down);
      const first = Math.floor((-halfX - slide) / step) - 1;
      const last = Math.ceil((halfX - slide) / step) + 1;
      const seen = (x: number, room: number) => Math.abs(x) < halfX + room;

      // Stars are crumbs
      for (let j = 0; j < 5; j++) for (let i = Math.floor((-halfX - slide) / 0.5) - 1; i * 0.5 + slide < halfX + 0.5; i++) {
        const own = crumbAt(row, i, j);
        const [a, b, c] = rolls(own, 3);
        const [x, y] = [slide + (i + 0.2 + a * 0.6 + (j % 2) * 0.5) * 0.5, top + 0.12 + (j + b * 0.7) * 0.38];
        const r = 0.045 + c * 0.04;
        const color = [gold, cream, night ? cocoa(26, 0, 0.6) : cocoa(20, 0.1, 0.4)][wrap(i + j, 3)];
        pen.poly(color, Array.from({ length: 5 }, (_, k): Dot => polar(r * (0.7 + ((k * 7 + i * 3) % 4) * 0.16), (k / 5) * TAU + a * 6, x, y)), 0);
      }
      const later: (() => void)[] = [];
      for (let i = first; i <= last; i++) {
        const x = slide + (i + 0.5) * step;
        if (!seen(x, step)) continue;
        const own = moonAt(row, i);
        const odds = rolls(own, 16);
        const n = i * 2 + row * 3;
        const [name, gone] = NIGHTS[wrap(i + row * 3 + Math.floor(firstNight * 8), NIGHTS.length)];
        const m = odds[0] < 0.5 ? -1 : 1;
        const R = 0.84 * moonSize;
        const my = top + 1.14;
        const turn = -0.62 - odds[1] * 0.4;
        const [skin, thick, thin] = bars[wrap(i + row, bars.length)];
        const lives = (roll: number) => roll * 0.95 <= share;
        const mouse = (k: number): Mouse => {
          const fur = distinct(sky, [mouseFurs[wrap(n + k * 2, 5)], ...mouseFurs], 85);
          const coat = distinct(fur, [hue(n + k), hue(n + k + 1), ...colors, ink], 90);
          return { fur, ear: single ? lerpColor(fur, fur === pale ? ink : pale, 0.36) : lerpColor(near(look, 354, 0.66), fur, 0.2), coat, trim: distinct(coat, [k % 2 ? pale : hue(n + k + 3), gold, pale, ink], 85), print: wrap(n + k * 5, PRINTS), line, cap: wrap(n + k, 3) as 0 | 1 | 2 };
        };
        const put = (p: Pen, k: number, px: number, py: number, size: number, pose: MousePose, flip = false, held?: (pen: Pen) => void, tilt = 0) => {
          if (lives(odds[4 + k])) p.at(px, py, size, (q) => drawMouse(q, mouse(k), pose, held), tilt, flip, 0.034);
        };
        const spoon = (p: Pen) => {
          p.line(line, 0.07, [-0.12, 0.14], [0.3, -0.36]);
          p.line(gold, 0.04, [-0.12, 0.14], [0.3, -0.36]);
          p.ball(gold, 0.36, -0.44, 0.08, 0.11, 0.7);
        };
        const lump = (p: Pen) => p.poly(skin, [[-0.1, -0.14], [0.1, -0.18], [0.2, 0], [0.08, 0.14], [-0.1, 0.1]]);
        const lamp = (p: Pen) => {
          p.disc(withAlpha(gold, 0.4), 0.06, 0.16, 0.34);
          p.line(line, 0.03, [0.04, -0.02], [0.06, 0.08]);
          p.box(gold, -0.03, 0.08, 0.18, 0.2, 0.04);
          p.flat(line, -0.05, 0.06, 0.22, 0.05);
        };

        pen.at(x, my, 1, (outer) => {
          for (const [k, r] of [1.32, 1.21, 1.1].entries()) outer.disc(glow[k], 0, 0, R * r);
          outer.at(0, 0, R, (p) => {
            const tooth = 0.27 * biteMarks;
            const whole = moonTrace(gone, turn, tooth);
            const shell = moonTrace(gone, turn, tooth, 0.085);
            const face = moonTrace(gone, turn, tooth, 0.17);
            if (whole) p.form(thick, whole, 0.03);
            if (shell && gone[1] > 0) p.form(thin, shell, 0);
            const surface = (c: Ctx) => {
              if (face) face(c);
            };
            if (face) p.form(skin, surface, 0);
            if (face) p.clip(surface, () => {
              const dark = deep(look, skin, 0.22);
              const lit = light(look, skin, 0.2);
              const style = wrap(i + row * 2, 4);
              if (style === 0) {
                // Squares of a bar
                for (let a = -3; a < 3; a++) for (let b = -3; b < 3; b++) {
                  p.box(lit, a * 0.36 + 0.03, b * 0.36 + 0.03, 0.3, 0.3, 0.04, 0);
                  p.box(skin, a * 0.36 + 0.07, b * 0.36 + 0.07, 0.26, 0.26, 0.03, 0);
                }
              } else if (style === 1) {
                // White lines, as on a sweet
                for (let a = -5; a < 5; a++) p.curve(thin, 0.045, [[-1.1, a * 0.26], [-0.5, a * 0.26 + 0.12], [0, a * 0.26 - 0.02], [0.5, a * 0.26 + 0.12], [1.1, a * 0.26]]);
              } else if (style === 2) {
                // Nuts
                for (const [ax, ay, at] of [[-0.5, -0.4, 0.4], [0.06, -0.62, 2], [-0.7, 0.18, 1.2], [-0.12, 0.02, 0.2], [0.42, -0.1, 1.5], [-0.3, 0.56, 2.4], [0.3, 0.56, 0.7]] as const) {
                  p.ball(lerpColor(tone(34, 0.66), cream, 0.24), ax, ay, 0.15, 0.09, at, 0.02);
                  p.line(dark, 0.02, polar(-0.07, at, ax, ay), polar(0.07, at, ax, ay));
                }
              }
              p.stroke(dark, 0.09, (c) => c.arc(0, 0, 0.965, 0.2, 2.3));
              if (style !== 1) for (const [ax, ay, ar] of [[-0.36, -0.12, 0.17], [0.26, 0.3, 0.14], [-0.62, 0.42, 0.1], [0.1, -0.4, 0.11], [-0.1, 0.68, 0.12]]) {
                if (style === 2 && ar > 0.12) continue;
                p.disc(dark, ax, ay, ar);
                p.disc(lerpColor(dark, skin, 0.4), ax + 0.02, ay + 0.03, ar * 0.76);
              }
              p.arc(lit, 0.05, 0, 0, 0.88, Math.PI * 1.02, Math.PI * 1.36);
            });
            if (name === 'window') {
              // Eaten right through
              const ring = (c: Ctx, more: number) => {
                for (let k = 0; k <= 48; k++) c.lineTo(...polar(0.3 + more + 0.05 * Math.abs(Math.sin((k / 48) * Math.PI * 7)), (k / 48) * TAU, -0.22, 0.14));
                c.closePath();
              };
              p.form(thin, (c) => ring(c, 0.1), 0.02);
              p.form(thick, (c) => ring(c, 0.05), 0);
              p.form(glow[1], (c) => ring(c, 0), 0);
            }
          }, 0, m < 0);

          // Guests on the moon
          const top2 = (at: number): Dot => polar(R, at);
          const [ex, ey] = polar(gone[0] * R, turn);
          /** The lowest place in the bite */
          const floor: Dot = [ex, ey + (gone[1] + 0.05) * R];
          outer.at(0, 0, 1, (p) => {
            const [lx, ly] = top2(-Math.PI / 2 - 0.36);
            if (name === 'full') {
              put(p, 0, lx, ly + 0.02, 0.5, FEAST, false, lump);
              put(p, 1, ...top2(-Math.PI / 2 + 0.34), 0.46, STRIDE, true, spoon);
            } else if (name === 'nibble') {
              put(p, 0, lx + 0.05, ly + 0.02, 0.5, REACH, false, spoon);
              put(p, 1, floor[0] - 0.04, floor[1] + 0.02, 0.42, FEAST, true, lump);
            } else if (name === 'third') {
              put(p, 0, floor[0] - 0.16, floor[1] + 0.02, 0.52, FEAST, true, lump);
              put(p, 1, floor[0] + 0.24, floor[1] - 0.02, 0.44, UPRIGHT, true, spoon);
            } else if (name === 'half') {
              put(p, 0, floor[0] - 0.22, floor[1] + 0.02, 0.5, REACH, true, spoon);
              put(p, 1, floor[0] + 0.14, floor[1] + 0.02, 0.48, FEAST, true, lump);
              put(p, 2, -0.36 * R, -R * 0.92, 0.42, STRIDE);
            } else if (name === 'horn' || name === 'sliver') {
              // A boat for three
              put(p, 0, floor[0] - 0.3, floor[1] - 0.02, 0.52, name === 'horn' ? STRIDE : FEAST, false, name === 'horn' ? spoon : lump);
              put(p, 1, floor[0] + 0.16, floor[1] + 0.02, 0.5, UPRIGHT, true, lamp);
              if (name === 'horn') put(p, 2, floor[0] + 0.46, floor[1] - 0.06, 0.34, FEAST, true, lump);
            } else if (name === 'cream') {
              // The hole is filled again
              const [cx, cy] = polar(R * 0.74, turn + 0.2);
              p.at(cx, cy, 0.4 * R, (q) => {
                q.form(cream, (c) => {
                  for (let k = 0; k <= 60; k++) c.lineTo(...polar(0.94 + 0.1 * Math.cos((k / 60) * TAU * 7), (k / 60) * TAU));
                  c.closePath();
                }, 0.05);
                for (const r of [0.66, 0.36]) q.arc(lerpColor(cream, ink, 0.18), 0.07, 0, 0, r, 0.4, 4.8);
                q.disc(tone(356, 0.5), 0, -0.02, 0.14);
              });
              put(p, 0, cx - 0.3, cy - 0.06, 0.52, { ...STRIDE, hands: [[0.44, -0.34], [0.3, -0.5]] }, false, lamp);
              put(p, 1, ...top2(-Math.PI / 2 - 0.5), 0.42, { ...UPRIGHT, hands: [[0.3, -0.5], [0.36, -0.42]] }, false, (q) => {
                q.form(cream, (c) => c.arc(0.06, -0.02, 0.16, Math.PI, TAU), 0.03);
                q.poly(hue(n + 1), [[-0.12, -0.02], [0.24, -0.02], [0.18, 0.18], [-0.06, 0.18]]);
              });
            } else {
              put(p, 0, -0.24 * R, 0.4 * R, 0.5, { ...UPRIGHT, hands: [[0.3, -0.5], [0.34, -0.62]] }, false, lump);
              put(p, 1, lx, ly + 0.02, 0.46, FEAST, false, lump);
            }
          }, 0, m < 0);
        });

        // A ladder from the roofs, or a sack on a rope. The cat sits on the other side
        later.push(() => {
          const roof = i * 2 + (m > 0 ? 1 : 0);
          pen.at(x + m * (0.62 + odds[10] * 0.12), base - ridge(roof, row) + 0.02, 0.5, (p) => POSES.sit(p, furs[wrap(n * 3 + 1, furs.length)], 'keen'), 0, m < 0, 0.03);
          const foot: Dot = [x - m * 0.9, base - 0.36];
          if (wrap(i + row, 2) === 0) {
            const head: Dot = [x - m * R * 0.72, my + R * 0.52];
            const lean = Math.atan2(head[1] - foot[1], head[0] - foot[0]);
            const long = Math.hypot(head[0] - foot[0], head[1] - foot[1]);
            const wood = night ? tone(34, 0.62) : tone(28, 0.42);
            for (const [w, color] of [[0.056, line], [0.032, wood]] as const) {
              for (const d of [-0.075, 0.075]) pen.line(color, w, polar(d, lean + Math.PI / 2, ...foot), polar(d, lean + Math.PI / 2, ...head));
              for (let s = 0.09; s < long; s += 0.15) pen.line(color, w * 0.9, polar(0.075, lean + Math.PI / 2, ...polar(s, lean, ...foot)), polar(-0.075, lean + Math.PI / 2, ...polar(s, lean, ...foot)));
            }
            const [cx, cy] = between(foot, head, 0.42);
            put(pen, 3, cx - 0.06 * m, cy + 0.12, 0.46, { hands: [[0.24, -0.76], [0.26, -0.56]], feet: [[-0.02, -0.12], [0.1, 0]], nod: -0.4 }, m < 0);
            if (odds[8] < 0.6) put(pen, 5, foot[0] - 0.06 * m, foot[1] + 0.08, 0.42, { hands: [[0.24, -0.76], [0.26, -0.56]], feet: [[-0.02, -0.06], [0.1, 0]], nod: -0.3 }, m < 0);
          } else {
            const rx = x - m * 0.46;
            const from = my + Math.sqrt(Math.max(0, R * R - 0.46 * 0.46)) - 0.04;
            pen.line(line, 0.03, [rx, from], [rx, from + 0.34]);
            pen.at(rx, from + 0.34, 0.24, (p) => {
              const color = hue(n + 2);
              p.blob(color, [[0, -0.06], [0.34, 0.24], [0.46, 0.7], [0.2, 0.98], [-0.2, 0.98], [-0.46, 0.7], [-0.34, 0.24]]);
              p.poly(color, [[-0.2, -0.14], [0.2, -0.14], [0.1, 0.06], [-0.1, 0.06]]);
              p.line(distinct(color, [pale, ink], 80), 0.07, [-0.12, 0.04], [0.12, 0.04]);
              p.poly(distinct(color, [pale, ink], 80), ringDots(4, 0.17, 0, 0.56), 0);
            }, (odds[9] - 0.5) * 0.3, false, 0.07);
          }
        });
      }

      // Roofs with lights, and the cat that wonders
      const wide = step / 2;
      const roofs: { x: number; h: number; k: number; roll: number[] }[] = [];
      for (let i = Math.floor((-halfX - slide) / wide) - 1; i * wide + slide < halfX + wide; i++) roofs.push({ x: slide + (i + 0.5) * wide, h: ridge(i, row) - 0.2, k: i, roll: rolls(roofAt(row, i), 4) });
      for (const { x, h, k, roll } of roofs) {
        const wall = deep(look, hue(k + 2), night ? 0.5 : 0.24);
        const roof = distinct(sky, [deep(look, hue(k), night ? 0.36 : 0.16), deep(look, hue(k + 1), 0.4), ink], 50);
        const y = base - h;
        if (roll[0] < 0.6) {
          const cx = x + (roll[1] < 0.5 ? -0.32 : 0.26);
          pen.box(wall, cx, y - 0.24, 0.13, 0.3, 0, 0.02);
          pen.box(line, cx - 0.02, y - 0.26, 0.17, 0.05, 0, 0);
        }
        pen.flat(wall, x - wide / 2, y, wide, h + 0.02);
        const trace = (c: Ctx) => {
          c.moveTo(x - wide * 0.55, y + 0.04);
          c.lineTo(x - wide * 0.3, y - 0.2);
          c.lineTo(x + wide * 0.3, y - 0.2);
          c.lineTo(x + wide * 0.55, y + 0.04);
          c.closePath();
        };
        pen.form(roof, trace, 0.024);
        if (pen.pixel > 40) for (let t = 0; t < 7; t++) pen.arc(deep(look, roof, 0.4), 0.018, x + (t - 3) * 0.15, y - 0.09, 0.055, 0.2, Math.PI - 0.2);
        for (const [w, d] of [-0.3, 0, 0.3].entries()) {
          const lit = (roll[2] * 7 + w * 3) % 3 < 1.9;
          pen.box(lit ? gold : deep(look, wall, 0.45), x + d - 0.075, y + 0.11, 0.15, 0.16, w === 1 ? [0.07, 0.07, 0, 0] : 0, 0.02);
          pen.line(line, 0.016, [x + d, y + 0.11], [x + d, y + 0.27]);
        }
      }
      for (const draw of later) draw();
    }
    ctx.restore();
  },
};
