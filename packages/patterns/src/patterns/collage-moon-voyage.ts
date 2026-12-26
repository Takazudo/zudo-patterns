import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, type Rand, type TossItem, type TossTier, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'moonSize', label: 'Moon Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'voyagers', label: 'Voyagers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'oddities', label: 'Oddities', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Cut-outs ─────────

type Area = readonly [number, number, number, number];
type Stage = 'shadow' | 'edge' | 'print';

/** Draws an engraving three times: its shadow, the white margin that the scissors left, and the print. */
class Scissors extends Pen {
  constructor(
    ctx: Ctx,
    look: Look,
    pixel: number,
    rim: number,
    readonly stage: Stage = 'print',
    /** Width of the margin in pixels */
    readonly margin = 0,
    readonly tone = '#ffffff',
  ) {
    super(ctx, look, pixel, rim);
  }
  protected override fork(pixel: number, rim: number) {
    return new Scissors(this.ctx, this.look, pixel, rim, this.stage, this.margin, this.tone);
  }
  override form(color: string, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    if (this.stage === 'print') {
      super.form(color, trace, rim, edge ?? this.look.ink);
      return;
    }
    if (rim === 0) return;
    const { ctx, tone, margin, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = (margin * 2) / pixel;
    ctx.strokeStyle = tone;
    ctx.stroke();
    ctx.fillStyle = tone;
    ctx.fill();
  }
  override stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    if (this.stage === 'print') super.stroke(color, width, trace);
    else super.stroke(this.tone, width + (this.margin * 2) / this.pixel, trace);
  }
  override clip(trace: (ctx: Ctx) => void, draw: () => void) {
    if (this.stage === 'print') super.clip(trace, draw);
  }
  /** Lines of an engraver inside an outline. They get stronger towards the right and never merge. */
  hatch(trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: Area, turn = 0.9, from = 0.35, gap = 0.03, bulge = 0) {
    if (this.stage !== 'print') return;
    const { ctx, look, pixel } = this;
    const step = Math.max(gap, 4 / pixel);
    const reach = Math.hypot(x1 - x0, y1 - y0) / 2;
    this.clip(trace, () => {
      ctx.translate((x0 + x1) / 2, (y0 + y1) / 2);
      ctx.rotate(turn);
      const n = Math.ceil(reach / step);
      for (let i = Math.ceil(-n + from * 2 * n); i <= n; i++) {
        const dark = (i / n + 1) / 2 - from;
        ctx.strokeStyle = look.ink;
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.8 / pixel, step * Math.min(0.55, 0.14 + dark * 0.55));
        ctx.beginPath();
        ctx.moveTo(i * step, -reach);
        ctx.quadraticCurveTo(i * step + bulge, 0, i * step, reach);
        ctx.stroke();
      }
    });
  }
  /** A shape with its shading */
  plate(color: string, trace: (ctx: Ctx) => void, area: Area, turn?: number, from?: number, gap?: number, bulge?: number) {
    this.form(color, trace);
    this.hatch(trace, area, turn, from, gap, bulge);
  }
  override at(x: number, y: number, size: number, draw: (pen: Scissors) => void, turn = 0, mirror = false, rim = this.rim) {
    super.at(x, y, size, (pen) => draw(pen as Scissors), turn, mirror, rim);
  }
}

// ── Travellers. Each fits into a circle with a radius of one. ─────────

interface Trip {
  look: Look;
  /** Tints for prints that somebody coloured by hand */
  tints: readonly string[];
  paper: string;
  wear: Wear;
}
type Figure = (pen: Scissors, trip: Trip) => void;

const smooth = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);
const straight = (points: readonly Dot[]) => (c: Ctx) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};
const round = (x: number, y: number, rx: number, ry = rx) => (c: Ctx) => c.ellipse(x, y, rx, ry, 0, 0, TAU);

function starShape(pen: Pen, x: number, y: number, r: number, color: string, turn = 0, rim?: number) {
  pen.poly(color, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.45 : r, turn - Math.PI / 2 + (i / 5) * Math.PI, x, y)), rim);
}

function chandelier(pen: Scissors, { look, tints, paper }: Trip, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.line(look.ink, 0.07, [0, -0.6], [0, 0]);
    for (const s of [-1, 1]) for (const [w, h] of [[0.9, -0.1], [0.45, 0.06]]) {
      p.curve(look.ink, 0.12, [[0, 0.3], [s * w * 0.6, 0.42], [s * w, h]]);
      p.curve(tints[2], 0.06, [[0, 0.3], [s * w * 0.6, 0.42], [s * w, h]]);
      p.box(paper, s * w - 0.06, h - 0.32, 0.12, 0.3);
      p.form(tints[2], smooth([[s * w, h - 0.62], [s * w + 0.09, h - 0.42], [s * w, h - 0.33], [s * w - 0.09, h - 0.42]]));
      p.poly(paper, [[s * w, h + 0.1], [s * w + 0.08, h + 0.24], [s * w, h + 0.42], [s * w - 0.08, h + 0.24]]);
    }
    p.blob(tints[2], [[0, -0.1], [0.14, 0.1], [0.1, 0.36], [0, 0.56], [-0.1, 0.36], [-0.14, 0.1]]);
    p.poly(paper, [[0, 0.54], [0.1, 0.7], [0, 0.92], [-0.1, 0.7]]);
  });
}

const FIGURES: readonly Figure[] = [
  // A rocket with a chandelier
  (pen, trip) => {
    const { look, tints, paper } = trip;
    pen.at(0, 0, 1, (p) => {
      for (const [x, h] of [[-0.1, 0.5], [0.1, 0.42], [0, 0.62]]) p.form(tints[0], smooth([[x - 0.1, 0.42], [x + 0.1, 0.42], [x + 0.06, 0.42 + h * 0.6], [x, 0.42 + h], [x - 0.06, 0.42 + h * 0.6]]));
      for (const s of [-1, 1]) p.plate(tints[0], smooth([[s * 0.24, 0.02], [s * 0.52, 0.28], [s * 0.54, 0.62], [s * 0.36, 0.46], [s * 0.22, 0.42]]), [Math.min(s * 0.2, s * 0.56), 0, Math.max(s * 0.2, s * 0.56), 0.62], 0.2, 0.4);
      const hull = (c: Ctx) => {
        c.moveTo(0, -1);
        c.bezierCurveTo(0.34, -0.72, 0.36, -0.1, 0.24, 0.44);
        c.lineTo(-0.24, 0.44);
        c.bezierCurveTo(-0.36, -0.1, -0.34, -0.72, 0, -1);
      };
      p.plate(paper, hull, [-0.34, -1, 0.34, 0.46], 0, 0.56, 0.045, 0.06);
      p.clip(hull, () => {
        p.flat(tints[1], -0.4, -1.1, 0.8, 0.42);
        for (const y of [-0.67, 0.2]) {
          p.line(look.ink, 0.03, [-0.4, y], [0.4, y]);
          for (let i = -3; i <= 3; i++) p.disc(look.ink, i * 0.085, y + 0.06, 0.018);
        }
      });
      p.stroke(look.ink, 0.03, hull);
      p.ball(tints[2], 0, -0.32, 0.17);
      p.ball(lerpColor(tints[1], paper, 0.55), 0, -0.32, 0.12);
      p.at(0, -0.3, 0.085, (head) => drawHead(head, { ...trip.wear, hat: 'cap', hatColor: tints[0] }, 0, 'open'), 0, false, 0.13);
      chandelier(p, trip, 0.62, -0.18, 0.3);
      p.curve(look.ink, 0.03, [[0.06, -0.94], [0.44, -0.9], [0.62, -0.36]]);
    }, 0.42);
  },
  // A lady in a bell dress with a parasol
  (pen, { look, tints, paper, wear }) => {
    const [cloth, trim] = [tints[0], tints[2]];
    pen.line(look.ink, 0.035, [0.4, -0.12], [0.34, -0.72]);
    pen.plate(trim, (c) => {
      c.moveTo(-0.16, -0.58);
      c.bezierCurveTo(-0.06, -1.1, 0.7, -1.12, 0.84, -0.6);
      c.quadraticCurveTo(0.68, -0.7, 0.51, -0.59);
      c.quadraticCurveTo(0.34, -0.7, 0.17, -0.585);
      c.quadraticCurveTo(0, -0.7, -0.16, -0.58);
    }, [-0.16, -1.05, 0.84, -0.56], 0.1, 0.5, 0.05);
    for (const s of [-1, 1]) pen.limb(look.ink, [[s * 0.1, 0.72], [s * 0.13, 0.92]], [0.045, 0.06]);
    const bell = (c: Ctx) => {
      c.moveTo(-0.1, -0.12);
      c.bezierCurveTo(-0.36, 0, -0.62, 0.36, -0.66, 0.74);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.66 + (i + 0.5) * 0.22, 0.9, -0.66 + (i + 1) * 0.22, 0.74);
      c.bezierCurveTo(0.62, 0.36, 0.36, 0, 0.1, -0.12);
      c.closePath();
    };
    pen.form(cloth, bell);
    pen.clip(bell, () => {
      for (let i = -5; i <= 5; i++) pen.curve(look.ink, i > 0 ? 0.03 : 0.016, [[i * 0.018, -0.1], [i * 0.07, 0.24], [i * 0.128, 0.84]]);
      pen.curve(trim, 0.06, [[-0.7, 0.6], [0, 0.7], [0.7, 0.6]]);
    });
    pen.stroke(look.ink, 0.03, bell);
    pen.limb(cloth, [[-0.1, -0.32], [-0.36, -0.14], [-0.52, -0.3]], [0.07, 0.055, 0.045]);
    pen.ball(wear.skin, -0.55, -0.34, 0.05);
    pen.plate(cloth, smooth([[-0.15, -0.38], [0, -0.42], [0.15, -0.38], [0.11, -0.1], [-0.11, -0.1]]), [-0.16, -0.42, 0.16, -0.08], 0, 0.55, 0.04);
    pen.limb(cloth, [[0.12, -0.32], [0.24, -0.14], [0.38, -0.2]], [0.07, 0.055, 0.045]);
    pen.ball(wear.skin, 0.4, -0.22, 0.05);
    pen.limb(wear.skin, [[0, -0.38], [0, -0.48]], [0.045, 0.045]);
    pen.at(0, -0.58, 0.14, (head) => drawHead(head, { ...wear, style: 2, hat: 'none' }, 0, 'smile'), -0.08, false, 0.13);
    pen.flat(paper, -0.09, -0.36, 0.18, 0.04, 0.02);
  },
  // A cow with a propeller
  (pen, { look, tints, paper }) => {
    pen.line(look.ink, 0.035, [-0.04, -0.4], [-0.04, -0.72]);
    for (const s of [-1, 1]) pen.plate(tints[0], smooth([[-0.04, -0.72], [-0.04 + s * 0.3, -0.84], [-0.04 + s * 0.56, -0.76], [-0.04 + s * 0.3, -0.68]]), [-0.6, -0.86, 0.6, -0.66], 0, 0.6);
    pen.curve(look.ink, 0.04, [[-0.6, -0.2], [-0.78, -0.3], [-0.84, -0.06]]);
    for (const [x, bend] of [[-0.46, -0.08], [-0.28, 0.06], [0.24, -0.06], [0.42, 0.1]]) {
      pen.limb(paper, [[x, 0.1], [x + bend, 0.36], [x + bend * 1.8, 0.58]], [0.075, 0.05, 0.045]);
      pen.limb(look.ink, [[x + bend * 1.6, 0.52], [x + bend * 1.8, 0.6]], [0.05, 0.06]);
    }
    const body = smooth([[-0.62, -0.3], [-0.1, -0.4], [0.44, -0.36], [0.58, -0.08], [0.42, 0.22], [-0.36, 0.26], [-0.64, 0.06]]);
    pen.form(paper, body);
    pen.clip(body, () => {
      for (const [x, y, rx, ry] of [[-0.36, -0.24, 0.24, 0.18], [0.12, 0.1, 0.2, 0.15], [0.42, -0.34, 0.14, 0.14]]) pen.disc(lerpColor(look.ink, paper, 0.14), x, y, rx, ry, 0.3);
    });
    pen.hatch(body, [-0.64, -0.4, 0.6, 0.28], 1.5, 0.62, 0.05);
    pen.form(tints[0], smooth([[-0.28, 0.2], [-0.08, 0.2], [-0.12, 0.34], [-0.24, 0.34]]));
    pen.at(0.64, -0.42, 0.25, (h) => {
      for (const s of [-1, 1]) {
        h.form(tints[2], smooth([[s * 0.3, -0.7], [s * 0.72, -0.84], [s * 0.76, -1.24], [s * 0.98, -0.86], [s * 0.6, -0.56]]));
        h.ball(paper, s * 0.98, -0.38, 0.38, 0.19, s * 0.35);
      }
      h.form(paper, smooth([[0, -0.92], [0.56, -0.76], [0.6, -0.1], [0.42, 0.5], [-0.42, 0.5], [-0.6, -0.1], [-0.56, -0.76]]));
      h.form(tints[0], round(0, 0.5, 0.54, 0.36));
      for (const s of [-1, 1]) {
        h.disc(look.ink, s * 0.2, 0.48, 0.09);
        h.disc(look.ink, s * 0.3, -0.2, 0.12, 0.15);
        h.arc(look.ink, 0.07, s * 0.3, -0.18, 0.24, Math.PI * 1.15, Math.PI * 1.85);
      }
    }, 0.1, false, 0.12);
  },
  // A gentleman on a pile of books fishes for stars
  (pen, { look, tints, paper, wear }) => {
    [[tints[1], 0.62, 0.2], [paper, 0.44, -0.02], [tints[0], 0.27, 0.12]].forEach(([color, y, x], i) => {
      const [cx, cy] = [-0.32 + Number(x) * 0.4, Number(y)];
      pen.box(String(color), cx - 0.36, cy, 0.72, 0.18, 0.03);
      pen.flat(paper, cx - 0.3, cy + 0.035, 0.66, 0.11);
      for (const k of [0.06, 0.09, 0.12]) pen.line(look.ink, 0.011, [cx - 0.28, cy + k], [cx + 0.34, cy + k]);
      if (i === 1) pen.flat(tints[2], cx - 0.36, cy + 0.02, 0.07, 0.14);
    });
    pen.at(-0.3, 0.24, 0.92, (p) => drawPerson(p, { ...wear, hat: 'top', hatColor: lerpColor(look.ink, paper, 0.08), top: lerpColor(look.ink, paper, 0.16), low: tints[1], legs: 'trousers', style: 6, sleeve: 0.95, cloth: 0 }, {
      hip: [0, -0.08], neck: [-0.05, -0.4], hands: [[0.26, -0.34], [0.32, -0.42]], feet: [[0.34, 0.28], [0.42, 0.24]], legs: [-1, -1], arms: [-1, -1],
    }), 0, false, 0.034);
    pen.curve(look.ink, 0.03, [[-0.06, -0.1], [0.36, -0.62], [0.82, -0.78]]);
    pen.line(look.ink, 0.016, [0.82, -0.78], [0.8, 0.1]);
    starShape(pen, 0.8, 0.26, 0.2, tints[2], 0.2);
    pen.disc(look.ink, 0.75, 0.24, 0.022);
    pen.disc(look.ink, 0.85, 0.26, 0.022);
    starShape(pen, 0.5, 0.62, 0.13, tints[2], 0.5);
  },
  // An armchair with a cat, still under its parachute
  (pen, trip) => {
    const { look, tints, paper } = trip;
    for (const x of [-0.62, -0.2, 0.2, 0.62]) pen.line(look.ink, 0.018, [x, -0.5], [x * 0.55, 0.1]);
    const canopy = (c: Ctx) => {
      c.moveTo(-0.8, -0.44);
      c.bezierCurveTo(-0.7, -1.12, 0.7, -1.12, 0.8, -0.44);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.6 - i * 0.4, -0.58, 0.4 - i * 0.4, -0.44);
      c.closePath();
    };
    pen.form(paper, canopy);
    pen.clip(canopy, () => {
      for (const [x, w] of [[-0.6, 0.4], [0.2, 0.4]]) pen.facet(tints[1], [0, -1], [x, -0.4], [x + w, -0.4]);
    });
    pen.hatch(canopy, [-0.8, -1, 0.8, -0.44], 0, 0.62, 0.055);
    pen.at(0, 0.44, 0.62, (p) => armchair(p, trip));
  },
  // A teapot under a balloon
  (pen, { look, tints, paper }) => {
    for (const s of [-1, 1]) pen.line(look.ink, 0.02, [s * 0.3, -0.24], [s * 0.2, 0.2]);
    const balloon = round(0, -0.48, 0.46, 0.5);
    pen.form(tints[2], balloon);
    pen.clip(balloon, () => {
      for (const x of [-0.3, 0.3]) pen.disc(tints[0], x, -0.48, 0.1, 0.56);
      pen.disc(tints[0], 0, -0.48, 0.07, 0.56);
    });
    pen.hatch(balloon, [-0.46, -1, 0.46, 0], 0, 0.6, 0.05, 0.1);
    pen.form(paper, (c) => {
      c.moveTo(0.3, 0.4);
      c.bezierCurveTo(0.56, 0.42, 0.52, 0.2, 0.72, 0.14);
      c.lineTo(0.78, 0.22);
      c.bezierCurveTo(0.64, 0.34, 0.68, 0.64, 0.3, 0.66);
    });
    pen.arc(look.ink, 0.11, -0.4, 0.48, 0.19, Math.PI * 0.5, Math.PI * 1.5);
    pen.arc(paper, 0.05, -0.4, 0.48, 0.19, Math.PI * 0.5, Math.PI * 1.5);
    const pot = smooth([[0, 0.18], [0.32, 0.26], [0.42, 0.52], [0.26, 0.8], [-0.26, 0.8], [-0.42, 0.52], [-0.32, 0.26]]);
    pen.plate(paper, pot, [-0.42, 0.18, 0.42, 0.82], 0.1, 0.62, 0.045, 0.06);
    for (let i = 0; i < 6; i++) pen.disc(tints[0], ...polar(0.1, (i / 6) * TAU, -0.06, 0.5), 0.05);
    pen.disc(tints[2], -0.06, 0.5, 0.05);
    pen.ball(paper, 0, 0.18, 0.2, 0.06);
    pen.ball(tints[0], 0, 0.1, 0.05);
  },
  // A diving helmet with the wings of a butterfly
  (pen, { look, tints, paper }) => {
    for (const s of [-1, 1]) {
      const upper = smooth([[s * 0.18, -0.06], [s * 0.42, -0.72], [s * 0.86, -0.78], [s * 0.94, -0.3], [s * 0.56, 0.06]]);
      const lower = smooth([[s * 0.18, 0.06], [s * 0.62, 0.1], [s * 0.78, 0.42], [s * 0.5, 0.68], [s * 0.24, 0.38]]);
      pen.plate(tints[1], upper, [Math.min(s * 0.18, s * 0.94), -0.8, Math.max(s * 0.18, s * 0.94), 0.06], s * 0.9, 0.55, 0.05);
      pen.plate(tints[0], lower, [Math.min(s * 0.18, s * 0.8), 0, Math.max(s * 0.18, s * 0.8), 0.7], -s * 0.6, 0.55, 0.05);
      pen.ball(tints[2], s * 0.7, -0.48, 0.13);
      pen.disc(look.ink, s * 0.7, -0.48, 0.06);
      pen.ball(paper, s * 0.54, 0.38, 0.08);
      pen.curve(look.ink, 0.026, [[s * 0.08, -0.32], [s * 0.14, -0.66], [s * 0.28, -0.8]]);
    }
    const dome = round(0, 0, 0.33, 0.36);
    pen.plate(tints[2], dome, [-0.33, -0.36, 0.33, 0.36], 0, 0.6, 0.045, 0.09);
    pen.form(tints[2], (c) => c.roundRect(-0.36, 0.28, 0.72, 0.14, 0.06));
    for (let i = -2; i <= 2; i++) pen.disc(look.ink, i * 0.13, 0.35, 0.025);
    pen.ball(paper, 0, -0.04, 0.19);
    pen.disc(lerpColor(tints[1], look.ink, 0.35), 0, -0.04, 0.15);
    pen.ball(tints[0], 0.0, 0.02, 0.09, 0.055);
    pen.poly(tints[0], [[-0.07, 0.02], [-0.14, -0.03], [-0.14, 0.07]]);
    pen.disc(look.ink, 0.04, 0.005, 0.014);
  },
  // Striped legs take a gramophone for a walk
  (pen, { look, tints, paper }) => {
    for (const [hipX, kneeX, footX, footY] of [[-0.08, -0.32, -0.56, 0.68], [0.1, 0.36, 0.3, 0.8]]) {
      const [a, b, c2]: Dot[] = [[hipX, 0.08], [kneeX, 0.4], [footX, footY]];
      pen.limb(paper, [a, b, c2], [0.12, 0.09, 0.06]);
      for (let i = 1; i < 9; i++) {
        const [x, y] = i < 5 ? between(a, b, i / 4.5) : between(b, c2, (i - 4.5) / 4.5);
        const [dx, dy] = i < 5 ? [b[0] - a[0], b[1] - a[1]] : [c2[0] - b[0], c2[1] - b[1]];
        const [far, w] = [Math.hypot(dx, dy), 0.105 - i * 0.006];
        pen.line(tints[0], 0.036, [x - (dy / far) * w, y + (dx / far) * w], [x + (dy / far) * w, y - (dx / far) * w]);
      }
      pen.form(look.ink, smooth([[footX - 0.07, footY - 0.05], [footX + 0.06, footY - 0.04], [footX + 0.24, footY + 0.08], [footX + 0.2, footY + 0.12], [footX - 0.08, footY + 0.12]]));
    }
    pen.form(tints[1], straight([[-0.36, 0.14], [0.36, 0.14], [0.3, -0.1], [-0.3, -0.1]]));
    pen.hatch(straight([[-0.36, 0.14], [0.36, 0.14], [0.3, -0.1], [-0.3, -0.1]]), [-0.36, -0.1, 0.36, 0.14], 0, 0.6, 0.05);
    pen.ball(look.ink, 0, -0.12, 0.28, 0.07);
    pen.curve(look.ink, 0.09, [[0.1, -0.16], [0.3, -0.26], [0.16, -0.46]]);
    pen.plate(tints[2], (c) => {
      c.moveTo(0.22, -0.44);
      c.bezierCurveTo(-0.02, -0.4, -0.3, -0.36, -0.62, -0.24);
      c.bezierCurveTo(-0.9, -0.5, -0.66, -0.98, -0.22, -0.94);
      c.bezierCurveTo(-0.08, -0.72, 0.04, -0.6, 0.2, -0.54);
      c.closePath();
    }, [-0.75, -0.95, 0.22, -0.24], 0.7, 0.45, 0.05);
    pen.ball(lerpColor(tints[2], look.ink, 0.45), -0.46, -0.6, 0.2, 0.38, 0.62);
  },
  // Two gentlemen on a high wheel
  (pen, { look, tints, paper, wear }) => {
    pen.arc(look.ink, 0.1, 0.12, 0.34, 0.5, 0, TAU);
    pen.arc(tints[0], 0.045, 0.12, 0.34, 0.5, 0, TAU);
    for (let i = 0; i < 12; i++) pen.line(look.ink, 0.014, [0.12, 0.34], polar(0.48, (i / 12) * TAU, 0.12, 0.34));
    pen.arc(look.ink, 0.07, -0.64, 0.7, 0.14, 0, TAU);
    pen.curve(look.ink, 0.055, [[0.16, 0.34], [0.1, -0.24], [-0.38, -0.02], [-0.64, 0.7]]);
    pen.ball(tints[1], 0.12, 0.34, 0.06);
    pen.at(-0.04, -0.2, 0.9, (p) => drawPerson(p, { ...wear, hat: 'top', hatColor: tints[1], top: tints[0], low: paper, legs: 'trousers', cloth: 1, trim: paper, style: 0, sleeve: 0.95 }, {
      hip: [0, 0], neck: [0.06, -0.32], hands: [[0.26, -0.1], [0.28, -0.08]], feet: [[0.08, 0.42], [0.28, 0.3]], legs: [-1, -1], mood: 'laugh',
    }), 0, false, 0.034);
    pen.line(look.ink, 0.045, [0.12, -0.2], [0.28, -0.3]);
  },
  // A fish with a monocle, pulled by its own thoughts
  (pen, { look, tints, paper }) => {
    pen.plate(tints[1], straight([[-0.44, 0.06], [-0.94, -0.28], [-0.82, 0.08], [-0.92, 0.46]]), [-0.95, -0.3, -0.4, 0.46], 1.4, 0.4, 0.05);
    pen.form(tints[1], smooth([[-0.24, -0.28], [-0.02, -0.62], [0.34, -0.5], [0.28, -0.26]]));
    const body = smooth([[0.88, 0.1], [0.6, -0.26], [0.1, -0.38], [-0.4, -0.12], [-0.56, 0.08], [-0.4, 0.24], [0.1, 0.46], [0.6, 0.38]]);
    pen.form(tints[0], body);
    pen.clip(body, () => {
      for (let j = 0; j < 7; j++) for (let i = 0; i < 7; i++) pen.arc(look.ink, 0.017, -0.5 + i * 0.13 + (j % 2) * 0.065, -0.34 + j * 0.12, 0.07, -1.4, 1.4);
      pen.form(paper, (c) => c.ellipse(0.8, 0.06, 0.44, 0.6, 0, 0, TAU), 0);
    });
    pen.hatch(body, [-0.56, -0.38, 0.88, 0.46], 1.57, 0.7, 0.05);
    pen.stroke(look.ink, 0.025, (c) => c.ellipse(0.8, 0.06, 0.44, 0.6, 0, Math.PI * 0.84, Math.PI * 1.2));
    pen.arc(tints[2], 0.05, 0.58, -0.04, 0.12, 0, TAU);
    pen.disc(look.ink, 0.6, -0.04, 0.05);
    pen.curve(look.ink, 0.016, [[0.58, 0.08], [0.5, 0.36], [0.56, 0.6]]);
    pen.curve(look.ink, 0.03, [[0.84, 0.16], [0.74, 0.2], [0.66, 0.16]]);
    pen.box(look.ink, 0.36, -0.68, 0.32, 0.3, 0.02);
    pen.box(look.ink, 0.24, -0.4, 0.56, 0.06, 0.03);
    pen.flat(tints[2], 0.37, -0.48, 0.3, 0.07);
  },
  // A tall clock that flies
  (pen, { look, tints, paper }) => {
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.plate(paper, smooth([[s * 0.16, -0.1 + k * 0.12], [s * 0.5, -0.46 + k * 0.2], [s * (0.94 - k * 0.12), -0.5 + k * 0.28], [s * 0.6, -0.12 + k * 0.2], [s * 0.18, 0.06 + k * 0.12]]), [Math.min(s * 0.1, s), -0.6, Math.max(s * 0.1, s), 0.4], s * 1.1, 0.5, 0.055);
    const wood = straight([[-0.2, -0.24], [0.2, -0.24], [0.2, 0.62], [0.28, 0.66], [0.28, 0.9], [-0.28, 0.9], [-0.28, 0.66], [-0.2, 0.62]]);
    pen.plate(tints[0], wood, [-0.28, -0.24, 0.28, 0.9], 0, 0.62, 0.045);
    pen.box(lerpColor(look.ink, paper, 0.1), -0.11, -0.12, 0.22, 0.66);
    pen.line(tints[2], 0.026, [0, -0.1], [0.05, 0.36]);
    pen.ball(tints[2], 0.05, 0.38, 0.07);
    pen.form(tints[0], (c) => {
      c.moveTo(-0.3, -0.22);
      c.lineTo(-0.3, -0.72);
      c.quadraticCurveTo(0, -1.12, 0.3, -0.72);
      c.lineTo(0.3, -0.22);
      c.closePath();
    });
    pen.ball(paper, 0, -0.52, 0.22);
    for (let i = 0; i < 12; i++) pen.line(look.ink, 0.018, polar(0.17, (i / 12) * TAU, 0, -0.52), polar(0.2, (i / 12) * TAU, 0, -0.52));
    pen.line(look.ink, 0.03, [0, -0.52], [0.02, -0.68]);
    pen.line(look.ink, 0.03, [0, -0.52], [-0.11, -0.47]);
  },
];

/** Stands on y = 0.8, about 1.6 high */
function armchair(pen: Scissors, { look, tints, paper }: Trip) {
  for (const s of [-1, 1]) pen.limb(look.ink, [[s * 0.52, 0.5], [s * 0.56, 0.76]], [0.07, 0.045]);
  const back = smooth([[-0.5, 0.2], [-0.56, -0.5], [-0.3, -0.8], [0, -0.7], [0.3, -0.8], [0.56, -0.5], [0.5, 0.2]]);
  pen.plate(tints[0], back, [-0.56, -0.8, 0.56, 0.2], 0, 0.62, 0.07);
  for (const [x, y] of [[-0.24, -0.42], [0.24, -0.42], [0, -0.26]]) pen.disc(look.ink, x, y, 0.045);
  // The cat has taken the seat
  pen.form(lerpColor(look.ink, paper, 0.14), smooth([[-0.28, 0.2], [-0.24, -0.12], [0, -0.22], [0.24, -0.12], [0.28, 0.2]]));
  pen.at(0, -0.24, 0.2, (h) => {
    const coat = lerpColor(look.ink, paper, 0.14);
    for (const s of [-1, 1]) h.poly(coat, [[s * 0.92, 0], [s * 0.9, -1.2], [s * 0.2, -0.76]]);
    h.ball(coat, 0, 0, 1, 0.82);
    for (const s of [-1, 1]) h.disc(tints[2], s * 0.42, -0.06, 0.22, 0.17);
    for (const s of [-1, 1]) h.disc(look.ink, s * 0.42, -0.06, 0.07, 0.16);
    h.poly(tints[0], [[-0.12, 0.24], [0.12, 0.24], [0, 0.38]], 0.03);
  }, 0, false, 0.1);
  pen.plate(tints[0], (c) => c.roundRect(-0.52, 0.16, 1.04, 0.38, 0.08), [-0.52, 0.16, 0.52, 0.54], 0, 0.62, 0.07);
  for (const s of [-1, 1]) pen.plate(tints[0], smooth([[s * 0.44, 0.52], [s * 0.42, 0], [s * 0.58, -0.12], [s * 0.76, 0], [s * 0.72, 0.52]]), [Math.min(s * 0.42, s * 0.76), -0.1, Math.max(s * 0.42, s * 0.76), 0.52], 0, 0.5, 0.06);
}

// ── Moons with a radius of one ─────────

type MoonFace = 'bandage' | 'sleep' | 'wink' | 'monocle' | 'surprise' | 'toothache';
const MOONS: readonly MoonFace[] = ['bandage', 'monocle', 'sleep', 'surprise', 'toothache', 'wink'];

function moon(pen: Scissors, trip: Trip, face: MoonFace, tone: string, own: readonly number[]) {
  const { look, tints, paper } = trip;
  const { ink } = look;
  const disc = round(0, 0, 1);
  pen.form(tone, disc);
  pen.hatch(disc, [-1, -1, 1, 1], 0.55, 0.62, 0.055, 0.34);
  const dent = lerpColor(tone, ink, 0.2);
  const crater = (x: number, y: number, rx: number, ry = rx) => {
    pen.disc(dent, x, y, rx, ry);
    if (pen.stage === 'print') pen.stroke(ink, 0.03, (c) => c.ellipse(x, y, rx, ry, 0, Math.PI * 0.75, Math.PI * 1.8));
  };
  own.slice(0, 7).forEach((roll, i) => {
    const [x, y] = polar(0.74 + roll * 0.1, i * 0.9 + roll * 0.4);
    crater(x, y, 0.06 + own[(i + 3) % 7] * 0.07);
  });
  // A face of craters
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.36, -0.18];
    if (face === 'sleep' || (face === 'wink' && s > 0) || (face === 'toothache' && s < 0)) {
      pen.arc(ink, 0.055, x, y - 0.03, 0.17, 0.15, Math.PI - 0.15);
      for (const a of [0.7, 1.57, 2.44]) pen.line(ink, 0.035, polar(0.17, a, x, y - 0.03), polar(0.25, a, x, y - 0.03));
    } else {
      crater(x, y, 0.2, face === 'surprise' ? 0.22 : 0.16);
      pen.disc(lerpColor(tone, paper, 0.65), x, y + 0.01, 0.14, face === 'surprise' ? 0.16 : 0.11);
      pen.disc(ink, x + 0.03, y + 0.02, 0.075);
      pen.curve(ink, 0.05, [[x - 0.2, y - 0.04], [x, y - 0.19 - (face === 'surprise' ? 0.05 : 0)], [x + 0.2, y - 0.04]]);
    }
    pen.curve(ink, 0.06, [[x - s * 0.16, y - 0.3], [x, y - 0.38], [x + s * 0.2, y - 0.32]]);
    pen.disc(lerpColor(tone, tints[0], 0.4), s * 0.56, 0.2, 0.15, 0.11);
  }
  pen.curve(ink, 0.05, [[0.02, -0.12], [0.15, 0.16], [0.02, 0.22], [-0.08, 0.17]]);
  if (face === 'surprise') crater(0, 0.52, 0.13, 0.17);
  else if (face === 'toothache') pen.curve(ink, 0.055, [[-0.24, 0.54], [-0.08, 0.46], [0.08, 0.54], [0.24, 0.46]]);
  else {
    pen.curve(ink, 0.055, [[-0.36, 0.42], [-0.16, 0.56], [0.12, 0.57], [0.36, 0.4]]);
    pen.curve(ink, 0.04, [[-0.1, 0.68], [0.02, 0.7], [0.14, 0.67]]);
  }
  if (face === 'bandage') pen.at(-0.4, -0.68, 1, (p) => {
    p.box(lerpColor(paper, tints[0], 0.25), -0.44, -0.12, 0.88, 0.24, 0.11);
    p.box(paper, -0.15, -0.12, 0.3, 0.24, 0.01);
    for (const x of [-0.34, -0.26, 0.26, 0.34]) for (const y of [-0.05, 0.05]) p.disc(ink, x, y, 0.018);
  }, -0.6);
  if (face === 'monocle') {
    pen.arc(tints[2], 0.075, 0.38, -0.17, 0.27, 0, TAU);
    pen.arc(ink, 0.02, 0.38, -0.17, 0.31, 0, TAU);
    pen.curve(ink, 0.03, [[0.6, 0.02], [0.72, 0.4], [0.56, 0.78]]);
  }
  if (face === 'toothache') {
    pen.limb(tints[1], [[-0.98, -0.3], [-0.72, 0.6], [0, 0.94], [0.72, 0.6], [0.98, -0.3]], [0.07, 0.1, 0.12, 0.1, 0.07]);
    pen.limb(tints[1], [[-0.98, -0.3], [-0.6, -0.82], [0, -1.02], [0.6, -0.82], [0.98, -0.3]], [0.07, 0.07, 0.07, 0.07, 0.07]);
    for (const s of [-1, 1]) pen.form(tints[1], smooth([[0, -1.02], [s * 0.16, -1.34], [s * 0.4, -1.3], [s * 0.3, -1.06]]));
  }
  if (face === 'sleep') {
    const cap = smooth([[-0.72, -0.66], [-0.2, -1.12], [0.5, -1.4], [1.04, -1.02], [0.86, -0.94], [0.66, -1.06], [0.66, -0.74], [0, -0.9]]);
    pen.form(tints[1], cap);
    pen.clip(cap, () => {
      for (let i = 0; i < 7; i++) pen.line(paper, 0.07, [-0.7 + i * 0.27, -0.6], [-0.42 + i * 0.27, -1.5]);
    });
    pen.stroke(ink, 0.024, cap);
    pen.ball(tints[2], 0.96, -0.94, 0.12);
    pen.limb(tints[2], [[-0.78, -0.62], [0, -0.94], [0.76, -0.66]], [0.07, 0.08, 0.07]);
  }
}

/** Moons, travellers in two sizes, and stars */
const TIERS: readonly TossTier[] = [{ radius: 0.195, jitter: 0.14, fill: 0.62 }, { radius: 0.158, jitter: 0.12 }, { radius: 0.12, jitter: 0.1 }, { radius: 0.034, jitter: 0.35, fill: 0.8 }];

// scheme-mode: semantic — bg for the sky, foregrounds for the colour fields and tints, the lightest tone for paper
export const collageMoonVoyage: PatternGenerator = {
  name: 'collage-moon-voyage',
  displayName: 'Collage Moon Voyage',
  description:
    'A trip to the moon dreamed with scissors: old engravings with white edges on flat colour, a rocket with a chandelier, a lady in a bell dress beside a flying cow, a moon with a bandage, and a man who fishes for stars.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const moonSize = getParam(options, paramDefs, 'moonSize');
    const voyagers = getParam(options, paramDefs, 'voyagers');
    const oddities = getParam(options, paramDefs, 'oddities');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.88, 150);
    const [firstMoon, firstFigure, hues, tilt] = rolls(forkRand(rand), 4);
    const clothesAt = forkPlaces(rand);
    const items = tossLayout(rand, {
      width, height,
      granularity: Math.min(width, height) / unit,
      gap: 0.012,
      tiers: TIERS,
    });

    const paper = lerpColor(pale, '#ffffff', single ? 0 : 0.35);
    const tones = single ? [0.5, 0.36, 0.72, 0.62].map((by) => lerpColor(ink, pale, by)) : [near(look, 8, 0.52), near(look, 212, 0.42), near(look, 44, 0.74), near(look, 160, 0.52)];
    const field = (color: string, k = 0) => (night ? lerpColor(bg, color, 0.55 - k * 0.2) : lerpColor(color, pale, 0.18 + k * 0.3));
    const margin = Math.max(1.3, unit * 0.0052);
    const shade = lerpColor(night ? bg : lerpColor(bg, ink, 0.45), ink, 0.5);

    // The sky: broad bands of flat colour
    const sky = night ? lerpColor(bg, tones[1], 0.2) : lerpColor(bg, tones[Math.floor(hues * 4)], single ? 0.25 : 0.4);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    const heroes = items.filter((item) => item.tier === 0);
    const kindOf = (item: TossItem) => Math.round(((item.x - width / 2) * 7 + (item.y - height / 2) * 13) / unit);
    // Circles and rays behind the moons
    for (const item of heroes) {
      const k = wrap(kindOf(item) + Math.floor(hues * 4), 4);
      const r = item.r * 1.5;
      ctx.fillStyle = field(tones[k]);
      ctx.beginPath();
      if (kindOf(item) % 2 === 0) ctx.arc(item.x, item.y, r, 0, TAU);
      else for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU + tilt;
        ctx.moveTo(item.x, item.y);
        ctx.arc(item.x, item.y, r * 1.5, a, a + TAU / 32);
        ctx.closePath();
      }
      ctx.fill();
      if (kindOf(item) % 2 === 0) {
        ctx.fillStyle = field(tones[(k + 1) % 4], 1);
        ctx.beginPath();
        ctx.arc(item.x, item.y, r * 0.84, 0, TAU);
        ctx.fill();
      }
    }

    /** Shadow, margin and print of one engraving */
    const paste = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Scissors) => void) => {
      if (x < -size * 1.7 || x > width + size * 1.7 || y < -size * 1.7 || y > height + size * 1.7) return;
      for (const stage of ['shadow', 'edge', 'print'] as const) {
        const shift = stage === 'shadow' ? margin * 1.1 : 0;
        new Scissors(ctx, look, 1, 0.024, stage, margin, stage === 'shadow' ? shade : paper).at(x + shift, y + shift * 1.3, size, draw, turn, mirror, 0.024);
      }
    };
    const tripOf = (item: TossItem, own: readonly number[]): Trip => {
      const turn = Math.floor(own[0] * 4);
      const wear = wearOf(look, clothesAt(kindOf(item), item.tier), sky);
      const tints = [tones[turn], tones[(turn + 1) % 4], tones[(turn + 2) % 4]].map((color) => toned(look, color, Math.max(0.42, Math.min(0.74, Math.log(lightness(color)) / 3))));
      return { look, tints, paper, wear };
    };

    /** Neighbours get different motifs: the place in the layout's grid decides */
    const nth = (item: TossItem, first: number, count: number, step: number) => {
      const cell = 2 * TIERS[item.tier].radius + 0.012;
      const [col, line] = [Math.round((item.x - width / 2) / unit / cell), Math.round((item.y - height / 2) / unit / cell)];
      return wrap(col + line * step + Math.floor(first * count) + item.tier * 5, count);
    };
    // Fillers first: stars and planets
    for (const item of items.filter(({ tier }) => tier === 3)) {
      const own = rolls(item.rand, 4);
      if (item.r < 2.5 || own[1] > 0.35 + oddities * 0.65) continue;
      const color = night ? tones[Math.floor(own[0] * 4)] : distinct(sky, [tones[Math.floor(own[0] * 4)], ink, pale], 70);
      paste(item.x, item.y, item.r, own[3] * 0.8, false, (pen) => {
        if (own[2] < 0.6) starShape(pen, 0, 0, 1, color, 0, 0.09);
        else if (own[2] < 0.8) pen.ball(color, 0, 0, 0.7, 0.7, 0, 0.09);
        else {
          pen.ball(color, 0, 0, 0.62, 0.62, 0, 0.09);
          pen.stroke(ink, 0.13, (c) => c.ellipse(0, 0, 1.1, 0.3, -0.3, 0, TAU));
        }
      });
    }
    for (const item of heroes) {
      const own = rolls(item.rand, 14);
      const trip = tripOf(item, own);
      const face = MOONS[nth(item, firstMoon, MOONS.length, 2)];
      const tone = own[1] < 0.5 ? lerpColor(paper, tones[2], 0.3) : own[1] < 0.75 ? lerpColor(paper, tones[0], 0.18) : lerpColor(paper, ink, 0.1);
      const size = item.r * 0.93 * moonSize;
      paste(item.x, item.y, size, (own[2] - 0.5) * 0.5, false, (pen) => moon(pen, trip, face, tone, own.slice(3)));
      // An armchair that has landed
      if (own[13] < oddities * 0.8 && face !== 'toothache' && face !== 'sleep') paste(...polar(size * 1.18, -Math.PI / 2 + 0.5, item.x, item.y), size * 0.32, 0.45, false, (pen) => armchair(pen, trip));
    }
    for (const item of items) {
      if (item.tier !== 1 && item.tier !== 2) continue;
      const own = rolls(item.rand, 5);
      const trip = tripOf(item, own);
      const figure = FIGURES[nth(item, firstFigure, FIGURES.length, 4)];
      if (own[4] > voyagers) {
        paste(item.x, item.y, item.r * 0.7, own[3], false, (pen) => starShape(pen, 0, 0, 1, trip.tints[2], 0, 0.05));
        continue;
      }
      paste(item.x, item.y, item.r * 1.08, (own[1] - 0.5) * 0.5, own[2] < 0.5, (pen) => figure(pen, trip));
    }
  },
};
