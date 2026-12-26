import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bangleSize', label: 'Bangle Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'colours', label: 'Colours (gold to all)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'stall', label: 'Stall (how full it is)', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Bangles ─────────

interface Metal {
  base: string;
  mark: string;
  gem: string;
}
/** From a place around the ring (0 to 1) and across its width (0 to 1) to the picture */
type Surface = (around: number, across: number) => Dot;
/** How often a design repeats, and one repeat: from `a` for the length `s` */
type Design = readonly [count: number, draw: (pen: Pen, at: Surface, a: number, s: number, metal: Metal, k: number) => void];

const patch = (pen: Pen, color: string, at: Surface, ...spots: Dot[]) => pen.facet(color, ...spots.map(([a, b]) => at(a, b)));

const DESIGNS: readonly Design[] = [
  // Slanted stripes
  [16, (pen, at, a, s, { mark }) => patch(pen, mark, at, [a, 0], [a + s * 0.5, 0], [a + s, 1], [a + s * 0.5, 1])],
  // Dots
  [16, (pen, at, a, s, { mark }) => patch(pen, mark, at, [a + s * 0.5, 0.22], [a + s * 0.74, 0.34], [a + s * 0.8, 0.5], [a + s * 0.74, 0.66], [a + s * 0.5, 0.78], [a + s * 0.26, 0.66], [a + s * 0.2, 0.5], [a + s * 0.26, 0.34])],
  // Zigzag
  [14, (pen, at, a, s, { mark }) => patch(pen, mark, at, [a, 0.1], [a + s * 0.5, 0.62], [a + s, 0.1], [a + s, 0.4], [a + s * 0.5, 0.92], [a, 0.4])],
  // Checks
  [20, (pen, at, a, s, { mark }, k) => patch(pen, mark, at, [a, k % 2 ? 0 : 0.5], [a + s, k % 2 ? 0 : 0.5], [a + s, k % 2 ? 0.5 : 1], [a, k % 2 ? 0.5 : 1])],
  // Diamonds with a stone
  [10, (pen, at, a, s, { mark, gem }) => {
    patch(pen, mark, at, [a, 0.5], [a + s * 0.5, 0.04], [a + s, 0.5], [a + s * 0.5, 0.96]);
    patch(pen, gem, at, [a + s * 0.3, 0.5], [a + s * 0.5, 0.3], [a + s * 0.7, 0.5], [a + s * 0.5, 0.7]);
  }],
  // Triangles against each other
  [14, (pen, at, a, s, { mark, gem }) => {
    patch(pen, mark, at, [a, 0], [a + s, 0], [a + s * 0.5, 0.5]);
    patch(pen, gem, at, [a, 1], [a + s, 1], [a + s * 0.5, 0.5]);
  }],
  // Two threads that cross
  [9, (pen, at, a, s, { mark, gem }) => {
    patch(pen, mark, at, [a, 0.05], [a + s * 0.16, 0.05], [a + s, 0.95], [a + s * 0.84, 0.95]);
    patch(pen, gem, at, [a + s * 0.84, 0.05], [a + s, 0.05], [a + s * 0.16, 0.95], [a, 0.95]);
  }],
  // Rails and little windows
  [18, (pen, at, a, s, { mark }) => {
    patch(pen, mark, at, [a, 0], [a + s, 0], [a + s, 0.18], [a, 0.18]);
    patch(pen, mark, at, [a, 0.82], [a + s, 0.82], [a + s, 1], [a, 1]);
    patch(pen, mark, at, [a + s * 0.3, 0.3], [a + s * 0.7, 0.3], [a + s * 0.7, 0.7], [a + s * 0.3, 0.7]);
  }],
  // Leaves on a branch
  [12, (pen, at, a, s, { mark, gem }, k) => {
    patch(pen, gem, at, [a, 0.46], [a + s, 0.46], [a + s, 0.56], [a, 0.56]);
    patch(pen, mark, at, [a, 0.5], [a + s * 0.3, k % 2 ? 0.1 : 0.9], [a + s * 0.9, k % 2 ? 0.08 : 0.92], [a + s * 0.6, k % 2 ? 0.42 : 0.58]);
  }],
  // Large stones in settings
  [8, (pen, at, a, s, { mark, gem }) => {
    patch(pen, mark, at, [a + s * 0.12, 0.5], [a + s * 0.25, 0.08], [a + s * 0.75, 0.08], [a + s * 0.88, 0.5], [a + s * 0.75, 0.92], [a + s * 0.25, 0.92]);
    patch(pen, gem, at, [a + s * 0.26, 0.5], [a + s * 0.36, 0.24], [a + s * 0.64, 0.24], [a + s * 0.74, 0.5], [a + s * 0.64, 0.76], [a + s * 0.36, 0.76]);
  }],
  // Broad blocks in three colours
  [12, (pen, at, a, s, { mark, gem }, k) => {
    if (k % 3) patch(pen, k % 3 === 1 ? mark : gem, at, [a, 0], [a + s, 0], [a + s, 1], [a, 1]);
  }],
  // Flowers
  [9, (pen, at, a, s, { mark, gem }) => {
    for (const [x, y] of [[0.5, 0.2], [0.76, 0.42], [0.68, 0.76], [0.32, 0.76], [0.24, 0.42]]) patch(pen, mark, at, [a + s * (x - 0.13), y], [a + s * x, y - 0.17], [a + s * (x + 0.13), y], [a + s * x, y + 0.17]);
    patch(pen, gem, at, [a + s * 0.38, 0.5], [a + s * 0.5, 0.35], [a + s * 0.62, 0.5], [a + s * 0.5, 0.65]);
  }],
  // Waves
  [11, (pen, at, a, s, { mark }) => patch(pen, mark, at, ...[0, 0.2, 0.4, 0.6, 0.8, 1].map((t): Dot => [a + s * t, 0.62 - Math.sin(t * TAU) * 0.26]), [a + s, 1], [a, 1])],
  // Steps
  [12, (pen, at, a, s, { mark, gem }) => {
    patch(pen, mark, at, [a, 1], [a, 0.66], [a + s * 0.25, 0.66], [a + s * 0.25, 0.33], [a + s * 0.75, 0.33], [a + s * 0.75, 0.66], [a + s, 0.66], [a + s, 1]);
    patch(pen, gem, at, [a + s * 0.38, 0.05], [a + s * 0.62, 0.05], [a + s * 0.62, 0.2], [a + s * 0.38, 0.2]);
  }],
  // Moons
  [12, (pen, at, a, s, { mark, gem }, k) => {
    patch(pen, k % 2 ? gem : mark, at, [a + s * 0.7, 0.12], [a + s * 0.3, 0.24], [a + s * 0.16, 0.5], [a + s * 0.3, 0.76], [a + s * 0.7, 0.88], [a + s * 0.46, 0.66], [a + s * 0.42, 0.5], [a + s * 0.46, 0.34]);
  }],
];

/** Seen from the front: a ring with the radius one */
function frontRing(pen: Pen, metal: Metal, design: number, spin: number) {
  const inner = 0.63;
  pen.form(metal.base, (c) => {
    c.arc(0, 0, 1, 0, TAU);
    c.moveTo(inner, 0);
    c.arc(0, 0, inner, TAU, 0, true);
  });
  const [count, draw] = DESIGNS[design];
  const n = Math.max(6, Math.round(count * 1.3));
  // Checks and blocks have to close
  const whole = design === 10 ? Math.round(n / 3) * 3 : n + (n % 2);
  const at: Surface = (around, across) => polar(mix(0.94, inner + 0.06, across), around * TAU + spin);
  for (let k = 0; k < whole; k++) draw(pen, at, k / whole, 1 / whole, metal, k);
  // The light comes from the upper left, the inside edge has some depth
  pen.arc(withAlpha(pen.look.ink, 0.3), 0.07, 0, 0, inner + 0.03, Math.PI * 1.02, Math.PI * 1.98);
  pen.arc(withAlpha(pen.look.pale, 0.8), 0.06, 0, 0, 0.9, Math.PI * 1.12, Math.PI * 1.42);
  pen.arc(withAlpha(pen.look.pale, 0.55), 0.05, 0, 0, 0.8, Math.PI * 0.18, Math.PI * 0.34);
}

/** Seen from the side and a little from above: radius one, `high` is its width. Its lower edge lies around y = 0. */
function sideRing(pen: Pen, metal: Metal, design: number, spin: number, high: number, flat = 0.3, open = true) {
  const { look } = pen;
  const band = (c: Ctx) => {
    c.ellipse(0, -high, 1, flat, 0, Math.PI, 0, true);
    c.lineTo(1, 0);
    c.ellipse(0, 0, 1, flat, 0, 0, Math.PI);
    c.closePath();
  };
  if (open) {
    // The inside at the back
    pen.form(deep(look, metal.base, 0.5), (c) => c.ellipse(0, -high, 1, flat, 0, 0, TAU));
    pen.clip((c) => c.ellipse(0, -high, 0.93, flat * 0.9, 0, 0, TAU), () => pen.disc(deep(look, metal.base, 0.25), 0, -high + flat * 1.25, 0.93, flat));
  }
  pen.form(metal.base, band);
  const [count, draw] = DESIGNS[design];
  const n = design === 10 ? 12 : count + (count % 2);
  const at: Surface = (around, across) => {
    const a = Math.max(0, Math.min(Math.PI, around * TAU));
    return [Math.cos(a), Math.sin(a) * flat - high * (1 - mix(0.06, 0.94, across))];
  };
  const turn = Math.floor(spin * 3) / 3;
  for (let k = -1; k <= n / 2; k++) if ((k + 1 + turn) / n > 0) draw(pen, at, (k + turn) / n, 1 / n, metal, k + 1);
  const shine = (from: number, to: number, alpha: number) => patch(pen, withAlpha(look.pale, alpha), at, [from, 0], [to, 0], [to, 1], [from, 1]);
  shine(0.34, 0.385, 0.55);
  shine(0.4, 0.415, 0.45);
  patch(pen, withAlpha(look.ink, 0.22), at, [0, 0], [0.05, 0], [0.1, 0], [0.1, 1], [0.05, 1], [0, 1]);
}

// ── People, seen from the front ─────────

const SHOP = {
  squeeze: { hands: [[-0.02, -0.6], [0.1, -0.62]], arms: [1, -1], nod: 0.14, mood: 'puff' },
  proud: { hands: [[-0.34, -0.93], [0.34, -0.93]], arms: [1, -1], nod: 0, mood: 'laugh' },
  admire: { hands: [[-0.16, -0.56], [0.2, -0.98]], arms: [1, 1], nod: 0.16, mood: 'smile' },
  shock: { hands: [[-0.15, -0.88], [0.15, -0.88]], arms: [-1, 1], nod: 0, mood: 'open' },
  present: { hands: [[-0.3, -0.68], [0.3, -0.68]], arms: [1, -1], nod: -0.08, mood: 'smile' },
  shake: { hands: [[-0.15, -0.54], [0.25, -1.03]], arms: [1, 1], nod: 0.1, mood: 'shut' },
} satisfies Record<string, Pick<Pose, 'hands' | 'arms' | 'nod' | 'mood'>>;

/** Somebody with bangles from each wrist up to `full` of the arm */
function wearer(pen: Pen, wear: Wear, what: keyof typeof SHOP, full: readonly [number, number], colors: readonly string[], extra: Extras = {}) {
  const pose = SHOP[what];
  drawPerson(pen, wear, { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.05, 0], [0.05, 0]], face: 0, ...pose }, extra);
  for (const i of [0, 1] as const) {
    const hand: Dot = pose.hands[i];
    const start: Dot = [(i ? 1 : -1) * 0.074 * wear.build, -0.729];
    const joint = elbow(start, hand, 0.168, 0.162, pose.arms[i]);
    const n = Math.round(full[i] * 15);
    for (let k = 0; k < n; k++) {
      const t = 0.24 + k * 0.125;
      const [from, to, part] = t < 1 ? [hand, joint, t] : [joint, start, t - 1];
      if (part > 0.98) continue;
      const [x, y] = between(from, to, part);
      const a = Math.atan2(to[1] - from[1], to[0] - from[0]) + Math.PI / 2;
      const color = colors[(k * 2 + i) % colors.length];
      pen.limb(color, [polar(0.04, a, x, y), polar(-0.04, a, x, y)], [0.0085, 0.0085], 0.007);
    }
  }
}

function sparrow(pen: Pen, brown: string, ring: string) {
  const { look } = pen;
  pen.poly(deep(look, brown, 0.3), [[-0.5, -0.5], [-1.35, -0.62], [-1.3, -0.4], [-0.5, -0.22]], 0.07);
  for (const x of [-0.08, 0.18]) pen.line(look.ink, 0.07, [x, -0.1], [x + 0.03, 0.05]);
  pen.ball(lerpColor(brown, look.pale, 0.55), 0, -0.45, 0.62, 0.42, -0.2, 0.07);
  pen.blob(deep(look, brown, 0.15), [[0.2, -0.62], [-0.3, -0.72], [-0.85, -0.42], [-0.2, -0.26]], 0.07);
  pen.ball(brown, 0.42, -0.95, 0.36, 0.34, 0, 0.07);
  pen.disc(look.pale, 0.55, -0.86, 0.18, 0.14);
  pen.poly(look.ink, [[0.74, -1.02], [1.02, -0.92], [0.74, -0.84]], 0);
  pen.disc(look.ink, 0.54, -1.02, 0.055);
  pen.at(0.33, -0.66, 0.36, (p) => sideRing(p, { base: ring, mark: look.pale, gem: look.ink }, 1, 0, 0.42, 0.3, false), 0.35, false, 0.18);
}

/** Looks over the counter, one unit from horn to horn */
function bull(pen: Pen, hide: string, pale: string, metal: Metal) {
  const { look } = pen;
  pen.blob(hide, [[0, -0.52], [0.36, -0.36], [0.5, 0.3], [-0.5, 0.3], [-0.36, -0.36]]);
  for (const s of [-1, 1]) {
    pen.limb(lerpColor(pale, look.ink, 0.12), [[s * 0.15, -0.6], [s * 0.42, -0.66], [s * 0.48, -0.95]], [0.07, 0.055, 0.012]);
    pen.blob(hide, [[s * 0.18, -0.52], [s * 0.42, -0.5], [s * 0.4, -0.38], [s * 0.2, -0.42]]);
  }
  pen.blob(hide, [[0, -0.7], [0.21, -0.6], [0.17, -0.28], [0.17, -0.1], [0, -0.04], [-0.17, -0.1], [-0.17, -0.28], [-0.21, -0.6]]);
  pen.blob(pale, [[0, -0.27], [0.18, -0.2], [0.17, -0.06], [0, 0], [-0.17, -0.06], [-0.18, -0.2]]);
  pen.blob(lerpColor(hide, look.ink, 0.35), [[0, -0.76], [0.13, -0.66], [0.05, -0.52], [0, -0.44], [-0.06, -0.52], [-0.13, -0.66]]);
  const eye = distinct(hide, [look.ink, look.pale], 60);
  for (const s of [-1, 1]) {
    pen.disc(eye, s * 0.115, -0.43, 0.024, 0.03);
    pen.disc(look.ink, s * 0.07, -0.16, 0.025, 0.018);
  }
  pen.arc(look.ink, 0.014, 0, -0.12, 0.07, 0.4, Math.PI - 0.4);
  pen.at(0.475, -0.76, 0.115, (p) => sideRing(p, metal, 5, 0, 0.5, 0.32, false), -0.12, false, 0.09);
}

// scheme-mode: semantic — bg tints the cloths, foregrounds for the bangles, gold and skin stay natural
export const bangleStallRings: PatternGenerator = {
  name: 'bangle-stall-rings',
  displayName: 'Bangle Stall Rings',
  description:
    'A stall with a thousand bangles in towers and swinging chains: an aunt tests whether her hand still fits, a girl wears them up to the shoulder, a bull has one on a horn, and the smallest is on a sparrow.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bangleSize = getParam(options, paramDefs, 'bangleSize');
    const colours = getParam(options, paramDefs, 'colours');
    const stall = getParam(options, paramDefs, 'stall');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 66);
    const [slideX, slideY, firstDesign, firstScene, firstBack] = rolls(forkRand(rand), 5);
    const ringAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const hues = single ? look.brights : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.5));
    const gold = lerpColor(near(look, 46, 0.76), pale, 0.1);
    const wood = lerpColor(near(look, 26, 0.32), ink, 0.12);
    const cloths = (single ? look.brights : [near(look, 330, 0.5), near(look, 46, 0.7), near(look, 170, 0.5)]).map((color) => (night ? lerpColor(bg, color, 0.24) : lerpColor(lerpColor(bg, pale, 0.3), color, 0.3)));
    const metalOf = (roll: number, serial: number): Metal => {
      const golden = roll > colours;
      const base = golden ? [gold, lerpColor(gold, pale, 0.45), deep(look, gold, 0.2)][wrap(serial, 3)] : [...hues, pale][wrap(serial, hues.length + 1)];
      const marks = golden ? [deep(look, gold, 0.5), pale, deep(look, gold, 0.65)] : [gold, pale, ink, ...hues];
      const mark = distinct(base, [marks[wrap(serial * 2, marks.length)], ...marks, ink], 110);
      return { base, mark, gem: distinct(mark, golden ? [pale, ink] : [hues[wrap(serial + 2, hues.length)], ...hues, pale, ink].filter((color) => color !== base), 90) };
    };

    const bay = 1.6;
    const down = 1.74;
    const [offX, offY] = [(slideX - 0.5) * bay, (slideY - 0.5) * 0.4 + 0.66];
    const [i0, i1] = [Math.floor((-halfX - offX) / bay) - 1, Math.ceil((halfX - offX) / bay) + 1];
    const [j0, j1] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY + 1.8) / down)];
    const n = DESIGNS.length;
    const start = Math.floor(firstDesign * n);

    for (let j = j0; j <= j1; j++) {
      const floor = offY + j * down;
      const shift = offX + wrap(j, 2) * bay * 0.5;
      const cloth = cloths[wrap(j + Math.floor(firstBack * 3), cloths.length)];
      const top = floor - 1.56;
      const counter = floor - 0.24;
      pen.flat(cloth, -halfX - 0.1, top - 0.08, halfX * 2 + 0.2, 1.9);
      // The cloth at the back falls in folds and has a quiet print
      for (let x = Math.floor((-halfX - offX) / 0.43) * 0.43 + offX; x < halfX + 0.4; x += 0.43) {
        pen.facet(withAlpha(ink, night ? 0.14 : 0.05), [x, top], [x + 0.12, top], [x + 0.2, floor], [x - 0.04, floor]);
        for (let k = 0; k < 4; k++) for (let petal = 0; petal < 4; petal++) {
          const [px, py] = [x + 0.29, top + 0.2 + k * 0.36 + (Math.round((x - offX) / 0.43) % 2) * 0.18];
          pen.disc(withAlpha(pale, night ? 0.1 : 0.34), ...polar(0.035, petal * 1.571 + 0.785, px, py), 0.026);
        }
      }

      const R = 0.2 * bangleSize;
      // ── Chains that hang from the rail ──
      const chains = Math.max(3, Math.round(4.4 / bangleSize));
      for (let i = i0; i <= i1; i++) for (let k = 0; k < 6; k++) {
        const own = ringAt(i, j, k);
        const [swing, long, there] = rolls(own, 3);
        if (k >= chains || there > stall * 1.3) {
          continue;
        }
        const x = shift + (i + (k + 0.5) / chains) * bay;
        const lean = (swing - 0.5) * 0.36;
        // Short ones where the heads are
        const links = k === 0 || k === chains - 1 ? 3 + Math.floor(long * 1.6) : 1 + Math.floor(long * 1.99);
        const sizes = Array.from({ length: links }, (_, m) => R * (1 - m * 0.07) * (0.86 + fract(long * 7 + m * 0.37) * 0.24));
        let [cx, cy] = [x, top + 0.05];
        const spots = sizes.map((r, m) => {
          cx += Math.sin(lean) * (m ? sizes[m - 1] * 0.74 + r * 0.74 : r * 0.84);
          cy += Math.cos(lean) * (m ? sizes[m - 1] * 0.74 + r * 0.74 : r * 0.84);
          return { x: cx, y: cy, r };
        });
        for (const [m, spot] of spots.entries()) {
          const serial = i * 5 + j * 7 + k * 4 + m * 3 + start;
          const roll = fract(long * 13 + m * 0.41);
          pen.at(spot.x, spot.y, spot.r, (p) => frontRing(p, metalOf(roll, serial), wrap(serial * 4 + m, n), swing), lean, false, 0.05);
          // It goes through the one above: that one covers it on the right
          if (m > 0) {
            const above = spots[m - 1];
            pen.ctx.save();
            pen.ctx.beginPath();
            pen.ctx.rect(spot.x + 0.004, spot.y - spot.r * 1.1, spot.r, spot.r * 0.72);
            pen.ctx.clip();
            pen.at(above.x, above.y, above.r, (p) => frontRing(p, metalOf(fract(long * 13 + (m - 1) * 0.41), serial - 3), wrap((serial - 3) * 4 + m - 1, n), swing), lean, false, 0.05);
            pen.ctx.restore();
          }
        }
        // They ring
        const last = spots[links - 1];
        if (Math.abs(lean) > 0.12) for (const s of [-1, 1]) for (const q of [0, 1]) pen.arc(withAlpha(distinct(cloth, [ink, pale], 60), 0.65), 0.011, last.x, last.y, last.r * (1.18 + q * 0.17), s > 0 ? 0.25 : Math.PI - 0.75, s > 0 ? 0.75 : Math.PI - 0.25);
      }
      pen.box(wood, -halfX - 0.1, top - 0.03, halfX * 2 + 0.2, 0.075);
      pen.line(lerpColor(wood, pale, 0.3), 0.012, [-halfX, top - 0.008], [halfX, top - 0.008]);

      // ── Who stands at the counter ──
      const buyers = hues.concat(gold);
      for (let i = i0; i <= i1; i++) {
        const x = shift + (i + 0.5) * bay;
        const scene = wrap(i + j * 2 + Math.floor(firstScene * 6), 6);
        const people = [0, 1].map((k) => {
          const person = crowdAt(i, j, k);
          const [hat, there] = rolls(person, 2);
          const wear = wearOf(look, person, cloth, hues);
          wear.sleeve = 0.4;
          wear.hat = hat < 0.16 ? 'veil' : hat < 0.3 ? 'scarf' : hat < 0.4 ? 'turban' : hat < 0.48 ? 'bow' : 'none';
          return { wear, there };
        });
        const stand = (k: number, dx: number, size: number, what: keyof typeof SHOP, full: readonly [number, number], extra: Extras = {}, more?: (p: Pen) => void) => {
          people[k].wear.child = size < 0.85;
          pen.at(x + dx, counter + size * 0.47, size, (p) => {
            wearer(p, people[k].wear, what, full, [buyers[wrap(i, buyers.length)], gold, buyers[wrap(i + 2, buyers.length)], pale], extra);
            more?.(p);
          }, 0, false, 0.017);
        };
        if (scene === 0) {
          // Does it still fit?
          Object.assign(people[0].wear, { build: 1.3, style: 2, hat: 'none', hair: distinct(people[0].wear.skin, [lerpColor(ink, pale, 0.7), pale], 40) });
          stand(0, -0.18, 1, 'squeeze', [0, 0.2], {}, (p) => {
            for (const [y, long] of [[-0.645, 0.09], [-0.622, 0.11], [-0.6, 0.105], [-0.578, 0.08]]) p.limb(people[0].wear.skin, [[-0.02, -0.61], [long, y]], [0.02, 0.012], 0.01);
            p.at(-0.035, -0.61, 0.07, (q) => sideRing(q, metalOf(0, i + 1), 4, 0, 0.7, 0.3, false), Math.PI / 2 - 0.05, false, 0.1);
            for (const s of [-1, 1]) p.blob(lerpColor(pale, near(look, 205, 0.6), 0.4), [[s * 0.15, -1.0], [s * 0.18, -0.95], [s * 0.15, -0.93], [s * 0.125, -0.95]], 0.007);
          });
          stand(1, 0.36, 0.76, 'shock', [0.2, 0.2]);
        } else if (scene === 1) {
          // Up to the shoulder
          stand(1, 0.42, 0.96, 'shock', [0.2, 0.2]);
          stand(0, -0.16, 0.8, 'proud', [0.95, 0.95]);
        } else if (scene === 2) {
          pen.at(x + 0.06, counter + 0.03, 0.86, (p) => bull(p, single ? look.brights[1] : lerpColor(near(look, 24, 0.3), ink, 0.1), lerpColor(pale, single ? look.brights[0] : near(look, 24, 0.6), 0.25), metalOf(0, i + 4)), 0.05, false, 0.012);
          stand(0, -0.5, 0.94, 'shock', [0.27, 0.27]);
        } else if (scene === 3) {
          // A mirror shows the other side
          stand(0, -0.26, 1, 'admire', [0.12, 0.42]);
          pen.at(x + 0.32, counter - 0.36, 0.25, (p) => {
            p.limb(gold, [[0, 0.9], [0, 1.45]], [0.1, 0.13], 0.04);
            p.ball(gold, 0, 0, 1.0, 1.12, 0, 0.04);
            for (let k = 0; k < 14; k++) p.disc(deep(look, gold, 0.35), ...polar(0.9, (k / 14) * TAU), 0.05);
            const glass = (c: Ctx) => c.ellipse(0, 0, 0.78, 0.9, 0, 0, TAU);
            p.form(lerpColor(pale, near(look, 205, 0.6), 0.3), glass, 0.04);
            p.clip(glass, () => {
              p.blob(people[0].wear.top, [[-0.6, 1.1], [-0.36, 0.52], [0.2, 0.5], [0.5, 1.1]], 0.04);
              p.at(-0.06, 0.06, 0.4, (q) => drawHead(q, people[0].wear, 0, 'laugh'), -0.12, false, 0.1);
              p.facet(withAlpha(pale, 0.4), [0.1, -1], [0.42, -1], [-0.3, 1], [-0.62, 1]);
            });
          }, 0.06, false, 0.04);
        } else if (scene === 4) {
          people[0].wear.hat = 'turban';
          stand(1, 0.46, 0.78, 'shake', [0.2, 0.5]);
          stand(0, -0.14, 1, 'present', [0.3, 0.3], {}, (p) => {
            for (const s of [-1, 1]) for (let k = 0; k < 3; k++) p.at(s * 0.3, -0.72 - k * 0.055, 0.1, (q) => sideRing(q, metalOf(0, i + k * 2 + s), wrap(i + k * 3 + s, n), 0, 0.5), 0, false, 0.08);
          });
        } else {
          // A mother and a child who makes music
          stand(0, -0.3, 1, 'admire', [0.2, 0.5]);
          stand(1, 0.28, 0.78, 'shake', [0.1, 0.42]);
        }
      }

      // ── The counter with the towers ──
      const front = hues[wrap(j + Math.floor(firstBack * 5), hues.length)];
      pen.flat(withAlpha(ink, 0.18), -halfX - 0.1, counter - 0.04, halfX * 2 + 0.2, 0.05);
      pen.box(lerpColor(front, pale, 0.3), -halfX - 0.1, counter, halfX * 2 + 0.2, 0.2);
      pen.box(front, -halfX - 0.1, counter + 0.16, halfX * 2 + 0.2, 0.4);
      const scallop = 0.215;
      for (let x = Math.floor((-halfX - offX) / scallop) * scallop + offX; x < halfX + scallop; x += scallop) {
        pen.form(gold, (c) => c.arc(x, counter + 0.16, scallop / 2, 0, Math.PI), 0.008);
        pen.disc(front, x, counter + 0.19, 0.032);
        pen.disc(gold, x + scallop / 2, counter + 0.31, 0.022);
      }
      for (let i = i0; i <= i1; i++) for (let k = 0; k < 6; k++) {
        const own = ringAt(i, j, 20 + k);
        const [tall, jig, there, bird] = rolls(own, 4);
        const x = shift + (i + [0.0, 0.13, 0.87, 0.3, 0.52, 0.71][k]) * bay + (jig - 0.5) * 0.05;
        const y = counter + [0.09, 0.15, 0.15, 0.13, 0.16, 0.13][k];
        const r = R * [0.95, 0.72, 0.66, 0.6, 0.56, 0.62][k];
        const count = Math.max(1, Math.round((k > 2 ? 1 + tall * 1.4 : k ? 2 + tall * 2 : 5 + tall * 3) * mix(0.5, 1.05, stall)));
        if (k && there > stall) continue;
        pen.disc(withAlpha(ink, 0.22), x + 0.03, y + 0.02, r * 1.15, r * 0.36);
        let up = 0;
        for (let m = 0; m < count; m++) {
          const serial = i * 7 + j * 3 + k * 5 + m + start;
          const size = r * (0.94 + fract(tall * 11 + m * 0.618) * 0.06);
          const high = 0.36 + fract(jig * 9 + m * 0.37) * 0.22;
          pen.at(x + (fract(jig * 5 + m * 0.71) - 0.5) * 0.016, y - up, size, (p) => sideRing(p, metalOf(fract(tall * 17 + m * 0.29), serial), wrap(serial * 2 + k, n), fract(m * 0.37), high, 0.3, m === count - 1), 0, false, 0.05);
          up += size * high;
        }
        if (k === 0 && bird < 0.55) pen.at(x + r * 0.2, y - up + r * 0.28, 0.13, (p) => sparrow(p, single ? look.brights[1] : lerpColor(near(look, 26, 0.42), pale, 0.08), hues[wrap(i, hues.length)]), 0, bird < 0.27, 0.07);
      }
    }
    ctx.restore();
  },
};
