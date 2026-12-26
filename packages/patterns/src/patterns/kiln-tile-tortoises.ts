import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tortoiseSize', label: 'Tortoise Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glazes', label: 'Glazes (plain to rich)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'workshop', label: 'Workshop', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}
// ── Animals on two legs, one unit tall, standing on y = 0 ─────────

type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';
interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}
const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};
/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  const base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
}
/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
}
/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};
/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}
interface Gear {
  /** Cloth on the body */
  top?: string;
  /** Ornament on the cloth */
  cloth?: number;
  trim?: string;
  apron?: string;
  scarf?: string;
  hat?: Hat;
  hatColor?: string;
  glasses?: string;
}
interface BeastPose {
  hands: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  feet?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  turn?: number;
  nod?: number;
  mood?: Mood;
  /** Shown before everything, about the hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tail?: boolean;
}
/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}
function drawBeast(pen: Pen, coat: Coat, pose: BeastPose, gear: Gear = {}) {
  const { look, pixel } = pen;
  const { kind, base, mark, muzzle } = coat;
  const { hands, hip = [0, -0.2], neck = [0, -0.58], feet = [[-0.09, 0], [0.09, 0]], arms, legs, turn = 0, nod = 0, mood = 'smile', held, tail = true } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const bird = kind === 'penguin' || kind === 'duck' || kind === 'owl';
  if (tail) {
    const side = turn > 0 ? -1 : 1;
    const start = at(1, side * 0.1);
    const end = (x: number, y: number): Dot => [start[0] + side * x, start[1] + y];
    if (kind === 'beaver') {
      pen.at(...start, 1, (t) => {
        const flat: Dot[] = [[-0.02, -0.04], [0.14, -0.07], [0.3, -0.04], [0.36, 0.04], [0.3, 0.13], [0.14, 0.13], [-0.02, 0.05]];
        t.blob(deep(look, base, 0.35), flat);
        if (pixel > 40) t.clip((c) => traceSmooth(c, flat), () => {
          for (let i = 0; i < 9; i++) for (const s of [-1, 1]) t.line(withAlpha(look.pale, 0.35), 0.008, [i * 0.06 - 0.1, -0.1], [i * 0.06 - 0.1 + s * 0.2, 0.16]);
        });
      }, 0, side < 0);
    } else if (kind === 'fox' || kind === 'raccoon') {
      pen.limb(base, [start, end(0.18, 0.02), end(0.28, -0.16), end(0.22, -0.32)], [0.04, 0.08, 0.1, 0.02]);
      pen.limb(kind === 'fox' ? muzzle : mark, [end(0.28, -0.19), end(0.22, -0.32)], [0.085, 0.02], 0);
    } else if (kind === 'kangaroo' || kind === 'otter') pen.limb(base, [start, end(0.16, 0.12), end(0.38, 0.16)], [0.09, 0.06, 0.02]);
    else if (kind === 'cat' || kind === 'lion' || kind === 'monkey' || kind === 'mouse' || kind === 'dog') {
      const w = kind === 'mouse' ? 0.014 : 0.026;
      pen.limb(kind === 'mouse' ? coat.inner : base, [start, end(0.16, 0.04), end(0.24, -0.12), end(0.16, -0.24)], [w, w, w, w * 0.7]);
      if (kind === 'lion') pen.ball(mark, ...end(0.16, -0.25), 0.05);
    }
  }
  const leg = (i: 0 | 1) => {
    const start = at(0.96, (i ? 1 : -1) * 0.085);
    const knee = bent(start, feet[i], 0.13, 0.13, i ? 1 : -1, legs?.[i]);
    const tone = bird ? distinct(base, [near(look, 34, 0.62), look.ink], 50) : base;
    pen.limb(tone, [start, knee, feet[i]], bird ? [0.03, 0.026, 0.024] : [0.075, 0.066, 0.05]);
    pen.ball(bird ? tone : kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : muzzle, feet[i][0] + (turn > 0 ? 0.03 : turn < 0 ? -0.03 : (i ? 1 : -1) * 0.02), feet[i][1] - 0.028, 0.078, 0.036);
  };
  leg(0);
  leg(1);
  const body = [at(-0.06, 0), at(0.02, 0.09), at(0.35, 0.145), at(0.78, 0.19), at(1.08, 0.15), at(1.2, 0), at(1.08, -0.15), at(0.78, -0.19), at(0.35, -0.145), at(0.02, -0.09)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  pen.form(kind === 'hedgehog' ? mark : base, shape);
  pen.clip(shape, () => {
    pen.at(neck[0], neck[1], 1, (b) => {
      b.disc(muzzle, turn * 0.04, spine * 0.72, 0.13, spine * 0.52);
      if (gear.top) {
        b.flat(gear.top, -0.3, -0.1, 0.6, spine * 1.02 + 0.1);
        if (gear.cloth !== undefined && pixel > 30) ornament(b, gear.cloth, gear.trim ?? look.pale, gear.trim ?? look.pale, [-0.24, 0, 0.24, spine], 0.075);
        b.line(deep(look, gear.top, 0.5), 0.014, [-0.3, spine * 1.02], [0.3, spine * 1.02]);
      }
      if (gear.apron) {
        b.form(gear.apron, (c) => {
          c.moveTo(turn * 0.05 - 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.1, spine * 0.5);
          c.lineTo(0.2, spine * 0.56);
          c.lineTo(0.17, spine * 1.12);
          c.lineTo(-0.17, spine * 1.12);
          c.lineTo(-0.2, spine * 0.56);
          c.lineTo(turn * 0.05 - 0.1, spine * 0.5);
          c.closePath();
        });
        b.line(deep(look, gear.apron, 0.5), 0.014, [turn * 0.05 - 0.07, spine * 0.72], [turn * 0.05 - 0.05, spine * 0.86], [turn * 0.05 + 0.05, spine * 0.86], [turn * 0.05 + 0.07, spine * 0.72]);
      }
    }, axis);
  });
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.17, neck[1] - Math.cos(lean) * 0.17, 0.205, (head) => {
    beastHead(head, coat, mood, turn);
    if (gear.glasses) spectacles(head, gear.glasses, turn * 0.3, kind === 'frog' ? -0.74 : -0.08);
    if (gear.hat && gear.hat !== 'none') head.at(0, kind === 'frog' ? -0.5 : -0.12, 1, (h) => drawHat(h, gear.hat as Hat, gear.hatColor ?? look.pale, true));
  }, lean, false, 0.13);
  if (gear.scarf) {
    pen.limb(gear.scarf, [at(0.02, -0.12), at(0.1, 0), at(0.02, 0.12)], [0.035, 0.042, 0.035]);
    pen.limb(gear.scarf, [at(0.08, 0.06), at(0.42, 0.1)], [0.034, 0.04]);
  }
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.12);
    const joint = bent(start, hands[i], 0.16, 0.15, i ? 1 : -1, arms?.[i]);
    pen.limb(base, [start, joint, hands[i]], bird ? [0.05, 0.06, 0.02] : [0.05, 0.044, 0.04]);
    if (gear.top) pen.limb(gear.top, [start, joint], [0.058, 0.052]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    if (!bird) pen.ball(kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : base, ...hands[i], 0.043);
  }
}
// ── A snail that glides to the right on y = 0, about one unit long ─────────

function drawSnail(pen: Pen, skin: string, shell: string, mark: string, style: number, mood: Mood = 'smile', look2 = 0) {
  const { look } = pen;
  const line = distinct(skin, [look.ink, look.pale], 90);
  for (const [x, k] of [[0.36, -0.06], [0.44, 0.08]] as const) {
    pen.limb(skin, [[x, -0.36], [x + k * 0.5, -0.5], [x + k + 0.02, -0.6]], [0.026, 0.02, 0.018]);
    pen.ball(skin, x + k + 0.02, -0.61, 0.036);
    pen.disc(line, x + k + 0.03, -0.615, 0.018);
  }
  pen.blob(skin, [[-0.58, 0], [-0.4, -0.07], [-0.1, -0.13], [0.14, -0.16], [0.27, -0.36], [0.4, -0.43], [0.53, -0.34], [0.5, -0.16], [0.38, 0], [0, 0.005]]);
  pen.at(-0.1, -0.31, 0.29, (s) => snailShell(s, shell, mark, style), look2);
  if (mood === 'sleep' || mood === 'shut' || mood === 'laugh') pen.arc(line, 0.016, 0.44, -0.29, 0.03, Math.PI, TAU);
  pen.arc(line, 0.016, 0.455, -0.265, 0.045, 0.15, 2.2);
  pen.disc(withAlpha(near(look, 5, 0.6), 0.6), 0.38, -0.24, 0.026, 0.02);
}
/** A round shell with a radius of one and nine kinds of marks */
function snailShell(pen: Pen, shell: string, mark: string, style: number) {
  const { look } = pen;
  const rim = deep(look, shell, 0.72);
  const spiral = (width: number, color: string, shift = 0) => pen.stroke(color, width, (c) => {
    for (let i = 0; i <= 44; i++) c.lineTo(...polar(0.94 * (1 - i / 47), 0.9 + (i / 44) * TAU * 2.1 + shift, 0.02, 0.02));
  });
  pen.ball(shell, 0, 0, 1, 1, 0, 0.11);
  pen.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
    const way = wrap(style, 9);
    if (way === 0) spiral(0.2, mark);
    else if (way === 1) for (let i = 0; i < 12; i++) pen.limb(mark, [polar(0.15, (i / 12) * TAU), polar(0.6, (i / 12) * TAU + 0.25), polar(1.05, (i / 12) * TAU + 0.35)], [0.02, 0.07, 0.13], 0);
    else if (way === 2) for (let i = 0; i < 9; i++) pen.disc(mark, ...polar(0.72, (i / 9) * TAU), 0.14);
    else if (way === 3) for (const r of [0.86, 0.5]) pen.stroke(mark, 0.12, (c) => {
      for (let i = 0; i <= 28; i++) c.lineTo(...polar(r + (i % 2 ? 0.1 : -0.1), (i / 28) * TAU));
    });
    else if (way === 4) for (let i = 0; i < 8; i++) pen.facet(mark, [0, 0], polar(1.2, (i / 8) * TAU), polar(1.2, ((i + 0.5) / 8) * TAU));
    else if (way === 5) for (let i = 0; i < 7; i++) {
      const [x, y] = polar(0.68, (i / 7) * TAU);
      for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.13, (k / 5) * TAU, x, y), 0.08);
    }
    else if (way === 6) for (const r of [0.96, 0.66, 0.36]) pen.arc(mark, 0.13, 0, 0, r, 0, TAU);
    else if (way === 7) ornament(pen, 4, mark, mark, [-1, -1, 1, 1], 0.3);
    else ornament(pen, 7, mark, mark, [-1, -1, 1, 1], 0.42);
    if (way) spiral(0.075, rim);
    pen.arc(withAlpha(look.pale, 0.5), 0.09, 0, 0, 0.8, Math.PI * 1.05, Math.PI * 1.45);
  });
}
// ── Small things, held in a hand at the origin ─────────

const brushProp = (color: string, long = 0.3, turn = 0.5) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.limb(near(p.look, 32, 0.6), [[0, 0.1], [0, -long * 0.7]], [0.014, 0.014], 0.012);
  p.box(lerpColor(p.look.ink, p.look.pale, 0.6), -0.024, -long * 0.8, 0.048, 0.05, 0, 0.01);
  p.blob(color, [[-0.03, -long * 0.8], [0.03, -long * 0.8], [0.034, -long], [0.008, -long * 1.22], [-0.03, -long * 1.02]], 0.012);
}, turn);
const cupProp = (color: string) => (pen: Pen) => {
  pen.arc(deep(pen.look, color, 0.4), 0.018, 0.05, -0.03, 0.032, -1.5, 1.5);
  pen.form(color, (c) => {
    c.moveTo(-0.055, -0.08);
    c.lineTo(0.055, -0.08);
    c.quadraticCurveTo(0.05, 0.02, 0, 0.02);
    c.quadraticCurveTo(-0.05, 0.02, -0.055, -0.08);
  }, 0.014);
  for (const x of [-0.02, 0.02]) pen.curve(withAlpha(pen.look.pale, 0.7), 0.012, [[x, -0.11], [x + 0.015, -0.14], [x - 0.01, -0.17], [x + 0.005, -0.2]]);
};
/** A bucket or a pot of paint that stands on y = 0 */
function paintPot(pen: Pen, color: string, paint: string, size = 0.12) {
  pen.at(0, 0, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.8, -1.4);
      c.lineTo(0.8, -1.4);
      c.lineTo(0.62, 0);
      c.lineTo(-0.62, 0);
      c.closePath();
    }, 0.12);
    p.ball(paint, 0, -1.4, 0.8, 0.24, 0, 0.12);
    p.limb(paint, [[-0.4, -1.3], [-0.4, -0.8]], [0.13, 0.12], 0);
    p.limb(paint, [[-0.1, -1.25], [-0.1, -1]], [0.11, 0.1], 0);
  });
}
/** Two rails with rungs from the foot (0, 0) up to (0, -height) */
function ladder(pen: Pen, color: string, height: number, wide = 0.2) {
  for (let y = 0.1; y < height - 0.03; y += 0.13) pen.line(deep(pen.look, color, 0.35), 0.03, [-wide / 2, -y], [wide / 2, -y]);
  for (const s of [-1, 1]) pen.limb(color, [[(s * wide) / 2, 0], [(s * wide) / 2, -height]], [0.018, 0.018], 0.012);
}
const shade = (pen: Pen, x: number, y: number, rx: number, ry: number, strength = 0.22) => pen.disc(withAlpha(pen.look.night ? lerpColor(pen.look.ink, '#000000', 0.4) : pen.look.ink, strength), x, y, rx, ry);

// ── Shells. The dome is a map from (u, v) to the picture: u from -1 to 1 around it, v from 0 to 1 up. ─────────

type Dome = (u: number, v: number) => Dot;
const domeOf = (rx: number, ry: number): Dome => (u, v) => {
  const [a, b] = [(u * Math.PI) / 2, (v * Math.PI) / 2];
  return [Math.sin(a) * rx * Math.cos(b * 0.98), -Math.sin(b) * ry + 0.075 * Math.cos(a) * Math.cos(b)];
};
const DESIGNS = ['flowers', 'kitchen', 'checks', 'waves', 'halves', 'stars', 'scales', 'rings', 'leaves', 'chevrons', 'gold', 'suns', 'plain'] as const;
type Design = (typeof DESIGNS)[number];
/** One glazed tile between two u and two v. `on` places points of the tile, from -1 to 1. */
function tile(pen: Pen, on: (x: number, y: number) => Dot, design: Design, odd: number, [ground, first, second, third]: readonly string[]) {
  const face = (color: string, ...points: Dot[]) => pen.facet(color, ...points.map(([x, y]) => on(x, y)));
  const round = (color: string, x: number, y: number, r: number, count = 9) => face(color, ...Array.from({ length: count }, (_, i): Dot => polar(r, (i / count) * TAU, x, y)));
  const swap = odd % 2 > 0;
  face(design === 'checks' ? (swap ? first : ground) : design === 'kitchen' ? (odd % 7 === 3 ? first : ground) : design === 'gold' ? (odd % 3 ? ground : third) : swap && design !== 'scales' ? third : ground, [-0.9, -0.88], [0, -0.9], [0.9, -0.88], [0.9, 0.88], [0, 0.9], [-0.9, 0.88]);
  if (pen.pixel < 60) {
    if (design !== 'plain' && design !== 'kitchen') round(first, 0, 0, 0.5, 6);
    return;
  }
  if (design === 'flowers') {
    for (let k = 0; k < 6; k++) round(swap ? second : first, ...polar(0.46, (k / 6) * TAU), 0.27, 7);
    round(swap ? first : second, 0, 0, 0.24, 7);
  } else if (design === 'kitchen') face(withAlpha(pen.look.pale, 0.6), [-0.72, -0.72], [0.1, -0.72], [-0.72, 0.1]);
  else if (design === 'checks') face(swap ? ground : first, [0, -0.55], [0.55, 0], [0, 0.55], [-0.55, 0]);
  else if (design === 'waves') for (const y of [-0.45, 0.1, 0.65]) face(y < 0 ? second : first, [-0.9, y], [-0.45, y - 0.3], [0, y], [0.45, y - 0.3], [0.9, y], [0.9, y + 0.25], [0.45, y - 0.05], [0, y + 0.25], [-0.45, y - 0.05], [-0.9, y + 0.25]);
  else if (design === 'halves') face(first, ...(swap ? [[-0.9, -0.88], [0.9, -0.88], [-0.9, 0.88]] : [[-0.9, -0.88], [0.9, -0.88], [0.9, 0.88]]) as Dot[]);
  else if (design === 'stars') {
    face(first, ...Array.from({ length: 16 }, (_, k): Dot => polar(k % 2 ? 0.42 : 0.84, (k / 16) * TAU)));
    round(second, 0, 0, 0.26, 7);
  } else if (design === 'scales') {
    round(swap ? first : second, 0, -0.1, 0.94, 12);
    round(ground, 0, -0.34, 0.52, 9);
    round(third, 0, -0.42, 0.26, 7);
  } else if (design === 'rings') {
    round(first, 0, 0, 0.78, 12);
    round(second, 0, 0, 0.52, 10);
    round(ground, 0, 0, 0.26, 7);
  } else if (design === 'leaves') for (const s of [-1, 1]) {
    face(s < 0 ? first : second, [s * 0.05, 0.75], [s * 0.7, 0.35], [s * 0.72, -0.2], [s * 0.3, 0.05]);
    face(s < 0 ? second : first, [0, 0.1], [s * 0.4, -0.3], [s * 0.05, -0.8]);
  } else if (design === 'chevrons') for (const y of [-0.55, 0.2]) face(y < 0 ? first : second, [-0.9, y], [0, y + 0.5], [0.9, y], [0.9, y + 0.32], [0, y + 0.82], [-0.9, y + 0.32]);
  else if (design === 'gold') {
    face(second, [0, -0.6], [0.4, 0], [0, 0.6], [-0.4, 0]);
    round(first, 0, 0, 0.18, 6);
  } else if (design === 'suns') {
    face(second, ...Array.from({ length: 20 }, (_, k): Dot => polar(k % 2 ? 0.5 : 0.86, (k / 20) * TAU)));
    round(first, 0, 0, 0.4, 9);
  }
}
function shell(pen: Pen, design: Design, glazes: readonly string[], shift: number) {
  const { look } = pen;
  const [rx, ry] = [0.47, 0.5];
  const dome = domeOf(rx, ry);
  const outline = (c: Ctx) => {
    for (let i = 0; i <= 24; i++) c.lineTo(...dome(0, 0).map((_, k) => (k ? -Math.sin((i / 24) * Math.PI) * ry : -Math.cos((i / 24) * Math.PI) * rx)) as [number, number]);
    for (let i = 0; i <= 16; i++) c.lineTo(...dome(1 - i / 8, 0));
    c.closePath();
  };
  const joint = distinct(glazes[0], [deep(look, glazes[0], 0.55), look.ink, look.pale], 60);
  pen.form(joint, outline, 0.03);
  pen.clip(outline, () => {
    const [cols, rows] = design === 'scales' ? [9, 6] : design === 'kitchen' ? [8, 6] : [7, 4];
    for (let j = rows - 1; j >= 0; j--) for (let i = -1; i <= cols; i++) {
      const stagger = design === 'scales' || design === 'kitchen' ? (j % 2) / 2 : 0;
      const [u0, u1] = [((i + stagger) / cols) * 2 - 1, ((i + 1 + stagger) / cols) * 2 - 1];
      if (u1 <= -0.99 || u0 >= 0.99) continue;
      const on = (x: number, y: number) => dome(Math.max(-1, Math.min(1, mix(u0, u1, (x + 1) / 2))), Math.max(0, mix(j / rows, (j + 1) / rows, (1 - y) / 2)));
      tile(pen, on, design, wrap(i + j + shift, 42), glazes);
    }
    // Shadow on the low side, light spots on the glaze
    pen.form(withAlpha(look.ink, 0.2), (c) => {
      c.moveTo(-rx, 0.1);
      c.quadraticCurveTo(rx * 0.55, 0.02, rx * 0.62, -ry);
      c.lineTo(rx * 1.2, -ry);
      c.lineTo(rx * 1.2, 0.2);
      c.closePath();
    }, 0);
  });
  pen.stroke(withAlpha(look.pale, 0.85), 0.03, (c) => {
    for (let i = 0; i <= 8; i++) c.lineTo(...dome(-0.62 + i * 0.035, 0.42 + i * 0.04));
  });
  pen.disc(withAlpha(look.pale, 0.85), ...dome(-0.2, 0.83), 0.026, 0.017);
  // The rim of the shell
  const rim = Array.from({ length: 13 }, (_, i) => dome(i / 6 - 1, 0));
  pen.limb(glazes[1], rim, [0.02, ...Array(11).fill(0.036), 0.02]);
  if (pen.pixel > 70) for (let i = 1; i < 12; i++) pen.disc(glazes[2], ...rim[i], 0.014);
}
interface Tortoise {
  skin: string;
  design: Design;
  glazes: readonly string[];
  mood: Mood;
  shift: number;
  old?: boolean;
  /** Turn of the head */
  nod?: number;
  bare?: boolean;
}
/** About 1.35 units long, looks to the right, stands on y = 0 */
function drawTortoise(pen: Pen, { skin, design, glazes, mood, shift, old, nod = 0, bare }: Tortoise) {
  const { look } = pen;
  const spot = deep(look, skin, 0.32);
  const line = distinct(skin, [look.ink, look.pale], 90);
  const leg = (x: number, far: boolean) => {
    pen.limb(far ? deep(look, skin, 0.22) : skin, [[x, -0.24], [x + 0.02, -0.12], [x + 0.03, -0.05]], [0.09, 0.08, 0.082]);
    if (!far && pen.pixel > 60) for (const k of [-0.03, 0.03, 0.09]) pen.disc(look.pale, x + k, -0.012, 0.016, 0.014);
    if (!far) for (const [a, b] of [[-0.02, -0.14], [0.05, -0.1], [0, -0.07]]) pen.disc(spot, x + a, b, 0.018, 0.014);
  };
  shade(pen, 0.05, 0.01, 0.66, 0.06);
  pen.limb(skin, [[-0.44, -0.2], [-0.56, -0.15], [-0.62, -0.1]], [0.05, 0.03, 0.008]);
  leg(-0.2, true);
  leg(0.34, true);
  // Neck and head
  pen.limb(skin, [[0.3, -0.24], [0.5, -0.3], [0.6, -0.46]], [0.11, 0.09, 0.08]);
  for (const [x, y] of [[0.46, -0.24], [0.52, -0.31]]) pen.arc(spot, 0.014, x, y, 0.06, -0.6, 1);
  pen.at(0.66, -0.55, 0.155, (head) => {
    head.blob(skin, [[-0.95, 0.1], [-0.7, -0.75], [0.1, -1], [0.85, -0.6], [1.12, 0.05], [0.85, 0.6], [0.1, 0.78], [-0.6, 0.72]]);
    for (const [x, y, r] of [[-0.55, -0.35, 0.14], [-0.2, -0.68, 0.12], [-0.62, 0.05, 0.09]]) head.disc(spot, x, y, r);
    const eye = (x: number) => {
      if (mood === 'smile' || mood === 'open') {
        head.disc(line, x, -0.2, 0.15, 0.2);
        head.disc(distinct(line, [look.pale, look.ink], 90), x - 0.05, -0.27, 0.06);
      } else head.arc(line, 0.12, x, mood === 'sleep' ? -0.28 : -0.1, 0.18, mood === 'sleep' ? 0.1 : Math.PI, mood === 'sleep' ? Math.PI - 0.1 : TAU);
    };
    eye(0.12);
    eye(0.74);
    head.disc(withAlpha(near(look, 5, 0.6), 0.5), 0.05, 0.2, 0.2, 0.13);
    if (mood === 'open') head.disc(line, 0.74, 0.32, 0.14, 0.18);
    else head.curve(line, 0.1, [[0.2, 0.32], [0.55, 0.46], [0.95, 0.2]]);
    if (old) {
      const hair = distinct(skin, [look.pale, look.ink], 60);
      head.blob(hair, [[0.1, 0.5], [0.95, 0.42], [0.95, 0.95], [0.6, 1.6], [0.3, 1.1]]);
      for (const x of [0.12, 0.74]) head.arc(look.ink, 0.08, x, -0.2, 0.28, 0, TAU);
    }
  }, nod, false, 0.17);
  if (bare) {
    // Without a shell: a striped vest
    const vest = (c: Ctx) => traceSmooth(c, [[-0.46, -0.2], [-0.36, -0.4], [0, -0.46], [0.34, -0.38], [0.4, -0.18], [0, -0.1]]);
    pen.form(look.pale, vest);
    pen.clip(vest, () => {
      for (let i = 0; i < 9; i++) pen.flat(glazes[1], -0.46 + i * 0.105, -0.5, 0.05, 0.5);
    });
  }
  leg(-0.32, false);
  leg(0.22, false);
  if (!bare) pen.at(-0.03, -0.17, 1, (p) => shell(p, design, glazes, shift));
}
// ── The workshop ─────────

interface Shop {
  look: Look;
  own: number[];
  rand: Rand;
  floor: string;
  wood: string;
  busy: boolean;
  tortoise: Tortoise;
  spare: readonly string[];
}
const KINDS: readonly Kind[] = ['mouse', 'cat', 'rabbit', 'fox', 'bear', 'pig', 'dog', 'raccoon', 'hedgehog', 'frog'];
/** A maker who stands on y = 0, a person or an animal, 0.62 units tall */
function maker(pen: Pen, shop: Shop, x: number, y: number, which: number, hands: readonly [Dot, Dot], held: BeastPose['held'], side: 1 | -1, size = 0.66) {
  const { look, rand, floor, own } = shop;
  const stream = forkRand(rand);
  const wear = wearOf(look, stream, floor);
  const kind = pick(KINDS, own[which % own.length]);
  pen.at(x, y, size, (p) => {
    shade(p, 0, 0, 0.2, 0.035);
    if (wrap(Math.floor(own[(which + 1) % own.length] * 7), 2)) drawPerson(p, { ...wear, hat: pick(['cap', 'scarf', 'band', 'none', 'straw'] as const, own[2]) }, { hip: [0, -0.46], neck: [0.02, -0.78], hands, feet: [[-0.1, 0], [0.09, 0]], mood: 'smile' }, { held, chest: (c) => {
      c.box(look.pale, -0.055, 0.1, 0.12, 0.3, 0.02, 0.012);
      c.disc(shop.tortoise.glazes[1], 0.02, 0.2, 0.018);
    } });
    else drawBeast(p, coatOf(look, kind, floor), { hands: [[hands[0][0], hands[0][1] + 0.12], [hands[1][0], hands[1][1] + 0.12]], turn: 0.7, held }, { apron: distinct(floor, [pick(look.brights, own[3]), look.pale], 70) });
  }, 0, side < 0, 0.024);
}
/** A shelf with stacks of tiles; stands on y = 0 */
function rack(pen: Pen, shop: Shop, x: number, y: number, w: number, h: number, dense: number) {
  const { look, wood, spare } = shop;
  pen.at(x, y, 1, (p) => {
    shade(p, 0, 0, w * 0.62, 0.05);
    p.box(deep(look, wood, 0.55), -w / 2, -h, w, h, 0.01);
    const rows = Math.round(h / 0.23);
    for (let j = 0; j < rows; j++) {
      const base = -((j * h) / rows) - 0.03;
      const count = Math.floor(w / 0.17);
      for (let i = 0; i < count; i++) {
        const [cx, k] = [-w / 2 + ((i + 0.5) * w) / count, wrap(i * 3 + j * 5 + Math.floor(dense * 9), 7)];
        const color = spare[k % spare.length];
        if (k < 4) {
          p.box(color, cx - 0.062, base - 0.13, 0.124, 0.13, 0.012, 0.014);
          const other = distinct(color, [spare[(k + 1) % spare.length], look.pale, look.ink], 70);
          if (k % 2) p.facet(other, [cx, base - 0.115], [cx + 0.045, base - 0.065], [cx, base - 0.018], [cx - 0.045, base - 0.065]);
          else p.disc(other, cx, base - 0.065, 0.036);
        } else for (let n = 0; n < 3 + (k % 2); n++) p.box(spare[(k + n) % spare.length], cx - 0.06 + (n % 2) * 0.008, base - 0.032 * (n + 1), 0.12, 0.028, 0.005, 0.01);
      }
      p.box(wood, -w / 2 - 0.02, base, w + 0.04, 0.035, 0.008, 0.014);
    }
    for (const s of [-1, 1]) p.box(wood, s * (w / 2) - 0.02, -h - 0.02, 0.04, h + 0.02, 0.01, 0.014);
  });
}
function kiln(pen: Pen, shop: Shop) {
  const { look, floor, tortoise, spare } = shop;
  const brick = distinct(floor, [near(look, 12, 0.4), near(look, 12, 0.24), look.pale, look.ink], 60);
  const glow = near(look, 42, 0.82);
  shade(pen, 0, 0.01, 0.8, 0.07);
  pen.box(brick, 0.3, -1.12, 0.17, 0.4, 0.02);
  for (const [x, y, r] of [[0.4, -1.2, 0.06], [0.46, -1.31, 0.075]]) pen.ball(light(look, floor, 0.5), x, y, r);
  const body = (c: Ctx) => {
    c.moveTo(-0.72, 0);
    c.bezierCurveTo(-0.78, -1.12, 0.78, -1.12, 0.72, 0);
    c.closePath();
  };
  pen.form(brick, body);
  pen.clip(body, () => {
    const joint = light(look, brick, 0.3);
    for (let j = 0; j < 9; j++) {
      pen.line(joint, 0.013, [-0.8, -j * 0.105], [0.8, -j * 0.105]);
      if (pen.pixel > 60) for (let i = 0; i < 9; i++) pen.line(joint, 0.013, [-0.8 + (i + (j % 2) / 2) * 0.2, -j * 0.105], [-0.8 + (i + (j % 2) / 2) * 0.2, -(j + 1) * 0.105]);
    }
    pen.disc(withAlpha(look.ink, 0.18), 0.72, -0.2, 0.3, 0.9);
  });
  const mouth = (grow: number) => (c: Ctx) => {
    c.moveTo(-0.5 - grow, 0);
    c.lineTo(-0.5 - grow, -0.3);
    c.bezierCurveTo(-0.46 - grow, -0.86 - grow, 0.46 + grow, -0.86 - grow, 0.5 + grow, -0.3);
    c.lineTo(0.5 + grow, 0);
    c.closePath();
  };
  pen.form(light(look, brick, 0.45), mouth(0.07));
  pen.form(deep(look, near(look, 14, 0.5), 0.2), mouth(0));
  pen.clip(mouth(0), () => {
    for (const [r, by] of [[0.62, 0.35], [0.5, 0.65], [0.38, 1]] as const) pen.disc(lerpColor(near(look, 14, 0.5), glow, by), 0, -0.1, r, r * 1.05);
    for (let i = 0; i < 7; i++) {
      const x = -0.48 + i * 0.16;
      pen.blob(i % 2 ? near(look, 14, 0.5) : lerpColor(glow, look.pale, 0.4), [[x - 0.07, 0.02], [x - 0.05, -0.14], [x + 0.01, -0.26 - (i % 3) * 0.05], [x + 0.05, -0.12], [x + 0.08, 0.02]], 0);
    }
  });
  pen.at(-0.08, 0, 0.72, (p) => drawTortoise(p, { ...tortoise, mood: 'shut' }));
  // A door that stands open
  pen.at(-0.84, 0.02, 1, (p) => {
    p.poly(lerpColor(look.ink, look.pale, 0.35), [[0.1, 0], [0.1, -0.62], [-0.1, -0.56], [-0.1, 0.05]]);
    p.disc(spare[0], 0, -0.3, 0.03);
  });
}
type Story = (pen: Pen, shop: Shop) => void;
const animal = (pen: Pen, shop: Shop, change: Partial<Tortoise> = {}, x = 0, y = 0, size = 1) => pen.at(x, y, size, (p) => drawTortoise(p, { ...shop.tortoise, ...change }));
const STORIES: readonly Story[] = [
  (pen, shop) => { // Flowers, please
    if (shop.busy) maker(pen, shop, -0.72, 0.02, 0, [[0.18, -0.6], [0.32, -0.72]], [null, brushProp(shop.tortoise.glazes[1])], 1);
    animal(pen, shop, { design: 'flowers' });
    pen.at(-0.5, 0.06, 1, (p) => paintPot(p, shop.look.pale, shop.tortoise.glazes[1]));
  },
  (pen, shop) => { // A kitchen wall, with a shelf and spoons
    const { look, wood, spare } = shop;
    animal(pen, shop, { design: 'kitchen', glazes: [look.pale, spare[0], spare[1], spare[2]] });
    pen.box(wood, -0.3, -0.5, 0.52, 0.035, 0.01, 0.014);
    for (const [x, k] of [[-0.2, 0], [-0.03, 1], [0.13, 2]]) pen.at(x, -0.51, 1.1, cupProp(spare[k % spare.length]));
    for (const x of [-0.2, -0.05, 0.1]) {
      pen.line(lerpColor(look.ink, look.pale, 0.3), 0.018, [x, -0.45], [x, -0.33]);
      pen.ball(lerpColor(look.ink, look.pale, 0.45), x, -0.3, 0.032, 0.045, 0, 0.012);
    }
  },
  kiln,
  (pen, shop) => { // Gold for the very old one
    const gold = near(shop.look, 46, 0.72);
    if (shop.busy) maker(pen, shop, -0.76, 0.02, 1, [[0.2, -0.5], [0.34, -0.7]], [null, brushProp(gold)], 1);
    animal(pen, shop, { design: 'gold', old: true, mood: 'shut', glazes: [gold, shop.look.pale, deep(shop.look, gold, 0.4), light(shop.look, gold, 0.35)] });
    for (const [x, y, r] of [[-0.42, -0.72, 0.07], [0.24, -0.76, 0.055], [0.42, -0.42, 0.04]]) pen.poly(shop.look.pale, Array.from({ length: 8 }, (_, i): Dot => polar(i % 2 ? r * 0.35 : r, (i / 8) * TAU, x, y)), 0.012);
  },
  (pen, shop) => { // The snail asks what it would cost
    const { look, spare, own } = shop;
    animal(pen, shop, {}, -0.3, -0.1, 0.82);
    pen.at(0.62, 0.06, 0.52, (p) => drawSnail(p, light(look, spare[1], 0.5), lerpColor(look.ink, look.pale, 0.62), lerpColor(look.ink, look.pale, 0.42), 0, 'smile'), 0, true);
    if (shop.busy) maker(pen, shop, 0.95, -0.12, 2, [[-0.14, -0.5], [0.24, -0.62]], [null, (h) => {
      h.box(shop.wood, -0.03, -0.22, 0.26, 0.24, 0.02, 0.014);
      for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) h.disc(spare[j % spare.length], 0.015 + i * 0.046 + (i > 1 ? 0.025 : 0), -0.17 + j * 0.07, 0.02);
    }], -1);
    else pen.poly(look.pale, [[0.5 + own[4] * 0.1, -0.7], [0.9, -0.72], [0.88, -0.45], [0.52, -0.44]]);
  },
  (pen, shop) => { // Looks in the mirror
    const { look, wood } = shop;
    pen.at(1.03, 0.02, 1, (p) => {
      p.ball(wood, 0, -0.52, 0.19, 0.36, 0.06);
      p.ball(lerpColor(near(look, 200, 0.75), look.pale, 0.4), 0, -0.52, 0.145, 0.31, 0.06, 0.012);
      p.line(look.pale, 0.03, [-0.06, -0.52], [0.05, -0.7]);
      p.line(look.pale, 0.02, [-0.03, -0.42], [0.07, -0.58]);
      for (const s of [-1, 1]) p.limb(wood, [[0, -0.18], [s * 0.14, 0]], [0.025, 0.02]);
    });
    animal(pen, shop, { mood: 'laugh', nod: -0.1 }, -0.12);
  },
  (pen, shop) => { // Waits in a vest, while the shell is on the bench
    const { wood, look } = shop;
    animal(pen, shop, { bare: true, mood: 'open' }, -0.48, 0.02, 0.86);
    pen.box(wood, 0.24, -0.34, 0.98, 0.06, 0.01);
    for (const x of [0.32, 1.1]) pen.box(deep(look, wood, 0.3), x, -0.28, 0.05, 0.3, 0.01);
    pen.at(0.72, -0.4, 0.84, (p) => shell(p, shop.tortoise.design, shop.tortoise.glazes, shop.tortoise.shift));
  },
  (pen, shop) => { // Work on the roof
    const { wood } = shop;
    animal(pen, shop, { mood: 'sleep' });
    pen.at(-0.52, 0.05, 1, (p) => ladder(p, wood, 0.66, 0.17), 0.34);
    if (shop.busy) maker(pen, shop, -0.08, -0.66, 3, [[0.12, -0.28], [0.26, -0.2]], [null, brushProp(shop.tortoise.glazes[1], 0.3, 2.4)], 1, 0.56);
  },
  (pen, shop) => { // Three small ones
    animal(pen, shop, { design: 'halves', mood: 'laugh' }, 0, 0.02, 0.74);
    animal(pen, shop, { design: 'rings', glazes: shop.spare, mood: 'smile' }, -0.06, -0.47, 0.5);
    animal(pen, shop, { design: 'suns', glazes: [...shop.spare].reverse(), mood: 'open' }, -0.08, -0.8, 0.32);
  },
  (pen, shop) => { // Tiles on a barrow
    const { look, wood, spare } = shop;
    animal(pen, shop, { mood: 'shut' }, 0.34, -0.03, 0.92);
    if (shop.busy) maker(pen, shop, -1.0, 0.05, 4, [[0.24, -0.4], [0.28, -0.4]], undefined, 1);
    pen.limb(wood, [[-0.84, -0.24], [-0.34, -0.12]], [0.022, 0.022]);
    pen.poly(spare[1 % spare.length], [[-0.7, -0.3], [-0.16, -0.3], [-0.26, -0.08], [-0.6, -0.08]]);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 2 + (i % 2); j++) pen.box(spare[(i + j) % spare.length], -0.66 + i * 0.12, -0.36 - j * 0.055, 0.105, 0.05, 0.006, 0.014);
    pen.ball(lerpColor(look.ink, look.pale, 0.3), -0.24, -0.04, 0.085);
    pen.disc(look.pale, -0.24, -0.04, 0.03);
  },
  (pen, shop) => { // A polish with a cloth
    animal(pen, shop, { mood: 'shut' });
    if (shop.busy) maker(pen, shop, 0.02, 0.1, 5, [[-0.2, -0.6], [0.26, -0.72]], [null, (h) => h.blob(shop.look.pale, [[-0.08, -0.05], [0.06, -0.08], [0.1, 0.04], [0.02, 0.11], [-0.09, 0.06]], 0.014)], -1, 0.6);
  },
  (pen, shop) => { // Tea on the customer
    animal(pen, shop, { mood: 'sleep' });
    pen.at(-0.06, -0.655, 1.5, cupProp(shop.look.pale));
    if (shop.busy) pen.at(-0.86, 0.02, 0.6, (p) => drawBeast(p, coatOf(shop.look, pick(KINDS, shop.own[5]), shop.floor), { hands: [[-0.24, -0.34], [0.25, -0.5]], turn: 0.8, mood: 'laugh', held: [null, cupProp(shop.spare[0])] }, { apron: shop.look.pale, hat: 'cap', hatColor: shop.spare[0] }));
  },
];
// scheme-mode: semantic
export const kilnTileTortoises: PatternGenerator = {
  name: 'kiln-tile-tortoises',
  displayName: 'Kiln Tile Tortoises',
  description: 'Tortoises come to the tile maker for a new shell: one tries flowers, one has a kitchen wall with spoons, one is still in the kiln, a very old one gets gold, and a snail asks what it would cost.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const size = getParam(options, paramDefs, 'tortoiseSize');
    const rich = getParam(options, paramDefs, 'glazes');
    const workshop = getParam(options, paramDefs, 'workshop');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.305 * size, 58 * size);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, STORIES.length);
    const designs = deckOf(rand, DESIGNS.length - 1);
    const lean = rolls(forkRand(rand), 2);

    // Warm clay floor of large slabs
    const floor = look.single ? lerpColor(look.bg, look.night ? look.pale : look.ink, 0.12) : lerpColor(near(look, 20, look.night ? 0.26 : 0.68), look.bg, look.night ? 0.25 : 0.2);
    const wood = distinct(floor, [near(look, 30, look.night ? 0.5 : 0.34), look.pale, look.ink], 55);
    ctx.fillStyle = floor;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);
    const [cell, row] = [1.8, 1.04];
    const [sx, sy] = [lean[0] * cell, lean[1] * 0.4];
    const slab = [lerpColor(floor, look.pale, 0.12), lerpColor(floor, look.ink, 0.1)];
    for (let j = Math.floor(-hy / 0.265) - 1; j * 0.265 < hy + 0.3; j++) for (let i = Math.floor(-hx / 0.62) - 1; i * 0.62 < hx + 0.7; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * 0.62, j * 0.265 + sy];
      pen.poly(slab[place(i, j, 9)() < 0.5 ? 0 : 1], [[x, y - 0.24], [x + 0.29, y], [x, y + 0.24], [x - 0.29, y]].map(([a, b]): Dot => [a, b * 0.52]).map(([a, b]): Dot => [a, y * 0.48 + b + 0]), 0);
    }

    for (let j = Math.floor((-hy - sy) / row) - 1; j * row + sy < hy + 1.4; j++) {
      const ground = j * row + sy + 0.42;
      const shift = wrap(j, 2) * 0.5 + sx / cell;
      for (let i = Math.floor(-hx / cell - shift) - 1; (i + shift) * cell < hx + 1.2; i++) {
        const x = (i + shift) * cell;
        if (!see(x, ground - 0.4, 1.3)) continue;
        const stream = place(i, j);
        const own = rolls(stream, 10);
        const colors = distinctSet(look, floor, own);
        const design: Design = own[6] < rich ? DESIGNS[dealt(designs, i * 5 + j * 3)] : 'plain';
        const shop: Shop = {
          look, own, rand: stream, floor, wood, busy: own[7] < workshop,
          spare: colors.slice(1),
          tortoise: { skin: distinct(floor, [toned(look, near(look, [95, 60, 150][Math.floor(own[8] * 3)], 0.5), 0.45 + own[9] * 0.25), look.pale, look.ink], 60), design, glazes: colors, mood: pick(['smile', 'shut', 'laugh', 'smile'] as const, own[5]), shift: Math.floor(own[4] * 20) },
        };
        // Behind the customers: racks full of tiles
        const back = wrap(i * 2 + j * 3, 5);
        if (own[3] < workshop + 0.1) {
          if (back === 0 || back === 3) rack(pen, shop, x + cell * 0.5, ground - 0.3, back ? 0.62 : 0.46, back ? 0.5 : 0.74, own[2]);
          else if (back === 2) for (const [dx, dy, k] of [[-0.14, -0.36, 1], [0.12, -0.38, 2], [0, -0.28, 3]]) pen.at(x + cell * 0.5 + dx, ground + dy, 1.15, (p) => paintPot(p, light(look, wood, 0.4), colors[k]));
          else maker(pen, shop, x + cell * 0.5, ground - 0.3, back + 2, back === 1 ? [[0.16, -0.52], [0.26, -0.52]] : [[-0.2, -0.46], [0.24, -0.66]], [null, back === 1 ? (h) => {
            h.box(wood, -0.26, 0, 0.36, 0.04, 0.01, 0.014);
            for (let k = 0; k < 6; k++) h.box(colors[k % 5], -0.23 + (k % 3) * 0.105, -0.1 - Math.floor(k / 3) * 0.105, 0.095, 0.095, 0.01, 0.014);
          } : brushProp(colors[1])], own[2] < 0.5 ? 1 : -1, 0.7);
        }
        const story = STORIES[dealt(deck, i + j * 5)];
        pen.at(x, ground, 1, (p) => story(p, shop), 0, story !== kiln && own[1] < 0.4);
      }
    }
    ctx.restore();
  },
};
/** Four or five glazes that differ from each other and from the floor */
function distinctSet(look: Look, floor: string, own: readonly number[]): string[] {
  const start = Math.floor(own[0] * look.brights.length);
  const turn = (k: number) => look.brights[(start + k) % look.brights.length];
  const ground = own[2] < 0.62 ? look.pale : distinct(floor, [turn(0), look.pale], 70);
  const first = distinct(ground, [turn(1), turn(2), look.ink], 90);
  const second = distinct(ground, [turn(2), turn(3), first, look.ink], 80);
  return [ground, first, second === first ? lerpColor(first, look.ink, 0.35) : second, lerpColor(ground, turn(3), 0.35), turn(4)];
}
