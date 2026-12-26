import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'melonSize', label: 'Melon Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rinds', label: 'Rinds (plain to all kinds)', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'market', label: 'Market (how many people)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Melons, a ball with a radius of one ─────────

interface Skin {
  base: string;
  mark: string;
  extra: string;
}

/** A place on the ball. The axis from stalk to blossom leans towards us by `lean`. */
function onBall(longitude: number, latitude: number, lean: number): readonly [number, number, number] {
  const [flat, up] = [Math.cos(latitude), Math.sin(latitude)];
  const front = flat * Math.cos(longitude);
  return [flat * Math.sin(longitude), up * Math.cos(lean) + front * Math.sin(lean), front * Math.cos(lean) - up * Math.sin(lean)];
}

const LEAN = 0.55;
/** From stalk to blossom, only the part that we can see. `wave` makes the edge ragged. */
function meridian(longitude: number, half: number, steps: number, wave: (t: number, side: number) => number = () => 1): Dot[] {
  const edge = (side: number) => Array.from({ length: steps + 1 }, (_, k) => {
    const t = side > 0 ? k / steps : 1 - k / steps;
    const latitude = -1.45 + t * 2.9;
    const [x, y, z] = onBall(longitude + side * half * wave(t, side), latitude, LEAN);
    return z > -0.12 ? ([x, y] as Dot) : null;
  }).filter((dot): dot is Dot => dot !== null);
  return [...edge(1), ...edge(-1)];
}

type Rind = (pen: Pen, skin: Skin, spin: number, fine: boolean) => void;

const stripes = (pen: Pen, color: string, count: number, half: number, spin: number, wave?: (t: number, side: number) => number) => {
  for (let k = 0; k < count; k++) {
    const longitude = -Math.PI * 0.62 + ((k + spin) / count) * Math.PI * 1.24;
    const band = meridian(longitude, half, 12, wave);
    if (band.length > 3) pen.poly(color, band, 0);
  }
};
const ragged = (deepness: number, beats: number) => (t: number, side: number) => 1 + deepness * (Math.floor(t * beats * 2 + (side > 0 ? 0 : 1)) % 2 ? 1 : -1);

const RINDS: readonly Rind[] = [
  // Dark with light lightning
  (pen, { mark }, spin) => stripes(pen, mark, 6, 0.13, spin, ragged(0.45, 4)),
  // Netted
  (pen, { mark }, spin, fine) => {
    const lines = fine ? 9 : 6;
    for (let k = 0; k < lines; k++) for (const s of [-1, 1]) pen.curve(mark, 0.055, Array.from({ length: 9 }, (_, i): Dot => {
      const [x, y] = onBall(-1.5 + ((k + spin) / lines) * 3 + s * (i / 8 - 0.5) * 1.5, -1.25 + (i / 8) * 2.5, LEAN);
      return [x, y];
    }));
  },
  // Deep segments
  (pen, { mark }, spin) => stripes(pen, mark, 7, 0.045, spin),
  // Pale, with rings around the stalk
  (pen, { mark }) => {
    for (const latitude of [-1.05, -0.72, -0.34]) pen.curve(mark, 0.05, Array.from({ length: 13 }, (_, i): Dot => {
      const [x, y] = onBall(-1.5 + (i / 12) * 3, latitude, LEAN);
      return [x, y];
    }));
  },
  // A night sky: one moon and many stars
  (pen, { mark }, spin) => {
    const [mx, my] = onBall(spin * 0.7 - 0.5, 0.05, LEAN);
    pen.disc(mark, mx, my, 0.3, 0.27);
    for (let k = 0; k < 13; k++) {
      const [x, y, z] = onBall(-1.4 + fract(k * 0.618 + spin) * 2.8, -1.1 + (k / 12) * 2.1, LEAN);
      if (Math.hypot(x - mx, y - my) > 0.42) pen.disc(mark, x, y, 0.09 * (0.5 + z), 0.08 * (0.5 + z));
    }
  },
  // Toad skin: spots that follow the segments
  (pen, { mark, extra }, spin) => {
    for (let k = 0; k < 22; k++) {
      const [x, y, z] = onBall(-1.4 + ((Math.floor(k / 4) + spin) / 6) * 2.8, -1.1 + ((k % 4) + 0.5 * (Math.floor(k / 4) % 2)) * 0.62, LEAN);
      if (z > 0.05) pen.disc(k % 3 ? mark : extra, x, y, 0.13 * (0.35 + z * 0.75), 0.2);
    }
  },
  // Wide bands with a narrow line in each
  (pen, { mark, extra }, spin) => {
    stripes(pen, mark, 5, 0.2, spin);
    stripes(pen, extra, 5, 0.045, spin);
  },
  // Tiger
  (pen, { mark }, spin) => {
    for (let k = 0; k < 7; k++) for (let i = 0; i < 4; i++) {
      const longitude = -1.7 + ((k + spin + (i % 2) * 0.5) / 7) * 3.4;
      const latitude = -0.95 + i * 0.56;
      const [a, b, c, d] = [onBall(longitude - 0.12, latitude - 0.2, LEAN), onBall(longitude + 0.1, latitude - 0.12, LEAN), onBall(longitude + 0.02, latitude + 0.34, LEAN), onBall(longitude - 0.06, latitude + 0.1, LEAN)];
      if (a[2] > 0 && b[2] > 0) pen.facet(mark, [a[0], a[1]], [b[0], b[1]], [c[0], c[1]], [d[0], d[1]]);
    }
  },
  // Ribs with a soft net between them
  (pen, { mark, extra }, spin, fine) => {
    if (fine) for (let k = 0; k < 6; k++) for (let i = 0; i < 7; i++) {
      const at = -1.55 + ((k + spin) / 6) * 3.1;
      const [x, y, z] = onBall(at + 0.26 + (i % 2) * 0.1, -1.1 + i * 0.36, LEAN);
      if (z > 0.1) pen.arc(extra, 0.04, x, y, 0.1, 0.2 + i, 3.4 + i);
    }
    stripes(pen, mark, 6, 0.075, spin);
  },
  // Rows of short dashes
  (pen, { mark }, spin) => {
    for (let k = 0; k < 7; k++) for (let i = 0; i < 5; i++) {
      const longitude = -1.5 + ((k + spin) / 7) * 3;
      const latitude = -1 + i * 0.46 + (k % 2) * 0.23;
      const [a, b] = [onBall(longitude, latitude, LEAN), onBall(longitude, latitude + 0.24, LEAN)];
      if (a[2] > 0.05) pen.line(mark, 0.1 * (0.4 + a[2] * 0.6), [a[0], a[1]], [b[0], b[1]]);
    }
  },
];

/** The dry end of the vine */
function stalk(pen: Pen, color: string) {
  const [x, y] = onBall(0, -1.5, LEAN);
  pen.limb(color, [[x, y + 0.06], [x + 0.05, y - 0.14], [x + 0.2, y - 0.24]], [0.09, 0.055, 0.07], 0);
  pen.disc(color, x, y + 0.05, 0.19, 0.09);
}

interface Flesh {
  rind: string;
  white: string;
  meat: string;
  heart: string;
  seed: string;
}

/** Cut through the middle. With `smile` the seeds make a face. */
function cutMelon(pen: Pen, trace: (grow: number) => (ctx: Ctx) => void, flesh: Flesh, smile: boolean) {
  pen.form(flesh.rind, trace(1), 0);
  pen.form(flesh.white, trace(0.88), 0);
  pen.form(flesh.meat, trace(0.77), 0);
  const seed = (x: number, y: number, turn: number, size = 1) => pen.at(x, y, 0.1 * size, (p) => p.blob(flesh.seed, [[0, -1], [0.62, 0.3], [0, 0.95], [-0.62, 0.3]], 0), turn);
  if (smile) {
    for (const s of [-1, 1]) {
      pen.disc(lerpColor(flesh.meat, flesh.heart, 0.6), s * 0.43, 0.12, 0.13, 0.09);
      seed(s * 0.26, -0.18, 0, 1.5);
    }
    for (let k = 0; k < 7; k++) {
      const a = Math.PI * (0.14 + (k / 6) * 0.72);
      seed(Math.cos(a) * 0.38, 0.06 + Math.sin(a) * 0.36, a + Math.PI / 2, 0.85);
    }
    return;
  }
  pen.form(lerpColor(flesh.meat, flesh.heart, 0.5), trace(0.36), 0);
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * TAU + 0.2;
    seed(Math.cos(a) * 0.48, Math.sin(a) * 0.48, a - Math.PI / 2);
  }
}

// ── Animals ─────────

/** A cat that has rolled itself into the shape of its neighbours */
function roundCat(pen: Pen, trace: (grow: number) => (ctx: Ctx) => void, coat: string, mark: string, face: string) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.poly(coat, [[s * 0.16, -0.78], [s * 0.62, -1.18], [s * 0.74, -0.55]]);
  pen.form(coat, trace(1));
  pen.clip(trace(1), () => {
    for (const [k, x] of [-0.26, 0, 0.26].entries()) pen.limb(mark, [[x, -1.1], [x * 0.9, k === 1 ? -0.52 : -0.62]], [0.09, 0.03], 0);
    for (const s of [-1, 1]) for (const y of [-0.12, 0.16, 0.44]) pen.limb(mark, [[s * 1.1, y - 0.08], [s * 0.66, y]], [0.09, 0.025], 0);
    pen.disc(face, 0, 0.1, 0.42, 0.3);
    pen.limb(coat, [[-0.9, 0.86], [0, 0.98], [0.72, 0.62]], [0.2, 0.2, 0.15], 0.05);
    for (const t of [0.1, 0.45, 0.8]) pen.limb(mark, [[-0.7 + t * 1.5, 0.7 + Math.sin(t * 3) * 0.1], [-0.66 + t * 1.5, 1.06]], [0.06, 0.06], 0);
  });
  for (const s of [-1, 1]) {
    pen.arc(look.ink, 0.07, s * 0.34, -0.12, 0.13, 0.15, Math.PI - 0.15);
    for (const y of [0.1, 0.2]) pen.line(look.ink, 0.03, [s * 0.3, y], [s * 0.72, y - 0.06 + (y - 0.1)]);
  }
  pen.facet(near(look, 8, 0.45), [-0.09, 0.02], [0.09, 0.02], [0, 0.12]);
  for (const s of [-1, 1]) pen.arc(look.ink, 0.05, s * 0.08, 0.14, 0.08, 0.1, Math.PI - 0.1);
}

// ── What people do ─────────

const BEHIND = {
  /** Knocks and listens */
  listen: { hip: [-0.02, -0.46], neck: [0.0, -0.78], hands: [[-0.31, -0.74], [0.18, -0.68]], feet: [[-0.06, 0], [0.06, 0]], face: 0, nod: 0.24, mood: 'shut', arms: [-1, -1] },
  call: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.98], [0.13, -0.86]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'laugh', arms: [1, 1] },
  offer: { hip: [0, -0.46], neck: [-0.01, -0.78], hands: [[-0.13, -0.6], [0.14, -0.62]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'smile', arms: [-1, 1] },
  point: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.09, -0.52], [0.32, -0.7]], feet: [[-0.06, 0], [0.06, 0]], face: 1, mood: 'open' },
  scratch: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.5], [0.15, -1.0]], feet: [[-0.06, 0], [0.06, 0]], face: 0, nod: 0.12, mood: 'smile', arms: [-1, 1] },
} satisfies Record<string, Pose>;

const FRONT = {
  run: { hip: [0, -0.46], neck: [0.13, -0.75], hands: [[0.4, -0.72], [0.44, -0.56]], feet: [[-0.38, -0.2], [0.2, -0.02]], face: 1, mood: 'open' },
  hug: { hip: [0, -0.46], neck: [-0.05, -0.77], hands: [[0.15, -0.54], [0.12, -0.47]], feet: [[-0.09, 0], [0.09, 0]], face: 1, mood: 'puff' },
  head: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -1.02], [0.06, -0.52]], feet: [[-0.1, 0], [0.1, 0]], face: 1, mood: 'smile', arms: [-1, 1] },
  peek: { hip: [-0.06, -0.24], neck: [0.05, -0.5], hands: [[0.26, -0.38], [0.12, -0.18]], feet: [[-0.12, 0], [0.06, 0]], legs: [-1, -1], face: 1, mood: 'laugh' },
  eat: { hip: [0, -0.26], neck: [0, -0.58], hands: [[-0.12, -0.54], [0.12, -0.54]], feet: [[-0.08, 0], [0.1, 0]], face: 0, mood: 'shut', arms: [-1, 1] },
  weigh: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.26, -0.78]], feet: [[-0.07, 0], [0.07, 0]], face: 1, mood: 'open' },
  push: { hip: [-0.06, -0.45], neck: [0.09, -0.73], hands: [[0.32, -0.47], [0.34, -0.45]], feet: [[-0.26, -0.03], [0.05, 0]], face: 1, mood: 'puff' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.47], [0.24, -0.6]], feet: [[-0.05, 0], [0.06, 0]], face: 1, mood: 'smile' },
} satisfies Record<string, Pose>;

// scheme-mode: semantic — melons, wood, straw and skin keep their own hues, awnings and clothes take the palette's
export const melonPileMarket: PatternGenerator = {
  name: 'melon-pile-market',
  displayName: 'Melon Pile Market',
  description:
    'Hills of heavy melons on a market, striped, netted, starry and yellow: a seller knocks and listens, one melon has a door, a cat is round enough to be sold, one rolls away and one is cut and smiles.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const melonSize = getParam(options, paramDefs, 'melonSize');
    const rinds = getParam(options, paramDefs, 'rinds');
    const market = getParam(options, paramDefs, 'market');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 62);
    const [slideX, slideY, firstHue, firstScene, firstDeed, firstBack] = rolls(forkRand(rand), 6);
    const bayAt = forkPlaces(rand);
    const melonAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const hues = single ? look.brights : look.brights.map((color) => toned(look, color, night ? 0.54 : 0.5));
    const green = near(look, 130, night ? 0.4 : 0.36);
    const mid = near(look, 125, 0.56);
    const paleGreen = lerpColor(near(look, 125, 0.6), pale, 0.6);
    const yellow = near(look, 47, 0.8);
    const orange = near(look, 26, 0.6);
    const red = near(look, 6, 0.44);
    const cream = lerpColor(yellow, pale, 0.72);
    const wood = lerpColor(near(look, 28, 0.42), single ? pale : near(look, 40, 0.5), 0.3);
    const hollow = lerpColor(deep(look, single ? look.brights[1] : near(look, 28, 0.3), 0.55), ink, night ? 0.3 : 0);
    const straw = lerpColor(near(look, 46, 0.72), pale, 0.25);
    const grounds = (single ? [look.brights[0], look.brights[2]] : [near(look, 36, 0.6), near(look, 16, 0.6), near(look, 80, 0.6)]).map((color) => (night ? lerpColor(bg, color, 0.3) : lerpColor(lerpColor(bg, pale, 0.4), color, 0.36)));
    const walls = (single ? [look.brights[2], look.brights[0]] : [near(look, 46, 0.7), near(look, 200, 0.62), near(look, 10, 0.62)]).map((color) => (night ? lerpColor(bg, color, 0.17) : lerpColor(lerpColor(bg, pale, 0.5), color, 0.2)));
    const skins: Skin[] = [
      { base: deep(look, green, 0.3), mark: lerpColor(paleGreen, mid, 0.25), extra: pale },
      { base: lerpColor(orange, cream, 0.35), mark: lerpColor(cream, pale, 0.4), extra: pale },
      { base: yellow, mark: deep(look, yellow, 0.26), extra: pale },
      { base: lerpColor(paleGreen, pale, 0.25), mark: lerpColor(paleGreen, mid, 0.45), extra: pale },
      { base: deep(look, green, 0.5), mark: yellow, extra: pale },
      { base: mid, mark: deep(look, green, 0.2), extra: yellow },
      { base: paleGreen, mark: green, extra: deep(look, green, 0.45) },
      { base: yellow, mark: lerpColor(red, orange, 0.55), extra: pale },
      { base: lerpColor(cream, paleGreen, 0.35), mark: green, extra: lerpColor(paleGreen, green, 0.4) },
      { base: lerpColor(cream, pale, 0.4), mark: lerpColor(green, mid, 0.4), extra: pale },
    ];
    const plains = [yellow, paleGreen, lerpColor(orange, cream, 0.35), mid];
    const fleshes: Flesh[] = [
      { rind: green, white: lerpColor(paleGreen, pale, 0.6), meat: red, heart: lerpColor(red, pale, 0.4), seed: ink },
      { rind: lerpColor(orange, cream, 0.5), white: lerpColor(paleGreen, pale, 0.3), meat: orange, heart: yellow, seed: cream },
      { rind: yellow, white: pale, meat: lerpColor(paleGreen, pale, 0.45), heart: lerpColor(paleGreen, mid, 0.4), seed: lerpColor(yellow, ink, 0.45) },
      { rind: deep(look, green, 0.4), white: lerpColor(paleGreen, pale, 0.6), meat: lerpColor(red, pale, 0.16), heart: lerpColor(red, pale, 0.55), seed: ink },
    ];

    const coats: (readonly [string, string, string])[] = [
      [lerpColor(near(look, 38, 0.62), cream, 0.1), deep(look, near(look, 28, 0.5), 0.1), cream],
      [lerpColor(ink, pale, 0.66), lerpColor(ink, pale, 0.38), pale],
      [lerpColor(cream, pale, 0.6), lerpColor(ink, pale, 0.5), pale],
    ];

    /** One whole melon with its rind, light and stalk. `trace` gives the outline. */
    const melon = (at: Pen, trace: (grow: number) => (ctx: Ctx) => void, kind: number, spin: number, turn: number, plain: boolean) => {
      const skin = skins[kind];
      const base = plain ? plains[kind % plains.length] : skin.base;
      at.form(base, trace(1), 0);
      at.clip(trace(1), () => {
        at.at(0, 0, 1.1, (p) => {
          if (!plain) RINDS[kind](p, skin, spin, p.pixel > 22);
          stalk(p, deep(look, wood, 0.25));
        }, turn);
        // Shade away from the light
        at.form(withAlpha(ink, night ? 0.3 : 0.2), (c) => {
          c.rect(-1.4, -1.4, 2.8, 2.8);
          c.ellipse(-0.2, -0.22, 1.02, 1.02, 0, TAU, 0, true);
        }, 0);
      });
      at.disc(withAlpha(pale, 0.62), -0.4, -0.46, 0.2, 0.1, -0.7);
    };
    const circle = (rx = 1, ry = rx) => (grow: number) => (c: Ctx) => c.ellipse(0, 0, rx * grow, ry * grow, 0, 0, TAU);
    /** A loose melon that lies on (x, y) */
    const loose = (to: Pen, x: number, y: number, r: number, kind: number, turn = 0) => to.at(x, y - r, r, (p) => {
      p.form(deep(look, skins[kind].base, 0.6), circle()(1.06), 0);
      melon(p, circle(), kind, 0.3, turn, rinds < 0.15);
    });
    const slice = (to: Pen, x: number, y: number, r: number, turn: number, flesh = fleshes[0]) => to.at(x, y, r, (p) => {
      const half = (grow: number) => (c: Ctx) => {
        c.arc(0, 0, grow, 0, Math.PI);
        c.closePath();
      };
      p.form(flesh.rind, half(1), 0.08);
      p.form(flesh.white, half(0.88), 0);
      p.form(flesh.meat, half(0.78), 0);
      for (const a of [0.5, 1.05, 1.57, 2.1, 2.64]) p.disc(flesh.seed, Math.cos(a) * 0.5, Math.sin(a) * 0.5, 0.06, 0.09, a - Math.PI / 2);
    }, turn);

    const bay = 1.62;
    const down = 1.72;
    const pitch = 0.25 * melonSize;
    const [offX, offY] = [(slideX - 0.5) * bay, (slideY - 0.5) * down * 0.5 + 0.42];
    const [i0, i1] = [Math.floor((-halfX - offX) / bay) - 1, Math.ceil((halfX - offX) / bay) + 1];
    const [j0, j1] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY + 1.5) / down)];

    for (let j = j0; j <= j1; j++) {
      const floor = offY + j * down;
      const shift = wrap(j, 2) * bay * 0.5;
      const back = walls[wrap(j + Math.floor(firstBack * 3), walls.length)];
      const ground = grounds[wrap(j + Math.floor(firstBack * 3), grounds.length)];
      const centre = (i: number) => offX + shift + i * bay;
      const bays = Array.from({ length: i1 - i0 + 1 }, (_, n) => {
        const i = i0 + n;
        const [high, wide, lean, awning, a1, a2, a3, spot] = rolls(bayAt(i, j), 8);
        return { i, x: centre(i), high: 0.74 + high * 0.16, wide: 0.7 + wide * 0.06, lean: (lean - 0.5) * 0.3, awning, rollsBehind: [a1, a2, a3], spot, serial: i * 3 + j * 5 };
      });
      /** Height of the melon hills above the floor */
      const hill = (x: number) => Math.max(0, ...bays.map((b) => {
        const t = (x - b.x) / b.wide;
        return Math.abs(t) < 1 ? b.high * (1 - Math.abs(t) ** 2.4) ** 0.75 * (1 + t * b.lean) : 0;
      }));

      pen.flat(back, -halfX - 0.1, floor - 1.38, halfX * 2 + 0.2, 1.4);
      // More hills, far away
      const far = lerpColor(back, single ? look.brights[0] : mid, night ? 0.22 : 0.2);
      for (const b of bays) pen.form(far, (c) => {
        for (let k = 0; k < 13; k++) {
          const t = (k - 6) / 6.2;
          const [x, y] = [b.x + bay / 2 + t * 0.66, floor - 0.86 * (1 - t * t) ** 0.7];
          c.moveTo(x + 0.1, y);
          c.arc(x, y, 0.1, 0, TAU);
          c.rect(x - 0.09, y, 0.18, floor - y);
        }
      }, 0);
      pen.flat(ground, -halfX - 0.1, floor - 0.02, halfX * 2 + 0.2, down - 1.2);
      pen.flat(deep(look, ground, 0.12), -halfX - 0.1, floor - 0.02, halfX * 2 + 0.2, 0.05);

      // Awnings
      for (const b of bays) {
        const color = hues[wrap(b.serial + Math.floor(firstHue * 9), hues.length)];
        const [w, top, low] = [bay * 0.46, floor - 1.44, floor - 1.17];
        for (const s of [-1, 1]) pen.box(wood, b.x + s * (w - 0.05) - 0.018, low, 0.036, 1.2);
        const n = 10;
        for (let k = 0; k < n; k++) {
          const tone = k % 2 ? lerpColor(pale, color, 0.08) : color;
          const [a0, a1] = [k / n - 0.5, (k + 1) / n - 0.5];
          pen.poly(tone, [[b.x + a0 * w * 1.84, top], [b.x + a1 * w * 1.84, top], [b.x + a1 * w * 2.06, low], [b.x + a0 * w * 2.06, low]], 0.008);
          pen.form(lerpColor(tone, ink, 0.12), (c) => {
            c.moveTo(b.x + a0 * w * 2.06, low);
            c.lineTo(b.x + a1 * w * 2.06, low);
            c.arc(b.x + ((a0 + a1) / 2) * w * 2.06, low + 0.02, (w * 2.06) / n / 2, 0, Math.PI);
          }, 0.008);
        }
        // A lamp for the evening
        if (night) for (const s of [-0.5, 0.5]) {
          pen.disc(withAlpha(yellow, 0.18), b.x + s * w, low + 0.13, 0.13);
          pen.ball(lerpColor(yellow, pale, 0.4), b.x + s * w, low + 0.13, 0.036, 0.045);
        }
      }

      // Sellers and buyers behind the hills
      const deeds = Object.keys(BEHIND) as (keyof typeof BEHIND)[];
      for (const b of bays) for (let k = 0; k < 3; k++) {
        const person = crowdAt(b.i, j, k);
        const [there, jig, hat] = rolls(person, 3);
        const wear = wearOf(look, person, back, hues);
        if (k > 0 && there > market * (k === 1 ? 1.1 : 0.95)) continue;
        const what = k === 0 ? 'listen' : deeds[1 + wrap(b.serial + k * 2 + Math.floor(firstDeed * 4), 4)];
        const x = b.x + [-0.12, -0.5, 0.42][k] + (jig - 0.5) * 0.08;
        const lift = hill(x);
        wear.hat = hat < 0.2 ? 'straw' : hat < 0.34 ? 'scarf' : hat < 0.44 ? 'turban' : hat < 0.54 ? 'cap' : 'none';
        pen.at(x, floor - lift + 0.36, 0.66, (p) => {
          drawPerson(p, wear, BEHIND[what], {});
          if (what === 'offer') loose(p, 0, -0.46, 0.13, wrap(b.serial, RINDS.length));
          if (what === 'call') slice(p, -0.26, -1.03, 0.12, -0.3, fleshes[wrap(b.serial, 4)]);
          if (what === 'listen') {
            // At the ear, with the knuckles on the other side
            loose(p, 0.23, -0.71, 0.115, wrap(b.serial * 3, RINDS.length));
            p.ball(wear.skin, 0.19, -0.7, 0.034);
            p.limb(wear.top, [[-0.06, -0.72], [-0.2, -0.62], [-0.27, -0.72]], [0.036, 0.032, 0.028]);
            for (const a of [-0.9, -0.3, 0.3]) p.line(distinct(back, [ink, pale], 60), 0.014, polar(0.15, a, 0.23, -0.82), polar(0.2, a, 0.23, -0.82));
          }
        }, 0, k === 2, 0.02);
      }

      // ── The hills: melons on a staggered grid that press against each other ──
      const first = Math.floor((-halfX - 0.4) / pitch);
      const last = Math.ceil((halfX + 0.4) / pitch);
      const levels = Math.ceil(1.05 / (pitch * 0.86));
      interface Ball {
        x: number;
        y: number;
        weight: number;
        own: Rand;
        on: boolean;
      }
      const balls = new Map<string, Ball>();
      const ballAt = (col: number, level: number): Ball => {
        const key = `${col} ${level}`;
        let ball = balls.get(key);
        if (!ball) {
          const own = melonAt(col, j, level);
          const [jx, jy, weight] = rolls(own, 3);
          const x = (col + (level % 2 ? 0.5 : 0) + (jx - 0.5) * 0.24) * pitch + offX;
          const y = -(level * 0.84 + 0.46 + (jy - 0.5) * (level ? 0.2 : 0.04)) * pitch;
          ball = { x, y, weight: 0.84 + weight * 0.34, own, on: level >= 0 && -y + pitch * 0.2 < hill(x) };
          balls.set(key, ball);
        }
        return ball;
      };
      const around = (level: number): readonly Dot[] => (level % 2 ? [[1, 0], [-1, 0], [0, 1], [1, 1], [0, -1], [1, -1]] : [[1, 0], [-1, 0], [0, 1], [-1, 1], [0, -1], [-1, -1]]);
      // Straw sticks out under and between them
      for (const b of bays) for (let k = 0; k < 26; k++) {
        const t = fract(k * 0.618) * 2 - 1;
        const x = b.x + t * b.wide * 1.02;
        const y = floor + 0.02 - fract(k * 0.37) * 0.05;
        pen.line(k % 3 ? straw : deep(look, straw, 0.25), 0.012, [x - 0.07, y + 0.05 * fract(k * 0.77)], [x + 0.07, y - 0.06 * fract(k * 0.53) + 0.02]);
      }
      const cells: { col: number; level: number; ball: Ball }[] = [];
      for (let level = 0; level <= levels; level++) for (let col = first; col <= last; col++) {
        const ball = ballAt(col, level);
        if (ball.on) cells.push({ col, level, ball });
      }
      for (const { ball } of cells) pen.disc(hollow, ball.x, floor + ball.y, pitch * 0.62 * ball.weight);
      // In each hill one cat and one laughing half, where they are seen best
      const chosen = new Map<Ball, 'cat' | 'smile'>();
      for (const b of bays) {
        const closest = (x: number, y: number) => cells.reduce<{ ball: Ball; far: number } | null>((best, { ball }) => {
          const distance = chosen.has(ball) ? 9 : Math.hypot(ball.x - x, ball.y - y);
          return distance < (best?.far ?? 0.2) ? { ball, far: distance } : best;
        }, null)?.ball;
        const side = b.spot < 0.5 ? 1 : -1;
        const cat = closest(b.x + side * 0.24, -0.52);
        if (cat) chosen.set(cat, 'cat');
        const smile = closest(b.x - side * 0.3, -0.32);
        if (smile) chosen.set(smile, 'smile');
      }
      for (const { col, level, ball } of cells) {
        const [kindRoll, spin, turn, cut, plain, meat] = rolls(ball.own, 6);
        const pressed = around(level).map(([dc, dl]) => (level + dl < 0 ? null : ballAt(col + dc, level + dl))).filter((other) => other?.on).map((other) => {
          const [dx, dy] = [other!.x - ball.x, other!.y - ball.y];
          return { angle: Math.atan2(dy, dx), wall: (Math.hypot(dx, dy) * ball.weight) / (ball.weight + other!.weight) - pitch * 0.012 };
        });
        const full = pitch * 0.58 * ball.weight;
        // Round where it is free and flat where a neighbour presses
        const outline = Array.from({ length: 36 }, (_, k): Dot => {
          const a = (k / 36) * TAU;
          let sum = full ** -12;
          for (const { angle, wall } of pressed) {
            const facing = Math.cos(a - angle);
            if (facing > 0.2) sum += (wall / facing) ** -12;
          }
          if (level === 0 && Math.sin(a) > 0.2) sum += ((pitch * 0.46) / Math.sin(a)) ** -12;
          const r = sum ** (-1 / 12);
          return [Math.cos(a) * r, Math.sin(a) * r];
        });
        const size = outline.reduce((most, [x, y]) => most + Math.hypot(x, y), 0) / 36;
        const unitOutline = outline.map(([x, y]): Dot => [x / size, y / size]);
        const trace = (grow: number) => (c: Ctx) => traceSmooth(c, unitOutline.map(([x, y]): Dot => [x * grow, y * grow]));
        const role = chosen.get(ball);
        const kind = wrap(Math.floor(kindRoll * 5) * 2 + col * 3 + level * 7, RINDS.length);
        pen.at(ball.x, floor + ball.y, size, (p) => {
          if (role === 'cat') roundCat(p, trace, ...coats[Math.floor(turn * 3)]);
          else if (role === 'smile') cutMelon(p, trace, fleshes[0], true);
          else if (cut < 0.13) cutMelon(p, trace, fleshes[Math.floor(meat * 4)], false);
          else melon(p, trace, kind, spin, (turn - 0.5) * 2.2, plain > rinds);
        }, 0, false, 0.05);
      }

      // ── In front of the hills ──
      const y = floor + 0.24;
      const shade = withAlpha(ink, night ? 0.4 : 0.22);
      for (const b of bays) {
        const x = b.x + bay / 2;
        const person = crowdAt(b.i, j, 9);
        const [there] = rolls(person, 1);
        const [one, two] = [wearOf(look, person, ground, hues), wearOf(look, person, ground, hues)];
        const scene = wrap(b.i + j * 2 + Math.floor(firstScene * 6), 6);
        const stand = (dx: number, size: number, wear: Wear, pose: Pose, extra: Extras = {}, mirror = false, dy = 0) => {
          pen.disc(shade, x + dx, y + dy + 0.01, size * 0.24, 0.03);
          pen.at(x + dx, y + dy, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.02);
        };
        if (scene !== 0 && there > market * 1.08) continue;
        if (scene === 0) {
          // The one with a door
          const r = 0.25;
          pen.disc(shade, x + 0.16, y, r * 1.1, 0.04);
          pen.at(x + 0.16, y - r * 0.96, r, (p) => {
            p.form(hollow, circle()(1.05), 0);
            melon(p, circle(), 6, 0.2, 0, false);
            p.box(deep(look, red, 0.35), -0.34, 0.02, 0.56, 0.9, [0.28, 0.28, 0, 0], 0.06);
            p.flat(lerpColor(yellow, pale, 0.3), -0.29, 0.08, 0.46, 0.82, [0.23, 0.23, 0, 0]);
            p.poly(red, [[0.18, 0.12], [0.5, 0.0], [0.5, 1.02], [0.18, 0.92]], 0.05);
            p.disc(yellow, 0.42, 0.54, 0.05);
            // Who lives there
            p.ball(lerpColor(ink, pale, 0.5), -0.12, 0.62, 0.13, 0.17, 0, 0.04);
            for (const s of [-1, 1]) {
              p.ball(lerpColor(ink, pale, 0.5), -0.12 + s * 0.12, 0.44, 0.07, 0.07, 0, 0.04);
              p.disc(ink, -0.12 + s * 0.05, 0.58, 0.022);
            }
            p.ball(lerpColor(yellow, pale, 0.3), 0.5, -0.3, 0.16, 0.16, 0, 0.06);
            p.line(deep(look, red, 0.35), 0.05, [0.5, -0.46], [0.5, -0.14]);
            p.line(deep(look, red, 0.35), 0.05, [0.34, -0.3], [0.66, -0.3]);
          });
          one.child = true;
          stand(-0.24, 0.5, one, FRONT.peek);
        } else if (scene === 1) {
          // It rolls away
          pen.disc(shade, x + 0.42, y, 0.15, 0.03);
          loose(pen, x + 0.42, y, 0.14, 0, 1.1);
          for (const [k, dx] of [0.2, 0.14, 0.22].entries()) pen.line(deep(look, ground, 0.4), 0.012, [x + dx, y - 0.05 - k * 0.09], [x + dx - 0.1, y - 0.05 - k * 0.09]);
          one.style = 6;
          one.legs = 'trousers';
          stand(-0.3, 0.66, one, FRONT.run);
        } else if (scene === 2) {
          // The scales think that a cat is a melon
          pen.disc(shade, x + 0.2, y + 0.01, 0.16, 0.03);
          pen.limb(wood, [[x + 0.2, y], [x + 0.2, y - 0.62]], [0.028, 0.02]);
          pen.box(wood, x + 0.08, y - 0.04, 0.24, 0.04, 0.02);
          pen.limb(wood, [[x - 0.06, y - 0.5], [x + 0.2, y - 0.58], [x + 0.46, y - 0.66]], [0.012, 0.018, 0.012]);
          for (const [dx, up] of [[-0.06, 0.5], [0.46, 0.66]]) {
            const plate = y - up + 0.3;
            for (const s of [-1, 1]) pen.line(ink, 0.007, [x + dx, y - up], [x + dx + s * 0.13, plate]);
            if (dx < 0) pen.at(x + dx, plate - 0.115, 0.125, (p) => roundCat(p, circle(1.05, 0.95), ...coats[wrap(b.serial, 3)]), 0, false, 0.06);
            else loose(pen, x + dx, plate + 0.01, 0.09, 2);
            pen.form(yellow, (c) => {
              c.moveTo(x + dx - 0.15, plate);
              c.quadraticCurveTo(x + dx, plate + 0.09, x + dx + 0.15, plate);
              c.closePath();
            });
          }
          stand(-0.38, 0.62, one, FRONT.weigh);
        } else if (scene === 3) {
          // Mother carries one on her head, the child hugs one
          one.legs = 'skirt';
          one.hat = 'none';
          stand(-0.16, 0.66, one, FRONT.head, { head: (h) => loose(h, 0, -0.9, 1.35, wrap(b.serial, RINDS.length)) });
          two.child = true;
          stand(0.3, 0.46, two, FRONT.hug, {}, true);
          loose(pen, x + 0.23, y - 0.17, 0.1, wrap(b.serial + 6, RINDS.length));
        } else if (scene === 4) {
          // A break
          for (const [k, dx] of [-0.24, 0.22].entries()) {
            const who = k ? two : one;
            who.child = k === 1;
            pen.disc(shade, x + dx, y + 0.01, 0.2, 0.03);
            pen.box(wood, x + dx - 0.13, y - 0.16, 0.26, 0.16, 0.01);
            pen.line(deep(look, wood, 0.4), 0.01, [x + dx - 0.12, y - 0.08], [x + dx + 0.12, y - 0.08]);
            stand(dx, k ? 0.5 : 0.62, who, FRONT.eat);
            slice(pen, x + dx, y - (k ? 0.28 : 0.345), 0.075, 0, fleshes[k ? 1 : 0]);
          }
        } else {
          // A barrow full, and a dog who hopes
          for (const [dx, up, r, kind] of [[0.2, 0.2, 0.11, 2], [0.41, 0.2, 0.11, 0], [0.3, 0.36, 0.11, 7]] as const) loose(pen, x + dx, y - up, r, kind);
          pen.poly(hues[wrap(b.serial + 2, hues.length)], [[x + 0.04, y - 0.27], [x + 0.58, y - 0.27], [x + 0.48, y - 0.1], [x + 0.14, y - 0.1]]);
          pen.limb(wood, [[x - 0.12, y - 0.29], [x + 0.14, y - 0.18]], [0.014, 0.014]);
          pen.ball(ink, x + 0.44, y - 0.07, 0.075);
          pen.disc(wood, x + 0.44, y - 0.07, 0.04);
          one.legs = 'trousers';
          stand(-0.34, 0.64, one, FRONT.push);
        }
      }
    }
    ctx.restore();
  },
};
