import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boardSize', label: 'Board Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'faces', label: 'Faces', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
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
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.like(pixel * size, rim));
    ctx.restore();
  }
  like(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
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
/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}
// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';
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
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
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
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
}
interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}
interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}
/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.4];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.56, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.13, 0.17);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  drawHat(pen, hat, hatColor, front);
}
function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}
function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}
// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}
/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}
/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

// ── Cheap printing ─────────

/** A pen whose colours never quite meet the lines, as on a coarse print */
class Print extends Pen {
  constructor(ctx: Ctx, look: Look, pixel: number, rim: number, readonly dot: number, readonly shift: Dot = [0.028, 0.02]) {
    super(ctx, look, pixel, rim);
  }
  override like(pixel: number, rim: number): Pen {
    return new Print(this.ctx, this.look, pixel, rim, this.dot, this.shift);
  }
  override form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx, look, pixel, shift } = this;
    if (rim <= 0) {
      super.form(color, trace, 0);
      return;
    }
    ctx.save();
    ctx.translate(...shift);
    super.form(color, trace, 0);
    ctx.restore();
    super.stroke(look.ink, Math.max(rim, 1.2 / pixel), trace);
  }
  override limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    if (rim <= 0) {
      super.limb(color, points, widths, 0);
      return;
    }
    const { ctx, look, shift } = this;
    super.limb(look.ink, points, widths.map((w) => w + rim / 2), 0);
    super.limb(color, points, widths.map((w) => Math.max(0.01, w - rim / 2)), 0);
    ctx.save();
    ctx.translate(shift[0] * 0.6, shift[1] * 0.6);
    super.limb(color, points, widths.map((w) => Math.max(0.01, w - rim * 0.6)), 0);
    ctx.restore();
  }
  /** Printed dots inside an outline. They grow from one side to the other. */
  raster(color: string, trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], level: (x: number, y: number) => number) {
    // The dots never get finer than a small picture can show
    const gap = Math.max(0.062, 4.6 / this.pixel) * this.dot;
    this.clip(trace, () => {
      const { ctx } = this;
      ctx.fillStyle = color;
      ctx.beginPath();
      const half = gap * 0.707;
      for (let j = Math.floor(y0 / half); j * half < y1 + gap; j++) for (let i = Math.floor(x0 / (half * 2)); i * half * 2 < x1 + gap; i++) {
        const [x, y] = [(i + wrap(j, 2) * 0.5) * half * 2, j * half];
        const r = gap * Math.min(0.66, 0.62 * Math.sqrt(Math.max(0, level(x, y))));
        if (r < gap * 0.12) continue;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    });
  }
}
interface Ink {
  look: Look;
  /** Five printing colours of this board */
  hot: string;
  sun: string;
  sea: string;
  leaf: string;
  sky: string;
  skin: string;
}
type Who = 'serious' | 'baby' | 'gull' | 'horse' | 'any' | 'beard' | 'lady' | 'laugh';
interface Motif {
  /** Middle of each hole and who looks out */
  holes: readonly (readonly [number, number, Who])[];
  draw: (p: Print, ink: Ink) => void;
}
type Shape = readonly Dot[];
const toneOf = (p: Print, color: string, shape: Shape, from: number, to: number) => {
  const ys = shape.map(([, y]) => y);
  const xs = shape.map(([x]) => x);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
  p.raster(color, (c) => traceSmooth(c, shape), box, (x) => mix(from, to, (x - box[0]) / (box[2] - box[0])));
};
const HEAD = -0.86;
/** An arm like a sausage, with a fist */
const muscle = (p: Print, skin: string, s: number, x: number) => {
  p.limb(skin, [[x + s * 0.17, -0.6], [x + s * 0.37, -0.62], [x + s * 0.36, -0.86]], [0.08, 0.1, 0.055]);
  p.ball(skin, x + s * 0.36, -0.9, 0.07);
};
const MOTIFS: readonly Motif[] = [
  { // The serious one is a mermaid; an octopus holds the mirror
    holes: [[-0.36, HEAD, 'serious'], [0.42, -0.72, 'laugh']],
    draw: (p, { hot, sun, sea, leaf, skin, look }) => {
      const tail: Shape = [[-0.58, -0.44], [-0.36, -0.5], [-0.16, -0.44], [-0.12, -0.26], [0.04, -0.14], [0.2, -0.24], [0.26, -0.18], [0.08, -0.03], [-0.24, -0.04], [-0.52, -0.2]];
      p.blob(hot, [[-0.36, -1.12], [-0.12, -1.02], [-0.08, -0.7], [-0.16, -0.42], [-0.36, -0.5], [-0.6, -0.42], [-0.66, -0.72], [-0.6, -1.02]]);
      p.limb(skin, [[-0.52, -0.64], [-0.66, -0.5], [-0.58, -0.36]], [0.05, 0.045, 0.04]);
      p.limb(skin, [[-0.22, -0.64], [-0.06, -0.62], [0.02, -0.76]], [0.05, 0.045, 0.04]);
      p.blob(skin, [[-0.54, -0.68], [-0.36, -0.72], [-0.2, -0.68], [-0.22, -0.42], [-0.36, -0.38], [-0.5, -0.42]]);
      p.blob(leaf, tail);
      toneOf(p, deep(look, leaf, 0.5), tail, 0.9, 0.05);
      p.blob(leaf, [[0.2, -0.22], [0.16, -0.42], [0.3, -0.34], [0.46, -0.3], [0.32, -0.18]]);
      for (const s of [-1, 1]) p.blob(sun, [[-0.36 + s * 0.09, -0.62], [-0.36 + s * 0.17, -0.55], [-0.36 + s * 0.09, -0.47], [-0.36 + s * 0.02, -0.55]]);
      // Octopus
      for (let i = 0; i < 5; i++) p.curve(look.ink, 0.12, [[0.3 + i * 0.07, -0.5], [0.18 + i * 0.13, -0.28], [0.26 + i * 0.13, -0.12 - (i % 2) * 0.06]]);
      for (let i = 0; i < 5; i++) p.curve(sun, 0.085, [[0.3 + i * 0.07, -0.5], [0.18 + i * 0.13, -0.28], [0.26 + i * 0.13, -0.12 - (i % 2) * 0.06]]);
      const head: Shape = [[0.42, -1.05], [0.68, -0.92], [0.68, -0.64], [0.58, -0.46], [0.42, -0.42], [0.26, -0.46], [0.16, -0.64], [0.18, -0.92]];
      p.blob(sun, head);
      toneOf(p, hot, head, 0.02, 0.75);
      for (const [x, y] of [[-0.72, -0.25], [0.02, -1.08], [0.76, -1.08]]) for (const r of [0.05, 0.02]) p.ball(r > 0.03 ? sea : look.pale, x, y, r);
    },
  },
  { // The baby is a wrestler, and so is grandmother
    holes: [[-0.38, HEAD, 'baby'], [0.4, HEAD, 'lady']],
    draw: (p, { hot, sun, sea, skin, look }) => {
      for (const [x, suit, mark] of [[-0.38, hot, sun], [0.4, sea, look.pale]] as const) {
        for (const s of [-1, 1]) {
          p.limb(skin, [[x + s * 0.09, -0.3], [x + s * 0.17, -0.16], [x + s * 0.13, -0.05]], [0.09, 0.08, 0.055]);
          p.blob(mark, [[x + s * 0.06, -0.07], [x + s * 0.2, -0.08], [x + s * 0.27, 0], [x + s * 0.06, 0.01]]);
          muscle(p, skin, s, x);
        }
        const chest: Shape = [[x - 0.26, -0.68], [x, -0.72], [x + 0.26, -0.68], [x + 0.25, -0.5], [x + 0.13, -0.36], [x + 0.17, -0.22], [x, -0.18], [x - 0.17, -0.22], [x - 0.13, -0.36], [x - 0.25, -0.5]];
        p.blob(suit, chest);
        toneOf(p, deep(look, suit, 0.6), chest, 0.02, 0.5);
        p.box(mark, x - 0.16, -0.38, 0.32, 0.09, 0.02);
        p.ball(sun, x, -0.335, 0.065);
        p.poly(mark, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.045 : 0.1, k * 0.628 - 1.57, x, -0.54)), 0.02);
      }
    },
  },
  { // The couple has changed places
    holes: [[-0.36, HEAD, 'beard'], [0.38, HEAD, 'lady']],
    draw: (p, { hot, sun, sea, skin, look }) => {
      const gown: Shape = [[-0.5, -0.64], [-0.36, -0.68], [-0.22, -0.64], [-0.24, -0.45], [-0.06, -0.1], [-0.04, -0.01], [-0.36, 0.01], [-0.7, -0.01], [-0.66, -0.12], [-0.48, -0.45]];
      p.limb(skin, [[-0.5, -0.62], [-0.68, -0.52], [-0.62, -0.38]], [0.045, 0.04, 0.036]);
      p.limb(skin, [[-0.22, -0.62], [-0.06, -0.52], [0.06, -0.56]], [0.045, 0.04, 0.036]);
      p.blob(hot, gown);
      toneOf(p, look.pale, gown, 0.5, 0.02);
      for (let i = 0; i < 6; i++) p.ball(sun, -0.64 + i * 0.11, -0.03, 0.06, 0.05);
      p.blob(sun, [[-0.54, -1.0], [-0.36, -1.2], [-0.18, -1.0], [-0.2, -0.93], [-0.52, -0.93]]);
      for (const s of [-1, 0, 1]) p.ball(hot, -0.36 + s * 0.12, -1.11 - (s ? 0 : 0.07), 0.05);
      // Trunks with stripes, and a weight
      for (const s of [-1, 1]) {
        p.limb(skin, [[0.38 + s * 0.08, -0.28], [0.38 + s * 0.12, -0.03]], [0.075, 0.05]);
        p.ball(look.ink, 0.38 + s * 0.16, -0.02, 0.09, 0.04);
      }
      muscle(p, skin, 1, 0.36);
      p.limb(skin, [[0.2, -0.6], [0.06, -0.5], [0.0, -0.56]], [0.08, 0.07, 0.05]);
      const suit: Shape = [[0.14, -0.68], [0.38, -0.72], [0.62, -0.68], [0.6, -0.48], [0.52, -0.36], [0.55, -0.2], [0.38, -0.17], [0.21, -0.2], [0.24, -0.36], [0.16, -0.48]];
      p.blob(look.pale, suit);
      p.clip((c) => traceSmooth(c, suit), () => { for (let i = 0; i < 6; i++) p.flat(sea, 0.1, -0.68 + i * 0.1, 0.6, 0.05); });
      p.line(look.ink, 0.045, [0.56, -0.96], [0.9, -0.96]);
      for (const x of [0.56, 0.86]) p.ball(look.ink, x, -0.96, 0.08);
    },
  },
  { // Two are in the picture, the third is a gull
    holes: [[-0.52, -0.6, 'any'], [0.02, -0.82, 'gull'], [0.54, -0.6, 'laugh']],
    draw: (p, { hot, sun, sea, leaf, look }) => {
      // Crab
      for (const s of [-1, 1]) {
        for (const k of [0, 1, 2]) p.line(look.ink, 0.045, [-0.52 + s * 0.14, -0.42 + k * 0.05], [-0.52 + s * (0.3 - k * 0.03), -0.3 + k * 0.1], [-0.52 + s * (0.28 - k * 0.04), -0.18 + k * 0.08]);
        p.limb(hot, [[-0.52 + s * 0.16, -0.5], [-0.52 + s * 0.29, -0.66], [-0.52 + s * 0.23, -0.82]], [0.04, 0.036, 0.04]);
        p.blob(hot, [[-0.52 + s * 0.2, -0.8], [-0.52 + s * 0.1, -0.98], [-0.52 + s * 0.22, -0.92], [-0.52 + s * 0.27, -1.02], [-0.52 + s * 0.34, -0.88], [-0.52 + s * 0.28, -0.78]]);
      }
      const shell: Shape = [[-0.8, -0.56], [-0.7, -0.74], [-0.52, -0.8], [-0.34, -0.74], [-0.24, -0.56], [-0.36, -0.32], [-0.52, -0.27], [-0.68, -0.32]];
      p.blob(hot, shell);
      toneOf(p, deep(look, hot, 0.55), shell, 0.02, 0.4);
      // Ice cream
      p.poly(sun, [[-0.18, -0.52], [0.22, -0.52], [0.02, 0.0]]);
      p.clip((c) => { c.moveTo(-0.18, -0.52); c.lineTo(0.22, -0.52); c.lineTo(0.02, 0); c.closePath(); }, () => { for (let i = 0; i < 6; i++) { p.line(hot, 0.02, [-0.3 + i * 0.1, -0.55], [0 + i * 0.1, 0]); p.line(hot, 0.02, [0.34 - i * 0.1, -0.55], [0.04 - i * 0.1, 0]); } });
      const cream: Shape = [[0.02, -1.12], [0.2, -1.02], [0.26, -0.82], [0.24, -0.6], [0.14, -0.5], [0.02, -0.56], [-0.1, -0.5], [-0.2, -0.6], [-0.22, -0.82], [-0.16, -1.02]];
      p.blob(look.pale, cream);
      toneOf(p, hot, cream, 0.02, 0.55);
      // Pineapple
      for (const a of [-2.4, -2, -1.57, -1.14, -0.74]) p.limb(leaf, [[0.54, -0.8], polar(0.2, a, 0.54, -0.82), polar(0.36, a, 0.54, -0.8)], [0.05, 0.045, 0.012]);
      const fruit: Shape = [[0.54, -0.86], [0.74, -0.76], [0.8, -0.5], [0.74, -0.2], [0.54, -0.1], [0.34, -0.2], [0.28, -0.5], [0.34, -0.76]];
      p.blob(sun, fruit);
      toneOf(p, deep(look, sun, 0.5), fruit, 0.05, 0.8);
      for (const s of [-1, 1]) p.limb(sea, [[0.54 + s * 0.1, -0.12], [0.54 + s * 0.14, 0]], [0.05, 0.06]);
    },
  },
  { // The horse looks through from behind
    holes: [[-0.4, -0.78, 'horse'], [0.46, -0.6, 'any']],
    draw: (p, { hot, sun, sea, look, skin }) => {
      // Diver with a round helmet
      for (const s of [-1, 1]) p.limb(sun, [[-0.4 + s * 0.09, -0.26], [-0.4 + s * 0.13, -0.03]], [0.085, 0.07]);
      p.limb(sun, [[-0.56, -0.48], [-0.72, -0.4], [-0.66, -0.24]], [0.07, 0.06, 0.05]);
      p.limb(sun, [[-0.24, -0.48], [-0.08, -0.44], [0.0, -0.58]], [0.07, 0.06, 0.05]);
      const suit: Shape = [[-0.6, -0.5], [-0.4, -0.56], [-0.2, -0.5], [-0.2, -0.24], [-0.4, -0.17], [-0.6, -0.24]];
      p.blob(sun, suit);
      toneOf(p, hot, suit, 0.02, 0.7);
      p.ball(sea, -0.4, -0.78, 0.31);
      toneOf(p, deep(look, sea, 0.6), Array.from({ length: 12 }, (_, k) => polar(0.29, (k / 12) * TAU, -0.4, -0.78)), 0.02, 0.5);
      p.box(sea, -0.6, -0.54, 0.4, 0.09, 0.04);
      for (const s of [-1, 1]) p.ball(sun, -0.4 + s * 0.31, -0.78, 0.055);
      // Shark with someone in the mouth
      const shark: Shape = [[0.2, -0.02], [0.2, -0.5], [0.3, -0.86], [0.5, -1.06], [0.7, -0.84], [0.78, -0.5], [0.76, -0.02]];
      p.poly(sea, [[0.72, -0.62], [0.9, -0.42], [0.74, -0.3]]);
      p.blob(sea, shark);
      toneOf(p, deep(look, sea, 0.6), shark, 0.02, 0.45);
      p.ball(hot, 0.47, -0.58, 0.225, 0.25);
      for (let k = 0; k < 14; k++) {
        const a = (k / 14) * TAU;
        p.poly(look.pale, [[0.47 + Math.cos(a - 0.17) * 0.23, -0.58 + Math.sin(a - 0.17) * 0.255], [0.47 + Math.cos(a + 0.17) * 0.23, -0.58 + Math.sin(a + 0.17) * 0.255], [0.47 + Math.cos(a) * 0.155, -0.58 + Math.sin(a) * 0.17]], 0.016);
      }
      for (const s of [-1, 1]) p.ball(look.ink, 0.5 + s * 0.13, -0.92, 0.035);
      p.limb(skin, [[0.36, -0.3], [0.3, -0.16], [0.4, -0.12]], [0.04, 0.036, 0.04], 0.02);
    },
  },
  { // Two on one wave
    holes: [[-0.3, -0.92, 'laugh'], [0.34, -0.82, 'beard']],
    draw: (p, { hot, sun, sea, leaf, skin, look }) => {
      const wave: Shape = [[-0.95, 0.05], [-0.9, -0.5], [-0.78, -0.72], [-0.6, -0.66], [-0.66, -0.5], [-0.52, -0.34], [-0.1, -0.2], [0.4, -0.14], [0.95, -0.2], [0.95, 0.05]];
      p.blob(sea, wave);
      toneOf(p, look.pale, wave, 0.7, 0.05);
      p.blob(sun, [[-0.62, -0.26], [-0.2, -0.17], [0.4, -0.12], [0.84, -0.2], [0.5, -0.05], [-0.2, -0.08]]);
      for (const [x, y, suit, mark] of [[-0.3, 0, hot, sun], [0.34, 0.1, leaf, hot]] as const) {
        p.limb(skin, [[x - 0.06, y - 0.42], [x - 0.2, y - 0.3], [x - 0.13, y - 0.18]], [0.065, 0.055, 0.045]);
        p.limb(skin, [[x + 0.08, y - 0.42], [x + 0.21, y - 0.32], [x + 0.17, y - 0.18]], [0.065, 0.055, 0.045]);
        p.limb(skin, [[x - 0.14, y - 0.68], [x - 0.3, y - 0.62], [x - 0.36, y - 0.76]], [0.05, 0.045, 0.045]);
        p.limb(skin, [[x + 0.14, y - 0.68], [x + 0.27, y - 0.74], [x + 0.32, y - 0.6]], [0.05, 0.045, 0.045]);
        const suitShape: Shape = [[x - 0.18, y - 0.73], [x, y - 0.76], [x + 0.18, y - 0.73], [x + 0.14, y - 0.52], [x + 0.17, y - 0.36], [x, y - 0.33], [x - 0.15, y - 0.36], [x - 0.13, y - 0.52]];
        p.blob(suit, suitShape);
        toneOf(p, deep(look, suit, 0.55), suitShape, 0.02, 0.45);
        for (const [fx, fy] of [[-0.06, -0.64], [0.07, -0.52], [-0.04, -0.42]]) p.ball(mark, x + fx, y + fy, 0.036, undefined, 0, 0.014);
      }
    },
  },
];
const HOLE = 0.155;
/** The real face in the hole, without any print */
function faceIn(pen: Pen, x: number, y: number, who: Who, rand: Rand, board: string) {
  const { look } = pen;
  const wear: Wear = { ...wearOf(look, rand, board), hat: 'none' };
  pen.ball(deep(look, look.ink, 0), x, y, HOLE);
  pen.clip((c) => c.arc(x, y, HOLE, 0, TAU), () => {
    if (who === 'baby') {
      pen.at(x, y + 0.02, 0.135, (p) => {
        p.ball(wear.skin, 0, 0, 1.02, 0.98);
        p.curve(wear.hair, 0.14, [[-0.1, -0.95], [0.1, -0.72], [0.2, -0.9], [0.05, -0.98]]);
        for (const s of [-1, 1]) {
          p.disc(look.ink, s * 0.38, 0.05, 0.12, 0.16);
          p.disc(look.pale, s * 0.38 + 0.04, 0, 0.045);
          p.disc(lerpColor(wear.skin, near(look, 8, 0.5), 0.3), s * 0.66, 0.38, 0.22, 0.16);
        }
        p.ball(near(look, 205, 0.6), 0, 0.5, 0.26, 0.2);
        p.ball(look.pale, 0, 0.5, 0.1);
      }, 0, false, 0.13);
    } else if (who !== 'gull' && who !== 'horse') {
      const style = who === 'serious' || who === 'beard' ? 6 : who === 'lady' ? pick([1, 2, 5, 7], rand()) : wear.style;
      pen.at(x, y + 0.012, 0.138, (p) => drawHead(p, { ...wear, style }, 0, who === 'serious' ? 'puff' : who === 'laugh' ? 'laugh' : who === 'beard' ? 'shut' : 'smile'), 0, false, 0.12);
    }
  });
  if (who === 'gull') {
    pen.blob(look.pale, [[x - 0.13, y + 0.13], [x - 0.12, y - 0.06], [x, y - 0.15], [x + 0.12, y - 0.06], [x + 0.13, y + 0.13]]);
    const beak = near(look, 40, 0.72);
    pen.limb(beak, [[x + 0.02, y], [x + 0.17, y + 0.03], [x + 0.25, y + 0.1]], [0.05, 0.036, 0.016], 0.02);
    for (const s of [-1, 1]) pen.disc(look.ink, x + s * 0.05, y - 0.055, 0.02);
    pen.line(look.ink, 0.018, [x - 0.1, y - 0.1], [x - 0.025, y - 0.075]);
    pen.line(look.ink, 0.018, [x + 0.1, y - 0.1], [x + 0.025, y - 0.075]);
  } else if (who === 'horse') {
    const coat = near(look, 26, 0.5);
    pen.blob(coat, [[x - 0.13, y - 0.1], [x, y - 0.15], [x + 0.13, y - 0.1], [x + 0.1, y + 0.1], [x + 0.13, y + 0.24], [x, y + 0.31], [x - 0.13, y + 0.24], [x - 0.1, y + 0.1]]);
    pen.blob(look.pale, [[x, y - 0.12], [x + 0.03, y + 0.02], [x, y + 0.14], [x - 0.03, y + 0.02]], 0);
    pen.blob(light(look, coat, 0.5), [[x - 0.11, y + 0.18], [x, y + 0.14], [x + 0.11, y + 0.18], [x + 0.1, y + 0.27], [x, y + 0.3], [x - 0.1, y + 0.27]], 0);
    for (const s of [-1, 1]) {
      pen.disc(look.ink, x + s * 0.08, y - 0.01, 0.022, 0.028);
      pen.disc(look.ink, x + s * 0.05, y + 0.2, 0.018, 0.014);
    }
    pen.arc(look.ink, 0.016, x, y + 0.21, 0.06, 0.5, Math.PI - 0.5);
    pen.blob(look.ink, [[x - 0.07, y - 0.15], [x, y - 0.17], [x + 0.07, y - 0.14], [x + 0.02, y - 0.04], [x - 0.03, y - 0.07]], 0.014);
  }
}
// scheme-mode: semantic
export const seasidePhotoBoards: PatternGenerator = {
  name: 'seaside-photo-boards',
  displayName: 'Seaside Photo Boards',
  description: 'Put your face through the hole: a serious man is a mermaid, the baby is a wrestler, a couple has changed places, a gull has taken the third hole and the horse looks through from behind. Printed cheaply, in big dots that miss their lines.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const size = getParam(options, paramDefs, 'boardSize');
    const crowd = getParam(options, paramDefs, 'faces');
    const dot = getParam(options, paramDefs, 'dotSize');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.285, 70);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.022);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, MOTIFS.length);
    const crowdDeck = deckOf(rand, 4);
    const [shiftX, shiftY] = rolls(forkRand(rand), 2);
    const night = look.night;

    const sand = look.single ? lerpColor(look.ink, look.pale, night ? 0.16 : 0.9) : lerpColor(toned(look, near(look, 42, 0.8), night ? 0.2 : 0.88), night ? look.ink : look.pale, 0.25);
    const water = look.single ? lerpColor(look.ink, look.pale, night ? 0.3 : 0.7) : near(look, 200, night ? 0.32 : 0.62);
    const foam = night ? light(look, water, 0.5) : look.pale;
    const [cell, row] = [2.72, 2.04];
    ctx.fillStyle = sand;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);

    for (let j = Math.floor(-hy / row) - 2; (j + shiftY) * row < hy + 2.2; j++) {
      const y = (j + shiftY) * row;
      // The sea behind this row
      const edge = (x: number, lift: number) => y - 0.72 + lift + Math.sin(x * 1.7 + j * 2.1) * 0.05 + Math.sin(x * 3.9 + j) * 0.025;
      const band = (color: string, top: number, low: number) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let x = -hx - 0.1; x < hx + 0.2; x += 0.1) ctx.lineTo(x, y + top);
        for (let x = hx + 0.2; x > -hx - 0.2; x -= 0.1) ctx.lineTo(x, edge(x, low));
        ctx.fill();
      };
      band(foam, -1.42, 0.07);
      band(water, -1.42, 0);
      for (let i = Math.floor(-hx / 0.62) - 1; i * 0.62 < hx + 0.7; i++) for (let k = 0; k < 3; k++) {
        const own = rolls(place(i, j * 3 + k, 1), 2);
        const [x, at] = [(i + own[0] * 0.4 + k * 0.33) * 0.62, y - 1.3 + k * 0.19];
        for (const s of [0, 0.15]) pen.arc(lerpColor(water, foam, 0.55), 0.024, x + s, at, 0.075, 0.2, Math.PI - 0.2);
      }
      for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 3; i++) {
        const x = (i + shiftX + wrap(j, 2) * 0.5) * cell;
        if (!see(x, y - 0.6, 2.4)) continue;
        const stream = place(i, j, 2);
        const own = rolls(stream, 10);
        const n = i + j * 2;
        const motif = MOTIFS[dealt(deck, n)];
        const mono = (by: number) => lerpColor(look.ink, look.pale, by);
        const hues = look.single ? [] : wrap(n, 2) ? [5, 46, 215, 140] : [340, 38, 185, 95];
        const ink: Ink = look.single
          ? { look, hot: mono(0.45), sun: mono(0.8), sea: mono(0.32), leaf: mono(0.6), sky: mono(0.92), skin: mono(0.86) }
          : { look, hot: near(look, hues[0], 0.58), sun: near(look, hues[1], 0.78), sea: near(look, hues[2], 0.55), leaf: near(look, hues[3], 0.55), sky: light(look, near(look, hues[wrap(n, 3) === 0 ? 1 : wrap(n, 3) === 1 ? 2 : 0], 0.8), 0.62), skin: light(look, near(look, 28, 0.8), 0.5) };
        const wood = near(look, 28, 0.55);
        const people = motif.holes.map((hole, k) => ({ hole, at: place(i, j, 5 + k), there: k === 0 || own[k] < crowd * 1.02 }));
        pen.disc(withAlpha(look.ink, night ? 0.4 : 0.22), x + 0.1, y + 0.02, 0.98 * size, 0.1);
        pen.at(x, y, size, (p) => {
          // Legs of those behind
          const base = -0.4;
          for (const { hole: [hxAt, , who], at, there } of people) {
            if (!there || who === 'gull') continue;
            const wear = wearOf(look, at, sand);
            if (who === 'horse') {
              for (const d of [-0.26, -0.12, 0.12, 0.26]) {
                p.limb(near(look, 26, 0.5), [[hxAt + d, base - 0.1], [hxAt + d, -0.03]], [0.06, 0.045]);
                p.box(look.ink, hxAt + d - 0.055, -0.07, 0.11, 0.08, 0.02);
              }
              continue;
            }
            // Somebody holds up the baby
            for (const s of [-1, 1]) {
              p.limb(wear.legs === 'shorts' ? wear.skin : wear.low, [[hxAt + s * 0.09, base - 0.1], [hxAt + s * 0.1, -0.03]], [0.068, 0.05]);
              p.blob(wear.shoe, [[hxAt + s * 0.1 - 0.06, -0.06], [hxAt + s * 0.1 + 0.05, -0.06], [hxAt + s * 0.1 + 0.05 + s * 0.05, 0.01], [hxAt + s * 0.1 - 0.05 + s * 0.05, 0.015]]);
            }
          }
          for (const s of [-1, 1]) p.box(wood, s * 0.86 - 0.045, base - 0.1, 0.09, 0.47, 0.02);
          // The board
          p.box(wood, -1.01, base - 1.33, 2.02, 1.38, 0.07);
          const plate = (c: Ctx) => c.roundRect(-0.95, base - 1.27, 1.9, 1.26, 0.04);
          p.form(ink.sky, plate);
          p.clip(plate, () => p.at(0, base - 0.06, 1, (q) => {
            const print = new Print(ctx, look, q.pixel, 0.026, dot);
            // Sun rays or sky, all in dots
            const warm = distinct(ink.sky, [wrap(n, 3) === 0 ? ink.hot : wrap(n, 3) === 1 ? ink.sea : ink.sun, ink.hot, look.ink], 60);
            const rays = wrap(n, 2);
            print.raster(warm, (c) => c.rect(-1, -1.3, 2, 1.5), [-1, -1.3, 1, 0.1], (dx, dy) => (rays ? (Math.sin(Math.atan2(dy + 0.2, dx) * 14) > 0 ? 0.62 : 0.08) : Math.max(0.03, -dy * 0.85 - 0.18)));
            motif.draw(print, ink);
          }));
          for (const { hole: [fx, fy, who], at, there } of people) {
            const y0 = base - 0.06 + fy;
            if (there) faceIn(p, fx, y0, who, at, ink.sky);
            else p.ball(look.ink, fx, y0, HOLE);
            if (who !== 'gull' && who !== 'horse') {
              p.stroke(look.ink, 0.062, (c) => c.arc(fx, y0, HOLE, 0, TAU));
              p.stroke(look.pale, 0.034, (c) => c.arc(fx, y0, HOLE, 0, TAU));
            }
          }
        });
        // Between the boards: the photographer, the queue and what lies on the beach
        const stand = rolls(stream, 3);
        const wears = [0, 1].map(() => wearOf(look, stream, sand));
        if (own[4] > crowd * 1.02) continue;
        pen.at(x + cell / 2, y + 0.19 + (stand[0] - 0.5) * 0.08, 1.18, (p) => {
          const kind = dealt(crowdDeck, n);
          if (kind === 0) { // The photographer
            for (const d of [-0.16, 0, 0.16]) p.line(wood, 0.036, [0.2, -0.55], [0.2 + d, 0]);
            drawPerson(p, { ...wears[0], hat: 'cap' }, { hip: [-0.22, -0.46], neck: [-0.13, -0.77], hands: [[0.08, -0.62], [0.14, -0.7]], feet: [[-0.34, 0], [-0.14, 0]], face: 1, mood: 'shut' });
            p.box(look.ink, 0.06, -0.76, 0.26, 0.2, 0.03);
            p.box(near(look, 5, 0.5), 0.09, -0.82, 0.12, 0.07, 0.02);
            p.ball(look.pale, 0.35, -0.66, 0.065, 0.075);
            p.disc(look.ink, 0.36, -0.66, 0.032, 0.04);
          } else if (kind === 1) { // Two wait, with ice
            for (const [k, dx] of [[0, -0.2], [1, 0.22]] as const) {
              p.at(dx, k * 0.04, k ? 0.7 : 0.95, (q) => drawPerson(q, { ...wears[k], hat: k ? 'straw' : 'none' }, { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.17, -0.48], [0.2, -0.66]], feet: [[-0.08, 0], [0.09, 0]], face: 1, mood: k ? 'laugh' : 'smile' }, { held: [null, (h) => {
                h.poly(near(look, 38, 0.7), [[-0.045, -0.06], [0.045, -0.06], [0, 0.09]]);
                h.ball(k ? near(look, 340, 0.68) : look.pale, 0, -0.1, 0.07);
              }] }));
            }
          } else if (kind === 2) { // Shows the faces to make
            drawPerson(p, { ...wears[0], hat: 'straw' }, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.98], [0.26, -0.98]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' });
            p.ball(look.pale, 0.3, -0.1, 0.12);
            for (const a of [0.3, 2.4, 4.5]) p.blob(near(look, 5 + a * 40, 0.6), [polar(0.02, a, 0.3, -0.1), polar(0.11, a - 0.45, 0.3, -0.1), polar(0.115, a, 0.3, -0.1), polar(0.11, a + 0.45, 0.3, -0.1)], 0.012);
          } else { // Under the parasol
            p.line(look.pale, 0.05, [0, 0], [0.06, -0.95]);
            const [a, b] = [near(look, 5, 0.58), look.pale];
            for (let k = 0; k < 6; k++) p.form(k % 2 ? b : a, (c) => {
              const at = (t: number): Dot => [0.06 - 0.42 + t * 0.84, -0.78];
              c.moveTo(0.06, -1.08);
              c.quadraticCurveTo(0.06 + (k / 6 - 0.5) * 0.85, -1.06, ...at(k / 6));
              c.quadraticCurveTo(at((k + 0.5) / 6)[0], -0.73, ...at((k + 1) / 6));
              c.quadraticCurveTo(0.06 + ((k + 1) / 6 - 0.5) * 0.85, -1.06, 0.06, -1.08);
            });
            drawPerson(p, { ...wears[1], legs: 'shorts' }, { hip: [-0.1, -0.12], neck: [-0.16, -0.42], hands: [[-0.28, -0.08], [0.14, -0.28]], feet: [[0.28, -0.02], [0.32, 0.02]], legs: [1, 1], face: 1, mood: 'laugh' });
          }
        }, 0, stand[1] < 0.5);
      }
    }
    ctx.restore();
  },
};
