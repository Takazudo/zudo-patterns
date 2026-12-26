import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mittenSize', label: 'Mitten Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knitPattern', label: 'Knit Pattern (stripes to pictures)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'market', label: 'Market (how many visitors)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
    if (pixel > 46) pen.clip(skirt, () => {
      const rows = cloth === 1 ? [0.03, 0.09, 0.15, 0.21] : [0.034];
      for (const up of rows) pen.stroke(trim, 0.022, (c) => {
        c.moveTo(x0, drop - up);
        c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05 - up, x1, drop - up);
      });
      if (cloth === 2 || cloth === 4) for (let i = 0; i < 24; i++) {
        const [x, y] = [mix(x0, x1, ((i % 6) + (Math.floor(i / 6) % 2) * 0.5) / 5.5), drop - 0.09 - Math.floor(i / 6) * 0.055];
        if (cloth === 2) pen.disc(trim, x, y, 0.014);
        else pen.facet(trim, [x - 0.018, y], [x, y - 0.024], [x + 0.018, y], [x, y + 0.024]);
      }
    });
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

// ── Knitting charts, thirteen stitches wide and eleven rows high ─────────

const CHARTS: readonly (readonly string[])[] = [
  // Deer
  ['.#.#.........', '..##.#.......', '...###.......', '..####.......', '#####.......#', '...##########', '...#########.', '....########.', '....#.#..#.#.', '....#.#..#.#.', '....#.#..#.#.'],
  // Fir
  ['......#......', '.....###.....', '....#####....', '.....###.....', '....#####....', '...#######...', '....#####....', '...#######...', '..#########..', '......#......', '......#......'],
  // Eight-pointed star
  ['...##...##...', '...###.###...', '.#..##.##..#.', '.###.#.#.###.', '..####.####..', '......#......', '..####.####..', '.###.#.#.###.', '.#..##.##..#.', '...###.###...', '...##...##...'],
  // Waves
  ['..###...###..', '.#...#.#...#.', '#.....#.....#', '..###...###..', '.#####.#####.', '#############', '..###...###..', '.#...#.#...#.', '#.....#.....#', '..###...###..', '.#####.#####.'],
  // Heart
  ['.............', '..###...###..', '.#####.#####.', '.###########.', '.###########.', '..#########..', '...#######...', '....#####....', '.....###.....', '......#......', '.............'],
  // Bird
  ['.............', '....###......', '...#.###.....', '.#######.....', '...######..#.', '...##########', '...#########.', '....#######..', '.....####....', '......#.#....', '.....##.##...'],
  // Fish
  ['.............', '....####....#', '..#######..##', '.##.#########', '############.', '.###########.', '..#######..##', '....####....#', '.............', '.#..#..#..#..', '..#..#..#..#.'],
  // Cat
  ['..#.......#..', '..##.....##..', '..#########..', '..#########..', '..##.###.##..', '..#########..', '#.####.####.#', '..##.#.#.##..', '#..#######..#', '....#####....', '.............'],
  // Moon
  ['....####...#.', '..####.......', '.####.....#..', '.###.........', '.###.....#.#.', '.###......#..', '.####....#.#.', '..####.......', '....####...#.', '.............', '..#...#...#..'],
  // House
  ['.........##..', '......#..##..', '.....######..', '....#######..', '...#########.', '..###########', '...#########.', '...#..###..#.', '...#..###..#.', '...#####..##.', '...#####..##.'],
  // Mushroom
  ['.....###.....', '...##.####...', '..#######.#..', '.##.##.#####.', '.######.####.', '#############', '####.....####', '.....###.....', '....#####....', '....#####....', '#.#.#####.#.#'],
  // Sheep
  ['.............', '.....####....', '..##.######..', '.###########.', '.##.########.', '..##########.', '....#######..', '....######...', '....#....#...', '....#....#...', '.............'],
  // Snowflake
  ['......#......', '..#.#.#.#.#..', '...##.#.##...', '..###.#.###..', '.....###.....', '.###########.', '.....###.....', '..###.#.###..', '...##.#.##...', '..#.#.#.#.#..', '......#......'],
  // Diamonds
  ['...#.....#...', '..###...###..', '.##.##.##.##.', '##...###...##', '.##.##.##.##.', '..###...###..', '.##.##.##.##.', '##...###...##', '.##.##.##.##.', '..###...###..', '...#.....#...'],
];

interface Yarn {
  base: string;
  mark: string;
  cuff: string;
}

const COLS = 17;
const ROWS = 23;
/** Half the width of a mitten and its height without the cuff */
const [HALF, TALL] = [0.325, 0.84];

const hand = (c: Ctx) => {
  c.moveTo(-HALF * 0.88, -0.16);
  c.bezierCurveTo(-HALF * 1.08, -0.45, -HALF * 1.12, -0.98, 0, -1);
  c.bezierCurveTo(HALF * 1.12, -0.98, HALF * 1.08, -0.45, HALF * 0.88, -0.16);
  c.closePath();
};
const thumb = (x: number, y: number, side: number) => (c: Ctx) => {
  const at = (dx: number, dy: number): Dot => [x + side * dx, y + dy];
  c.moveTo(...at(-0.1, 0.17));
  c.bezierCurveTo(...at(0.12, 0.13), ...at(0.31, -0.02), ...at(0.29, -0.22));
  c.bezierCurveTo(...at(0.26, -0.36), ...at(0.1, -0.34), ...at(0.06, -0.2));
  c.lineTo(...at(-0.1, -0.12));
  c.closePath();
};

/** Is this stitch knitted in the second colour? Row 0 is the tip. */
function marked(kind: number, plain: boolean, col: number, row: number): boolean {
  if (plain) return Math.floor((row + 1) / 2) % 2 === 0;
  if (row >= 6 && row < 17) return CHARTS[kind][row - 6][col - 2] === '#';
  // Borders, a different one for every other design
  if (row === 4 || row === 18) return (col + kind) % 2 === 0;
  if (row === 19) return kind % 2 === 0;
  if (row === 20) return kind % 2 === 0 || (col + kind) % 2 === 1;
  return row < 2;
}

/** A mitten one unit high, upright, its cuff ends at y = 0 */
function mitten(pen: Pen, yarn: Yarn, kind: number, plain: boolean, side = 1, thumbs: readonly (readonly [number, number])[] = [[-0.34, 1]]) {
  const { ctx, look, pixel } = pen;
  const { base, mark, cuff } = yarn;
  const stitch = [(HALF * 2.04) / COLS, TALL / ROWS] as const;
  const fine = stitch[0] * pixel > 4.2;
  /** Stitches of one colour, as small Vs that lie in each other */
  const knit = (color: string, x0: number, y0: number, cols: number, rows: number, on: (col: number, row: number) => boolean) => {
    const [w, h] = stitch;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      if (!on(col, row)) continue;
      const [x, y] = [x0 + col * w, y0 + row * h];
      if (!fine) {
        ctx.rect(x, y, w * 1.03, h * 1.04);
        continue;
      }
      const drop = h * 0.3;
      ctx.moveTo(x + w * 0.03, y - drop);
      ctx.lineTo(x + w * 0.5, y + h * 0.02);
      ctx.lineTo(x + w * 0.97, y - drop);
      ctx.lineTo(x + w * 0.97, y + h - drop);
      ctx.lineTo(x + w * 0.5, y + h * 1.02);
      ctx.lineTo(x + w * 0.03, y + h - drop);
      ctx.closePath();
    }
    ctx.fill();
  };
  const groove = withAlpha(look.ink, 0.13);
  const grooves = (x0: number, x1: number, y0: number, y1: number) => {
    if (fine) for (let x = x0; x <= x1; x += stitch[0]) {
      pen.line(groove, 0.006, [x, y0], [x, y1]);
      pen.line(withAlpha(look.ink, 0.07), 0.004, [x + stitch[0] / 2, y0], [x + stitch[0] / 2, y1]);
    }
  };
  for (const [y, way] of thumbs) {
    const shape = thumb(way * side * HALF * 0.86, y, way * side);
    pen.form(base, shape);
    pen.clip(shape, () => {
      knit(mark, way * side * HALF * 0.86 - 6 * stitch[0], y - 0.4, 12, 12, (col, row) => (plain ? row % 4 < 2 : (col + row) % 2 === 0 && row % 4 < 3));
      grooves(way * side * HALF * 0.86 - 6 * stitch[0], way * side * HALF * 0.86 + 6 * stitch[0], y - 0.4, y + 0.2);
    });
  }
  pen.form(base, hand);
  pen.clip(hand, () => {
    knit(mark, -HALF * 1.02, -1, COLS, ROWS, (col, row) => marked(kind, plain, col, row));
    grooves(-HALF * 1.02, HALF * 1.03, -1.02, -0.1);
    pen.form(withAlpha(look.ink, 0.12), (c) => {
      c.rect(-0.5, -1.1, 1, 1.1);
      c.ellipse(-0.1, -0.52, 0.4, 0.62, 0, TAU, 0, true);
    }, 0);
  });
  // Ribs
  pen.box(cuff, -HALF * 0.96, -0.19, HALF * 1.92, 0.19, 0.04);
  for (let k = 1; k < 9; k++) pen.line(deep(look, cuff, 0.24), 0.014, [-HALF * 0.96 + (k / 9) * HALF * 1.92, -0.17], [-HALF * 0.96 + (k / 9) * HALF * 1.92, -0.02]);
  pen.line(mark, 0.026, [-HALF * 0.93, -0.135], [HALF * 0.93, -0.135]);
}

// ── Visitors ─────────

const WINTER = {
  walk: { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.16, -0.5], [-0.12, -0.48]], feet: [[-0.13, -0.01], [0.13, 0]], face: 1, mood: 'smile' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'smile', arms: [1, -1] },
  show: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.12, -0.52], [0.27, -0.84]], feet: [[-0.07, 0], [0.07, 0]], face: 1, mood: 'laugh' },
  reach: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.13, -0.6], [0.2, -1.04]], feet: [[-0.06, 0], [0.07, 0]], face: 1, nod: -0.2, mood: 'open' },
  wonder: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.23, -0.62], [0.23, -0.62]], feet: [[-0.06, 0], [0.06, 0]], face: 0, nod: 0.14, mood: 'open', arms: [-1, 1] },
  knit: { hip: [0, -0.3], neck: [0.02, -0.61], hands: [[0.15, -0.42], [0.18, -0.4]], feet: [[0.2, 0], [0.26, 0]], face: 1, nod: 0.12, mood: 'shut', legs: [-1, -1] },
} satisfies Record<string, Pose>;

/** Coat, scarf and buttons, from the neck downwards */
const coat = (wear: Wear, scarf: string) => (pen: Pen) => {
  const w = wear.build;
  pen.poly(wear.top, [[-0.07 * w, 0.2], [0.07 * w, 0.2], [0.12 * w, 0.5], [-0.12 * w, 0.5]]);
  pen.flat(wear.top, -0.064 * w, 0.16, 0.128 * w, 0.06);
  pen.flat(wear.trim, -0.116 * w, 0.466, 0.232 * w, 0.028);
  for (const y of [0.16, 0.26, 0.36]) pen.disc(wear.trim, 0.01, y, 0.013);
  pen.limb(scarf, [[-0.035, 0.05], [-0.06, 0.22]], [0.026, 0.032]);
  pen.limb(scarf, [[-0.06, 0.02], [0, 0.045], [0.06, 0.02]], [0.034, 0.036, 0.034]);
};

/** A troll, one unit tall. It holds something in front of its belly. */
function troll(pen: Pen, fur: string, face: string, held: (pen: Pen) => void) {
  const { look } = pen;
  pen.limb(face, [[0.28, -0.2], [0.5, -0.12], [0.55, -0.34]], [0.03, 0.024, 0.014]);
  pen.disc(fur, 0.55, -0.38, 0.045, 0.07);
  for (const s of [-1, 1]) {
    pen.limb(face, [[s * 0.14, -0.2], [s * 0.15, -0.03]], [0.075, 0.07]);
    pen.ball(face, s * 0.18, -0.03, 0.13, 0.045);
  }
  pen.blob(fur, [[0, -0.76], [0.26, -0.68], [0.34, -0.34], [0.26, -0.12], [0, -0.09], [-0.26, -0.12], [-0.34, -0.34], [-0.26, -0.68]]);
  for (const s of [-1, 1]) pen.blob(face, [[s * 0.2, -0.86], [s * 0.42, -0.95], [s * 0.36, -0.8], [s * 0.2, -0.75]]);
  for (let k = 0; k < 9; k++) {
    const a = Math.PI * (1.12 + (k / 8) * 0.76);
    pen.limb(fur, [polar(0.17, a, 0, -0.82), polar(0.31 + (k % 2) * 0.04, a, 0, -0.82)], [0.05, 0.012]);
  }
  pen.ball(face, 0, -0.8, 0.24, 0.21);
  for (const s of [-1, 1]) {
    pen.arc(look.ink, 0.02, s * 0.1, -0.83, 0.032, Math.PI, TAU);
    pen.limb(fur, [[s * 0.05, -0.92], [s * 0.16, -0.93]], [0.018, 0.012], 0);
  }
  pen.arc(look.ink, 0.017, 0, -0.76, 0.12, 0.25, Math.PI - 0.25);
  pen.poly(look.pale, [[0.05, -0.652], [0.085, -0.665], [0.075, -0.7]], 0.01);
  pen.ball(deep(look, face, 0.1), 0, -0.76, 0.06, 0.072);
  held(pen);
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.29, -0.6], [s * 0.42, -0.42], [s * 0.25, -0.33]], [0.07, 0.065, 0.055]);
    pen.ball(face, s * 0.22, -0.32, 0.065);
    // Two thumbs on each hand
    for (const a of [-0.9, 0.7]) pen.limb(face, [[s * 0.22, -0.32], [s * (0.22 - 0.11 * Math.cos(a)), -0.32 + 0.11 * Math.sin(a)]], [0.03, 0.024]);
  }
}

// scheme-mode: semantic — bg tints the winter air, foregrounds for wool and coats, lamps stay warm
export const mittenPatternMarket: PatternGenerator = {
  name: 'mitten-pattern-market',
  displayName: 'Mitten Pattern Market',
  description:
    'A winter market of large mittens, each with its own knitted deer, waves, firs or stars: pairs meet by chance, a troll needs four thumbs, a cat sleeps in the largest, and one mitten froze while it waved.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mittenSize = getParam(options, paramDefs, 'mittenSize');
    const knitPattern = getParam(options, paramDefs, 'knitPattern');
    const market = getParam(options, paramDefs, 'market');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 62);
    const [slideX, slideY, firstKind, firstScene, firstBack] = rolls(forkRand(rand), 5);
    const mittenAt = forkPlaces(rand);
    const bayAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const hues = single ? look.brights : look.brights.map((color) => toned(look, color, night ? 0.54 : 0.48));
    const cold = near(look, 212, 0.55);
    const airs = [cold, single ? look.brights[1] : near(look, 280, 0.5), single ? look.brights[2] : near(look, 170, 0.5)].map((color) => (night ? lerpColor(bg, color, 0.24) : lerpColor(lerpColor(bg, pale, 0.4), color, 0.36)));
    const snow = night ? lerpColor(pale, cold, 0.32) : lerpColor(pale, '#ffffff', single ? 0 : 0.35);
    const wood = lerpColor(near(look, 28, 0.36), ink, 0.12);
    const glow = lerpColor(near(look, 46, 0.8), pale, 0.3);
    const shade = withAlpha(ink, night ? 0.32 : 0.16);
    const wool = [...hues, snow, lerpColor(ink, cold, 0.25)];
    const yarnOf = (one: number, two: number): Yarn => {
      const base = wool[wrap(one, wool.length)];
      const light1 = contrastRatio(base, ink) > contrastRatio(base, pale);
      const others = light1 ? [ink, ...hues.filter((color) => contrastRatio(color, base) > 2.4)] : [snow, snow, ...hues.filter((color) => contrastRatio(color, base) > 2.4)];
      const mark = others[wrap(two, others.length)];
      return { base, mark, cuff: distinct(base, [wool[wrap(one + 2, wool.length)], wool[wrap(one + 3, wool.length)], pale, ink], 80) };
    };

    const bay = 1.66;
    const down = 1.86;
    const [offX, offY] = [(slideX - 0.5) * bay, (slideY - 0.5) * 0.4 + 0.6];
    const [i0, i1] = [Math.floor((-halfX - offX) / bay) - 1, Math.ceil((halfX - offX) / bay) + 1];
    const [j0, j1] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY + 1.8) / down)];
    const hats: Hat[] = ['bobble', 'bobble', 'cap', 'scarf', 'none', 'bobble', 'turban', 'veil'];

    for (let j = j0; j <= j1; j++) {
      const floor = offY + j * down;
      const shift = wrap(j, 2) * bay * 0.5 + offX;
      const air = airs[wrap(j + Math.floor(firstBack * 3), airs.length)];
      const top = floor - 1.56;
      pen.flat(air, -halfX - 0.1, top - 0.1, halfX * 2 + 0.2, 1.8);
      // Roofs and firs in the distance
      const far = lerpColor(air, night ? ink : cold, night ? 0.4 : 0.3);
      for (let i = i0; i <= i1; i++) for (let k = 0; k < 4; k++) {
        const x = shift + (i + k / 4) * bay;
        const size = 0.62 + fract(k * 0.618 + i * 0.37) * 0.22;
        if (k % 2) pen.facet(far, [x - 0.3, floor], [x - 0.3, floor - size * 0.6], [x, floor - size], [x + 0.3, floor - size * 0.6], [x + 0.3, floor]);
        else for (let step = 0; step < 3; step++) pen.facet(far, [x - 0.22 + step * 0.05, floor - size * step * 0.3], [x, floor - size * (step * 0.3 + 0.52)], [x + 0.22 - step * 0.05, floor - size * step * 0.3]);
        if (k % 2) pen.flat(withAlpha(glow, 0.75), x - 0.05, floor - size * 0.62, 0.1, 0.12, 0.015);
      }
      // Trodden snow, with a soft upper edge
      pen.form(snow, (c) => {
        c.moveTo(-halfX - 0.2, floor + 0.5);
        for (let x = -halfX - 0.2; x <= halfX + 0.3; x += 0.1) c.lineTo(x, floor - 0.13 + Math.sin((x - offX) * 2.6 + j) * 0.03);
        c.lineTo(halfX + 0.2, floor + 0.5);
        c.closePath();
      }, 0);

      // Lamps over the market
      for (let i = i0; i <= i1; i++) {
        const [x, y] = [shift + i * bay + 0.13, top + 0.88];
        for (const [r, a] of [[0.3, 0.12], [0.2, 0.18]]) pen.disc(withAlpha(glow, night ? a : a * 1.6), x, y + 0.08, r);
        pen.line(wood, 0.02, [x - 0.13, y - 0.1], [x, y - 0.1], [x, y]);
        pen.box(glow, x - 0.05, y, 0.1, 0.13, 0.02);
        pen.poly(wood, [[x - 0.075, y], [x + 0.075, y], [x, y - 0.06]]);
        pen.flat(wood, x - 0.055, y + 0.125, 0.11, 0.022);
      }

      // People further back
      for (let i = i0; i <= i1; i++) for (let k = 0; k < 3; k++) {
        const person = crowdAt(i, j, k);
        const [there, jig, hat, scarf] = rolls(person, 4);
        const wear = wearOf(look, person, air, hues);
        if (there > market * 0.86) continue;
        wear.legs = 'trousers';
        wear.sleeve = 0.95;
        wear.hat = hats[Math.floor(hat * hats.length)];
        wear.child = there < 0.18;
        const poses = [WINTER.walk, WINTER.stand, WINTER.reach, WINTER.wonder];
        const size = wear.child ? 0.4 : 0.54;
        const glove = hues[Math.floor(scarf * hues.length)];
        const warm = (p: Pen) => p.ball(glove, 0, 0, 0.044);
        const x = shift + (i + (k + 0.2 + jig * 0.5) / 3) * bay;
        pen.disc(shade, x, floor + 0.01, size * 0.2, 0.022);
        pen.at(x, floor, size, (p) => drawPerson(p, wear, poses[wrap(i + k + j, 4)], { chest: coat(wear, glove), held: [warm, warm] }), 0, jig < 0.5, 0.022);
      }

      // ── The line with the mittens ──
      const post = (x: number) => {
        pen.box(wood, x - 0.03, top - 0.02, 0.06, 1.58);
        pen.blob(snow, [[x - 0.06, top], [x - 0.03, top - 0.07], [x + 0.04, top - 0.07], [x + 0.06, top], [x, top + 0.01]], 0.008);
      };
      const sag = (x: number) => {
        const t = fract((x - shift) / bay);
        return top + 0.06 + 0.4 * t * (1 - t) * 0.5;
      };
      for (let i = i0; i <= i1; i++) post(shift + i * bay);
      ctx.beginPath();
      pen.stroke(deep(look, wood, 0.3), 0.014, (c) => {
        for (let x = shift + i0 * bay; x <= shift + (i1 + 1) * bay; x += bay / 24) c.lineTo(x, sag(x));
      });
      const count = Math.max(2, Math.round(3.1 / mittenSize));
      const high = 0.72 * mittenSize;
      for (let i = i0; i <= i1; i++) for (let k = 0; k < 6; k++) {
        const [colour, second, swing, plain, side] = rolls(mittenAt(i, j, k), 5);
        if (k >= count) continue;
        const serial = i * count + k + j * 5 + Math.floor(firstKind * CHARTS.length);
        const x = shift + (i + (k + 0.6) / (count + 0.2)) * bay;
        if (Math.abs(x) > halfX + 0.5) continue;
        // One of them froze in a strong wind
        const frozen = k === wrap(i + j, count) && wrap(i + j * 2, 2) === 0;
        const yarn = yarnOf(serial + Math.floor(colour * 2), Math.floor(second * 5));
        const y = sag(x);
        const draw = (p: Pen) => {
          mitten(p, frozen ? { base: lerpColor(yarn.base, snow, 0.45), mark: lerpColor(yarn.mark, snow, 0.25), cuff: lerpColor(yarn.cuff, snow, 0.5) } : yarn, wrap(serial * 3, CHARTS.length), plain > knitPattern, side < 0.5 ? 1 : -1);
          if (frozen) {
            for (const [dx, long] of [[-0.28, 0.16], [-0.16, 0.26], [-0.03, 0.15], [0.1, 0.3], [0.24, 0.18]]) p.facet(lerpColor(snow, cold, 0.3), [dx - 0.045, -0.02], [dx + 0.045, -0.02], [dx + 0.01, long]);
            p.blob(snow, [[-0.24, -0.93], [0, -1.07], [0.24, -0.93], [0.14, -0.86], [0, -0.92], [-0.13, -0.86]], 0);
          }
        };
        if (frozen) {
          pen.at(x + 0.03, y + high * 0.93, high, draw, -0.42);
          for (const s of [0, 1]) pen.arc(withAlpha(distinct(air, [pale, ink], 60), 0.7), 0.014, x - 0.36 * high, y + high * 0.2, high * (0.3 + s * 0.12), Math.PI * 1.02, Math.PI * 1.32);
        } else pen.at(x, y + high * 0.95, high, draw, (swing - 0.5) * 0.16);
        pen.box(lerpColor(wood, glow, 0.5), x - 0.017 - (frozen ? 0.1 : 0), y - 0.05, 0.034, 0.11, 0.01, 0.007);
      }
      // ── In front ──
      const y = floor + 0.15;
      const loose = (to: Pen, x: number, at: number, size: number, turn: number, serial: number, mirror = 1) => to.at(x, at, size, (p) => mitten(p, yarnOf(serial * 2 + 1, serial), wrap(serial * 5, CHARTS.length), knitPattern < 0.3, mirror), turn);
      for (let i = i0; i <= i1; i++) {
        const x = shift + (i + 0.5) * bay;
        const serial = i * 3 + j * 4;
        rolls(bayAt(i, j), 1);
        const wears = [0, 1, 2].map((k) => {
          const person = crowdAt(i, j, 10 + k);
          const [there, hat, scarf] = rolls(person, 3);
          const wear = wearOf(look, person, snow, hues);
          wear.legs = 'trousers';
          wear.sleeve = 0.95;
          wear.hat = hats[Math.floor(hat * hats.length)];
          return { wear, there, scarf: hues[Math.floor(scarf * hues.length)] };
        });
        const stand = (k: number, dx: number, size: number, pose: Pose, mirror = false, held?: Extras['held']) => {
          const { wear, scarf } = wears[k];
          wear.child = size < 0.5;
          const warm = (p: Pen) => p.ball(scarf, 0, 0, 0.044);
          pen.disc(shade, x + dx, y + 0.01, size * 0.22, 0.026);
          pen.at(x + dx, y, size, (p) => drawPerson(p, wear, pose, { chest: coat(wear, scarf), held: held ?? [warm, warm] }), 0, mirror, 0.02);
        };
        const basket = (dx: number, w: number) => {
          for (const [k, turn] of [-0.5, 0.1, 0.55].entries()) loose(pen, x + dx + (k - 1) * w * 0.3, y - 0.1, 0.36, turn, serial + k + 1, k - 1 || 1);
          pen.poly(lerpColor(wood, glow, 0.42), [[x + dx - w / 2, y - 0.24], [x + dx + w / 2, y - 0.24], [x + dx + w * 0.42, y], [x + dx - w * 0.42, y]]);
          for (let r = 0; r < 3; r++) for (let c = 0; c < 7; c++) if ((r + c) % 2) pen.flat(wood, x + dx - w * 0.42 + (c / 7) * w * 0.84, y - 0.205 + r * 0.068, w * 0.115, 0.05, 0.012);
          pen.limb(lerpColor(wood, glow, 0.42), [[x + dx - w / 2 - 0.01, y - 0.245], [x + dx + w / 2 + 0.01, y - 0.245]], [0.02, 0.02]);
        };
        const scene = wrap(i + j * 2 + Math.floor(firstScene * 6), 6);
        if (scene === 0) {
          // She knits faster than people buy
          const { wear, scarf } = wears[0];
          Object.assign(wear, { hair: distinct(wear.skin, [lerpColor(ink, pale, 0.76), pale], 40), style: 2, hat: 'none', legs: 'skirt' });
          pen.disc(shade, x - 0.3, y + 0.01, 0.24, 0.03);
          pen.arc(wood, 0.03, x - 0.32, y - 0.42, 0.42, Math.PI * 0.26, Math.PI * 0.76);
          for (const dx of [-0.44, -0.16]) pen.line(wood, 0.026, [x + dx, y - 0.2], [x + dx, y - 0.02]);
          pen.limb(wood, [[x - 0.44, y - 0.2], [x - 0.54, y - 0.62]], [0.022, 0.018]);
          pen.box(wood, x - 0.48, y - 0.23, 0.36, 0.045, 0.02);
          pen.at(x - 0.32, y, 0.66, (p) => {
            drawPerson(p, wear, WINTER.knit, { chest: (c) => c.limb(scarf, [[-0.09, 0.06], [0, 0.12], [0.09, 0.06]], [0.05, 0.06, 0.05]) });
            for (const s of [-1, 1]) p.line(pale, 0.016, [0.18, -0.4], [0.18 + s * 0.12, -0.56]);
          }, 0, false, 0.02);
          loose(pen, x - 0.16, y - 0.12, 0.26, 0.16, serial + 4);
          for (const a of [0, 1, 2]) pen.arc(distinct(air, [ink, pale], 60), 0.01, x - 0.18, y - 0.4, 0.13 + a * 0.035, -0.9, -0.2);
          // Already a mountain
          for (const [k, [dx, up, turn]] of ([[0.06, 0, -1.3], [0.62, 0, 1.2], [0.2, 0.02, -0.5], [0.5, 0.02, 0.5], [0.35, 0.12, 0.05]] as const).entries()) loose(pen, x + dx, y - up - (Math.abs(turn) > 1 ? 0.13 : 0), 0.42, turn, serial + k + 6, k % 2 ? 1 : -1);
        } else if (scene === 1) {
          // Four thumbs
          pen.disc(shade, x - 0.08, y + 0.02, 0.4, 0.045);
          const skin = single ? look.brights[2] : lerpColor(near(look, 130, 0.5), pale, 0.22);
          pen.at(x - 0.08, y, 1.02, (p) => troll(p, single ? look.brights[1] : lerpColor(near(look, 26, 0.36), ink, 0.1), skin, (q) => q.at(0, -0.12, 0.5, (m) => mitten(m, yarnOf(serial + 1, 0), wrap(serial, CHARTS.length), knitPattern < 0.3, 1, [[-0.3, 1], [-0.62, 1], [-0.3, -1], [-0.62, -1]]))), 0, false, 0.014);
          if (wears[1].there < market) stand(1, 0.5, 0.44, WINTER.show, true);
        } else if (scene === 2) {
          // The largest is taken
          pen.disc(shade, x, y + 0.01, 0.62, 0.05);
          const fur = single ? look.brights[0] : lerpColor(near(look, 30, 0.58), pale, 0.12);
          pen.at(x + 0.42, y - 0.18, 1, (p) => {
            p.limb(fur, [[-0.1, 0.02], [0.08, 0.13], [0.2, 0.14]], [0.06, 0.045, 0.04]);
            for (const s of [-1, 1]) p.poly(fur, [[0.05 + s * 0.04, -0.12], [0.05 + s * 0.15, -0.24], [0.05 + s * 0.16, -0.05]]);
            p.ball(fur, 0.05, -0.01, 0.17, 0.145);
            for (const dx of [-0.04, 0, 0.04]) p.limb(deep(look, fur, 0.35), [[0.05 + dx, -0.145], [0.05 + dx * 0.8, -0.09]], [0.012, 0.006], 0);
            p.disc(lerpColor(fur, pale, 0.7), 0.05, 0.05, 0.08, 0.055);
            for (const s of [-1, 1]) p.arc(ink, 0.013, 0.05 + s * 0.07, -0.01, 0.028, 0.15, Math.PI - 0.15);
            p.facet(near(look, 8, 0.45), [0.032, 0.02], [0.068, 0.02], [0.05, 0.04]);
          });
          pen.at(x + 0.4, y - 0.2, 0.98, (p) => mitten(p, yarnOf(serial, 0), wrap(serial, CHARTS.length), knitPattern < 0.3, 1, [[-0.4, 1]]), -Math.PI / 2 - 0.05);
          for (const [k, r] of [0.03, 0.045, 0.06].entries()) pen.arc(distinct(air, [ink, pale], 60), 0.011, x + 0.5 + k * 0.08, y - 0.46 - k * 0.11, r, 0, TAU);
          if (wears[0].there < market) stand(0, -0.72, 0.6, WINTER.wonder);
        } else if (scene === 3) {
          // Two halves of a pair
          const raise = (mirror: number) => (p: Pen) => p.at(0, 0.05, 0.46, (q) => mitten(q, yarnOf(serial, 0), wrap(serial * 5, CHARTS.length), knitPattern < 0.3, mirror));
          stand(0, -0.36, 0.66, WINTER.show, false, [null, raise(1)]);
          stand(1, 0.36, 0.62, WINTER.show, true, [null, raise(1)]);
          for (const [dx, up, r] of [[0, 1.0, 0.055], [-0.09, 0.89, 0.03], [0.1, 0.9, 0.035]]) pen.at(x + dx, y - up + 0.25, r, (p) => p.form(near(look, 4, 0.46), (c) => {
            c.moveTo(0, 0.9);
            c.bezierCurveTo(-1.7, -0.3, -0.8, -1.3, 0, -0.45);
            c.bezierCurveTo(0.8, -1.3, 1.7, -0.3, 0, 0.9);
          }, 0.16));
        } else if (scene === 4) {
          basket(-0.36, 0.52);
          basket(0.3, 0.52);
          if (wears[0].there < market) stand(0, -0.02, 0.66, WINTER.wonder);
          if (wears[1].there < market) stand(1, 0.68, 0.44, WINTER.reach, true);
        } else {
          // A snowman has found one, a child looks for the other
          pen.disc(shade, x + 0.2, y + 0.02, 0.27, 0.035);
          for (const s of [-1, 1]) pen.limb(wood, [[x + 0.2 + s * 0.13, y - 0.44], [x + 0.2 + s * 0.34, y - 0.62]], [0.013, 0.011]);
          loose(pen, x + 0.54, y - 0.54, 0.34, 0.35, serial + 2);
          for (const [up, r] of [[0.19, 0.22], [0.47, 0.16], [0.7, 0.115]]) pen.ball(snow, x + 0.2, y - up, r, r * 0.94, 0, 0.012);
          for (const s of [-1, 1]) pen.disc(ink, x + 0.2 + s * 0.04, y - 0.73, 0.013);
          pen.poly(near(look, 24, 0.55), [[x + 0.2, y - 0.715], [x + 0.2, y - 0.675], [x + 0.06, y - 0.68]]);
          for (const up of [0.4, 0.48, 0.55]) pen.disc(ink, x + 0.2, y - up, 0.013);
          pen.limb(hues[wrap(serial, hues.length)], [[x + 0.09, y - 0.61], [x + 0.2, y - 0.585], [x + 0.31, y - 0.61]], [0.03, 0.033, 0.03]);
          pen.box(ink, x + 0.1, y - 0.98, 0.2, 0.18, 0.015);
          pen.box(ink, x + 0.04, y - 0.815, 0.32, 0.03, 0.015);
          if (wears[0].there < market) stand(0, -0.24, 0.46, WINTER.show);
          if (wears[1].there < market) stand(1, -0.6, 0.64, WINTER.walk);
        }
      }
      // Snow falls in front of all of them
      const flake = (color: string, dx: number, r: number) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = i0; i <= i1; i++) for (let k = 0; k < 26; k++) {
          const [x, at] = [shift + (i + fract(k * 0.618 + j * 0.3 + dx)) * bay, top + 0.02 + (k / 26) * 1.5];
          ctx.moveTo(x + r, at);
          ctx.arc(x, at, r * (0.7 + (k % 3) * 0.3), 0, TAU);
        }
        ctx.fill();
      };
      flake(snow, 0, 0.012);
    }
    ctx.restore();
  },
};
