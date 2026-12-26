import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'togaSize', label: 'Toga Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bathers', label: 'Bathers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'columns', label: 'Columns', min: 2, max: 7, step: 1, defaultValue: 4 },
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

/** Bold cloth inside an outline. `step` is the size of one figure; ten plans. */
function ornament(pen: Pen, trace: Trace, [x0, y0, x1, y1]: Box, ground: string, mark: string, second: string, plan: number, size: number, rim?: number) {
  pen.form(ground, trace, rim);
  const step = Math.max(size, 5 / pen.pixel);
  const { ctx } = pen;
  const [cols, rows] = [Math.ceil((x1 - x0) / step), Math.ceil((y1 - y0) / step)];
  const kind = wrap(plan, 10);
  const spots = (draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) draw(x0 + (i + (j % 2) / 2) * step, y0 + (j + 0.5) * step, i, j);
  };
  pen.clip(trace, () => {
    if (kind === 0) for (let j = 0; j < rows; j += 2) pen.flat(j % 4 ? second : mark, x0, y0 + (j + 0.5) * step, x1 - x0, step * 0.9);
    else if (kind === 1) for (let i = 0; i < cols; i += 2) pen.flat(i % 4 ? second : mark, x0 + (i + 0.5) * step, y0, step * 0.9, y1 - y0);
    else if (kind === 2) spots((x, y, i, j) => pen.disc((i + j) % 3 ? mark : second, x, y, step * 0.28));
    else if (kind === 3) for (let j = 0; j <= rows; j += 2) {
      pen.stroke(j % 4 ? second : mark, step * 0.42, () => {
        for (let i = -1; i <= cols + 1; i++) ctx.lineTo(x0 + i * step, y0 + (j + (i % 2 ? 0.1 : 1)) * step);
      });
    }
    else if (kind === 4) spots((x, y, i) => pen.facet(i % 2 ? mark : second, [x, y - step * 0.62], [x + step * 0.36, y], [x, y + step * 0.62], [x - step * 0.36, y]));
    else if (kind === 5) for (let j = 0; j <= rows; j++) for (let i = j % 2; i <= cols; i += 2) pen.flat(mark, x0 + i * step, y0 + j * step, step, step);
    else if (kind === 6) spots((x, y, i, j) => {
      if ((i + j) % 2) return;
      pen.disc(mark, x, y, step * 0.62);
      pen.disc(second, x, y, step * 0.34);
    });
    else if (kind === 7) for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const [x, y] = [x0 + i * step, y0 + j * step];
      pen.facet(j % 2 ? second : mark, [x, y + step * 0.86], [x + step / 2, y + step * 0.1], [x + step, y + step * 0.86]);
    }
    else if (kind === 8) for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) pen.arc(j % 2 ? second : mark, step * 0.22, x0 + (i + (j % 2) / 2) * step, y0 + j * step, step * 0.4, Math.PI, TAU);
    else for (let j = 0; j < rows; j += 3) {
      pen.flat(mark, x0, y0 + j * step, x1 - x0, step * 1.1);
      for (let i = 0; i <= cols; i++) pen.facet(second, [x0 + i * step, y0 + (j + 0.55) * step], [x0 + (i + 0.5) * step, y0 + (j + 0.15) * step], [x0 + (i + 1) * step, y0 + (j + 0.55) * step], [x0 + (i + 0.5) * step, y0 + (j + 0.95) * step]);
    }
  });
}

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

interface Gown {
  /** Height of the neck above the ground: 0.78 stands, 0.5 sits */
  neck: number;
  /** Half width of the hem */
  wide: number;
  plan: number;
  second: string;
  hands: readonly [Dot, Dot];
  face: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Size of one figure of the cloth */
  step?: number;
  arms?: readonly [number, number];
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** A person in wide patterned cloth, on y = 0. A standing one is one unit tall. */
function gowned(pen: Pen, wear: Wear, gown: Gown) {
  const { neck, wide, plan, second, hands, face, mood, nod = 0, step = 0.07, arms, head, held } = gown;
  const { skin, top, trim, shoe } = wear;
  const front = face === 0;
  const lean = face * 0.03;
  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start: Dot = [lean + side * (front ? 0.09 : 0.055), -neck + 0.075];
    const bend = arms?.[i] ?? (front ? -side * (hands[i][1] < start[1] ? -1 : 1) : face || 1);
    const joint = elbow(start, hands[i], 0.18, 0.17, bend);
    pen.limb(skin, [start, joint, hands[i]], [0.036, 0.031, 0.024]);
    pen.limb(top, [start, between(start, joint, 1), between(joint, hands[i], 0.35)], [0.05, 0.056, 0.062]);
    pen.line(trim, 0.02, between(joint, hands[i], 0.24), between(joint, hands[i], 0.4));
    pen.ball(skin, hands[i][0], hands[i][1], 0.034);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, thing);
  };
  if (neck > 0.6) for (const s of [-1, 1]) pen.ball(shoe, s * 0.07 + face * 0.03, -0.015, 0.06, 0.03);
  if (!front) arm(0);
  pen.limb(skin, [[lean, -neck + 0.06], [lean * 1.2, -neck - 0.05]], [0.036, 0.034]);
  const hem = neck > 0.6 ? -0.03 : 0;
  const body: Trace = (c) => {
    c.moveTo(lean - 0.05, -neck);
    c.bezierCurveTo(lean - 0.16, -neck + 0.02, lean - 0.13, -neck * 0.62, -wide * 0.86, -neck * 0.34);
    c.quadraticCurveTo(-wide * 1.06, -neck * 0.1, -wide, hem);
    c.quadraticCurveTo(0, hem + 0.05, wide, hem);
    c.quadraticCurveTo(wide * 1.06, -neck * 0.1, wide * 0.86, -neck * 0.34);
    c.bezierCurveTo(lean + 0.13, -neck * 0.62, lean + 0.16, -neck + 0.02, lean + 0.05, -neck);
    c.quadraticCurveTo(lean, -neck + 0.05, lean - 0.05, -neck);
  };
  if (plan >= 0) ornament(pen, body, [-wide * 1.08, -neck, wide * 1.08, 0.04], top, trim, second, plan, step);
  else {
    // Plain cloth in bold folds, with a hem and a second cloth over the shoulder
    const fold = lerpColor(top, pen.look.ink, 0.2);
    pen.form(top, body);
    pen.clip(body, () => {
      for (const [a, b, w] of [[-0.05, -0.72, 0.2], [0.01, -0.12, 0.18], [0.06, 0.5, 0.2]]) pen.facet(fold, [lean + a, -neck * 0.7], [b * wide, 0.06], [(b + w) * wide, 0.06]);
      pen.stroke(trim, 0.04, (c) => {
        c.moveTo(-wide * 1.05, hem - 0.035);
        c.quadraticCurveTo(0, hem + 0.015, wide * 1.05, hem - 0.035);
      });
      pen.poly(second, [[lean - 0.13, -neck], [lean + 0.02, -neck], [wide * 0.95, -neck * 0.46], [wide * 0.98, -neck * 0.2], [lean, -neck * 0.5], [-wide, -neck * 0.62]], 0.01);
      for (const t of [0.35, 0.7]) pen.line(lerpColor(second, pen.look.ink, 0.25), 0.012, [lean - 0.12 + t * 0.12, -neck + 0.02], [wide * (0.2 + t * 0.6), -neck * 0.42]);
    });
  }
  const size = wear.child ? 0.128 : 0.112;
  pen.at(lean * 1.4 + Math.sin(nod) * size, -neck - size * 0.96, size, (p) => {
    drawHead(p, wear.child && wear.style === 6 ? { ...wear, style: 0 } : wear, face, mood);
    head?.(p);
  }, nod, false, 0.12);
  if (front) arm(0);
  arm(1);
}

/** A hem of one of seven plans along the lower edge between two points */
function hemBand(pen: Pen, [x0, y0]: Dot, [x1, y1]: Dot, size: number, color: string, ground: string, plan: number) {
  const long = Math.hypot(x1 - x0, y1 - y0);
  pen.at(x0, y0, 1, (p) => {
    const strip = (at: number, w: number, c = color) => p.flat(c, -0.02, -at * size, long + 0.04, w * size);
    const n = Math.max(3, Math.round(long / (size * 0.75)));
    const s = long / n;
    if (plan === 0) strip(1, 0.8);
    else if (plan === 1) {
      strip(1.3, 0.5);
      strip(0.55, 0.3);
    } else if (plan === 2) {
      strip(1.2, 1);
      for (let i = 0; i < n; i++) p.disc(ground, (i + 0.5) * s, -0.7 * size, size * 0.24);
    } else if (plan === 3) {
      strip(0.4, 0.3);
      for (let i = 0; i < n; i++) p.facet(color, [i * s, -0.5 * size], [(i + 0.5) * s, -1.35 * size], [(i + 1) * s, -0.5 * size]);
    } else if (plan === 4) {
      strip(1.45, 0.24);
      strip(0.3, 0.24);
      for (let i = 0; i < n; i++) p.line(color, size * 0.17, [i * s, -0.36 * size], [i * s, -1.1 * size], [(i + 0.62) * s, -1.1 * size], [(i + 0.62) * s, -0.66 * size], [(i + 0.34) * s, -0.66 * size]);
    } else if (plan === 5) {
      strip(0.4, 0.3);
      p.stroke(color, size * 0.24, (c) => {
        for (let i = 0; i < n; i++) {
          c.moveTo(i * s, -0.75 * size);
          c.bezierCurveTo((i + 0.2) * s, -1.5 * size, (i + 0.8) * s, -1.3 * size, (i + 0.6) * s, -0.8 * size);
        }
      });
    } else {
      strip(1.3, 1.1);
      for (let i = 0; i < n; i++) p.facet(ground, [(i + 0.12) * s, -0.75 * size], [(i + 0.5) * s, -1.1 * size], [(i + 0.88) * s, -0.75 * size], [(i + 0.5) * s, -0.4 * size]);
    }
  }, Math.atan2(y1 - y0, x1 - x0));
}

/** White cloth that hangs from the rope at (0, 0): `w` wide, `h` long, blown to one side by `wind` */
function hung(pen: Pen, w: number, h: number, wind: number, tones: readonly [string, string, string], color: string, plan: number, peg: string) {
  const [base, shade, dark] = tones;
  const corner = (t: number): Dot => [mix(-w / 2, w / 2, t) * (1 + t * 0.04) + wind, h + Math.sin(t * Math.PI) * 0.035 - Math.abs(wind) * 0.12 * t];
  const shape: Trace = (c) => {
    c.moveTo(-w / 2, 0);
    c.quadraticCurveTo(-w / 4, 0.05, 0, 0.01);
    c.quadraticCurveTo(w / 4, 0.05, w / 2, 0);
    c.quadraticCurveTo(w / 2 + wind * 0.1, h * 0.5, ...corner(1));
    c.quadraticCurveTo(wind, h + 0.07, ...corner(0));
    c.quadraticCurveTo(-w / 2 + wind * 0.1, h * 0.5, -w / 2, 0);
  };
  pen.form(base, shape);
  pen.clip(shape, () => {
    for (const [from, to, wide, c] of [[-0.5, -0.4, 0.12, shade], [0, -0.16, 0.17, shade], [0, 0.12, 0.08, dark], [0.5, 0.32, 0.16, shade], [0.5, 0.52, 0.09, dark]] as const) {
      pen.form(c, (k) => {
        k.moveTo(from * w, 0);
        k.quadraticCurveTo(from * w + wind * 0.2, h * 0.5, to * w + wind, h * 1.1);
        k.lineTo((to + wide) * w + wind, h * 1.1);
        k.quadraticCurveTo((from + wide * 0.6) * w + wind * 0.2, h * 0.5, from * w, 0);
      }, 0);
    }
    const [a, b, c] = [corner(-0.02), corner(0.5), corner(1.02)];
    hemBand(pen, [a[0], a[1] - 0.01], [b[0], b[1] - 0.015], 0.1, color, base, plan);
    hemBand(pen, [b[0], b[1] - 0.015], [c[0], c[1] - 0.01], 0.1, color, base, plan);
  });
  for (const x of [-w / 2 + 0.03, 0, w / 2 - 0.03]) pen.box(peg, x - 0.014, -0.045, 0.028, 0.085, 0.01, 0.008);
}

function column(pen: Pen, tall: number, stone: string, shade: string) {
  pen.box(stone, -0.13, -tall, 0.26, tall - 0.08);
  for (const x of [-0.07, 0, 0.07]) pen.line(shade, 0.018, [x, -tall + 0.12], [x, -0.12]);
  pen.flat(shade, 0.09, -tall, 0.04, tall - 0.08);
  pen.box(stone, -0.18, -0.13, 0.36, 0.06, 0.03);
  pen.box(stone, -0.2, -0.07, 0.4, 0.07);
  pen.box(stone, -0.12, -tall, 0.24, 0.07);
  for (const s of [-1, 1]) {
    pen.ball(stone, s * 0.16, -tall - 0.01, 0.065);
    pen.arc(shade, 0.018, s * 0.16, -tall - 0.01, 0.03, 0, 5);
  }
  pen.box(stone, -0.23, -tall - 0.12, 0.46, 0.07);
}

// scheme-mode: semantic — bg tints the sky, foregrounds for hems and tunics, white for the cloth
export const togaLaundryDay: PatternGenerator = {
  name: 'toga-laundry-day',
  displayName: 'Toga Laundry Day',
  description:
    'On Mondays the whole forum is hung with white. A senator waits in a barrel, the wind makes a speech, one toga had a red hem and now nine have, and a statue has been given one out of pity.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const togaSize = getParam(options, paramDefs, 'togaSize');
    const bathers = getParam(options, paramDefs, 'bathers');
    const columns = Math.round(getParam(options, paramDefs, 'columns'));

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const tones = tonesOf(look);
    const { tone, by, line, white } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 98);
    const [slideX, slideY, firstCloth, firstPlan, firstSlot] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const clothAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [5.96, 1.72];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5 + 0.6];

    const sky = single ? by(night ? 0.3 : 0.66) : lerpColor(tone(205, night ? 0.34 : 0.58), bg, 0.2);
    const floor = single ? by(night ? 0.44 : 0.5) : lerpColor(tone(28, night ? 0.44 : 0.6), bg, 0.15);
    const slab = lerpColor(floor, ink, 0.16);
    const stone = single ? by(0.8) : lerpColor(tone(42, 0.84), white, 0.2);
    const stoneShade = lerpColor(stone, ink, 0.2);
    const cloth: readonly [string, string, string] = [white, lerpColor(white, single ? ink : tone(225, 0.5), 0.2), lerpColor(white, single ? ink : tone(225, 0.42), 0.38)];
    const water = single ? by(0.36) : tone(205, 0.42);
    const red = single ? by(0.24) : tone(2, 0.46);
    const pinkWater = single ? by(0.55) : lerpColor(red, white, 0.4);
    const wood = single ? by(0.4) : tone(26, 0.42);
    const gold = single ? by(0.7) : tone(44, 0.68);
    const green = single ? by(0.35) : tone(130, 0.42);
    const bright = single ? [by(0.3), by(0.5), by(0.16)] : look.brights;
    const inks = bright.map((color) => distinct(white, [color, ink], 110));

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.8 < halfY; row++) {
      const y0 = row * down + offY;
      if (y0 + 0.5 < -halfY) continue;
      const shift = offX + row * 2.3 + firstSlot * across;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const slot = (seg: number, at: number, reach: number, draw: (p: Pen) => void, dy = 0) => {
        const x = shift + seg * across + at;
        if (Math.abs(x) <= halfX + reach) pen.at(x, y0 + dy, 1, draw);
      };
      const hill = lerpColor(sky, green, single ? 0.2 : 0.4);
      pen.flat(sky, -halfX - 0.1, y0 - down + 0.36, halfX * 2 + 0.2, down);
      for (let i = Math.floor((-halfX - shift) / 1.4) - 1; shift + (i - 1) * 1.4 < halfX; i++) pen.disc(hill, shift + i * 1.4, y0 - 0.1, 1, 0.42 + wrap(i, 3) * 0.12);
      // Pavement
      pen.box(floor, -halfX - 0.1, y0 - 0.14, halfX * 2 + 0.2, 0.42);
      pen.box(stoneShade, -halfX - 0.1, y0 + 0.26, halfX * 2 + 0.2, 0.06);
      pen.box(stone, -halfX - 0.1, y0 + 0.31, halfX * 2 + 0.2, 0.06);
      for (let i = Math.floor((-halfX - shift) / 0.4) - 1; shift + (i - 1) * 0.4 < halfX; i++) {
        const x = shift + i * 0.4;
        pen.line(slab, 0.014, [x, y0 - 0.12], [x - 0.07, y0 + 0.02]);
        pen.line(slab, 0.014, [x + 0.13, y0 + 0.02], [x + 0.03, y0 + 0.25]);
      }
      pen.line(slab, 0.014, [-halfX - 0.1, y0 + 0.02], [halfX + 0.1, y0 + 0.02]);

      for (let seg = from; seg <= to; seg++) {
        for (let k = 0; k < columns; k++) slot(seg, ((k + 0.5) / columns) * across + 0.05, 0.4, (p) => column(p, 1.13, stone, stoneShade), -0.1);
      }
      // ── The washing ─────────
      const rope = y0 - 1.17;
      pen.line(line, 0.022, [-halfX - 0.1, rope], [halfX + 0.1, rope]);
      for (let seg = from; seg <= to; seg++) for (let k = 0; k < 8; k++) {
        const [w, h, wind, hue, plan] = rolls(clothAt(row, seg, k), 5);
        // One had a red hem, and those that were washed with it have one now
        const color = k > 3 || hue < 0.12 ? red : inks[Math.floor(hue * inks.length)];
        // The wind has taken this one
        if (k !== 5) slot(seg, (k + 0.5) * (across / 8), 0.7, (p) => hung(p, (0.5 + w * 0.12) * togaSize, (0.52 + h * 0.2) * togaSize, (wind - 0.35) * 0.16, cloth, color, wrap(Math.floor(plan * 3) + k * 2 + Math.floor(firstPlan * 7), 7), wood), -1.17);
      }

      for (let seg = from; seg <= to; seg++) {
        const own = rolls(cellAt(row, seg), 16);
        const person = (k: number, change: Partial<Wear> = {}): Wear => {
          const wear = wearOf(look, cellAt(row, seg, 20 + k), white, bright);
          const n = seg * 3 + k * 2 + row + Math.floor(firstCloth * 7);
          const top = distinct(wear.skin, [distinct(sky, [bright[wrap(n, bright.length)], bright[wrap(n + 1, bright.length)], ink], 60), ink, white], 70);
          return { ...wear, top, low: top, trim: distinct(top, [bright[wrap(n + 3, bright.length)], white, ink], 90), hat: 'none', legs: 'skirt', sleeve: 0.45, cloth: 0, shoe: distinct(floor, [wood, ink, white], 60), ...change };
        };
        const stands = (p: Pen, k: number, x: number, size: number, pose: Partial<Pose>, change: Partial<Wear> = {}, extra: Extras = {}) => {
          p.at(x, 0, size, (q) => drawPerson(q, person(k, change), { hip: [0, -0.47], neck: [0, -0.77], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.07, -0.04], [0.07, -0.04]], face: 0, mood: 'smile', ...pose }, extra), 0, false, 0.015);
        };
        const goose = (p: Pen, x: number, y: number, size: number, open = false, mirror = false) => p.at(x, y, size, (q) => birdStands(q, 'goose', { body: white, wing: cloth[1], belly: white, beak: gold }, open), 0, mirror, 0.018);
        const tub = (p: Pen, x: number, w: number, wet: string) => {
          p.ball(stone, x, -0.24, w, 0.085);
          p.disc(wet, x, -0.235, w * 0.86, 0.06);
          return () => {
            p.form(stone, (c) => {
              c.moveTo(x - w, -0.24);
              c.quadraticCurveTo(x - w * 0.9, 0.04, x - w * 0.4, 0.06);
              c.lineTo(x + w * 0.4, 0.06);
              c.quadraticCurveTo(x + w * 0.9, 0.04, x + w, -0.24);
              c.quadraticCurveTo(x, -0.07, x - w, -0.24);
            });
            for (let i = 0; i < 6; i++) p.arc(stoneShade, 0.018, x - w * 0.6 + i * w * 0.24, -0.02, 0.035, Math.PI, TAU);
          };
        };
        const foam = (p: Pen, x: number, y: number) => {
          for (const [dx, dy, r] of [[-0.09, 0, 0.05], [0.08, 0.01, 0.055], [0, -0.03, 0.065], [0.15, 0.02, 0.03]]) p.ball(white, x + dx, y + dy, r, r, 0, 0.008);
        };

        slot(seg, 0.42, 0.6, (p) => {
          // The senator waits in a barrel
          const wear = person(0, { hat: 'none', style: 6, child: false, build: 1.2 });
          for (const s of [-1, 1]) {
            p.limb(wear.skin, [[s * 0.08, -0.12], [s * 0.09, 0.04]], [0.036, 0.028]);
            p.ball(wood, s * 0.11, 0.06, 0.055, 0.026);
          }
          p.at(0, 0, 1, (q) => drawPerson(q, { ...wear, top: wear.skin, low: wear.skin, sleeve: 0, legs: 'bare' }, { hip: [0, -0.5], neck: [0, -0.8], hands: [[-0.19, -0.6], [0.19, -0.6]], feet: [[-0.06, -0.3], [0.06, -0.3]], face: 0, mood: 'puff' }, {
            head: (h) => {
              for (const s of [-1, 1]) for (let i = 0; i < 5; i++) h.at(...polar(1.04, -Math.PI / 2 + s * (0.24 + i * 0.3)), 0.32, (l) => l.disc(green, 0, 0, 0.75, 0.42), -Math.PI / 2 + s * (0.7 + i * 0.3));
            },
          }), 0, false, 0.015);
          const barrel: Trace = (c) => {
            c.moveTo(-0.23, -0.57);
            c.quadraticCurveTo(-0.31, -0.32, -0.23, -0.06);
            c.quadraticCurveTo(0, 0, 0.23, -0.06);
            c.quadraticCurveTo(0.31, -0.32, 0.23, -0.57);
            c.quadraticCurveTo(0, -0.51, -0.23, -0.57);
          };
          p.form(wood, barrel);
          p.clip(barrel, () => {
            for (const x of [-0.17, -0.06, 0.06, 0.17]) p.curve(lerpColor(wood, ink, 0.4), 0.014, [[x, -0.57], [x * 1.3, -0.32], [x, 0]]);
            for (const y of [-0.46, -0.17]) p.stroke(gold, 0.05, (c) => {
              c.moveTo(-0.32, y - 0.03);
              c.quadraticCurveTo(0, y + 0.05, 0.32, y - 0.03);
            });
          });
          for (const s of [-1, 1]) p.ball(wear.skin, s * 0.19, -0.58, 0.036);
        }, 0.04);
        slot(seg, 1.12, 0.8, (p) => {
          // Two at the basin
          const front = tub(p, 0.04, 0.42, water);
          if (own[0] < bathers) stands(p, 1, -0.44, 0.88, { face: 1, hip: [-0.1, -0.46], neck: [0.08, -0.7], hands: [[0.3, -0.42], [0.4, -0.38]], mood: 'puff' });
          p.blob(white, [[-0.14, -0.26], [-0.02, -0.38], [0.14, -0.36], [0.26, -0.27], [0.06, -0.18]]);
          p.curve(cloth[2], 0.018, [[-0.02, -0.34], [0.02, -0.27], [0.1, -0.24]]);
          if (own[1] < bathers) stands(p, 2, 0.5, 0.9, { face: -1, hip: [0.08, -0.46], neck: [-0.06, -0.72], hands: [[-0.3, -0.38], [-0.22, -0.42]], mood: 'laugh' });
          foam(p, -0.16, -0.26);
          foam(p, 0.27, -0.24);
          front();
        }, 0.08);
        slot(seg, 2.2, 0.7, (p) => {
          // Wringing takes two
          const [a, b]: [Dot, Dot] = [[-0.2, -0.52], [0.2, -0.52]];
          stands(p, 3, -0.36, 0.86, { face: 1, neck: [-0.05, -0.76], hands: [[0.15, -0.6], [0.19, -0.6]], feet: [[-0.14, -0.04], [0.1, -0.04]], mood: 'puff' });
          stands(p, 4, 0.36, 0.86, { face: -1, neck: [0.05, -0.76], hands: [[-0.19, -0.6], [-0.15, -0.6]], feet: [[-0.1, -0.04], [0.14, -0.04]], mood: 'open' });
          p.limb(white, [a, [-0.1, -0.5], [0, -0.48], [0.1, -0.5], b], [0.04, 0.075, 0.05, 0.075, 0.04]);
          for (let i = 0; i < 5; i++) p.line(cloth[2], 0.018, [-0.13 + i * 0.055, -0.55], [-0.08 + i * 0.055, -0.44]);
          for (const [i, y] of [-0.36, -0.26, -0.15].entries()) p.ball(water, (i - 1) * 0.045, y, 0.018, 0.028, 0, 0.007);
          p.ball(water, 0, 0.02, 0.17, 0.03, 0, 0.008);
        }, 0.02);
        slot(seg, 2.98, 0.6, (p) => {
          // The statue has been given one out of pity
          p.box(stone, -0.24, -0.24, 0.48, 0.27);
          p.box(stone, -0.28, -0.3, 0.56, 0.08);
          p.at(0, -0.29, 0.92, (q) => {
            const marble = lerpColor(stone, by(0.6), 0.45);
            const wear: Wear = { ...person(5), skin: marble, hair: lerpColor(marble, white, 0.4), top: white, trim: red, shoe: marble, style: 4, hat: 'none' };
            gowned(q, wear, { neck: 0.78, wide: 0.19, plan: -1, second: cloth[1], hands: [[-0.16, -0.44], [0.25, -0.98]], face: 0, mood: 'smile' });
          }, 0, false, 0.015);
        }, 0);
        if (own[2] < bathers) slot(seg, 3.42, 0.5, (p) => stands(p, 6, 0, 0.62, { face: -1, hands: [[-0.26, -0.7], [-0.2, -0.66]], mood: 'laugh' }, { child: true }), 0.12);
        slot(seg, 4.02, 0.7, (p) => {
          // The wind makes a speech in an empty toga
          p.box(wood, -0.2, -0.26, 0.42, 0.3);
          p.box(gold, -0.24, -0.31, 0.5, 0.06);
          p.at(0, -0.31, 1, (q) => {
            q.limb(white, [[0.07, -0.56], [0.24, -0.64], [0.38, -0.82]], [0.08, 0.075, 0.09]);
            q.ball(cloth[2], 0.39, -0.84, 0.085, 0.045, 0.7);
            q.limb(white, [[-0.08, -0.54], [-0.22, -0.4], [-0.13, -0.28]], [0.07, 0.07, 0.075]);
            const body: Trace = (c) => traceSmooth(c, [[-0.08, -0.66], [0.08, -0.67], [0.18, -0.44], [0.2, -0.1], [0.32, 0.02], [0.02, 0], [-0.24, 0.02], [-0.2, -0.3], [-0.17, -0.54]]);
            q.form(white, body);
            q.clip(body, () => {
              for (const [x, w] of [[-0.16, 0.07], [-0.02, 0.09], [0.13, 0.08]]) q.facet(cloth[1], [0.04, -0.6], [x, 0.05], [x + w, 0.05]);
              q.curve(red, 0.075, [[-0.06, -0.7], [0.08, -0.4], [0.2, -0.16]]);
              q.line(red, 0.05, [-0.3, 0], [0.34, 0]);
            });
            q.ball(cloth[2], 0, -0.67, 0.095, 0.035);
            // The wind itself
            for (const [y, r, s] of [[-0.88, 0.08, 1], [-0.76, 0.055, -1]]) for (const [color, w] of [[line, 0.046], [white, 0.026]] as const) q.stroke(color, w, (c) => {
              c.moveTo(-0.38 * s, y + 0.04);
              c.quadraticCurveTo(-0.1 * s, y - 0.02, 0.06 * s, y);
              c.arc(0.06 * s, y - r, r, Math.PI / 2, Math.PI / 2 - s * 4, s > 0);
            });
          }, 0, false, 0.013);
        }, 0.04);
        goose(pen, shift + seg * across + 4.42, y0 + 0.16, 0.42, true);
        if (own[3] < bathers) slot(seg, 3.68, 0.4, (p) => goose(p, 0, 0, 0.38, false, true), 0.2);
        slot(seg, 4.98, 0.8, (p) => {
          // One toga with a red hem went in here
          const front = tub(p, 0, 0.4, pinkWater);
          stands(p, 7, 0.44, 0.9, { face: -1, neck: [-0.02, -0.76], hands: [[-0.2, -0.72], [-0.12, -0.98]], mood: 'open' }, { child: false });
          p.blob(white, [[-0.2, -0.26], [-0.12, -0.4], [0.08, -0.4], [0.2, -0.27], [0, -0.18]]);
          p.curve(red, 0.06, [[-0.16, -0.26], [-0.02, -0.33], [0.15, -0.28]]);
          front();
          if (own[4] < bathers) stands(p, 8, -0.46, 0.88, { face: 1, hip: [-0.06, -0.46], neck: [0.04, -0.74], hands: [[0.24, -0.4], [0.34, -0.36]], mood: 'puff' });
        }, 0.08);
        if (own[5] < bathers) slot(seg, 5.74, 0.6, (p) => stands(p, 9, 0, 0.9, { face: 1, hands: [[0.12, -0.46], [0.2, -0.46]], feet: [[-0.13, -0.04], [0.12, -0.04]], mood: 'smile' }, {}, {
          // The clean ones
          held: [null, (h) => {
            for (let i = 0; i < 4; i++) {
              h.box(i % 2 ? cloth[1] : white, -0.16, 0.0 - i * 0.075, 0.32, 0.07, 0.03);
              h.line(inks[wrap(i + seg, inks.length)], 0.022, [-0.13, 0.05 - i * 0.075], [0.14, 0.05 - i * 0.075]);
            }
          }],
        }), 0.14);
      }
    }
    ctx.restore();
  },
};
