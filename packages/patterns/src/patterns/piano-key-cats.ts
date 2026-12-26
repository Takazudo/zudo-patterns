import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'keyWidth', label: 'Key Width', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'tune', label: 'Tune', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'swim' | 'sou';
interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds, 5 checks, 6 stripes along the body, 7 flowers */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** Grey hair and a few lines */
  old?: boolean;
  /** Rims of tinted glasses */
  glasses?: string;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 8),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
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
  walk(pen: Pen, fur: Fur, mood: CatMood) {
    furLimb(pen, fur, [[-0.5, -0.56], [-0.72, -0.68], [-0.77, -0.92], [-0.62, -1.04]], [0.05, 0.05, 0.048, 0.03], true);
    furLimb(pen, fur, [[-0.28, -0.4], [-0.24, -0.2], [-0.14, -0.04]], [0.1, 0.062, 0.05], false, true);
    furLimb(pen, fur, [[0.26, -0.4], [0.36, -0.24], [0.5, -0.12]], [0.085, 0.06, 0.05], false, true);
    pelt(pen, fur, [[-0.53, -0.44], [-0.49, -0.62], [-0.28, -0.69], [0.08, -0.65], [0.36, -0.71], [0.48, -0.55], [0.42, -0.33], [0.14, -0.26], [-0.2, -0.26], [-0.46, -0.3]], [-0.54, -0.72, 0.5, -0.24], true, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0.05, -0.25, 0.36, 0.08);
    });
    furLimb(pen, fur, [[-0.4, -0.42], [-0.5, -0.22], [-0.46, -0.05]], [0.13, 0.07, 0.054]);
    paw(pen, fur, -0.44, -0.04);
    furLimb(pen, fur, [[0.35, -0.46], [0.28, -0.22], [0.2, -0.05]], [0.1, 0.065, 0.054]);
    paw(pen, fur, 0.22, -0.04);
    headAt(pen, fur, 0.52, -0.8, 0.215, mood, 0.05, [0.6, 0.4]);
  },
  sleep(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[-0.7, -0.08], [-0.68, -0.3], [-0.42, -0.5], [-0.02, -0.54], [0.34, -0.44], [0.54, -0.2], [0.5, 0], [-0.54, 0]], [-0.7, -0.55, 0.56, 0.02], true);
    pen.curve(fur.line, 0.013, [[-0.2, -0.3], [-0.42, -0.34], [-0.55, -0.16], [-0.4, -0.02]]);
    furLimb(pen, fur, [[-0.62, -0.12], [-0.54, -0.02], [-0.2, 0], [0.14, -0.03]], [0.06, 0.066, 0.06, 0.036], true);
    furLimb(pen, fur, [[0.2, -0.14], [0.4, -0.03], [0.7, -0.03]], [0.07, 0.058, 0.052]);
    paw(pen, fur, 0.74, -0.03);
    headAt(pen, fur, 0.47, -0.24, 0.215, 'sleep', 0.16);
  },
  reach(pen: Pen, fur: Fur, mood: CatMood) {
    furLimb(pen, fur, [[-0.24, -0.16], [-0.46, -0.05], [-0.62, -0.2], [-0.56, -0.4]], [0.06, 0.058, 0.05, 0.03], true);
    furLimb(pen, fur, [[0.02, -0.28], [0.14, -0.14], [0.08, -0.05]], [0.12, 0.07, 0.05], false, true);
    paw(pen, fur, 0.13, -0.035);
    furLimb(pen, fur, [[0.1, -0.74], [0.28, -0.72], [0.4, -0.84]], [0.07, 0.056, 0.05], false, true);
    pelt(pen, fur, [[0.03, -0.88], [0.17, -0.78], [0.17, -0.52], [0.15, -0.28], [0, -0.12], [-0.22, -0.1], [-0.32, -0.28], [-0.24, -0.56], [-0.12, -0.8]], [-0.33, -0.9, 0.19, -0.08], false, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0.13, -0.5, 0.09, 0.3, 0.05);
    });
    furLimb(pen, fur, [[-0.16, -0.28], [-0.02, -0.16], [-0.14, -0.05]], [0.14, 0.09, 0.055]);
    paw(pen, fur, -0.09, -0.035, 0.066);
    furLimb(pen, fur, [[0.05, -0.74], [0.24, -0.86], [0.34, -1.04]], [0.08, 0.062, 0.052]);
    paw(pen, fur, 0.35, -1.07, 0.056, -1.1);
    headAt(pen, fur, 0.04, -0.97, 0.205, mood, -0.1, [0.9, -0.6]);
  },
  drink(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.56, -0.5], [-0.74, -0.62], [-0.76, -0.86], [-0.6, -0.94]], [0.05, 0.052, 0.048, 0.03], true);
    furLimb(pen, fur, [[-0.3, -0.34], [-0.22, -0.18], [-0.3, -0.05]], [0.1, 0.07, 0.05], false, true);
    pelt(pen, fur, [[-0.62, -0.32], [-0.58, -0.56], [-0.36, -0.67], [-0.04, -0.58], [0.26, -0.46], [0.46, -0.26], [0.36, -0.1], [0.08, -0.12], [-0.3, -0.16], [-0.54, -0.18]], [-0.63, -0.68, 0.48, -0.08], true);
    furLimb(pen, fur, [[-0.42, -0.36], [-0.32, -0.18], [-0.46, -0.05]], [0.14, 0.085, 0.054]);
    paw(pen, fur, -0.42, -0.04);
    furLimb(pen, fur, [[0.16, -0.26], [0.1, -0.12], [0.24, -0.04]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.28, -0.035);
    pen.form(fur.pink, (c) => c.ellipse(0.62, 0.02, 0.028, 0.075, 0.1, 0, TAU), 0.01);
    headAt(pen, fur, 0.55, -0.22, 0.21, 'happy', 0.3);
  },
  /** Seen from behind; the tail is a slide */
  slide(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[0, -0.76], [0.19, -0.66], [0.3, -0.42], [0.38, -0.14], [0.3, 0], [-0.3, 0], [-0.38, -0.14], [-0.3, -0.42], [-0.19, -0.66]], [-0.39, -0.78, 0.39, 0.02], false);
    for (const s of [-1, 1]) pen.curve(fur.line, 0.012, [[s * 0.18, -0.24], [s * 0.33, -0.18], [s * 0.34, -0.03]]);
    furLimb(pen, fur, SLIDE, [0.075, 0.082, 0.08, 0.074, 0.066, 0.05], true);
    headAt(pen, fur, 0.02, -0.86, 0.215, 'calm', 0.1, [1, 0.7]);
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
  /** Only the face and two paws come over the roofs */
  peek(pen: Pen, fur: Fur, mood: CatMood) {
    pelt(pen, fur, [[0, -0.6], [0.34, -0.46], [0.46, -0.1], [0.4, 0.06], [-0.4, 0.06], [-0.46, -0.1], [-0.34, -0.46]], [-0.47, -0.6, 0.47, 0.06], false);
    headAt(pen, fur, 0, -0.62, 0.3, mood, 0, [0.4, 0.9]);
    for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.42, -0.06], [s * 0.46, -0.22], [s * 0.4, -0.27]], [0.1, 0.085, 0.074]);
      pen.at(s * 0.4, -0.27, 0.088, (p) => {
        p.form(fur.tips, (c) => c.ellipse(0, 0, 1.05, 0.9, 0, 0, TAU), 0.15, fur.line);
        for (const k of [-0.34, 0.34]) p.line(fur.line, 0.11, [k, 0.12], [k, 0.72]);
      });
    }
  },
};
const SLIDE: readonly Dot[] = [[0.16, -0.12], [0.3, -0.48], [0.56, -0.62], [0.82, -0.42], [1.02, -0.14], [1.28, -0.05]];

// ── Cats for a keyboard, about one unit long ─────────

type Coat = Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>;

const LYING = {
  /** Lies along the keys, over a whole octave */
  octave(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.86, -0.12], [-1.08, -0.08], [-1.24, -0.2], [-1.4, -0.14]], [0.055, 0.055, 0.05, 0.03], true);
    furLimb(pen, fur, [[-0.66, -0.1], [-0.92, -0.02], [-1.12, 0.02]], [0.1, 0.06, 0.048], false, true);
    furLimb(pen, fur, [[0.62, -0.16], [0.9, -0.05], [1.18, -0.08]], [0.08, 0.058, 0.05], false, true);
    pelt(pen, fur, [[-0.92, -0.08], [-0.84, -0.28], [-0.5, -0.34], [0, -0.3], [0.5, -0.36], [0.78, -0.24], [0.74, -0.02], [0.2, 0.02], [-0.5, 0.02]], [-0.94, -0.37, 0.8, 0.03], true, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0, 0.01, 0.6, 0.09);
    });
    furLimb(pen, fur, [[-0.74, -0.08], [-0.96, 0.05], [-1.2, 0.08]], [0.11, 0.066, 0.052]);
    paw(pen, fur, -1.24, 0.08, 0.055, 3.1);
    furLimb(pen, fur, [[0.6, -0.08], [0.88, 0.05], [1.14, 0.04]], [0.08, 0.06, 0.052]);
    paw(pen, fur, 1.19, 0.04);
    headAt(pen, fur, 0.84, -0.27, 0.215, 'sleep', 0.12);
  },
  /** Curled up */
  curl(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[-0.44, -0.18], [-0.36, -0.42], [0, -0.52], [0.36, -0.42], [0.46, -0.16], [0.3, 0.02], [-0.3, 0.02]], [-0.46, -0.53, 0.48, 0.03], true);
    furLimb(pen, fur, [[0.42, -0.16], [0.32, 0], [0, 0.03], [-0.34, -0.02]], [0.07, 0.075, 0.07, 0.04], true);
    headAt(pen, fur, -0.2, -0.17, 0.2, 'sleep', -0.2);
  },
  /** On the belly, paws over the edge of the key */
  loaf(pen: Pen, fur: Fur, mood: CatMood) {
    furLimb(pen, fur, [[0.36, -0.06], [0.58, -0.04], [0.64, -0.2]], [0.055, 0.052, 0.028], true);
    pelt(pen, fur, [[-0.42, -0.1], [-0.34, -0.36], [0, -0.43], [0.34, -0.36], [0.44, -0.1], [0.3, 0.02], [-0.3, 0.02]], [-0.44, -0.44, 0.46, 0.03], true);
    for (const s of [-1, 1]) {
      furLimb(pen, fur, [[-0.12 + s * 0.12, -0.06], [-0.12 + s * 0.13, 0.08]], [0.062, 0.05]);
      pen.ball(fur.tips, -0.12 + s * 0.13, 0.1, 0.055, 0.05);
    }
    headAt(pen, fur, -0.12, -0.3, 0.215, mood);
  },
};

const HOLDS = ['octave', 'walk', 'curl', 'sit', 'loaf', 'belly', 'sleep', 'reach'] as const;

/** A hand from above that plays around the cats; the fingers point up */
function drawPianistHand(pen: Pen, skin: string, sleeve: string, cuff: string) {
  const { look } = pen;
  pen.limb(sleeve, [[0.06, 0.95], [0.02, 0.44]], [0.2, 0.165]);
  pen.limb(cuff, [[-0.1, 0.42], [0.13, 0.4]], [0.05, 0.05]);
  for (const [x, y, tx, ty] of [[-0.12, 0.08, -0.17, -0.22], [-0.045, 0.05, -0.06, -0.3], [0.035, 0.05, 0.05, -0.27], [0.11, 0.1, 0.16, -0.16]]) {
    pen.limb(skin, [[x, y], [mix(x, tx, 0.5), mix(y, ty, 0.5) - 0.01], [tx, ty]], [0.045, 0.043, 0.036]);
    pen.disc(light(look, skin, 0.5), tx, ty - 0.008, 0.02, 0.024);
  }
  pen.limb(skin, [[-0.1, 0.24], [-0.24, 0.12], [-0.3, -0.02]], [0.055, 0.045, 0.036]);
  pen.blob(skin, [[-0.15, 0.06], [0, 0.0], [0.14, 0.08], [0.14, 0.3], [0.09, 0.42], [-0.07, 0.42], [-0.15, 0.28]], 0);
  for (const s of [-1, 1]) pen.curve(deep(look, skin, 0.6), 0.012, s < 0 ? [[-0.15, 0.3], [-0.1, 0.42]] : [[0.155, 0.12], [0.145, 0.3], [0.095, 0.42]]);
}

// scheme-mode: semantic — bg and ink for the keys, foregrounds for felt, wood, fur and notes
export const pianoKeyCats: PatternGenerator = {
  name: 'piano-key-cats',
  displayName: 'Piano Key Cats',
  description:
    'Long curved keyboards with cats that live on them: black ones sleep on the black keys, one lies over an octave, one walks and it becomes a tune, a kitten sits between two keys, and the pianist has learned to play around them.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const keyWidth = getParam(options, paramDefs, 'keyWidth');
    const catShare = getParam(options, paramDefs, 'cats');
    const tune = getParam(options, paramDefs, 'tune');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstHold, firstFur, tiltRoll, bendRoll, step] = rolls(forkRand(rand), 7);
    const keyAt = forkPlaces(rand);
    const catAt = forkPlaces(rand);
    const noteAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.32, 66);

    const colors = look.single ? look.brights : look.brights.map((color) => toned(look, color, 0.5));
    const line = lerpColor(ink, colors[0], 0.05);
    const white = lerpColor(pale, near(look, 42, 0.86), look.single ? 0 : 0.12);
    const black = lerpColor(ink, colors[0], night ? 0.14 : 0.08);
    const felt = near(look, 2, 0.42);
    const wood = lerpColor(near(look, 24, 0.36), ink, 0.2);
    const brass = near(look, 44, 0.74);

    // Each keyboard follows a long wave. `along` runs on it, `out` goes from its far edge to the player.
    const down = 1.62;
    const offY = (slideY - 0.5) * down;
    const tilt = (tiltRoll < 0.5 ? -1 : 1) * (0.1 + tiltRoll * 0.1);
    const bend = 0.15 + bendRoll * 0.09;
    const wave = 0.95;
    const phase = slideX * TAU;
    const lineY = (x: number) => tilt * x + Math.sin(x * wave + phase) * bend;
    const slope = (x: number) => tilt + Math.cos(x * wave + phase) * bend * wave;
    const place = (base: number, x: number, out: number): Dot => {
      const a = Math.atan(slope(x));
      return [x - Math.sin(a) * out, base + lineY(x) + Math.cos(a) * out];
    };
    const reach = halfX * Math.abs(tilt) + bend + 0.4;
    const key = 0.205 * keyWidth;
    const [longKey, shortKey] = [1.02, 0.62];

    const orange = lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5);
    const dark = lerpColor(ink, pale, night ? 0.24 : 0.12);
    const grey = lerpColor(ink, pale, 0.58);
    const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
    const cream = lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.4);
    const coats: Coat[] = [
      { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
      { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
      { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
      { base: grey, mark: lerpColor(ink, pale, 0.3), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
      { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
      { base: brown, mark: brown, second: brown, belly: orange, tips: brown, kind: 'plain' },
      { base: lerpColor(near(look, 40, 0.68), pale, 0.2), mark: brown, second: brown, belly: pale, tips: lerpColor(near(look, 40, 0.68), pale, 0.2), kind: 'spots' },
      { base: lerpColor(grey, near(look, 215, 0.5), 0.5), mark: grey, second: dark, belly: pale, tips: pale, kind: 'bib' },
    ];
    const allBlack: Coat = { base: dark, mark: dark, second: dark, belly: dark, tips: dark, kind: 'plain' };
    const allWhite: Coat = { base: pale, mark: pale, second: pale, belly: pale, tips: pale, kind: 'plain' };
    const furOf = (coat: Coat): Fur => {
      const clear = contrastRatio(coat.base, line) >= 1.7;
      return { ...coat, eye: near(look, 62, 0.84), pink: look.single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66), line: clear ? line : lerpColor(ink, pale, 0.56), shade: clear ? withAlpha(line, 0.3) : withAlpha(pale, 0.2) };
    };
    const stride = pick([1, 3, 5, 7], step);

    for (let row = Math.floor((-halfY - reach - offY) / down) - 1; row * down + offY < halfY + reach; row++) {
      const base = offY + row * down;
      const shown = (x: number, more = 1.4) => Math.abs(x) < halfX + more && Math.abs(base + lineY(x) + 0.5) < halfY + 1.3;
      const xs: number[] = [];
      for (let x = -halfX - 0.6; x <= halfX + 0.7; x += 0.16) xs.push(x);
      const ribbon = (color: string, from: number, to: number, rim = 0) => pen.poly(color, [...xs.map((x) => place(base, x, from)), ...[...xs].reverse().map((x) => place(base, x, to))], rim);
      // The case behind the keys, with strings and hammers
      const hue = colors[wrap(row, colors.length)];
      const room = look.single ? toned(look, colors[0], 0.3) : toned(look, lerpColor(hue, wood, 0.45), night ? 0.24 : 0.32);
      ribbon(room, -down + longKey, 0);
      const first = Math.floor((-halfX - 0.8 - slideX) / key);
      const last = Math.ceil((halfX + 0.8 - slideX) / key);
      const xOf = (n: number) => slideX + n * key;
      const pressed = (n: number) => keyAt(row, n)() < tune * 0.2;
      ctx.lineCap = 'butt';
      for (let n = first; n <= last; n++) {
        const x = xOf(n);
        if (!shown(x, 0.3)) continue;
        pen.line(lerpColor(room, brass, 0.6), 0.012, place(base, x, -0.56), place(base, x, -0.04));
        const hit = pressed(n);
        const lift = hit ? -0.1 : 0;
        pen.line(lerpColor(wood, pale, 0.4), 0.026, place(base, x + key * 0.5, -0.02), place(base, x + key * 0.5, -0.24 + lift));
        const [hx, hy] = place(base, x + key * 0.5, -0.27 + lift);
        pen.at(hx, hy, 1, (p) => {
          p.box(lerpColor(wood, pale, 0.4), -0.045, -0.02, 0.09, 0.05, 0.01, 0.01);
          p.form(look.single ? pale : lerpColor(pale, felt, 0.25), (c) => c.ellipse(0, -0.045, 0.062, 0.05, 0, 0, TAU), 0.012, line);
        }, Math.atan(slope(x)));
      }
      ribbon(wood, -0.1, 0, 0.012);
      ribbon(felt, -0.035, 0.03, 0.01);

      // White keys, then the black ones in twos and threes
      const board = (from: number, to: number, a: number, b: number): Dot[] => [place(base, from, a), place(base, to, a), place(base, to, b), place(base, from, b)];
      ribbon(lerpColor(ink, wood, 0.4), 0.02, longKey + 0.1);
      for (let n = first; n <= last; n++) {
        const [a, b] = [xOf(n), xOf(n + 1)];
        if (!shown(a, 0.4)) continue;
        const sunk = pressed(n) ? 0.045 : 0;
        const face = sunk ? lerpColor(white, brass, 0.32) : white;
        pen.poly(lerpColor(white, ink, 0.3), board(a + 0.008, b - 0.008, longKey - 0.05, longKey + 0.075), 0.012);
        pen.poly(face, board(a + 0.008, b - 0.008, 0.02, longKey + sunk), 0.012);
        pen.facet(lerpColor(face, ink, 0.1), ...board(b - key * 0.16, b - 0.008, 0.03, longKey + sunk));
      }
      for (let n = first; n <= last; n++) {
        if (wrap(n, 7) === 2 || wrap(n, 7) === 6) continue;
        const x = xOf(n + 1);
        if (!shown(x, 0.4)) continue;
        pen.facet(withAlpha(ink, 0.25), ...board(x - key * 0.22, x + key * 0.42, 0.02, shortKey + 0.05));
        pen.poly(black, board(x - key * 0.31, x + key * 0.31, 0.01, shortKey), 0.014);
        pen.facet(lerpColor(black, pale, 0.3), ...board(x - key * 0.2, x + key * 0.16, 0.02, shortKey - 0.12));
      }

      // Notes rise where a key is down
      for (let n = first; n <= last; n++) {
        const [there, far, hueRoll, kind] = rolls(noteAt(row, n), 4);
        if (there > tune * 0.34) continue;
        const [x, y] = place(base, xOf(n + 0.5), -0.36 - far * 0.18);
        const color = distinct(room, [colors[Math.floor(hueRoll * colors.length)], brass, pale], 110);
        pen.at(x, y, 1, (p) => {
          for (const s of [-1, 1]) p.poly(color, [[s * 0.02, -0.04], [s * 0.07, -0.1], [s * 0.075, 0]], 0.01);
          p.ball(color, 0, 0, 0.08, 0.062, -0.2, 0.012);
          p.line(color, 0.022, [0.07, -0.02], [0.07, -0.27]);
          if (kind < 0.5) p.curve(color, 0.03, [[0.07, -0.27], [0.14, -0.2], [0.13, -0.12]]);
        }, (kind - 0.5) * 0.4);
      }

      // The cats. Two lines of them: on the black keys and on the white ones.
      const wide = 1.17;
      for (const front of [false, true]) for (let i = Math.floor((-halfX - 1 - slideX) / wide) - 1; i * wide + slideX < halfX + 1.4; i++) {
        const own = catAt(row, i, front ? 1 : 0);
        const [there, dx, mirrorRoll, sizeRoll, kitten, coatRoll] = rolls(own, 6);
        const x = slideX + (i + (front ? 0.5 : 0) + (dx - 0.5) * 0.22) * wide + wrap(row, 2) * 0.4;
        if (!shown(x)) continue;
        const serial = i * 2 + (front ? 1 : 0) + row * 5;
        const turn = Math.atan(slope(x));
        if (front && wrap(serial, 9) === 4) {
          // The pianist
          const wear = wearOf(look, own, white, colors);
          const [px, py] = place(base, x, longKey - 0.44);
          pen.at(px, py, 0.86, (p) => drawPianistHand(p, wear.skin, distinct(wear.skin, [black, wear.top], 100), pale), turn, mirrorRoll < 0.5, 0.018);
          continue;
        }
        if (there > catShare) continue;
        const hold = HOLDS[wrap(serial * stride + Math.floor(firstHold * HOLDS.length), HOLDS.length)];
        const coat = !front && coatRoll < 0.62 ? allBlack : front && coatRoll < 0.3 ? allWhite : coats[wrap(serial * 3 + Math.floor(firstFur * 8), coats.length)];
        const fur = furOf(coat);
        const size = 0.74 + sizeRoll * 0.1;
        const [px, py] = place(base, x, front ? longKey * 0.86 : shortKey * 0.72);
        if (kitten < 0.16 && front) {
          // A kitten between two keys
          pen.at(px, py - 0.06, 0.62, (p) => {
            p.facet(withAlpha(ink, 0.75), [-0.3, 0.02], [0.3, 0.02], [0.26, 0.14], [-0.26, 0.14]);
            headAt(p, fur, 0, -0.16, 0.27, 'keen', 0, [0, -0.5]);
            for (const s of [-1, 1]) p.ball(fur.tips, s * 0.24, 0.05, 0.07, 0.055);
          }, turn, false, 0.02);
          continue;
        }
        pen.at(px, py, size, (p) => {
          p.disc(withAlpha(ink, 0.22), 0, 0.03, hold === 'octave' ? 1 : 0.5, 0.06);
          const mood: CatMood = coatRoll < 0.5 ? 'happy' : 'calm';
          if (hold === 'octave') LYING.octave(p, fur);
          else if (hold === 'curl') LYING.curl(p, fur);
          else if (hold === 'loaf') LYING.loaf(p, fur, mood);
          else if (hold === 'walk') POSES.walk(p, fur, mood);
          else if (hold === 'sit') POSES.sit(p, fur, mood);
          else if (hold === 'belly') POSES.belly(p, fur);
          else if (hold === 'sleep') POSES.sleep(p, fur);
          else POSES.reach(p, fur, 'keen');
        }, turn, mirrorRoll < 0.5, 0.02);
      }
    }
    ctx.restore();
  },
};
