import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tankSize', label: 'Tank Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fishKinds', label: 'Fish Kinds', min: 4, max: 13, step: 1, defaultValue: 13 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Water {
  line: string;
  white: string;
  sand: string;
  green: string;
  /** Strong colours for those who live here */
  coat: readonly [string, string, string];
}

const eyeAt = (pen: Pen, { line, white }: Water, x: number, y: number, r: number, feel: 'look' | 'shut' | 'cross' = 'look') => {
  if (feel === 'shut') {
    pen.arc(line, r * 0.5, x, y - r * 0.3, r, 0.2, Math.PI - 0.2);
    return;
  }
  pen.ball(white, x, y, r, r, 0, r * 0.3);
  pen.disc(line, x - r * 0.24, y, r * 0.52, r * 0.62);
  if (feel === 'cross') pen.line(line, r * 0.5, [x - r * 1.3, y - r * 1.5], [x + r * 1, y - r * 0.8]);
};

/** One of thirteen residents in a tank from (-0.5, -0.36) to (0.5, 0.36); sand below 0.26 */
function resident(pen: Pen, kind: number, water: Water) {
  const { line, white, coat, green } = water;
  const [a, b, c1] = coat;
  if (kind === 0) {
    // The goldfish has seen three and is not convinced
    pen.blob(b, [[0.16, 0], [0.38, -0.22], [0.42, -0.04], [0.36, 0.04], [0.42, 0.18], [0.24, 0.12]]);
    pen.blob(b, [[-0.06, -0.14], [0.06, -0.28], [0.16, -0.12]]);
    pen.blob(a, [[-0.28, 0], [-0.14, -0.16], [0.08, -0.15], [0.22, 0], [0.08, 0.15], [-0.14, 0.15]]);
    for (const [x, y] of [[0, -0.04], [0.08, 0.02], [0, 0.07], [0.09, -0.07]]) pen.arc(b, 0.014, x, y, 0.035, -1.3, 1.3);
    eyeAt(pen, water, -0.15, -0.04, 0.045, 'cross');
    pen.arc(line, 0.015, -0.23, 0.08, 0.035, Math.PI * 1.1, Math.PI * 1.8);
    // Notes on a board
    pen.box(white, -0.18, 0.08, 0.15, 0.17, 0.015);
    for (const y of [0.12, 0.16, 0.2]) {
      pen.line(line, 0.01, [-0.15, y], [-0.13, y + 0.014], [-0.105, y - 0.012]);
      pen.line(line, 0.009, [-0.09, y], [-0.055, y]);
    }
    pen.limb(b, [[0.02, 0.08], [-0.04, 0.17]], [0.04, 0.025]);
  } else if (kind === 1) {
    // Too much air
    for (let i = 0; i < 16; i++) pen.facet(b, polar(0.2, i * 0.393 - 0.1), polar(0.29, i * 0.393), polar(0.2, i * 0.393 + 0.1));
    pen.poly(b, [[0.19, -0.02], [0.34, -0.1], [0.34, 0.08]]);
    pen.ball(a, 0, 0, 0.215);
    pen.disc(white, 0, 0.1, 0.15, 0.09);
    for (const s of [-1, 1]) eyeAt(pen, water, s * 0.09, -0.05, 0.05);
    pen.ball(c1, 0, 0.05, 0.035, 0.026);
  } else if (kind === 2) {
    // Seahorses, arm in arm
    for (const s of [-1, 1]) pen.at(s * 0.15, 0, 1, (p) => {
      p.limb(s < 0 ? a : c1, [[0.02, -0.14], [0.06, 0], [0, 0.12], [-0.07, 0.2], [-0.02, 0.26], [0.03, 0.22]], [0.05, 0.075, 0.055, 0.032, 0.022, 0.014]);
      p.poly(b, [[0.1, -0.08], [0.18, -0.02], [0.1, 0.06]], 0.01);
      p.limb(s < 0 ? a : c1, [[0.02, -0.2], [-0.13, -0.16]], [0.055, 0.024]);
      for (const t of [0, 1, 2]) p.disc(b, 0.04 + t * 0.025, -0.255 + t * 0.03, 0.02);
      p.disc(line, -0.005, -0.21, 0.015);
    }, 0, s > 0);
    pen.poly(c1, [[0, -0.27], [-0.05, -0.31], [-0.025, -0.345], [0, -0.325], [0.025, -0.345], [0.05, -0.31]], 0.008);
  } else if (kind === 3) {
    // A crab in the best house
    for (const s of [-1, 1]) {
      for (const k of [0, 1, 2]) pen.line(b, 0.03, [s * 0.14, 0.12 + k * 0.03], [s * (0.28 + k * 0.01), 0.1 + k * 0.05], [s * (0.31 - k * 0.02), 0.2 + k * 0.03]);
      pen.limb(a, [[s * 0.15, 0.08], [s * 0.28, 0], [s * 0.26, -0.1]], [0.035, 0.03, 0.03]);
      pen.ball(a, s * 0.26, -0.15, 0.08, 0.07);
      pen.facet(water.sand, [s * 0.26, -0.15], [s * 0.22, -0.24], [s * 0.3, -0.24]);
      pen.line(a, 0.024, [s * 0.05, 0.02], [s * 0.06, -0.08]);
      eyeAt(pen, water, s * 0.06, -0.1, 0.036);
    }
    pen.blob(a, [[-0.2, 0.12], [-0.12, 0.01], [0.12, 0.01], [0.2, 0.12], [0.1, 0.22], [-0.1, 0.22]]);
    pen.arc(line, 0.014, 0, 0.09, 0.05, 0.3, Math.PI - 0.3);
  } else if (kind === 4) {
    // A turtle that has time
    for (const [x, y, t] of [[-0.18, 0.13, 2.2], [0.16, 0.14, 1], [-0.16, -0.06, 3.6], [0.17, -0.04, 5.6]]) pen.limb(b, [[x, y], polar(0.14, t, x, y)], [0.05, 0.03]);
    pen.ball(b, -0.29, 0, 0.08, 0.07);
    pen.disc(line, -0.31, -0.015, 0.014);
    pen.arc(line, 0.012, -0.33, 0.01, 0.03, 0.4, 2);
    const shell: Trace = (c) => c.ellipse(0, 0.03, 0.22, 0.17, 0, 0, TAU);
    pen.form(a, shell);
    pen.clip(shell, () => {
      for (const [x, y] of [[0, 0.03], [-0.14, -0.05], [0.14, -0.05], [-0.14, 0.12], [0.14, 0.12]]) pen.facet(c1, ...[0, 1, 2, 3, 4, 5].map((i) => polar(0.066, i * 1.047, x, y)));
    });
  } else if (kind === 5) {
    // The eel does not fit in one pipe
    pen.box(water.sand, -0.34, 0.08, 0.26, 0.18, 0.03);
    pen.box(water.sand, 0.1, 0.08, 0.26, 0.18, 0.03);
    pen.limb(a, [[-0.12, 0.17], [0.02, 0.17], [0.08, 0.06], [-0.04, -0.1], [-0.16, -0.16], [-0.26, -0.1]], [0.055, 0.055, 0.055, 0.052, 0.055, 0.05]);
    pen.limb(a, [[0.34, 0.16], [0.42, 0.06], [0.38, -0.06], [0.42, -0.16]], [0.05, 0.045, 0.035, 0.01]);
    for (const [x, y] of [[-0.06, -0.11], [0.03, -0.02], [0.07, 0.08], [-0.02, 0.17]]) pen.disc(b, x, y, 0.024);
    for (const x of [-0.34, 0.1]) pen.ball(line, x + (x < 0 ? 0.26 : 0), 0.17, 0.03, 0.08);
    pen.disc(line, -0.23, -0.13, 0.016);
    pen.arc(line, 0.013, -0.27, -0.09, 0.035, 0.2, 2);
  } else if (kind === 6) {
    // Angel fish, three and very vain
    for (const [x, y, s, k] of [[-0.18, -0.04, 1, 0], [0.16, 0.06, 0.8, 1], [0.2, -0.2, 0.6, 2]] as const) pen.at(x, y, s, (p) => {
      const shape: Dot[] = [[-0.17, 0], [0, -0.1], [0.1, -0.28], [0.12, -0.06], [0.24, -0.1], [0.24, 0.1], [0.12, 0.06], [0.1, 0.28], [0, 0.1]];
      p.poly(k === 1 ? c1 : a, shape);
      p.clip((c) => shape.forEach(([sx, sy]) => c.lineTo(sx, sy)), () => {
        for (const sx of [-0.07, 0.03, 0.12]) p.flat(b, sx, -0.3, 0.035, 0.6);
      });
      p.disc(line, -0.1, -0.01, 0.018);
    });
  } else if (kind === 7) {
    // Jellyfish with skirts
    for (const [x, y, s, tone_] of [[-0.14, -0.08, 1, a], [0.18, 0.02, 0.72, c1]] as const) pen.at(x, y, s, (p) => {
      for (const t of [-0.11, -0.04, 0.04, 0.11]) p.curve(b, 0.02, [[t, 0], [t + 0.03, 0.1], [t - 0.02, 0.18], [t + 0.02, 0.27]]);
      p.form(tone_, (c) => {
        c.moveTo(-0.18, 0.02);
        c.bezierCurveTo(-0.2, -0.24, 0.2, -0.24, 0.18, 0.02);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.135 - i * 0.09, 0.07, 0.09 - i * 0.09, 0.02);
        c.closePath();
      });
      for (const e of [-1, 1]) p.disc(line, e * 0.055, -0.04, 0.016, 0.022);
      p.arc(line, 0.013, 0, -0.03, 0.035, 0.3, Math.PI - 0.3);
    });
  } else if (kind === 8) {
    // An axolotl that likes everybody
    pen.limb(a, [[0.02, 0.1], [0.24, 0.12], [0.38, 0.04]], [0.09, 0.07, 0.02]);
    for (const x of [0.02, 0.2]) pen.limb(a, [[x, 0.14], [x - 0.02, 0.23]], [0.035, 0.025]);
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(b, [[-0.13 + s * 0.15, 0.02 - k * 0.05], [-0.13 + s * (0.27 - k * 0.02), -0.04 - k * 0.1]], [0.026, 0.02], 0.01);
    pen.blob(a, [[-0.32, 0.06], [-0.26, -0.1], [-0.13, -0.14], [0, -0.1], [0.06, 0.06], [-0.04, 0.16], [-0.22, 0.16]]);
    for (const s of [-1, 1]) {
      pen.disc(line, -0.13 + s * 0.11, 0, 0.02);
      pen.disc(b, -0.13 + s * 0.13, 0.05, 0.03, 0.018);
    }
    pen.arc(line, 0.014, -0.13, 0.01, 0.07, 0.4, Math.PI - 0.4);
  } else if (kind === 9) {
    // A ray that says hello with both hands
    pen.line(b, 0.024, [0.1, 0.06], [0.42, 0.2]);
    pen.blob(a, [[-0.16, -0.12], [0.06, -0.26], [0.26, -0.14], [0.14, 0.02], [0.12, 0.18], [-0.04, 0.24], [-0.14, 0.08]]);
    for (const [x, y] of [[0.08, -0.14], [0.02, 0.06], [0.08, 0.02], [0.15, -0.1], [0, 0.16]]) pen.disc(c1, x, y, 0.024);
    eyeAt(pen, water, -0.1, -0.06, 0.032);
    eyeAt(pen, water, -0.05, 0.01, 0.032);
  } else if (kind === 10) {
    // A shoal in one thought: that way
    for (let i = 0; i < 9; i++) pen.at([-0.26, -0.12, -0.12, 0.02, 0.02, 0.02, 0.18, 0.18, 0.18][i], [0, -0.08, 0.08, -0.16, 0, 0.15, -0.09, 0.07, 0.2][i], i === 6 ? 0.9 : 0.8, (p) => {
      p.facet(b, [0.05, 0], [0.12, -0.05], [0.12, 0.05]);
      p.ball(i === 6 ? c1 : a, 0, 0, 0.075, 0.042);
      p.disc(line, -0.04, -0.008, 0.012);
    }, 0, i === 6, 0.012);
  } else if (kind === 11) {
    // Snails race; it is not decided yet
    for (const [x, y, k] of [[-0.18, 0.24, 0], [0.18, 0.18, 1]] as const) pen.at(x, y, 1, (p) => {
      p.limb(b, [[0.16, 0], [-0.1, 0], [-0.17, -0.07]], [0.02, 0.04, 0.035]);
      for (const t of [0, 1]) {
        p.line(b, 0.014, [-0.17, -0.08], [-0.2 + t * 0.07, -0.18]);
        p.disc(line, -0.2 + t * 0.07, -0.185, 0.015);
      }
      const shell = k ? c1 : a;
      p.ball(shell, 0.04, -0.1, 0.12);
      p.curve(distinct(shell, [white, line], 90), 0.018, Array.from({ length: 12 }, (_, i) => polar(0.012 + i * 0.0075, i * 0.75, 0.04, -0.1)));
    });
    pen.line(line, 0.016, [-0.4, 0.26], [-0.4, -0.02]);
    for (let i = 0; i < 6; i++) pen.flat(i % 2 === Math.floor(i / 3) ? line : white, -0.4 + (i % 3) * 0.05, -0.02 + Math.floor(i / 3) * 0.05, 0.05, 0.05);
    pen.limb(green, [[0.36, 0.26], [0.34, 0.1], [0.38, -0.06]], [0.02, 0.03, 0.01], 0.01);
  } else {
    // An octopus; the arm that leaves the tank is drawn later
    for (const [i, s] of [-1, -0.5, 0.5, 1].entries()) pen.limb(a, [[s * 0.1, 0.06], [s * 0.26, 0.14 + (i % 3) * 0.02], [s * 0.3, 0.24], [s * 0.38, 0.2]], [0.05, 0.042, 0.032, 0.012]);
    pen.blob(a, [[-0.13, 0.1], [-0.17, -0.12], [0, -0.26], [0.17, -0.12], [0.13, 0.1], [0, 0.13]]);
    for (const [x, y] of [[-0.06, -0.17], [0.05, -0.18], [0.1, -0.1]]) pen.disc(b, x, y, 0.02);
    for (const s of [-1, 1]) eyeAt(pen, water, s * 0.065, -0.04, 0.042);
    pen.arc(line, 0.014, 0, 0.03, 0.04, 0.2, Math.PI - 0.2);
  }
}

// scheme-mode: semantic — bg tints the shop, foregrounds for fish and clothes, blues and greens for water
export const aquariumShopTanks: PatternGenerator = {
  name: 'aquarium-shop-tanks',
  displayName: 'Aquarium Shop Tanks',
  description:
    'The fish choose their people here: a goldfish has seen three and is not convinced, an octopus changes tanks at night, one tank looks empty and is offended, and a child presses a nose against each of them.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tankSize = getParam(options, paramDefs, 'tankSize');
    const fishKinds = Math.round(getParam(options, paramDefs, 'fishKinds'));
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { tone, by, line, white } = tonesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 94) * tankSize;
    const [slideX, slideY, firstKind, firstWater] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [wide, high] = [1.16, 0.94];
    const floor = 0.36;
    const block = high * 2 + floor;
    const offX = (slideX - 0.5) * wide;
    const offY = -high - 0.25 + (slideY - 0.5) * 0.7;

    const frame = single ? by(night ? 0.3 : 0.22) : lerpColor(tone(24, 0.3), ink, 0.2);
    const metal = single ? by(0.78) : lerpColor(by(0.8), tone(44, 0.7), 0.25);
    const ground = single ? by(night ? 0.14 : 0.62) : lerpColor(tone(20, 0.5), ink, night ? 0.5 : 0.1);
    const bright = single ? [by(0.9), by(0.2), by(0.7)] : look.brights;
    const waters = single ? [by(0.54), by(0.46), by(0.62), by(0.4)] : [tone(200, 0.62), tone(178, 0.56), tone(215, 0.48), tone(150, 0.6), lerpColor(tone(250, 0.52), tone(210, 0.6), 0.4)];
    const sand = single ? by(0.82) : tone(42, 0.78);
    const green = single ? by(0.26) : tone(130, 0.42);
    const colors = single ? [white, by(0.16), by(0.84), by(0.26)] : [tone(20, 0.62), tone(44, 0.76), tone(340, 0.66), tone(290, 0.46), tone(4, 0.52), white, tone(225, 0.32)];

    pen.flat(frame, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cols: number[] = [];
    for (let col = Math.floor((-halfX - offX) / wide) - 1; (col - 1) * wide + offX < halfX; col++) cols.push(col);
    for (let shop = Math.floor((-halfY - offY) / block) - 1; shop * block + offY - 0.2 < halfY; shop++) {
      const top = shop * block + offY;
      const arms: (() => void)[] = [];
      for (let floorNo = 0; floorNo < 2; floorNo++) {
        const y = top + floorNo * high + high / 2;
        if (Math.abs(y) > halfY + 1) continue;
        // The shelf
        pen.box(lerpColor(frame, white, 0.16), -halfX - 0.2, y + high / 2 - 0.09, halfX * 2 + 0.4, 0.09, 0);
        for (const col of cols) {
          const x = (col + 0.5) * wide + offX;
          const own = rolls(cellAt(shop, floorNo, col), 8);
          // The three stories come back every seven tanks, the other kinds take turns between them
          const story = wrap(col + (floorNo + shop * 2) * 3 + Math.floor(firstKind * 7), 7);
          const water = waters[wrap(col * 2 + floorNo * 3 + shop + Math.floor(firstWater * 5), waters.length)];
          const deepWater = lerpColor(water, line, 0.2);
          const pale = lerpColor(water, white, 0.32);
          const [w, h] = [1, 0.74];
          const seen = colors.filter((color) => contrastRatio(color, water) >= 1.35);
          const pool = [...(seen.length > 0 ? seen : [white]), white, line];
          const first = Math.floor(own[0] * Math.max(1, pool.length - 2));
          const a = story === 0 && !single ? distinct(water, [tone(24, 0.62), white], 60) : pool[first];
          const b = distinct(a, [pool[wrap(first + 1, pool.length)], pool[wrap(first + 2, pool.length)], white, line], 80);
          const box: Trace = (c) => c.rect(x - w / 2, y - h / 2, w, h);
          pen.form(water, box);
          pen.clip(box, () => {
            pen.disc(deepWater, x + 0.1, y + 0.36, 0.7, 0.32);
            pen.flat(pale, x - 0.5, y - 0.37, 1, 0.045);
            pen.blob(sand, [[x - 0.6, y + 0.3], [x - 0.3, y + 0.25], [x, y + 0.29], [x + 0.3, y + 0.24], [x + 0.6, y + 0.3], [x + 0.6, y + 0.5], [x - 0.6, y + 0.5]]);
            // Plants, three kinds
            const plant = lerpColor(contrastRatio(green, water) < 1.4 ? lerpColor(green, line, 0.4) : green, water, 0.1);
            for (const [k, px] of [-0.42, 0.42].entries()) {
              const kind = wrap(Math.floor(own[1 + k] * 3), 3);
              if (kind === 0) for (const t of [-0.05, 0, 0.05]) pen.limb(plant, [[x + px + t, y + 0.3], [x + px + t * 2 + 0.03, y + 0.08], [x + px + t * 2.4 - 0.02, y - 0.12 - Math.abs(t) * -2]], [0.016, 0.028, 0.008], 0.008);
              else if (kind === 1) {
                pen.line(plant, 0.018, [x + px, y + 0.3], [x + px, y - 0.06]);
                for (let i = 0; i < 5; i++) for (const s of [-1, 1]) pen.disc(plant, x + px + s * 0.045, y + 0.24 - i * 0.068, 0.045, 0.02, s * -0.5);
              } else for (const t of [-1, 0, 1]) pen.curve(plant, 0.03, [[x + px + t * 0.02, y + 0.3], [x + px + t * 0.07, y + 0.18], [x + px + t * 0.06, y + 0.08 + Math.abs(t) * 0.05]]);
            }
            // Bubbles in a column
            for (let i = 0; i < 5; i++) pen.stroke(pale, 0.012, (c) => c.arc(x + 0.31 + (i % 2) * 0.03, y + 0.2 - i * 0.12, 0.016 + i * 0.004, 0, TAU));
          });
          const inside: Water = { line, white, sand, green, coat: [a, b, distinct(a, [pool[wrap(first + 3, pool.length)], pool[0], white, line], 80)] };
          if (story === 3) {
            // Looks empty, and is offended: somebody in the colour of the water
            const shy = lerpColor(water, line, 0.16);
            pen.at(x - 0.02, y + 0.02, 1, (p) => {
              p.blob(shy, [[0.18, 0], [0.38, -0.14], [0.36, 0.14]], 0);
              p.blob(shy, [[-0.3, 0], [-0.14, -0.2], [0.1, -0.18], [0.24, 0], [0.1, 0.18], [-0.14, 0.2]], 0);
              for (const s of [-1, 1]) eyeAt(p, inside, -0.12 + s * 0.075, -0.03, 0.045, 'cross');
              p.line(line, 0.02, [-0.16, -0.12], [-0.07, -0.09]);
              p.arc(line, 0.018, -0.12, 0.12, 0.05, Math.PI * 1.15, Math.PI * 1.85);
            });
          } else {
            const turn = Math.floor((col + (floorNo + shop * 2) * 3 + Math.floor(firstKind * 7)) / 7) * 4 + story + floorNo * 5 + shop * 3;
            const kind = story === 2 ? 12 : story === 0 ? 0 : 1 + wrap(turn, fishKinds - 2);
            pen.at(x, y, 1, (p) => resident(p, kind, inside), 0, kind !== 11 && own[3] < 0.4 && kind !== 12);
            if (kind === 12) arms.push(() => pen.limb(a, [[x + 0.1, y - 0.02], [x + 0.2, y - 0.3], [x + 0.42, y - 0.46], [x + 0.72, y - 0.44], [x + 0.84, y - 0.24], [x + 0.78, y - 0.1], [x + 0.7, y - 0.16]], [0.045, 0.045, 0.042, 0.038, 0.03, 0.022, 0.01]));
          }
          // Glass, light and the lid with a lamp
          for (const [t, thick] of [[-0.3, 0.05], [-0.18, 0.02]]) pen.facet(withAlpha(white, 0.28), [x + t, y - 0.32], [x + t + thick, y - 0.32], [x + t + thick - 0.16, y + 0.12], [x + t - 0.16, y + 0.12]);
          pen.stroke(metal, 0.026, (c) => c.rect(x - w / 2, y - h / 2, w, h));
          pen.box(metal, x - 0.53, y - h / 2 - 0.05, 1.06, 0.06, 0.02);
          pen.box(bright[wrap(col + floorNo, bright.length)], x - 0.13, y - h / 2 - 0.085, 0.26, 0.05, 0.015);
          // A price: only dots
          pen.box(white, x + 0.28, y + 0.345, 0.17, 0.095, 0.015, 0.009);
          for (let i = 0; i < 1 + Math.floor(own[4] * 3); i++) pen.disc(line, x + 0.32 + i * 0.045, y + 0.392, 0.014);
        }
      }
      for (const arm of arms) arm();

      // ── The floor and those who are looked at ─────────
      const fy = top + high * 2;
      pen.flat(ground, -halfX - 0.1, fy, halfX * 2 + 0.2, floor);
      for (let i = Math.floor((-halfX - offX) / 0.24) - 1; i * 0.24 + offX < halfX; i++) if (wrap(i, 2)) pen.facet(lerpColor(ground, white, 0.16), [i * 0.24 + offX, fy], [i * 0.24 + offX + 0.24, fy], [i * 0.24 + offX + 0.2, fy + floor], [i * 0.24 + offX - 0.04, fy + floor]);
      for (const col of cols) {
        // Two per tank: a grown one between the tanks, a child in front of the glass
        const x = (col + 0.5) * wide + offX;
        for (const k of [0, 1]) {
          const own = rolls(guestAt(shop, col, k), 8);
          if (own[0] > customers) continue;
          const child = k === 1;
          const wear = wearOf(look, guestAt(shop, col, 5 + k), waters[0], bright);
          const plan = Math.floor(own[1] * 4);
          Object.assign(wear, { child, hat: own[2] < 0.3 ? 'cap' : own[2] < 0.5 ? 'bobble' : own[2] < 0.65 ? 'straw' : 'none', style: child && wear.style === 6 ? 3 : wear.style });
          const mirror = own[3] < 0.5;
          const gx = x + (child ? -0.12 + own[4] * 0.24 : wide / 2 + (own[4] - 0.5) * 0.1);
          const foot = fy + (child ? 0.26 : 0.2);
          if (child) pen.at(gx, foot, 0.68, (p) => {
            // Hands and nose on the glass
            drawPerson(p, wear, { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.2, -0.84], [0.25, -0.76]], feet: [[-0.12, 0], [0.06, 0]], mood: plan < 2 ? 'open' : 'smile', nod: 0.04 });
            for (const [hx, hy] of [[0.2, -0.84], [0.25, -0.76]]) for (let f = 0; f < 4; f++) p.line(wear.skin, 0.02, [hx, hy], polar(0.055, -2 + f * 0.42, hx, hy));
          }, 0, mirror, 0.02);
          else {
            const hands: readonly [Dot, Dot] = plan === 0 ? [[0.1, -0.5], [0.13, -0.82]] : plan === 1 ? [[0.12, -0.5], [0.2, -0.56]] : plan === 2 ? [[-0.1, -0.44], [0.3, -0.78]] : [[0.02, -0.44], [0.08, -0.46]];
            pen.at(gx, foot, 0.92, (p) => drawPerson(p, wear, { hip: [0, -0.46], neck: [0, -0.78], hands, feet: [[-0.08, 0], [0.09, 0]], mood: plan === 3 ? 'puff' : 'smile' }, {
              held: [null, plan === 1 ? (h) => {
                // A bag with somebody in it who has chosen
                h.line(line, 0.012, [0, 0], [0.02, 0.05]);
                h.form(waters[1], (c) => traceSmooth(c, [[0.02, 0.04], [0.09, 0.12], [0.08, 0.24], [-0.04, 0.24], [-0.05, 0.12]]), 0.012);
                h.ball(colors[0], 0.02, 0.17, 0.034, 0.022, 0, 0.008);
                h.facet(colors[0], [0.045, 0.17], [0.075, 0.15], [0.075, 0.19]);
              } : null],
            }), 0, mirror, 0.017);
          }
        }
      }
    }
    ctx.restore();
  },
};
