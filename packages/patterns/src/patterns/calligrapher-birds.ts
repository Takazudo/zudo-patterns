import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'strokeWidth', label: 'Stroke Width', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flourishes', label: 'Flourishes', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'birds', label: 'Birds (some to a flock)', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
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

/** A stroke of the reed pen: thick across the nib, thin along it, pointed at both ends */
function reed(pen: Pen, color: string, points: readonly Dot[], wide: number, taper = 0.22) {
  const { ctx, pixel } = pen;
  const spots = sampleLimb(points, points.map(() => 1), points.length < 3 ? 6 : pixel > 90 ? 10 : 6);
  const last = spots.length - 1;
  const sides = spots.map(([x, y], i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const t = i / last;
    const press = Math.min(1, t / taper, (1 - t) / taper);
    const w = Math.max(0.35 / pixel, wide * (0.3 + 0.7 * Math.abs(Math.sin(way + 0.75))) * Math.sin((press * Math.PI) / 2));
    return [x, y, Math.sin(way) * w, Math.cos(way) * w];
  });
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y, dx, dy] of sides) ctx.lineTo(x + dx, y - dy);
  for (let i = last; i >= 0; i--) ctx.lineTo(sides[i][0] - sides[i][2], sides[i][1] + sides[i][3]);
  ctx.closePath();
  ctx.fill();
}
/** A bird written with a few strokes. It looks to the right and stands on y = 0. */
interface Hand {
  body: readonly Dot[];
  /** From the breast to the head */
  neck: readonly Dot[];
  thick: number;
  head: readonly [x: number, y: number, r: number];
  bill: readonly Dot[];
  tail: readonly (readonly Dot[])[];
  wing: readonly (readonly Dot[])[];
  legs: readonly (readonly Dot[])[];
  crest?: readonly (readonly Dot[])[];
  /** Made of dots alone */
  dots?: boolean;
}
/** The same stroke again and again, each a little further round */
const fan = (count: number, from: number, to: number, long: number, x: number, y: number, curl = 0.25): Dot[][] =>
  Array.from({ length: count }, (_, i) => {
    const angle = mix(from, to, count < 2 ? 0 : i / (count - 1));
    const end = polar(long, angle, x, y);
    return [[x, y], polar(long * 0.55, angle - curl * 0.55, x, y), end, polar(long * 1.02, angle + curl * 0.55, x, y)];
  });
/** The strokes of a folded wing, one below the other */
const folded = (count: number, x: number, y: number, long: number, gap: number, rise = 0.1): Dot[][] =>
  Array.from({ length: count }, (_, i) => [[x, y + i * gap * 0.35], [x - long * 0.35, y - rise + i * gap], [x - long * 0.75, y + rise * 0.3 + i * gap], [x - long * (1 - i * 0.12), y + rise * 1.5 + i * gap * 0.7]]);
const HANDS: readonly Hand[] = [
  { // Stork
    body: [[0.16, -0.62], [0, -0.7], [-0.22, -0.62], [-0.42, -0.48], [-0.2, -0.42], [0.06, -0.44]],
    neck: [[0.1, -0.56], [0.26, -0.72], [0.18, -0.92], [0.27, -1.08]], thick: 0.075, head: [0.28, -1.1, 0.085],
    bill: [[0.33, -1.15], [0.8, -1.0], [0.33, -1.05]],
    tail: fan(3, 2.75, 3.1, 0.3, -0.3, -0.52), wing: folded(4, 0.08, -0.62, 0.5, 0.055),
    legs: [[[-0.04, -0.46], [-0.02, -0.24], [-0.06, 0]], [[0.04, -0.46], [0.2, -0.3], [0.06, -0.2]]],
  },
  { // Peacock
    body: [[0.24, -0.46], [0.1, -0.6], [-0.1, -0.5], [-0.24, -0.34], [-0.02, -0.24], [0.18, -0.3]],
    neck: [[0.16, -0.44], [0.32, -0.6], [0.22, -0.78], [0.3, -0.92]], thick: 0.075, head: [0.31, -0.93, 0.075],
    bill: [[0.37, -0.97], [0.48, -0.91], [0.36, -0.89]],
    tail: fan(9, 2.5, 4.35, 0.72, -0.1, -0.42, 0.35), wing: folded(3, 0.14, -0.5, 0.34, 0.06),
    legs: [[[0, -0.26], [0.02, -0.12], [-0.02, 0]], [[0.1, -0.28], [0.13, -0.13], [0.1, 0]]],
    crest: fan(3, -2.0, -1.2, 0.17, 0.3, -0.97, 0.1),
  },
  { // Swan
    body: [[0.3, -0.36], [0.06, -0.44], [-0.28, -0.44], [-0.56, -0.54], [-0.42, -0.2], [-0.1, -0.08], [0.22, -0.14]],
    neck: [[0.2, -0.24], [0.44, -0.44], [0.2, -0.68], [0.14, -0.9], [0.34, -0.98]], thick: 0.085, head: [0.36, -0.96, 0.085],
    bill: [[0.42, -1.0], [0.58, -0.86], [0.4, -0.9]],
    tail: fan(3, 3.3, 3.8, 0.26, -0.4, -0.44), wing: folded(5, 0.12, -0.38, 0.6, 0.06, 0.12),
    legs: [[[-0.5, -0.02], [-0.2, 0.03], [0.1, -0.02], [0.42, 0.02]]],
  },
  { // Sparrow, dots alone
    body: [[0.28, -0.42], [0.08, -0.56], [-0.18, -0.46], [-0.34, -0.26], [-0.08, -0.12], [0.2, -0.18]],
    neck: [[0.12, -0.4], [0.2, -0.52], [0.22, -0.58]], thick: 0.11, head: [0.22, -0.6, 0.15],
    bill: [[0.35, -0.66], [0.47, -0.58], [0.35, -0.55]],
    tail: [[[-0.26, -0.3], [-0.42, -0.26], [-0.64, -0.32]], [[-0.26, -0.26], [-0.42, -0.2], [-0.62, -0.22]]], wing: folded(3, 0.1, -0.42, 0.4, 0.07),
    legs: [[[0.02, -0.14], [0.03, 0]], [[0.12, -0.16], [0.14, 0]]], dots: true,
  },
  { // Rooster
    body: [[0.24, -0.44], [0.04, -0.56], [-0.16, -0.5], [-0.32, -0.5], [-0.26, -0.28], [0, -0.18], [0.2, -0.26]],
    neck: [[0.1, -0.36], [0.22, -0.56], [0.2, -0.78]], thick: 0.13, head: [0.23, -0.84, 0.1],
    bill: [[0.31, -0.89], [0.45, -0.82], [0.31, -0.78]],
    tail: fan(6, 3.2, 4.5, 0.52, -0.24, -0.46, -0.9), wing: folded(4, 0.12, -0.44, 0.38, 0.055),
    legs: [[[-0.04, -0.2], [0.0, -0.1], [-0.04, 0]], [[0.08, -0.22], [0.13, -0.1], [0.1, 0]]],
    crest: fan(4, -2.4, -1.0, 0.16, 0.2, -0.9, 0.3),
  },
  { // Swallow in the air
    body: [[0.36, -0.52], [0.14, -0.6], [-0.12, -0.5], [-0.28, -0.4], [-0.04, -0.38], [0.24, -0.42]],
    neck: [[0.16, -0.5], [0.26, -0.52], [0.34, -0.54]], thick: 0.085, head: [0.38, -0.54, 0.095],
    bill: [[0.46, -0.58], [0.58, -0.52], [0.46, -0.51]],
    tail: [[[-0.2, -0.44], [-0.42, -0.42], [-0.66, -0.56], [-0.82, -0.58]], [[-0.2, -0.42], [-0.4, -0.32], [-0.56, -0.12], [-0.72, -0.06]]],
    wing: [...fan(5, -2.75, -1.95, 0.72, 0.1, -0.52, 0.45), ...fan(4, 2.0, 2.6, 0.46, 0.12, -0.44, -0.45)],
    legs: [],
  },
  { // Hoopoe
    body: [[0.24, -0.44], [0.04, -0.56], [-0.2, -0.44], [-0.38, -0.22], [-0.1, -0.16], [0.16, -0.22]],
    neck: [[0.1, -0.38], [0.22, -0.52], [0.2, -0.66]], thick: 0.11, head: [0.22, -0.72, 0.1],
    bill: [[0.3, -0.78], [0.5, -0.74], [0.68, -0.6], [0.48, -0.69], [0.3, -0.69]],
    tail: fan(4, 2.45, 2.85, 0.42, -0.26, -0.28), wing: folded(5, 0.1, -0.46, 0.44, 0.055),
    legs: [[[0, -0.18], [0.02, 0]], [[0.09, -0.2], [0.13, 0]]],
    crest: fan(6, -2.95, -1.35, 0.32, 0.18, -0.76, 0.12),
  },
  { // Owl, seen from the front
    body: [[0, -0.84], [0.26, -0.72], [0.31, -0.42], [0.2, -0.12], [0, -0.06], [-0.2, -0.12], [-0.31, -0.42], [-0.26, -0.72]],
    neck: [], thick: 0, head: [0, -0.66, 0], bill: [[-0.05, -0.62], [0.05, -0.62], [0, -0.5]],
    tail: fan(3, 1.35, 1.8, 0.24, 0, -0.14, 0),
    wing: [-1, 1].flatMap((s) => [0, 1, 2].map((i) => [[s * 0.28, -0.6 + i * 0.05], [s * (0.44 - i * 0.03), -0.4 + i * 0.04], [s * (0.36 - i * 0.04), -0.14], [s * (0.22 - i * 0.03), -0.02]] as Dot[])),
    legs: [[[-0.08, -0.08], [-0.1, 0.02]], [[0.08, -0.08], [0.1, 0.02]]],
    crest: [[[-0.12, -0.78], [-0.24, -0.86], [-0.3, -1.0]], [[0.12, -0.78], [0.24, -0.86], [0.3, -1.0]]],
  },
  { // Parrot
    body: [[0.18, -0.6], [0.02, -0.72], [-0.18, -0.58], [-0.3, -0.34], [-0.12, -0.22], [0.12, -0.32]],
    neck: [[0.02, -0.5], [0.1, -0.68], [0.12, -0.8]], thick: 0.13, head: [0.14, -0.84, 0.135],
    bill: [[0.22, -0.93], [0.38, -0.88], [0.35, -0.7], [0.29, -0.79], [0.22, -0.78]],
    tail: [0, 1, 2, 3].map((i) => [[-0.2, -0.36], [-0.32 - i * 0.03, -0.14 + i * 0.02], [-0.44 - i * 0.05, 0.1 - i * 0.04], [-0.42 - i * 0.09, 0.26 - i * 0.07]]),
    wing: folded(4, 0.06, -0.6, 0.42, 0.075, 0.02),
    legs: [[[0, -0.26], [0.06, -0.12], [0.02, 0]], [[0.08, -0.3], [0.15, -0.14], [0.12, 0]]],
    crest: fan(3, -2.6, -2.0, 0.24, 0.1, -0.94, 0.5),
  },
  { // Crane that lifts off
    body: [[0.24, -0.62], [0.02, -0.7], [-0.2, -0.58], [-0.36, -0.42], [-0.1, -0.42], [0.14, -0.48]],
    neck: [[0.12, -0.58], [0.34, -0.62], [0.42, -0.8], [0.58, -0.88]], thick: 0.065, head: [0.6, -0.89, 0.075],
    bill: [[0.65, -0.93], [0.92, -0.92], [0.65, -0.86]],
    tail: fan(3, 2.7, 3.2, 0.26, -0.26, -0.48), wing: fan(7, -2.9, -1.5, 0.66, 0.02, -0.62, 0.5),
    legs: [[[-0.14, -0.46], [-0.34, -0.28], [-0.6, -0.1]], [[-0.06, -0.46], [-0.22, -0.24], [-0.44, 0]]],
  },
  { // Duck
    body: [[0.28, -0.34], [0.04, -0.4], [-0.26, -0.38], [-0.5, -0.46], [-0.36, -0.16], [-0.06, -0.08], [0.2, -0.14]],
    neck: [[0.16, -0.26], [0.26, -0.42], [0.22, -0.56]], thick: 0.11, head: [0.26, -0.62, 0.125],
    bill: [[0.36, -0.67], [0.56, -0.6], [0.54, -0.54], [0.36, -0.55]],
    tail: fan(3, 3.4, 4.0, 0.24, -0.42, -0.38, -0.9), wing: folded(4, 0.08, -0.32, 0.42, 0.055),
    legs: [[[-0.06, -0.1], [-0.04, 0]], [[0.08, -0.12], [0.12, 0]]],
  },
  { // Flamingo with its head down
    body: [[0.18, -0.66], [0, -0.78], [-0.22, -0.7], [-0.4, -0.52], [-0.14, -0.48], [0.1, -0.52]],
    neck: [[0.08, -0.62], [0.32, -0.8], [0.5, -0.66], [0.42, -0.44], [0.5, -0.28]], thick: 0.07, head: [0.51, -0.27, 0.08],
    bill: [[0.56, -0.3], [0.64, -0.16], [0.54, -0.04], [0.52, -0.14], [0.47, -0.2]],
    tail: fan(4, 2.6, 3.0, 0.24, -0.28, -0.56), wing: folded(4, 0.06, -0.68, 0.44, 0.055),
    legs: [[[-0.04, -0.5], [-0.01, -0.26], [-0.04, 0]], [[-0.12, -0.5], [0.05, -0.36], [-0.08, -0.24]]],
  },
  { // Hen on her way
    body: [[0.3, -0.42], [0.06, -0.46], [-0.18, -0.5], [-0.4, -0.66], [-0.38, -0.3], [-0.08, -0.12], [0.2, -0.18]],
    neck: [[0.14, -0.3], [0.28, -0.46], [0.27, -0.6]], thick: 0.13, head: [0.29, -0.64, 0.1],
    bill: [[0.37, -0.69], [0.5, -0.62], [0.37, -0.58]],
    tail: fan(5, 3.6, 4.4, 0.3, -0.32, -0.48, 0.3), wing: folded(4, 0.12, -0.4, 0.4, 0.06, 0.04),
    legs: [[[-0.04, -0.14], [-0.08, 0]], [[0.08, -0.16], [0.15, 0]]],
    crest: fan(3, -2.1, -1.2, 0.12, 0.28, -0.7, 0.2),
  },
];
function writeBird(pen: Pen, hand: Hand, ink: string, second: string, gold: string, wide: number, style: number, paper: string) {
  const { look } = pen;
  const { body, neck, thick, head: [hx, hy, hr], bill, tail, wing, legs, crest = [], dots } = hand;
  const nib = 0.034 * wide;
  if (dots) {
    // Rows of dots along the same lines
    const lay = (points: readonly Dot[], r: number, color: string, closed = false) => {
      const line = closed ? [...points, points[0]] : points;
      for (let i = 1; i < line.length; i++) for (let k = 0; k < 4; k++) pen.disc(color, ...between(line[i - 1], line[i], k / 4), r);
    };
    lay(body, nib * 0.9, ink, true);
    for (const [k, scale] of [0.72, 0.42].entries()) lay(body.map(([x, y]) => [-0.03 + (x + 0.03) * scale, -0.33 + (y + 0.33) * scale] as Dot), nib * (0.8 - k * 0.1), k ? gold : second, true);
    for (const line of [...tail, ...legs]) lay(line, nib * 0.7, ink);
    for (let i = 0; i < 12; i++) pen.disc(ink, ...polar(hr, (i / 12) * TAU, hx, hy), nib * 0.85);
    pen.disc(ink, hx + 0.03, hy - 0.03, nib);
    lay(bill, nib * 0.5, gold, true);
    return;
  }
  tail.forEach((line, i) => {
    reed(pen, i % 2 ? second : ink, line, nib * 1.25);
    const end = line[line.length - 1];
    if (tail.length > 4) pen.disc(i % 2 ? ink : gold, end[0], end[1], nib * 1.3);
  });
  for (const line of legs) reed(pen, ink, line, nib * 0.62, 0.08);
  for (const line of legs) {
    const [x, y] = line[line.length - 1];
    if (y > -0.02 && line.length < 4) for (const a of [-0.35, 0.1, 0.5]) pen.line(ink, nib * 0.55, [x, y], polar(0.09, a, x, y));
  }
  const inside = (c: Ctx) => traceSmooth(c, body);
  pen.form(ink, inside, nib, ink);
  // A window in the body with an ornament
  const heart = body.reduce<Dot>(([x, y], [a, b]) => [x + a / body.length, y + b / body.length], [0, 0]);
  const small = body.map(([x, y]) => [heart[0] + (x - heart[0]) * 0.8, heart[1] + (y - heart[1]) * 0.76] as Dot);
  pen.form(paper, (c) => traceSmooth(c, small), 0);
  pen.clip((c) => traceSmooth(c, small), () => ornament(pen, [2, 7, 5, 3, 6, 1, 4, 0][wrap(style, 8)], second, gold, [-0.6, -0.9, 0.45, 0], 0.095));
  wing.forEach((line, i) => reed(pen, i % 3 === 1 ? second : ink, line, nib * 1.15, 0.3));
  if (neck.length) {
    pen.limb(ink, neck, neck.map((_, i) => mix(thick, thick * 0.72, i / (neck.length - 1))), 0);
    for (let i = 1; i < neck.length * 3 - 3; i++) {
      const at = i / 3;
      const [x, y] = between(neck[Math.floor(at)], neck[Math.min(neck.length - 1, Math.floor(at) + 1)], at % 1);
      pen.disc(i % 2 ? gold : paper, x, y, thick * 0.24);
    }
    pen.disc(ink, hx, hy, hr);
  }
  crest.forEach((line, i) => reed(pen, i % 2 ? second : ink, line, nib * 0.9, 0.35));
  pen.poly(gold, bill, 0.014);
  if (neck.length) {
    pen.disc(paper, hx + hr * 0.25, hy - hr * 0.15, hr * 0.4);
    pen.disc(look.ink, hx + hr * 0.32, hy - hr * 0.12, hr * 0.2);
  } else for (const s of [-1, 1]) {
    pen.disc(ink, s * 0.12, -0.66, 0.13);
    pen.disc(paper, s * 0.12, -0.66, 0.1);
    pen.disc(gold, s * 0.12, -0.66, 0.066);
    pen.disc(look.ink, s * 0.12, -0.66, 0.036);
  }
}
/** A long curl with leaves, from (0, 0) to the right */
function flourish(pen: Pen, color: string, leaf: string, wide: number, amount: number) {
  const main: Dot[] = [[-0.7, 0.0], [-0.35, 0.1], [0.05, 0.05], [0.4, 0.11], [0.7, 0.0], [0.72, -0.17], [0.58, -0.2], [0.54, -0.08]];
  reed(pen, color, main, 0.036 * wide, 0.12);
  const curls = Math.round(amount * 4);
  for (let k = 0; k < curls; k++) {
    const x = [-0.5, 0.3, -0.12, 0.05][k];
    const s = k % 2 ? -1 : 1;
    reed(pen, color, [[x, 0.07], [x + s * 0.12, 0.17], [x + s * 0.25, 0.2], [x + s * 0.3, 0.11], [x + s * 0.21, 0.09]], 0.022 * wide, 0.2);
    pen.at(x + s * 0.15, 0.19, 1, (p) => reed(p, leaf, [[0, 0], [s * 0.04, 0.05], [s * 0.12, 0.08]], 0.04, 0.5));
  }
  for (let k = 0; k < Math.round(amount * 6); k++) pen.at(-0.58 + k * 0.2, 0.05 + Math.sin(k * 2) * 0.03, 1, (p) => reed(p, k % 2 ? leaf : color, [[0, 0], [0.05, -0.035], [0.12, -0.05]], 0.036, 0.5));
}
/** A flower of strokes where no bird has been written yet */
function palmette(pen: Pen, ink: string, second: string, gold: string, wide: number) {
  for (let k = 0; k < 4; k++) for (const s of [-1, 1]) {
    const [out, up] = [0.12 + k * 0.1, 0.8 - k * 0.15];
    reed(pen, k % 2 ? second : ink, [[0, 0.02], [s * out * 0.9, -up * 0.35], [s * out * 1.25, -up * 0.75], [s * out * 0.75, -up], [s * out * 0.45, -up * 0.8]], 0.045 * wide, 0.3);
  }
  for (let k = 0; k < 5; k++) pen.disc(k % 2 ? ink : gold, 0, -0.2 - k * 0.15, 0.045 - k * 0.004);
}
/** Eight pointed stars with crosses between them, one unit wide, from y = 0 to y = 1 */
function starTile(pen: Pen, colors: readonly [string, string, string]) {
  const [star, heart, strap] = colors;
  const eight = (r: number): Dot[] => Array.from({ length: 16 }, (_, i) => polar(i % 2 ? r * 0.76 : r, (i / 16) * TAU, 0.5, 0.5));
  pen.poly(star, eight(0.46), 0.05);
  pen.poly(strap, eight(0.3), 0);
  pen.poly(heart, eight(0.22), 0);
  pen.disc(strap, 0.5, 0.5, 0.07);
  for (const y of [0, 1]) {
    pen.facet(heart, [0, y - 0.2], [0.14, y], [0, y + 0.2], [-0.14, y]);
    pen.disc(strap, 0, y, 0.05);
  }
}
const reedPen = (color: string, long = 0.62, turn = 0.4) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.limb(near(p.look, 34, 0.62), [[0, long * 0.35], [0, -long * 0.6]], [0.026, 0.026], 0.014);
  p.poly(color, [[-0.026, long * 0.35], [0.026, long * 0.35], [0.012, long * 0.55]], 0.012);
}, turn);
// scheme-mode: semantic
export const calligrapherBirds: PatternGenerator = {
  name: 'calligrapher-birds',
  displayName: 'Calligrapher Birds',
  description: 'The birds have fallen into the ink of the master and now each is written in long swelling strokes: a stork in one breath, a sparrow in nothing but dots, a pupil copies a tail, and the page has become a flock that is about to rise.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const wide = getParam(options, paramDefs, 'strokeWidth');
    const curls = getParam(options, paramDefs, 'flourishes');
    const flock = getParam(options, paramDefs, 'birds');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 66);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, HANDS.length);
    const [shiftX, shiftY] = rolls(forkRand(rand), 2);

    const paper = look.single ? lerpColor(look.ink, look.pale, look.night ? 0.1 : 0.95) : lerpColor(toned(look, near(look, 42, 0.8), look.night ? 0.14 : 0.93), look.night ? look.ink : look.pale, 0.35);
    const ink = look.night ? distinct(paper, [near(look, 44, 0.86), look.pale], 120) : distinct(paper, [near(look, 220, 0.12), look.ink], 160);
    const gold = distinct(paper, [distinct(ink, [near(look, 44, 0.66), near(look, 20, 0.6), lerpColor(look.ink, look.pale, 0.5)], 60)], 0);
    const seconds = look.brights.map((color) => distinct(paper, [distinct(ink, [color, light(look, color, 0.4), deep(look, color, 0.4)], 60), gold], 60));
    const faint = lerpColor(paper, gold, look.night ? 0.22 : 0.3);
    ctx.fillStyle = paper;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);

    const [cell, row, strip] = [1.62, 1.3, 0.36];
    const period = row * 2 + strip + 0.12;
    for (let n = Math.floor(-hy / period) - 2; (n + shiftY - 1) * period < hy; n++) {
      const base = (n + shiftY) * period;
      // Faint spirals of the page
      for (let i = Math.floor(-hx / 0.8) - 2; i * 0.8 < hx + 1; i++) for (let k = 0; k < 4; k++) {
        const [x, y] = [(i + shiftX + (k % 2) * 0.5) * 0.8, base - row * 2 + 0.1 + k * row * 0.5];
        if (see(x, y, 0.5)) reed(pen, faint, Array.from({ length: 9 }, (_, m) => polar(0.34 * (1 - m / 10), m * 0.85 * (k % 2 ? 1 : -1) + i, x, y)), 0.018, 0.2);
      }
    }
    for (let n = Math.floor(-hy / period) - 2; (n + shiftY - 1) * period < hy; n++) {
      const base = (n + shiftY) * period;
      // The geometric border
      const top = base + 0.09;
      if (top < hy && top + strip > -hy) {
        const frame = seconds[wrap(n, seconds.length)];
        pen.flat(ink, -hx - 1, top - 0.05, hx * 2 + 2, strip + 0.1);
        pen.flat(gold, -hx - 1, top - 0.028, hx * 2 + 2, 0.02);
        pen.flat(gold, -hx - 1, top + strip + 0.008, hx * 2 + 2, 0.02);
        pen.clip((c) => c.rect(-hx - 1, top, hx * 2 + 2, strip), () => {
          pen.flat(frame, -hx - 1, top, hx * 2 + 2, strip);
          for (let i = Math.floor(-hx / strip) - 2; i * strip < hx + 1; i++) pen.at((i + shiftX) * strip, top, strip, (p) => starTile(p, [paper, seconds[wrap(i + n, seconds.length)], ink]), 0, false, 0.05);
        });
      }
      for (let j = 0; j < 2; j++) {
        const y = base - 0.05 - (1 - j) * row - (j ? 0 : 0.06);
        // The birds, each on its own long line
        for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 2; i++) {
          const x = (i + shiftX + j * 0.5) * cell;
          if (!see(x, y - 0.5, 1.3)) continue;
          const own = rolls(place(i, j, n, 1), 6);
          const second = seconds[Math.floor(own[1] * seconds.length)];
          const kind = dealt(deck, i + j * 4 + n * 7);
          const lift = j ? 0.14 : 0.1;
          pen.at(x, y - lift, 1.02, (p) => {
            flourish(p, second, gold, wide, curls);
            if (own[0] > flock) palmette(p, ink, second, gold, wide);
            else writeBird(p, HANDS[kind], ink, second, gold, wide, Math.floor(own[2] * 8), paper);
          }, 0, own[3] < 0.35);
        }
        // Masters and pupils between them
        for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 2; i++) {
          const x = (i + shiftX + j * 0.5 + 0.5) * cell;
          if (!see(x, y - 0.3, 0.6)) continue;
          const stream = place(i, j, n, 2);
          const own = rolls(stream, 7);
          if (own[0] > 0.82) continue;
          const tone = distinct(paper, [seconds[Math.floor(own[1] * seconds.length)], ink], 70);
          const story = Math.floor(own[2] * 4);
          pen.at(x, y + 0.03, 1, (p) => {
            const held = [null, reedPen(ink, story === 2 ? 0.9 : 0.62, own[5] * 0.5)] as const;
            if (own[3] < 0.55) p.at(0, 0, 0.5, (q) => drawPerson(q, wearOf(look, stream, paper), { hip: [0, -0.46], neck: [0.03, -0.78], feet: [[-0.1, 0], [0.12, 0]], hands: [[-0.18, -0.5], [0.3, story === 1 ? -0.9 : -0.6]], mood: story === 1 ? 'open' : 'smile' }, { held }), 0, own[4] < 0.5, 0.03);
            else p.at(0, 0, 0.48, (q) => drawBeast(q, coatOf(look, pick(['mouse', 'cat', 'fox', 'rabbit', 'mole', 'owl'] as const, own[5]), paper), { hands: [[-0.27, -0.38], [0.3, -0.56]], turn: 0.5, held, mood: 'smile' }, { top: tone, cloth: Math.floor(own[6] * 8), hat: own[6] < 0.4 ? 'cap' : 'none', hatColor: gold }), 0, own[4] < 0.5, 0.03);
            if (story > 1) p.at(own[4] < 0.5 ? 0.26 : -0.26, 0, 1, (q) => paintPot(q, tone, look.ink, 0.12));
          });
        }
      }
    }
    ctx.restore();
  },
};
