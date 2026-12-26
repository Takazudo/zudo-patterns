import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shirtSize', label: 'Shirt Size', min: 0.82, max: 1.12, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripePlans', label: 'Stripe Plans', min: 1, max: 11, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'pirates', label: 'Pirates', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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
    drawHead(head, wear.child && wear.style === 6 ? { ...wear, style: 0 } : wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

interface Tones {
  /** A colour near a hue at a brightness from ink (0) to pale (1) */
  tone: (hue: number, level: number) => string;
  /** Grey steps between ink and pale */
  by: (level: number) => string;
  line: string;
  white: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  return {
    tone: (hue, level) => (single ? by(level) : near(look, hue, level)),
    by,
    line: single ? ink : lerpColor(ink, near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
  };
}

type Trace = (ctx: Ctx) => void;
type Box = readonly [number, number, number, number];

interface Plume {
  body: string;
  wing: string;
  belly: string;
  beak: string;
}

type Bird = 'parrot' | 'goose' | 'crow' | 'hen' | 'pecker';

/** Looks to the left, feet at (0, 0), about one unit high */
function birdStands(pen: Pen, kind: Bird, { body, wing, belly, beak }: Plume, open = false, legs = 0.12) {
  const { look } = pen;
  const dark = distinct(body, [look.ink, look.pale], 95);
  const y = -legs;
  const tall = kind === 'goose' ? 0.3 : 0;
  for (const x of [-0.05, 0.08]) {
    pen.line(beak, 0.035, [x, y - 0.08], [x, -0.015]);
    pen.line(beak, 0.035, [x - 0.08, 0], [x + 0.03, 0]);
  }
  if (kind === 'parrot' || kind === 'pecker') pen.limb(wing, [[0.18, y - 0.2], [0.34, y + 0.06], [0.42, y + 0.3]], [0.1, 0.075, 0.03]);
  else if (kind === 'hen') for (const t of [0, 1, 2]) pen.limb(t % 2 ? wing : body, [[0.2, y - 0.3], [0.42, y - 0.44 - t * 0.08], [0.5 - t * 0.06, y - 0.6 - t * 0.06]], [0.08, 0.075, 0.03]);
  else pen.poly(wing, [[0.24, y - 0.3], [0.56, y - 0.36], [0.5, y - 0.16], [0.2, y - 0.08]]);
  if (tall) pen.limb(body, [[-0.18, y - 0.2], [-0.24, y - 0.5], [-0.2, y - 0.78]], [0.13, 0.075, 0.075]);
  const upright = kind === 'parrot' || kind === 'pecker';
  const shape: Dot[] = upright ? [[-0.14, y - 0.62], [0.08, y - 0.66], [0.22, y - 0.34], [0.2, y - 0.08], [0, y], [-0.2, y - 0.12], [-0.24, y - 0.4]] : [[-0.26, y - 0.4], [0, y - 0.42], [0.3, y - 0.36], [0.3, y - 0.14], [0.04, y], [-0.22, y - 0.08], [-0.34, y - 0.26]];
  pen.blob(body, shape);
  pen.clip((c) => traceSmooth(c, shape), () => pen.disc(belly, -0.22, y - 0.18, 0.18, 0.3));
  pen.blob(wing, upright ? [[0, y - 0.52], [0.2, y - 0.4], [0.24, y - 0.06], [0.14, y + 0.02], [0, y - 0.2]] : [[-0.1, y - 0.36], [0.16, y - 0.36], [0.4, y - 0.22], [0.1, y - 0.12], [-0.08, y - 0.2]]);
  const [hx, hy, r] = tall ? [-0.2, y - 0.86, 0.12] : upright ? [-0.06, y - 0.72, 0.2] : [-0.26, y - 0.52, 0.15];
  if (kind === 'hen') for (const t of [-1, 0, 1]) pen.ball(beak, hx + t * 0.07, hy - 0.15, 0.06);
  if (kind === 'pecker') pen.poly(beak, [[hx - 0.12, hy - 0.12], [hx + 0.02, hy - 0.4], [hx + 0.2, hy - 0.02]]);
  if (kind === 'parrot') for (const t of [0, 1, 2]) pen.limb(t % 2 ? belly : wing, [[hx + 0.04, hy - 0.12], [hx + 0.12 + t * 0.05, hy - 0.34 + t * 0.07]], [0.05, 0.025]);
  const gape = open ? 0.09 : 0;
  if (kind === 'parrot') {
    pen.blob(beak, [[hx - 0.1, hy - 0.1], [hx - 0.28, hy - 0.06], [hx - 0.3, hy + 0.12], [hx - 0.2, hy + 0.04], [hx - 0.08, hy + 0.05]]);
    if (open) pen.blob(beak, [[hx - 0.08, hy + 0.08], [hx - 0.2, hy + 0.15], [hx - 0.08, hy + 0.16]]);
  } else {
    const far = kind === 'pecker' ? 0.42 : tall ? 0.26 : 0.24;
    pen.poly(beak, [[hx - r * 0.7, hy - 0.05], [hx - r - far * 0.8, hy + 0.02 - gape], [hx - r * 0.7, hy + 0.04]]);
    if (open) pen.poly(beak, [[hx - r * 0.7, hy + 0.02], [hx - r - far * 0.6, hy + 0.06 + gape], [hx - r * 0.6, hy + 0.09]]);
  }
  pen.ball(body, hx, hy, r);
  if (kind === 'parrot') pen.disc(belly, hx - 0.06, hy, 0.1, 0.11);
  pen.disc(kind === 'parrot' ? distinct(belly, [look.ink, look.pale], 95) : dark, hx - 0.05, hy - 0.02, 0.034, 0.042);
}

type Paints = readonly [string, string, string];

/** Stripes across the box, in one of eleven plans */
function striped(pen: Pen, trace: Trace, [x0, y0, x1, y1]: Box, [a, b, c]: Paints, plan: number) {
  pen.form(a, trace);
  const [w, h] = [x1 - x0, y1 - y0];
  const bar = (at: number, size: number, color: string) => pen.stroke(color, size * h, (k) => {
    k.lineCap = 'butt';
    k.moveTo(x0 - 0.05, y0 + at * h);
    k.quadraticCurveTo((x0 + x1) / 2, y0 + at * h + 0.05, x1 + 0.05, y0 + at * h);
  });
  pen.clip(trace, () => {
    if (plan === 0) for (let i = 0; i < 5; i++) bar(0.1 + i * 0.2, 0.1, b);
    else if (plan === 1) for (let i = 0; i < 3; i++) bar(0.16 + i * 0.33, 0.17, b);
    else if (plan === 2) for (let i = 0; i < 9; i++) bar(0.05 + i * 0.115, 0.05, b);
    else if (plan === 3) for (let i = 0; i < 4; i++) {
      bar(0.1 + i * 0.25, 0.09, b);
      bar(0.21 + i * 0.25, 0.035, c);
    }
    else if (plan === 4) for (let i = 0; i < 5; i++) bar(0.1 + i * 0.2, 0.1, i % 2 ? c : b);
    else if (plan === 5) for (let i = 0; i < 5; i++) pen.flat(b, x0 + (i + 0.25) * (w / 5), y0 - 0.05, w / 10, h + 0.1);
    else if (plan === 6) for (let i = -3; i < 6; i++) pen.facet(b, [x0 + i * 0.16, y1 + 0.05], [x0 + i * 0.16 + 0.08, y1 + 0.05], [x0 + i * 0.16 + 0.08 + h * 0.7, y0 - 0.05], [x0 + i * 0.16 + h * 0.7, y0 - 0.05]);
    else if (plan === 7) for (let i = 0; i < 4; i++) pen.stroke(b, h * 0.09, (k) => {
      for (let j = 0; j <= 10; j++) k.lineTo(x0 + (j * w) / 10, y0 + (0.12 + i * 0.25 + (j % 2 ? 0.07 : 0)) * h);
    });
    else if (plan === 8) {
      bar(0.3, 0.34, b);
      bar(0.3, 0.1, c);
      bar(0.82, 0.16, b);
    } else if (plan === 9) for (let i = 0; i < 4; i++) {
      bar(0.12 + i * 0.25, 0.13, b);
      for (let j = 0; j < 7; j++) pen.disc(c, x0 + (j + 0.5) * (w / 7), y0 + (0.12 + i * 0.25) * h + 0.018, 0.018);
    }
    else for (const [at, size] of [[0.06, 0.04], [0.2, 0.08], [0.4, 0.13], [0.72, 0.2]]) bar(at, size, b);
  });
}

/** A shirt that hangs upside up from (0, 0), about 0.62 wide with its sleeves and 0.55 long */
function shirt(pen: Pen, paints: Paints, plan: number, sway: number) {
  const far = sway * 0.12;
  for (const s of [-1, 1]) {
    const sleeve: Trace = (c) => {
      c.moveTo(s * 0.15, 0);
      c.lineTo(s * 0.24, 0.02);
      c.quadraticCurveTo(s * 0.34 + far * 0.5, 0.16, s * 0.35 + far, 0.34);
      c.lineTo(s * 0.24 + far, 0.35);
      c.quadraticCurveTo(s * 0.24 + far * 0.5, 0.2, s * 0.16, 0.16);
      c.closePath();
    };
    striped(pen, sleeve, [s > 0 ? 0.12 : -0.38, 0, s > 0 ? 0.38 : -0.12, 0.36], paints, plan === 5 || plan === 6 ? 0 : plan === 8 ? 1 : plan);
  }
  const body: Trace = (c) => {
    c.moveTo(-0.2, 0);
    c.lineTo(-0.09, -0.01);
    c.quadraticCurveTo(0, 0.09, 0.09, -0.01);
    c.lineTo(0.2, 0);
    c.quadraticCurveTo(0.17 + far * 0.4, 0.28, 0.2 + far, 0.54);
    c.quadraticCurveTo(far + 0.06, 0.59, far, 0.54);
    c.quadraticCurveTo(far - 0.08, 0.5, -0.2 + far, 0.55);
    c.quadraticCurveTo(-0.17 + far * 0.4, 0.28, -0.2, 0);
  };
  striped(pen, body, [-0.24, 0, 0.3, 0.55], paints, plan);
  pen.stroke(paints[1], 0.026, (c) => {
    c.moveTo(-0.09, -0.005);
    c.quadraticCurveTo(0, 0.09, 0.09, -0.005);
  });
}

function stocking(pen: Pen, paints: Paints, plan: number) {
  striped(pen, (c) => traceSmooth(c, [[-0.05, 0], [0.05, 0], [0.055, 0.2], [0.07, 0.27], [0.16, 0.3], [0.15, 0.36], [0.02, 0.36], [-0.05, 0.28]]), [-0.06, 0, 0.17, 0.36], paints, plan === 5 || plan === 6 ? 0 : plan);
}

/** A friendly flag with an invented sign: a fish with a hat */
function fishSign(pen: Pen, color: string, eye: string) {
  pen.poly(color, [[0.5, 0], [0.95, -0.38], [0.95, 0.38]], 0);
  pen.disc(color, 0, 0, 0.66, 0.42);
  pen.poly(color, [[-0.62, -0.42], [-0.3, -0.72], [0.14, -0.72], [0.4, -0.42]], 0);
  pen.disc(eye, -0.28, -0.04, 0.09);
  pen.arc(eye, 0.07, -0.34, 0.1, 0.14, 0.2, 1.6);
}

// scheme-mode: semantic — bg tints the sky, foregrounds for stripes, warm tones for the planks
export const pirateShirtWashing: PatternGenerator = {
  name: 'pirate-shirt-washing',
  displayName: 'Pirate Shirt Washing',
  description:
    'All pirates own the same striped shirt, and now it is washing day. Nobody finds his own, the parrot has one too, the flag has shrunk to a handkerchief, and the enemy hangs up his too.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shirtSize = getParam(options, paramDefs, 'shirtSize');
    const stripePlans = Math.round(getParam(options, paramDefs, 'stripePlans'));
    const pirates = getParam(options, paramDefs, 'pirates');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { tone, by, line, white } = tonesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 94);
    const [slideX, slideY, firstColor, firstPlan, firstSlot] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const clothAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [5.6, 1.92];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5 + 0.55];

    const bright = single ? [by(0.36), by(0.6), by(0.2)] : look.brights;
    const count = bright.length;
    const colorAt = (n: number) => bright[wrap(n + Math.floor(firstColor * 7), count)];
    const sky = single ? by(night ? 0.24 : 0.72) : night ? lerpColor(bg, tone(220, 0.36), 0.5) : lerpColor(tone(195, 0.66), bg, 0.35);
    const cloud = lerpColor(sky, white, night ? 0.12 : 0.35);
    const wood = single ? by(night ? 0.44 : 0.52) : lerpColor(tone(26, night ? 0.42 : 0.52), bg, 0.1);
    const woodDark = lerpColor(wood, ink, 0.36);
    const waves = single ? [by(0.34), by(0.46), by(0.26)] : [tone(200, 0.46), tone(190, 0.56), tone(215, 0.36)];
    const gold = single ? by(0.76) : tone(44, 0.7);
    const paintsOf = (n: number, light: number): Paints => {
      const color = distinct(white, [colorAt(n), colorAt(n + 1), ink], 100);
      const third = distinct(color, [colorAt(n + 2), colorAt(n + 3), ink, white], 90);
      return light < 0.68 ? [white, color, distinct(white, [third, ink], 90)] : [color, white, third === white ? ink : third];
    };
    const planOf = (n: number) => Math.floor((wrap(n * 4 + Math.floor(firstPlan * 11), 11) * stripePlans) / 11);

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.8 < halfY; row++) {
      const y0 = row * down + offY;
      if (y0 + 0.7 < -halfY) continue;
      const m = wrap(row, 2) ? -1 : 1;
      const shift = offX * m + row * 2.1 + firstSlot * across;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const slot = (seg: number, at: number, reach: number, draw: (p: Pen) => void, dy = 0) => {
        const x = (shift + seg * across + at) * m;
        if (Math.abs(x) <= halfX + reach) pen.at(x, y0 + dy, 1, draw, 0, m < 0);
      };
      for (let i = Math.floor(-halfX / 1.5) - 1; (i - 1) * 1.5 < halfX; i++) {
        const [a, b] = rolls(clothAt(row, i, 99), 2);
        for (const [dx, r] of [[-0.24, 0.13], [0, 0.2], [0.26, 0.12]]) pen.disc(cloud, (i + a) * 1.5 + dx, y0 - 1.1 + b * 0.4, r * 1.6, r);
      }
      // ── Waves and the deck ─────────
      for (let k = 0; k < 3; k++) {
        const y = y0 + 0.24 + k * 0.1;
        pen.form(waves[k], (c) => {
          c.moveTo(-halfX - 0.4, y0 + 0.62);
          c.lineTo(-halfX - 0.4, y);
          for (let i = Math.floor(-halfX / 0.32) - 1; i * 0.32 < halfX + 0.4; i++) c.quadraticCurveTo((i + 0.5 + k * 0.33) * 0.32, y - 0.1, (i + 1 + k * 0.33) * 0.32, y);
          c.lineTo(halfX + 0.8, y0 + 0.62);
          c.closePath();
        }, k ? 0 : undefined);
      }
      // The sea behind the rail
      pen.box(waves[0], -halfX - 0.1, y0 - 0.27, halfX * 2 + 0.2, 0.3);
      for (let i = Math.floor(-halfX / 0.3) - 1; i * 0.3 < halfX + 0.3; i++) pen.arc(waves[1], 0.024, i * 0.3 + 0.15, y0 - 0.19, 0.1, 0.5, Math.PI - 0.5);
      pen.box(wood, -halfX - 0.1, y0 - 0.04, halfX * 2 + 0.2, 0.22);
      for (const y of [0.04, 0.11]) pen.line(woodDark, 0.012, [-halfX - 0.1, y0 + y], [halfX + 0.1, y0 + y]);
      pen.box(lerpColor(wood, white, 0.2), -halfX - 0.1, y0 + 0.16, halfX * 2 + 0.2, 0.07);
      for (let seg = from; seg <= to; seg++) for (let k = 0; k < 10; k++) slot(seg, (k + 0.3) * (across / 10), 0.3, (p) => {
        p.line(woodDark, 0.012, [0, -0.03], [0, 0.04]);
        p.line(woodDark, 0.012, [0.2, 0.04], [0.2, 0.11]);
        p.ball(gold, 0.1, 0.195, 0.02, 0.02, 0, 0.006);
      });

      // ── Masts and ropes ─────────
      const mastAt = [0, 1.9, 3.6];
      for (let seg = from; seg <= to; seg++) for (const [k, at] of mastAt.entries()) slot(seg, at, 0.5, (p) => {
        p.box(wood, -0.045, -1.62, 0.09, 1.62);
        p.box(woodDark, -0.07, -0.08, 0.14, 0.08);
        p.ball(gold, 0, -1.63, 0.06);
        if (k !== 1) p.box(woodDark, -0.3, -1.49, 0.6, 0.045, 0.02);
      });
      const droop = (at: number, a: number, b: number) => -1.42 + 0.16 * Math.sin(((at - a) / (b - a)) * Math.PI);
      const spans = [[0, 1.9], [1.9, 3.6], [3.6, across]] as const;
      for (let seg = from; seg <= to; seg++) for (const [a, b] of spans) slot(seg, (a + b) / 2, 1.2, (p) => p.stroke(line, 0.022, (c) => {
        for (let i = 0; i <= 10; i++) c.lineTo((i / 10 - 0.5) * (b - a), droop(a + (i / 10) * (b - a), a, b));
      }));
      const pegs = (p: Pen, xs: readonly number[]) => {
        for (const x of xs) p.box(gold, x - 0.014, -0.045, 0.028, 0.08, 0.01, 0.008);
      };
      // ── The washing ─────────
      for (let seg = from; seg <= to; seg++) {
        const n = seg * 5 + row * 3;
        let place = 0;
        for (const [s, [a, b]] of spans.entries()) for (const [k, t] of (s === 1 ? [0.2, 0.52, 0.84] : [0.17, 0.42, 0.63, 0.86]).entries()) {
          const at = mix(a, b, t);
          const [turn, light, kind] = rolls(clothAt(row, seg, place), 3);
          place++;
          const paints = paintsOf(n + place, light);
          const plan = planOf(n + place);
          if (s === 1 && k === 1) continue;
          slot(seg, at, 0.5, (p) => {
            if (kind < 0.18) {
              for (const dx of [-0.09, 0.07]) p.at(dx, 0, 1.12, (q) => stocking(q, paints, plan), turn * 0.1);
              pegs(p, [-0.09, 0.07]);
            } else {
              p.at(0, 0, 1.12 * shirtSize, (q) => shirt(q, paints, plan, turn * 0.8 - 0.1), (turn - 0.5) * 0.08);
              pegs(p, [-0.17 * shirtSize, 0.17 * shirtSize]);
            }
          }, droop(at, a, b) + 0.01);
        }
        // The flag has shrunk to a handkerchief, and the parrot's shirt hangs beside it
        slot(seg, mix(1.9, 3.6, 0.45), 0.4, (p) => {
          const flag = distinct(sky, [ink, white], 90);
          p.poly(flag, [[-0.12, 0], [0.12, 0], [0.13, 0.17], [-0.11, 0.17]]);
          p.at(-0.005, 0.095, 0.095, (q) => fishSign(q, distinct(flag, [white, ink], 90), flag));
          pegs(p, [-0.1, 0.1]);
        }, droop(mix(1.9, 3.6, 0.45), 1.9, 3.6) + 0.01);
        slot(seg, mix(1.9, 3.6, 0.63), 0.3, (p) => {
          p.at(0, 0, 0.42, (q) => shirt(q, paintsOf(n + 2, 0), 0, 0.2), 0, false, 0.03);
          pegs(p, [-0.06, 0.06]);
        }, droop(mix(1.9, 3.6, 0.63), 1.9, 3.6) + 0.01);
      }

      // ── Pirates in their underwear ─────────
      for (let seg = from; seg <= to; seg++) {
        const own = rolls(cellAt(row, seg), 14);
        const n = seg * 5 + row * 3;
        const pirate = (k: number, change: Partial<Wear> = {}): Wear => {
          const wear = wearOf(look, cellAt(row, seg, 20 + k), sky, bright);
          const low = distinct(wear.skin, [distinct(sky, [white, colorAt(n + k)], 60), white, ink], 70);
          return {
            ...wear, top: distinct(wear.skin, [white, ink], 70), low, trim: distinct(white, [colorAt(n + k), ink], 90), cloth: k % 3 === 0 ? 1 : 0, legs: 'shorts', sleeve: k % 2 ? 0.3 : 0, build: 0.95 + (k % 4) * 0.12,
            hat: k % 3 === 2 ? 'none' : 'scarf', hatColor: distinct(sky, [distinct(wear.skin, [colorAt(n + k * 2), ink], 60), ink, white], 70), shoe: wear.skin, child: false, ...change,
          };
        };
        const patch = (h: Pen) => {
          h.line(ink, 0.09, [-0.6, -0.5], [0.96, 0.02]);
          h.disc(ink, 0.7, -0.02, 0.2, 0.2);
        };
        const stand = (at: number, k: number, pose: Partial<Pose>, change: Partial<Wear> = {}, extra: Extras = {}, size = 0.78, dy = 0.06) => slot(seg, at, 0.6, (p) => p.at(0, 0, size, (q) => drawPerson(q, pirate(k, change), {
          hip: [0, -0.46], neck: [0, -0.76], hands: [[-0.18, -0.46], [0.18, -0.46]], feet: [[-0.08, -0.03], [0.09, -0.03]], face: 1, mood: 'smile', ...pose,
        }, k % 3 === 1 ? { head: patch, ...extra } : extra), 0, false, 0.017), dy);
        const shirtHeld = (k: number, size = 0.95) => (h: Pen) => h.at(0.0, 0, size, (q) => shirt(q, paintsOf(n + k, 0), planOf(n + k), 0.1), 0, false, 0.015);
        const tub = (at: number, wide: number) => slot(seg, at, 0.6, (p) => {
          const shape: Trace = (c) => {
            c.moveTo(-wide, -0.27);
            c.lineTo(-wide * 0.84, 0.09);
            c.lineTo(wide * 0.84, 0.09);
            c.lineTo(wide, -0.27);
            c.closePath();
          };
          p.form(wood, shape);
          p.clip(shape, () => {
            for (let i = -3; i < 4; i++) p.line(woodDark, 0.012, [i * wide * 0.28, -0.3], [i * wide * 0.25, 0.1]);
            for (const y of [-0.18, 0]) p.flat(gold, -wide, y, wide * 2, 0.04);
          });
          for (const [i, r] of [0.07, 0.1, 0.085, 0.11, 0.07].entries()) p.ball(white, (i / 4 - 0.5) * wide * 1.8, -0.28 - (i % 2) * 0.03, r, r, 0, 0.009);
          for (const [bx, by2, r] of [[-0.1, -0.52, 0.03], [0.16, -0.62, 0.04], [0.05, -0.74, 0.022]]) p.arc(white, 0.013, bx, by2, r, 0, TAU);
        }, 0.06);

        // Nobody finds his own: two pull at one
        stand(0.34, 0, { neck: [-0.05, -0.75], hands: [[0.16, -0.66], [0.22, -0.64]], feet: [[-0.14, -0.03], [0.1, -0.03]], mood: 'open' });
        stand(1.06, 1, { neck: [0.05, -0.75], hands: [[-0.22, -0.64], [-0.16, -0.66]], feet: [[-0.1, -0.03], [0.14, -0.03]], face: -1, mood: 'puff' });
        slot(seg, 0.7, 0.4, (p) => p.at(0, -0.5, 0.92, (q) => shirt(q, paintsOf(n + 1, 0), planOf(n + 1), 0)), 0);
        // One washes
        if (own[0] < pirates) stand(1.5, 2, { hip: [-0.06, -0.46], neck: [0.1, -0.7], hands: [[0.3, -0.36], [0.36, -0.34]], mood: 'laugh' });
        tub(1.96, 0.3);
        if (own[1] < pirates) stand(2.42, 3, { hip: [0.06, -0.46], neck: [-0.1, -0.7], hands: [[-0.36, -0.34], [-0.3, -0.38]], face: -1, mood: 'puff' });
        // The parrot has one too
        slot(seg, 2.86, 0.4, (p) => {
          p.box(wood, -0.17, -0.3, 0.34, 0.34, 0.03);
          p.flat(gold, -0.17, -0.24, 0.34, 0.04);
          p.flat(gold, -0.17, -0.06, 0.34, 0.04);
          const green = single ? by(0.36) : tone(130, 0.46);
          p.at(0, -0.29, 0.62, (q) => {
            birdStands(q, 'parrot', { body: green, wing: single ? by(0.56) : tone(5, 0.52), belly: white, beak: gold }, true);
            const [a, b] = paintsOf(n + 1, 0);
            striped(q, (c) => traceSmooth(c, [[-0.19, -0.62], [0.1, -0.64], [0.25, -0.44], [0.22, -0.2], [-0.02, -0.14], [-0.25, -0.24], [-0.27, -0.46]]), [-0.28, -0.66, 0.26, -0.12], [a, b, b], 0);
          }, 0, false, 0.02);
        }, 0.02);
        // Too large and too small
        if (own[2] < pirates) stand(3.26, 4, { face: 0, hands: [[-0.28, -0.68], [0.28, -0.68]], mood: 'open' }, { hat: 'scarf', style: 6 }, {
          chest: (c) => c.at(0, 0.02, 0.46, (q) => shirt(q, paintsOf(n + 3, 0), planOf(n + 3), 0), 0, false, 0.03),
        });
        if (own[3] < pirates) stand(3.86, 5, { face: 1, hands: [[0.1, -0.98], [0.2, -0.98]], mood: 'smile' }, {}, {});
        // The enemy, on the other side of the rail, hangs up his too
        slot(seg, 4.62, 0.7, (p) => {
          const hull = distinct(sky, [colorAt(n + 4), ink, white], 80);
          p.form(hull, (c) => {
            c.moveTo(-0.5, -0.44);
            c.lineTo(0.56, -0.44);
            c.quadraticCurveTo(0.5, -0.1, 0.36, 0.0);
            c.lineTo(-0.34, 0.0);
            c.quadraticCurveTo(-0.48, -0.16, -0.5, -0.44);
          });
          p.line(distinct(hull, [white, gold], 80), 0.05, [-0.47, -0.34], [0.52, -0.34]);
          for (const x of [-0.24, 0.02, 0.28]) p.ball(ink, x, -0.18, 0.055, 0.055, 0, 0.012);
          p.line(line, 0.05, [0.42, -0.44], [0.42, -1.12]);
          p.line(wood, 0.03, [0.42, -0.44], [0.42, -1.12]);
          p.line(line, 0.016, [0.42, -1.08], [-0.16, -0.94]);
          p.at(0.12, -1.0, 0.62, (q) => shirt(q, paintsOf(n + 1, 0), planOf(n + 1), 0.2), -0.18, false, 0.022);
          p.stroke(white, 0.03, (c) => {
            c.moveTo(-0.62, 0.02);
            for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.52 + i * 0.21, -0.05, -0.41 + i * 0.21, 0.02);
          });
        }, -0.1);
        slot(seg, 4.34, 0.5, (p) => p.at(0, 0, 0.64, (q) => drawPerson(q, pirate(7, { hat: 'top', hatColor: ink, style: 6, legs: 'shorts' }), { hip: [0, -0.46], neck: [0, -0.76], hands: [[0.12, -0.8], [0.2, -0.86]], feet: [[-0.07, -0.03], [0.08, -0.03]], face: 1, mood: 'puff' }), 0, false, 0.02), -0.53);
        slot(seg, 4.62, 0.7, (p) => p.line(gold, 0.045, [-0.52, -0.45], [0.2, -0.45]), -0.1);
        if (own[4] < pirates) stand(5.22, 6, { face: -1, hands: [[-0.3, -0.72], [0.12, -0.5]], mood: 'open', neck: [-0.04, -0.76] }, { cloth: 1 }, { held: [null, shirtHeld(6, 0.5)] });
      }
    }
    ctx.restore();
  },
};
