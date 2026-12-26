import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bulge', label: 'Bulge', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'service', label: 'Service', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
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

// ── The floor ─────────

const HILLS = 3.1;
const SLANT = 0.66;
interface Floor {
  /** From the plan of the floor to the picture */
  map: (u: number, v: number) => Dot;
  /** How far the floor falls to the right there, from about -1 to 1 */
  slope: (u: number, v: number) => number;
  /** Direction to the nearest top (positive) or hollow (negative), and how strong it is there */
  pull: (u: number, v: number) => [number, number, number];
}
function floorOf(strength: number, su: number, sv: number): Floor {
  const near4 = (u: number, v: number, visit: (dx: number, dy: number, hill: number) => void) => {
    const j0 = Math.round((v - sv) / HILLS);
    for (let j = j0 - 1; j <= j0 + 1; j++) {
      const off = su + wrap(j, 2) * HILLS * 0.5;
      const i0 = Math.round((u - off) / HILLS);
      for (let i = i0 - 1; i <= i0 + 1; i++) visit(u - (i * HILLS + off), v - (j * HILLS + sv), wrap(i, 2) ? -1 : 1);
    }
  };
  return {
    map: (u, v) => {
      let [x, y, lift] = [u, v, 0];
      near4(u, v, (dx, dy, hill) => {
        const g = Math.exp(-(dx * dx + dy * dy) / 1.15);
        const by = g * (hill > 0 ? 1.05 : -0.62) * strength;
        x += dx * by;
        y += dy * by;
        lift += g * hill * 0.42 * strength;
      });
      return [x, y * SLANT - lift];
    },
    slope: (u, v) => {
      let sum = 0;
      near4(u, v, (dx, dy, hill) => { sum += hill * dx * Math.exp(-(dx * dx + dy * dy) / 1.3); });
      return Math.max(-1, Math.min(1, sum * 1.5));
    },
    pull: (u, v) => {
      let best: [number, number, number] = [0, 0, 0];
      near4(u, v, (dx, dy, hill) => {
        const r = Math.hypot(dx, dy);
        const force = r * Math.exp(-(r * r) / 1.3) * 1.5;
        if (force > best[2]) best = [-dx * hill, -dy * hill, force];
      });
      return best;
    },
  };
}
/** Draws only a broad pale edge around things, so that they stand off from the tiles */
class Edge extends Pen {
  constructor(ctx: Ctx, look: Look, pixel: number, readonly wide: number) {
    super(ctx, look, pixel, 0);
  }
  override like(pixel: number): Pen {
    return new Edge(this.ctx, this.look, pixel, this.wide);
  }
  override form(_color: string | CanvasGradient, trace: (ctx: Ctx) => void) {
    super.stroke(this.look.pale, (this.wide * 2) / this.pixel, trace);
  }
  override stroke(_color: string, width: number, trace: (ctx: Ctx) => void) {
    super.stroke(this.look.pale, width + (this.wide * 2) / this.pixel, trace);
  }
  override limb(_color: string, points: readonly Dot[], widths: readonly number[]) {
    super.limb(this.look.pale, points, widths.map((w) => w + this.wide / this.pixel), 0);
  }
  override clip() {}
}
// ── What is served ─────────

const tray = (pen: Pen, color: string) => pen.blob(color, [[-0.23, -0.02], [0, -0.05], [0.23, -0.02], [0.2, 0.025], [0, 0.04], [-0.2, 0.025]]);
const glass = (pen: Pen, x: number, y: number, drink: string) => {
  pen.line(pen.look.ink, 0.024, [x, y], [x, y - 0.08]);
  pen.form(drink, (c) => {
    c.moveTo(x - 0.05, y - 0.2);
    c.lineTo(x + 0.05, y - 0.2);
    c.quadraticCurveTo(x + 0.05, y - 0.08, x, y - 0.08);
    c.quadraticCurveTo(x - 0.05, y - 0.08, x - 0.05, y - 0.2);
  });
  pen.ball(pen.look.pale, x, y - 0.2, 0.05, 0.015);
};
const LOADS: readonly ((pen: Pen, tones: readonly string[]) => void)[] = [
  (pen, tones) => {
    tray(pen, light(pen.look, tones[2], 0.6));
    for (const [x, k] of [[-0.12, 0], [0.01, 1], [0.13, 0]] as const) glass(pen, x, -0.03, tones[k]);
  },
  (pen, tones) => { // The soup keeps its own angle
    tray(pen, tones[1]);
    const soup = near(pen.look, 44, 0.78);
    pen.line(tones[0], 0.03, [0.06, -0.2], [0.16, -0.4]);
    pen.poly(soup, [[-0.18, -0.36], [0.19, -0.19], [0.17, -0.12], [-0.17, -0.12]]);
    for (const [x, y] of [[-0.09, -0.25], [0.02, -0.19]]) pen.disc(near(pen.look, 125, 0.5), x, y, 0.024);
    pen.form(pen.look.pale, (c) => {
      c.moveTo(-0.2, -0.18);
      c.quadraticCurveTo(-0.17, -0.02, 0, -0.02);
      c.quadraticCurveTo(0.17, -0.02, 0.2, -0.18);
      c.closePath();
    });
    pen.line(tones[1], 0.025, [-0.17, -0.13], [0.17, -0.13]);
    for (const [x, y] of [[-0.25, -0.3], [-0.29, -0.2]]) pen.ball(soup, x, y, 0.02, 0.028);
  },
  (pen, tones) => { // A cake
    tray(pen, light(pen.look, tones[2], 0.6));
    pen.box(near(pen.look, 340, 0.7), -0.14, -0.16, 0.28, 0.13, 0.03);
    pen.box(pen.look.pale, -0.1, -0.26, 0.2, 0.11, 0.03);
    for (const x of [-0.05, 0.05]) {
      pen.line(tones[0], 0.022, [x, -0.26], [x, -0.33]);
      pen.ball(near(pen.look, 45, 0.8), x, -0.355, 0.018, 0.028);
    }
  },
  (pen, tones) => { // A leaning tower of plates
    for (let i = 0; i < 6; i++) pen.blob(i % 2 ? tones[0] : pen.look.pale, [[-0.15 + i * 0.02, -0.015 - i * 0.045], [0.02 + i * 0.02, -0.04 - i * 0.045], [0.19 + i * 0.02, -0.015 - i * 0.045], [0.02 + i * 0.02, 0.02 - i * 0.045]], 0.016);
  },
  (pen, tones) => { // A pot and cups
    tray(pen, tones[1]);
    pen.ball(tones[0], -0.06, -0.13, 0.095, 0.085);
    pen.limb(tones[0], [[0.02, -0.12], [0.08, -0.15], [0.1, -0.2]], [0.024, 0.018, 0.014]);
    pen.ball(pen.look.pale, -0.06, -0.23, 0.022);
    pen.box(pen.look.pale, 0.09, -0.11, 0.08, 0.08, [0, 0, 0.03, 0.03]);
  },
];
interface Cafe {
  look: Look;
  tiles: readonly [string, string];
  tones: readonly string[];
  wood: string;
  rand: Rand;
  load: number;
}
const waiterWear = (cafe: Cafe): Wear => {
  const { look, tones } = cafe;
  const own = wearOf(look, cafe.rand, cafe.tiles[0]);
  return { ...own, top: tones[0], low: distinct(tones[0], [look.ink, tones[1]], 80), trim: look.pale, shoe: tones[1], legs: 'trousers', sleeve: 0.95, hat: 'none' };
};
const uniform = (cafe: Cafe) => (pen: Pen) => {
  const { look, tones } = cafe;
  pen.poly(look.pale, [[-0.045, 0.02], [0.05, 0.02], [0.02, 0.13], [-0.015, 0.13]], 0.012);
  pen.poly(tones[1], [[-0.05, 0.0], [0.05, 0.06], [0.05, 0.0], [-0.05, 0.06]], 0.012);
  pen.box(look.pale, -0.1, 0.26, 0.21, 0.3, 0.03, 0.02);
};
function chair(pen: Pen, cafe: Cafe, x: number, way: number) {
  const { wood } = cafe;
  pen.line(deep(cafe.look, wood, 0.75), 0.07, [x - 0.14, 0], [x - 0.13, -0.3], [x + 0.13, -0.3], [x + 0.14, 0]);
  pen.line(wood, 0.04, [x - 0.14, 0], [x - 0.13, -0.3], [x + 0.13, -0.3], [x + 0.14, 0]);
  pen.stroke(deep(cafe.look, wood, 0.75), 0.07, (c) => { c.moveTo(x - way * 0.13, -0.3); c.quadraticCurveTo(x - way * 0.24, -0.55, x - way * 0.2, -0.72); });
  pen.stroke(wood, 0.04, (c) => { c.moveTo(x - way * 0.13, -0.3); c.quadraticCurveTo(x - way * 0.24, -0.55, x - way * 0.2, -0.72); });
}
function table(pen: Pen, cafe: Cafe, x: number, r = 0.36) {
  const { look, tones, wood } = cafe;
  pen.limb(wood, [[x, -0.4], [x, -0.04]], [0.035, 0.03]);
  pen.blob(wood, [[x - 0.17, 0.0], [x, -0.07], [x + 0.17, 0.0], [x, 0.03]]);
  const cloth = tones[1];
  const skirt = (c: Ctx) => {
    c.moveTo(x - r, -0.45);
    c.lineTo(x - r * 1.02, -0.32);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(x - r + (i + 0.5) * r * 0.4, -0.2, x - r + (i + 1) * r * 0.4, -0.32);
    c.lineTo(x + r, -0.45);
  };
  pen.form(cloth, skirt);
  pen.clip(skirt, () => { for (let i = 0; i < 6; i++) pen.flat(look.pale, x - r + i * r * 0.36, -0.5, r * 0.17, 0.35); });
  pen.ball(light(look, cloth, 0.7), x, -0.46, r, r * 0.26);
}
interface Actor {
  /** Does not lean, whatever the floor does */
  straight?: boolean;
  wide: number;
  draw: (pen: Pen, cafe: Cafe) => void;
}
const seated = (pen: Pen, cafe: Cafe, x: number, way: 1 | -1, hands: readonly [Dot, Dot], mood: Mood, hat: Hat = 'none') => {
  chair(pen, cafe, x, way);
  pen.at(x, 0, 1, (p) => drawPerson(p, { ...wearOf(cafe.look, cafe.rand, cafe.tiles[0]), hat, hatColor: cafe.tones[2] }, { hip: [0, -0.36], neck: [0.01, -0.68], hands, feet: [[0.2, 0.0], [0.25, 0.01]], legs: [1, 1], face: 1, mood }), 0, way < 0);
};
const ACTORS: readonly Actor[] = [
  { wide: 0.3, draw: (pen, cafe) => { // Tray up high
    drawPerson(pen, waiterWear(cafe), { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.18, -0.55], [0.27, -0.97]], feet: [[-0.15, 0], [0.16, -0.01]], face: 1, mood: 'smile' }, { chest: uniform(cafe), held: [null, (p) => p.at(0, -0.05, 1.12, (q) => LOADS[cafe.load](q, cafe.tones))] });
  } },
  { wide: 0.32, draw: (pen, cafe) => { // Both arms full
    drawPerson(pen, waiterWear(cafe), { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.36, -0.75], [0.36, -0.75]], feet: [[-0.13, 0], [0.12, 0]], face: 0, mood: 'puff' }, { chest: uniform(cafe), held: [(p) => p.at(-0.02, -0.05, 0.95, (q) => LOADS[(cafe.load + 1) % 5](q, cafe.tones)), (p) => p.at(0.02, -0.05, 0.95, (q) => LOADS[(cafe.load + 3) % 5](q, cafe.tones))] });
  } },
  { wide: 0.6, draw: (pen, cafe) => { // A guest holds the table
    table(pen, cafe, 0.24);
    pen.at(0.32, -0.52, 0.9, (p) => {
      p.box(cafe.look.pale, -0.02, -0.1, 0.1, 0.1, [0, 0, 0.04, 0.04]);
      p.ball(cafe.look.pale, -0.2, 0.02, 0.1, 0.03);
    });
    chair(pen, cafe, -0.42, 1);
    drawPerson(pen, { ...wearOf(cafe.look, cafe.rand, cafe.tiles[0]), top: cafe.tones[0], sleeve: 0.95 }, { hip: [-0.42, -0.36], neck: [-0.24, -0.6], hands: [[0.12, -0.52], [0.16, -0.38]], feet: [[-0.2, 0], [-0.12, 0.02]], legs: [1, 1], face: 1, mood: 'open' });
  } },
  { wide: 0.36, straight: true, draw: (pen, cafe) => { // Only the cat walks straight
    const coat = coatOf(cafe.look, 'cat', cafe.tiles[0], 1);
    pen.at(0, 0, 1.15, (p) => {
      p.limb(coat.base, [[-0.27, -0.26], [-0.4, -0.38], [-0.36, -0.56], [-0.42, -0.66]], [0.035, 0.034, 0.03, 0.022]);
      for (const [x, y] of [[-0.2, -0.02], [0.08, 0], [-0.12, 0.02], [0.2, -0.01]]) p.limb(coat.base, [[x * 0.9, -0.2], [x, y]], [0.05, 0.036]);
      p.blob(coat.base, [[-0.3, -0.3], [0, -0.32], [0.22, -0.34], [0.24, -0.16], [0, -0.13], [-0.27, -0.14]]);
      for (const x of [-0.18, -0.08, 0.02]) p.limb(coat.mark, [[x, -0.32], [x + 0.01, -0.22]], [0.02, 0.01], 0);
      p.at(0.26, -0.42, 0.15, (q) => beastHead(q, coat, 'shut'), 0, false, 0.13);
      p.disc(near(cafe.look, 5, 0.5), 0.22, -0.28, 0.03);
    });
  } },
  { wide: 0.75, draw: (pen, cafe) => { // Two guests at one table
    seated(pen, cafe, -0.5, 1, [[0.22, -0.5], [0.28, -0.72]], 'laugh', 'straw');
    seated(pen, cafe, 0.5, -1, [[0.22, -0.5], [0.24, -0.48]], 'open');
    table(pen, cafe, 0, 0.3);
    glass(pen, -0.2, -0.74, cafe.tones[2]);
    pen.ball(cafe.look.pale, 0.02, -0.47, 0.13, 0.04);
    pen.ball(near(cafe.look, 20, 0.6), 0.02, -0.5, 0.075, 0.04);
  } },
  { wide: 0.35, straight: true, draw: (pen, cafe) => { // The owner has measured: it is flat
    const { look } = cafe;
    const wear = { ...wearOf(look, cafe.rand, cafe.tiles[0]), top: cafe.tones[2], hat: 'top' as const, hatColor: look.ink, legs: 'trousers' as const, sleeve: 0.95 };
    drawPerson(pen, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.3, -0.56], [0.3, -0.56]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'smile' });
    // Spirit level
    pen.box(near(look, 47, 0.76), -0.4, -0.64, 0.8, 0.12, 0.025);
    pen.box(light(look, near(look, 120, 0.7), 0.4), -0.12, -0.615, 0.24, 0.07, 0.035, 0.018);
    pen.disc(look.ink, 0, -0.58, 0.028);
    for (const x of [-0.3, 0.3]) pen.ball(wear.skin, x, -0.56, 0.045);
  } },
  { wide: 0.45, draw: (pen, cafe) => { // Like in a storm
    pen.at(0, 0, 1, (p) => drawPerson(p, waiterWear(cafe), { hip: [-0.02, -0.42], neck: [0.2, -0.7], hands: [[-0.14, -0.62], [0.52, -0.8]], feet: [[-0.36, 0], [0.14, 0.0]], face: 1, mood: 'puff' }, { chest: uniform(cafe), held: [(q) => q.poly(cafe.look.pale, [[0, 0], [-0.1, 0.05], [-0.28, -0.02], [-0.24, -0.1], [-0.08, -0.07]]), (q) => q.at(0, -0.05, 1.05, (r) => LOADS[cafe.load](r, cafe.tones))] }));
  } },
  { wide: 0.5, draw: (pen, cafe) => { // Everything rolls away
    const { look, tones } = cafe;
    const fruit = near(look, 28, 0.66);
    drawPerson(pen, { ...wearOf(look, cafe.rand, cafe.tiles[0]), top: tones[1], legs: 'skirt' }, { hip: [-0.26, -0.45], neck: [-0.12, -0.75], hands: [[0.18, -0.46], [0.22, -0.56]], feet: [[-0.42, 0], [-0.12, 0.0]], face: 1, mood: 'open' });
    for (const [x, y, r] of [[0.28, -0.07, 0.085], [0.5, -0.02, 0.085], [0.38, 0.08, 0.075]]) {
      pen.ball(fruit, x, y, r);
      pen.blob(near(look, 125, 0.45), [[x, y - r], [x + 0.06, y - r - 0.05], [x + 0.08, y - r]], 0.012);
      pen.arc(look.ink, 0.016, x - r * 1.1, y, r * 0.8, 2.4, 3.9);
    }
  } },
];
const ORDER = [0, 2, 6, 3, 1, 4, 0, 5, 6, 7, 1, 2, 0, 4, 6, 1];
// scheme-mode: semantic
export const wobblyTileWaiters: PatternGenerator = {
  name: 'wobbly-tile-waiters',
  displayName: 'Wobbly Tile Waiters',
  description: 'The floor of the café is flat, says the owner, and has measured it. The tiles say something else: waiters lean as in a storm, the soup stands at the wrong angle, a guest holds the table, and only the cat walks straight across.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const tile = 0.3 * getParam(options, paramDefs, 'tileSize');
    const strength = getParam(options, paramDefs, 'bulge');
    const service = getParam(options, paramDefs, 'service');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.28, 66);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, ORDER.length);
    const [hue, su, sv] = rolls(forkRand(rand), 3);

    // Two tones and nothing else
    const color = look.single ? look.ink : look.brights[Math.floor(hue * look.brights.length)];
    const dark = look.single ? lerpColor(look.ink, look.pale, look.night ? 0.22 : 0.12) : toned(look, color, 0.3);
    const lightTile = look.single ? lerpColor(look.pale, look.ink, 0.12) : light(look, color, 0.82);
    const tiles = [lightTile, dark] as const;
    const floor = floorOf(strength, su * HILLS, sv * HILLS);

    ctx.fillStyle = lightTile;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);
    const [u1, v1] = [hx + 1, hy / SLANT + 1.2];
    const [i0, j0] = [Math.floor(-u1 / tile), Math.floor(-v1 / tile)];
    const quad = (u: number, v: number, s: number, parts: number) => {
      const sides: Dot[] = [[1, 0], [0, 1], [-1, 0], [0, -1]];
      ctx.moveTo(...floor.map(u, v));
      for (const [du, dv] of sides) for (let k = 0; k < parts; k++) {
        u += (du * s) / parts;
        v += (dv * s) / parts;
        ctx.lineTo(...floor.map(u, v));
      }
    };
    ctx.fillStyle = dark;
    ctx.beginPath();
    for (let j = j0; j * tile < v1; j++) for (let i = i0; i * tile < u1; i++) if (wrap(i + j, 2)) quad(i * tile, j * tile, tile, 3);
    ctx.fill();
    // Small signs in the corners that make the floor swell where it does not
    for (const odd of [0, 1]) {
      ctx.fillStyle = odd ? lightTile : dark;
      ctx.beginPath();
      for (let j = j0; j * tile < v1; j++) for (let i = i0; i * tile < u1; i++) {
        if (wrap(i + j, 2) !== odd) continue;
        const [pu, pv, force] = floor.pull((i + 0.5) * tile, (j + 0.5) * tile);
        const s = tile * 0.26 * Math.min(1, force * 1.5) * Math.min(1, strength * 1.6);
        if (force < 0.45 || s < tile * 0.1) continue;
        const gap = tile * 0.09;
        quad(pu > 0 ? (i + 1) * tile - gap - s : i * tile + gap, pv > 0 ? (j + 1) * tile - gap - s : j * tile + gap, s, 1);
      }
      ctx.fill();
    }

    const wood = distinct(dark, [near(look, 28, 0.6), look.pale], 80);
    const colors = look.single ? [look.pale, lerpColor(look.ink, look.pale, 0.55), look.ink] : look.brights;
    const shown = colors.filter((c) => contrastRatio(c, dark) >= 1.5);
    const cloths = shown.length > 2 ? shown : [...colors, look.pale];
    const [cell, row] = [1.78, 1.85];
    for (let j = Math.floor(-v1 / row) - 1; j * row < v1 + 2; j++) for (let i = Math.floor(-u1 / cell) - 1; i * cell < u1 + 2; i++) {
      const stream = place(i, j, 1);
      const own = rolls(stream, 8);
      const u = (i + wrap(j, 2) * 0.5 + (own[0] - 0.5) * 0.12) * cell;
      const v = (j + (own[1] - 0.5) * 0.16) * row;
      const [x, y] = floor.map(u, v);
      if (own[2] > service * 1.05 || !see(x, y, 1.6)) continue;
      const actor = ACTORS[ORDER[dealt(deck, i + j * 5)]];
      const slope = floor.slope(u, v) * strength;
      const start = Math.floor(own[3] * cloths.length);
      const tones = [0, 1, 2].map((k) => cloths[wrap(start + k, cloths.length)]);
      tones[1] = distinct(tones[0], [tones[1], ...cloths, look.pale, look.ink], 80);
      const cafe: Cafe = { look, tiles, tones, wood, rand: stream, load: Math.floor(own[4] * LOADS.length) };
      const dice = rolls(stream, 40);
      // The shadow lies on the floor, the people lean against its fall
      pen.disc(withAlpha(look.night ? '#000000' : look.ink, 0.5), x + 0.12, y + 0.02, actor.wide * 0.95, 0.13, slope * 0.45);
      const lean = actor.straight ? 0 : (slope || 0.001) * 0.5;
      for (const brush of [new Edge(ctx, look, unit, unit * 0.045), pen]) {
        let at = 0;
        brush.at(x, y, 1, (p) => actor.draw(p, { ...cafe, rand: () => dice[at++ % dice.length] }), lean, own[5] < 0.5);
      }
    }
    ctx.restore();
  },
};
