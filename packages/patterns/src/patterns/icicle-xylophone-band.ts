import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'icicleSize', label: 'Icicle Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'tones', label: 'Tones', min: 2, max: 8, step: 1, defaultValue: 7 },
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
type Beast = 'cat' | 'lion' | 'tiger' | 'bear' | 'mouse' | 'rabbit' | 'dog' | 'fox' | 'pig' | 'goat' | 'sheep' | 'monkey' | 'giraffe' | 'yak' | 'zebra' | 'donkey';

interface Hide {
  base: string;
  mark: string;
  belly: string;
  pink: string;
}

type Feel = 'awake' | 'happy' | 'sleep' | 'cross' | 'gape';

interface Build {
  ear: 'point' | 'round' | 'long' | 'side' | 'flop';
  big?: number;
  face?: 'long';
  nose?: 'snout';
}

const BUILDS: Record<Beast, Build> = {
  cat: { ear: 'point' },
  lion: { ear: 'round' },
  tiger: { ear: 'round' },
  bear: { ear: 'round' },
  mouse: { ear: 'round', big: 1.7 },
  rabbit: { ear: 'long' },
  dog: { ear: 'flop' },
  fox: { ear: 'point', big: 1.15 },
  pig: { ear: 'point', big: 0.8, nose: 'snout' },
  goat: { ear: 'side', face: 'long' },
  sheep: { ear: 'side', face: 'long' },
  monkey: { ear: 'round' },
  giraffe: { ear: 'side', face: 'long' },
  yak: { ear: 'side', face: 'long' },
  zebra: { ear: 'point', big: 0.9, face: 'long' },
  donkey: { ear: 'long', big: 0.85, face: 'long' },
};

/** Seen from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, { base, mark, belly, pink }: Hide, feel: Feel) {
  const { look } = pen;
  const { ear, big = 1, face, nose } = BUILDS[kind];
  const long = face === 'long';
  const wide = long ? 0.74 : 1;
  if (kind === 'lion') for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, 0, 0.04), 0.42);
  if (kind === 'sheep') for (let i = 0; i < 9; i++) pen.ball(belly, ...polar(0.82, Math.PI * (0.9 + i * 0.15), 0, -0.2), 0.36);
  for (const s of [-1, 1]) {
    if (kind === 'goat') pen.limb(belly, [[s * 0.28, -0.7], [s * 0.5, -1.35], [s * 1.02, -1.6]], [0.2, 0.15, 0.05]);
    if (kind === 'yak') pen.limb(belly, [[s * 0.5, -0.72], [s * 1.25, -0.8], [s * 1.5, -1.4], [s * 1.25, -1.75]], [0.2, 0.18, 0.12, 0.04]);
    if (kind === 'giraffe') {
      pen.limb(base, [[s * 0.28, -0.7], [s * 0.34, -1.4]], [0.12, 0.1]);
      pen.ball(mark, s * 0.34, -1.45, 0.17);
    }
    if (ear === 'point') {
      pen.poly(kind === 'pig' ? pink : base, [[s * 0.16 * wide, -0.7], [s * 0.8 * wide * big, -0.95 - 0.5 * big], [s * 1 * wide, -0.2]]);
      pen.facet(kind === 'pig' ? base : pink, [s * 0.42 * wide, -0.76], [s * 0.74 * wide * big, -0.75 - 0.4 * big], [s * 0.82 * wide, -0.5]);
    } else if (ear === 'round') {
      pen.ball(base, s * 0.76 * (big > 1 ? 1.15 : 1), -0.72, 0.38 * big);
      pen.disc(pink, s * 0.76 * (big > 1 ? 1.15 : 1), -0.7, 0.22 * big);
    } else if (ear === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.46, -1.4 * big], [s * 0.62, -2.1 * big]], [0.2, 0.28, 0.12]);
      pen.limb(pink, [[s * 0.4, -0.8], [s * 0.47, -1.4 * big], [s * 0.6, -1.95 * big]], [0.08, 0.14, 0.05], 0);
    } else if (ear === 'side') {
      pen.limb(base, [[s * 0.6, -0.46], [s * 1.02, -0.42], [s * 1.36, -0.2]], [0.13, 0.22, 0.07]);
      pen.limb(pink, [[s * 0.8, -0.42], [s * 1.2, -0.28]], [0.09, 0.05], 0);
    }
  }
  const skull: Dot[] = long
    ? [[0, -0.92], [0.5, -0.8], [0.74, -0.3], [0.56, 0.3], [0.5, 0.86], [0, 1.08], [-0.5, 0.86], [-0.56, 0.3], [-0.74, -0.3], [-0.5, -0.8]]
    : [[0, -0.9], [0.62, -0.76], [1.02, -0.18], [1.02, 0.28], [0.68, 0.76], [0, 0.92], [-0.68, 0.76], [-1.02, 0.28], [-1.02, -0.18], [-0.62, -0.76]];
  const trace: Trace = (c) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tiger') {
      for (const x of [-0.34, 0, 0.34]) pen.limb(mark, [[x * 1.2, -1], [x * 0.7, -0.36]], [0.13, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.02, 0.36]) pen.limb(mark, [[s * 1.12, y - 0.06], [s * 0.66, y + 0.06]], [0.12, 0.03], 0);
    }
    if (kind === 'zebra') for (const y of [-0.8, -0.46, -0.12]) for (const s of [-1, 1]) pen.limb(mark, [[s * 0.9, y - 0.16], [s * 0.12, y + 0.08]], [0.11, 0.03], 0);
    if (kind === 'giraffe') for (const [x, y] of [[-0.5, -0.5], [0.46, -0.6], [0, -0.7], [-0.6, 0.02], [0.6, 0]]) pen.disc(mark, x, y, 0.19, 0.16);
    if (kind === 'monkey') {
      for (const s of [-1, 1]) pen.disc(belly, s * 0.32, -0.1, 0.42, 0.44);
      pen.disc(belly, 0, 0.42, 0.7, 0.48);
    }
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(belly, s * 0.7, 0.6, 0.62, 0.52, s * -0.5);
    if (kind === 'dog') pen.disc(mark, 0.5, -0.26, 0.5, 0.62);
    if (long) pen.disc(kind === 'zebra' ? mark : belly, 0, 0.86, 0.62, 0.42);
  });
  if (ear === 'flop') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.56, -0.8], [s * 1.02, -0.62], [s * 1.26, 0.24], [s * 1, 0.5], [s * 0.78, 0]]);
  if (kind === 'yak') for (const x of [-0.36, 0, 0.36]) pen.limb(mark, [[x * 0.5, -0.95], [x, -0.5], [x * 1.15, -0.12]], [0.18, 0.2, 0.05], 0.04);
  if (kind === 'sheep') for (const x of [-0.34, 0.02, 0.36]) pen.ball(belly, x, -0.78, 0.3);
  // Eyes
  const under = kind === 'monkey' ? belly : base;
  const dark = distinct(under, [look.ink, look.pale], 95);
  const [ex, ey] = long ? [0.36, -0.08] : [0.42, -0.06];
  for (const s of [-1, 1]) {
    const [x, y] = [s * ex, ey];
    if (feel === 'sleep' || feel === 'happy') pen.arc(dark, 0.11, x, y + (feel === 'happy' ? 0.1 : -0.08), 0.18, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(dark, x, y, 0.135, 0.18);
      pen.disc(distinct(dark, [look.pale, look.ink], 95), x - 0.04, y - 0.07, 0.045);
      if (feel === 'cross') pen.line(dark, 0.1, [s * (ex - 0.2), ey - 0.2], [s * (ex + 0.2), ey - 0.36]);
    }
  }
  // Nose and mouth
  if (nose === 'snout') {
    pen.ball(pink, 0, 0.34, 0.42, 0.3, 0, 0.06);
    const hole = distinct(pink, [look.ink, look.pale], 95);
    for (const s of [-1, 1]) pen.disc(hole, s * 0.15, 0.34, 0.06, 0.1);
    pen.arc(dark, 0.08, 0, 0.48, 0.32, 0.25 * Math.PI, 0.75 * Math.PI);
    return;
  }
  if (long) {
    const hole = distinct(kind === 'zebra' ? mark : belly, [look.ink, look.pale], 95);
    for (const s of [-1, 1]) pen.disc(hole, s * 0.18, 0.7, 0.06, 0.08);
    if (feel === 'gape') pen.disc(hole, 0, 0.96, 0.16, 0.12);
    else pen.arc(hole, 0.07, 0, 0.72, 0.24, 0.25 * Math.PI, 0.75 * Math.PI);
    return;
  }
  const lips = kind === 'monkey' || kind === 'fox' ? belly : kind === 'rabbit' || kind === 'mouse' ? base : belly;
  if (kind !== 'monkey') for (const s of [-1, 1]) pen.disc(lips, s * 0.2, 0.4, 0.31, 0.27);
  const lip = distinct(lips, [look.ink, look.pale], 95);
  if (feel === 'gape') pen.disc(lip, 0, 0.6, 0.2, 0.2);
  else pen.curve(lip, 0.075, [[-0.28, 0.46], [-0.13, 0.56], [0, 0.4], [0.13, 0.56], [0.28, 0.46]]);
  pen.disc(kind === 'bear' || kind === 'dog' || kind === 'fox' ? lip : pink, 0, 0.24, 0.18, 0.13);
  if (kind === 'cat' || kind === 'tiger' || kind === 'lion' || kind === 'mouse') for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.52, 0.42 + k * 0.07], [s * 1.12, 0.4 + k * 0.17]);
}

/** Marks of the coat inside the outline of a body */
function coatMarks(pen: Pen, kind: Beast, { mark, belly }: Hide, trace: Trace, [x0, y0, x1, y1]: Box) {
  const [w, h] = [x1 - x0, y1 - y0];
  pen.clip(trace, () => {
    if (kind === 'tiger' || kind === 'zebra') for (let i = 0; i < 6; i++) {
      const x = x0 + (i + 0.5) * (w / 6);
      pen.limb(mark, [[x, y0 - h * 0.1], [x + w * 0.02, y0 + h * 0.3], [x - w * 0.02, y0 + h * 0.62]], [w * 0.045, w * 0.032, w * 0.006], 0);
      pen.limb(mark, [[x + w * 0.08, y1 + h * 0.06], [x + w * 0.09, y0 + h * 0.62]], [w * 0.035, w * 0.006], 0);
    }
    if (kind === 'giraffe') for (let i = 0; i < 12; i++) pen.disc(mark, x0 + w * (0.08 + (i % 4) * 0.28 + (Math.floor(i / 4) % 2) * 0.13), y0 + h * (0.14 + Math.floor(i / 4) * 0.34), w * 0.095, h * 0.13, i);
    if (kind === 'dog') pen.disc(mark, x0 + w * 0.7, y0 + h * 0.2, w * 0.24, h * 0.36);
    if (kind === 'goat') pen.disc(belly, x0 + w * 0.3, y1, w * 0.3, h * 0.3);
  });
}

/** Sits on y = 0 and looks at us; about one unit high */
function beastSits(pen: Pen, kind: Beast, hide: Hide, feel: Feel, paws?: readonly [Dot, Dot], tilt = 0) {
  const { base, mark, belly } = hide;
  if (kind === 'sheep') for (const [x, y, r] of [[-0.2, -0.2, 0.2], [0.2, -0.2, 0.2], [0, -0.14, 0.2], [-0.16, -0.44, 0.17], [0.16, -0.44, 0.17], [0, -0.5, 0.16]]) pen.ball(belly, x, y, r);
  else if (kind !== 'rabbit' && kind !== 'bear' && kind !== 'goat' && kind !== 'pig') {
    const tip = kind === 'lion' || kind === 'fox' ? (kind === 'fox' ? belly : mark) : base;
    const fat = kind === 'fox' ? 1.8 : kind === 'mouse' ? 0.5 : 1;
    pen.limb(base, [[0.18, -0.07], [0.42, -0.06], [0.52, -0.24], [0.46, -0.44]], [0.05 * fat, 0.055 * fat, 0.05 * fat, 0.036 * fat]);
    if (tip !== base) pen.ball(tip, 0.46, -0.45, 0.07);
  }
  for (const s of [-1, 1]) pen.ball(base, s * 0.21, -0.08, 0.13, 0.09);
  const body: Dot[] = [[-0.14, -0.62], [0.14, -0.62], [0.27, -0.26], [0.26, -0.02], [0, 0.02], [-0.26, -0.02], [-0.27, -0.26]];
  const trace: Trace = (c) => traceSmooth(c, body);
  if (kind !== 'sheep') {
    pen.form(base, trace);
    pen.clip(trace, () => pen.disc(lerpColor(base, belly, 0.7), 0, -0.2, 0.15, 0.24));
    if (kind !== 'goat') coatMarks(pen, kind, hide, trace, [-0.28, -0.6, 0.28, 0]);
  }
  for (const [i, s] of [-1, 1].entries()) {
    const to = paws?.[i] ?? [s * 0.09, -0.03];
    const from: Dot = [s * 0.15, -0.5];
    pen.limb(base, paws ? [from, elbow(from, to, 0.2, 0.2, -s), to] : [[s * 0.13, -0.42], to], paws ? [0.07, 0.055, 0.05] : [0.07, 0.055]);
    pen.ball(kind === 'goat' || kind === 'pig' ? mark : base, to[0], to[1], 0.062, 0.05);
  }
  pen.at(Math.sin(tilt) * 0.2, -0.76, kind === 'mouse' ? 0.24 : 0.265, (p) => beastHead(p, kind, hide, feel), tilt, false, 0.095);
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

/** The usual colours of an animal, as far as the palette has them */
function hideOf(kind: Beast, { tone, by, white }: Tones, look: Look, roll = 0): Hide {
  const pink = look.single ? by(0.6) : tone(355, 0.68);
  const cream = lerpColor(white, tone(40, 0.82), look.single ? 0 : 0.35);
  const dark = lerpColor(look.ink, tone(25, 0.3), 0.3);
  const plain = (base: string, mark: string, belly = cream): Hide => ({ base, mark, belly, pink });
  switch (kind) {
    case 'lion': return plain(tone(40, 0.7), tone(22, 0.4));
    case 'tiger': return plain(tone(28, 0.62), dark);
    case 'bear': return plain(tone(24, roll < 0.5 ? 0.36 : 0.5), dark);
    case 'mouse': return plain(by(roll < 0.5 ? 0.6 : 0.74), dark);
    case 'rabbit': return plain(roll < 0.5 ? cream : by(0.6), dark, white);
    case 'dog': return plain(roll < 0.5 ? cream : tone(32, 0.62), tone(22, 0.32), white);
    case 'fox': return plain(tone(20, 0.54), dark, white);
    case 'pig': return plain(tone(355, 0.74), tone(350, 0.5), pink);
    case 'goat': return plain(roll < 0.5 ? white : by(0.68), dark, tone(40, 0.6));
    case 'sheep': return plain(dark, dark, white);
    case 'monkey': return plain(tone(24, 0.36), dark, lerpColor(tone(30, 0.76), white, 0.2));
    case 'giraffe': return plain(tone(44, 0.74), tone(24, 0.42));
    case 'yak': return plain(roll < 0.6 ? tone(22, 0.26) : by(0.72), roll < 0.6 ? tone(22, 0.4) : white, cream);
    case 'zebra': return plain(white, look.ink, white);
    case 'donkey': return plain(by(0.52), by(0.3), white);
    default: return plain(roll < 0.35 ? tone(28, 0.6) : roll < 0.7 ? dark : by(0.62), dark, white);
  }
}

/** Hangs from (0, 0); `long` and `wide` in units */
function icicle(pen: Pen, long: number, wide: number, color: string, white: string, ring: string, bite = false) {
  const w = wide / 2;
  const dark = lerpColor(color, pen.look.ink, 0.34);
  const pale = lerpColor(color, white, 0.6);
  const right: Dot[] = bite
    ? [[w, 0], [w * 0.94, long * 0.3], [w * 0.7, long * 0.42], [w * 0.36, long * 0.5], [w * 0.5, long * 0.62], [w * 0.4, long * 0.8]]
    : [[w, 0], [w * 0.94, long * 0.3], [w * 0.7, long * 0.55], [w * 0.42, long * 0.8]];
  const outline: Dot[] = [[-w, 0], ...right, [0, long], [-w * 0.42, long * 0.82], [-w * 0.76, long * 0.55], [-w * 0.96, long * 0.28]];
  pen.poly(color, outline);
  pen.facet(dark, [w * 0.34, 0], ...right, [0, long], [w * 0.1, long * 0.6]);
  pen.facet(pale, [-w * 0.8, 0.02], [-w * 0.3, 0.02], [-w * 0.24, long * 0.5], [-w * 0.2, long * 0.8], [-w * 0.6, long * 0.5], [-w * 0.76, long * 0.26]);
  pen.box(ring, -w * 1.16, long * 0.12, wide * 1.16, 0.036, 0.018, 0.008);
}

function mallet(pen: Pen, turn: number, wood: string, tip: string) {
  const [x, y] = polar(0.3, turn);
  pen.line(pen.look.ink, 0.042, polar(-0.05, turn), [x, y]);
  pen.line(wood, 0.024, polar(-0.05, turn), [x, y]);
  pen.ball(tip, x, y, 0.055);
}

function star(pen: Pen, x: number, y: number, r: number, color: string) {
  pen.facet(color, ...Array.from({ length: 8 }, (_, i) => polar(i % 2 ? r * 0.36 : r, i * (Math.PI / 4) - Math.PI / 2, x, y)));
}

/** Stands on y = 0, about `size` units high; the smaller it is, the more it has melted */
function snowman(pen: Pen, size: number, white: string, shade: string, carrot: string, cloth: string, line: string, wet: string) {
  const melt = 1 - size;
  pen.ball(wet, 0, 0.01, 0.24 + melt * 0.34, 0.05 + melt * 0.05, 0, 0.008);
  pen.at(0, 0, size, (p) => {
    p.ball(white, 0, -0.24, 0.29, 0.26);
    p.disc(shade, 0.09, -0.16, 0.18, 0.16);
    p.ball(white, 0, -0.58, 0.21, 0.19);
    p.disc(shade, 0.07, -0.54, 0.12, 0.12);
    for (const y of [-0.62, -0.52, -0.32]) p.disc(line, -0.02, y, 0.022);
    // Twigs, one with a baton
    p.line(line, 0.03, [-0.18, -0.62], [-0.38, -0.78], [-0.46, -0.94]);
    p.line(line, 0.022, [-0.38, -0.78], [-0.5, -0.78]);
    p.line(white, 0.022, [-0.46, -0.94], [-0.62, -1.16]);
    p.line(line, 0.03, [0.18, -0.62], [0.4, -0.7], [0.52, -0.6]);
    p.line(line, 0.022, [0.4, -0.7], [0.48, -0.8]);
    p.ball(white, 0, -0.87, 0.17, 0.165);
    p.limb(cloth, [[-0.16, -0.73], [0, -0.7], [0.16, -0.73]], [0.04, 0.045, 0.04]);
    p.limb(cloth, [[0.08, -0.7], [0.12, -0.5]], [0.04, 0.045]);
    for (const s of [-1, 1]) p.disc(line, -0.03 + s * 0.065, -0.91, 0.02, 0.026);
    p.poly(carrot, [[-0.03, -0.88], [-0.22, -0.84], [-0.03, -0.83]], 0.01);
    p.arc(line, 0.018, -0.03, -0.83, 0.07, 0.3, 2);
    p.box(line, -0.17, -1.04, 0.34, 0.04, 0.02);
    p.box(line, -0.11, -1.25, 0.22, 0.22, 0.02);
    p.flat(cloth, -0.11, -1.09, 0.22, 0.045);
  }, melt * 0.14, false, 0.014);
}

// scheme-mode: semantic — bg tints the night, foregrounds for icicles and clothes, warm tones for wood and the sun
export const icicleXylophoneBand: PatternGenerator = {
  name: 'icicle-xylophone-band',
  displayName: 'Icicle Xylophone Band',
  description:
    'The icicles are tuned from long to short, but the sun plays too and a note drips. A snowman conducts and gets smaller, a woodpecker has the solo, and somebody has licked one of the notes and is stuck to it.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const icicleSize = getParam(options, paramDefs, 'icicleSize');
    const players = getParam(options, paramDefs, 'players');
    const toneCount = Math.round(getParam(options, paramDefs, 'tones'));

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const tones = tonesOf(look);
    const { tone, by, line, white } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 100);
    const [slideX, slideY, firstTale, firstTone, firstBeast] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const snowAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.5, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.6 - 0.78];

    const sky = single ? by(night ? 0.08 : 0.16) : lerpColor(tone(222, 0.18), ink, night ? 0.4 : 0.2);
    const hill = lerpColor(sky, single ? by(0.4) : tone(215, 0.4), 0.4);
    const tree = lerpColor(sky, single ? by(0.5) : tone(165, 0.36), 0.55);
    const snow = single ? by(0.92) : lerpColor(white, tone(210, 0.7), 0.1);
    const shade = single ? by(0.74) : lerpColor(snow, tone(215, 0.56), 0.4);
    const wood = single ? by(0.4) : tone(24, 0.4);
    const sun = single ? white : tone(44, 0.76);
    const wet = single ? by(0.62) : tone(200, 0.66);
    const hues = [205, 4, 44, 160, 290, 24, 185, 330];
    const icicleColors = hues.map((hue, i) => (single ? by(0.5 + (i % 4) * 0.12) : lerpColor(tone(hue, 0.62), white, 0.12)));
    const bright = single ? [by(0.86), by(0.62), by(0.44)] : [...look.brights.map((color) => (contrastRatio(color, sky) < 1.8 ? toned(look, color, 0.6) : color))];

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.4 < halfY; row++) {
      const y = row * down + offY;
      if (y + down < -halfY - 0.3) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const firstCol = Math.floor((-halfX - shift) / across) - 1;
      const cols = Array.from({ length: Math.ceil((halfX * 2) / across) + 3 }, (_, i) => firstCol + i).filter((col) => Math.abs(shift + col * across) < halfX + across * 0.8);
      const ground = y + down - 0.36;
      // Hills, trees and falling snow
      for (const col of cols) {
        const x = shift + col * across;
        pen.disc(hill, x + 0.3, ground + 0.5, 1.5, 0.95);
        for (let i = 0; i < 5; i++) {
          const [a, b] = rolls(snowAt(row, col, 50 + i), 2);
          const [tx, h] = [x + (i - 2 + a * 0.6) * 0.5, 0.42 + b * 0.36];
          for (const k of [0, 1, 2]) pen.facet(tree, [tx, ground - h * (0.62 + k * 0.2) - 0.1], [tx + h * (0.36 - k * 0.07), ground - h * (0.14 + k * 0.24)], [tx - h * (0.36 - k * 0.07), ground - h * (0.14 + k * 0.24)]);
        }
        for (let i = 0; i < 22; i++) {
          const [a, b, s] = rolls(snowAt(row, col, i), 3);
          pen.disc(snow, x + (a - 0.5) * across, y + b * (down - 0.3), 0.009 + s * 0.012);
        }
      }
      // The snow the band stands on; it lies on the roof below
      const drift: Trace = (c) => {
        c.moveTo(-halfX - 0.3, ground);
        for (let i = Math.floor((-halfX - shift) / 0.5) - 1; (i - 1) * 0.5 + shift < halfX + 0.5; i++) c.quadraticCurveTo((i + 0.5) * 0.5 + shift, ground + (wrap(i, 2) ? 0.04 : -0.035), (i + 1) * 0.5 + shift, ground);
        c.lineTo(halfX + 0.6, y + down - 0.06);
        for (let i = Math.ceil((halfX - shift) / 0.2) + 2; i * 0.2 + shift > -halfX - 0.4; i--) {
          const x = i * 0.2 + shift;
          c.quadraticCurveTo(x - 0.05, y + down + [0.04, -0.02, 0.07, 0][wrap(i, 4)], x - 0.2, y + down - 0.06);
        }
        c.closePath();
      };
      // The beam of the next roof comes first, then the snow on it
      pen.box(wood, -halfX - 0.2, y + down - 0.12, halfX * 2 + 0.4, 0.17);
      pen.form(snow, drift);
      pen.clip(drift, () => {
        for (const col of cols) for (let i = 0; i < 4; i++) pen.disc(shade, shift + (col + i / 4) * across, y + down - 0.02, 0.36, 0.13);
      });
      for (const col of cols) for (let i = 0; i < 10; i++) pen.facet(lerpColor(wood, white, 0.34), [shift + col * across + i * 0.25, y + down + 0.005], [shift + col * across + i * 0.25 + 0.035, y + down + 0.025], [shift + col * across + i * 0.25, y + down + 0.045], [shift + col * across + i * 0.25 - 0.035, y + down + 0.025]);
    }

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.4 < halfY; row++) {
      const y = row * down + offY;
      if (y + down < -halfY - 0.3) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + (col - 0.8) * across < halfX; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.8) continue;
        const own = rolls(cellAt(row, col), 10);
        const n = wrap(col + row + Math.floor(firstTale * 2), 2);
        const ground = y + down - 0.36;
        const roofY = y + 0.05;
        const colorOf = (i: number) => icicleColors[wrap(Math.floor((i * toneCount) / 10) + Math.floor(firstTone * 8), 8)];
        const at = (i: number) => x - 1.12 + i * 0.196;
        const long = (i: number) => (0.6 - i * 0.043) * icicleSize;
        const licked = 6;
        for (let i = 0; i < 10; i++) {
          pen.at(at(i), roofY, 1, (p) => icicle(p, long(i), 0.135 * icicleSize, colorOf(i), white, distinct(colorOf(i), [line, white], 60), n === 1 && i === licked), n === 0 && i === 9 ? 0.05 : 0);
        }
        const ringing = (i: number, share = 0.8) => {
          const [rx, ry] = [at(i), roofY + long(i) * share];
          for (const [r, a] of [[0.1, 0.9], [0.16, 0.6], [0.22, 0.35]]) pen.arc(withAlpha(white, a), 0.014, rx, ry, r, 0, TAU);
          for (const [a, r] of [[-0.5, 0.27], [2.4, 0.25], [0.9, 0.24]]) star(pen, ...polar(r, a, rx, ry), 0.05, sun);
        };
        const crate = (cx: number, high: number, w = 0.34) => {
          pen.box(wood, cx - w / 2, ground - high + 0.03, w, high, 0.015);
          for (let k = 1; k < Math.round(high / 0.12); k++) pen.line(lerpColor(wood, ink, 0.45), 0.012, [cx - w / 2, ground - high + 0.03 + k * 0.12], [cx + w / 2, ground - high + 0.03 + k * 0.12]);
        };
        const scarf = (p: Pen, color: string, neckY: number, r: number) => {
          p.limb(color, [[-r, neckY - 0.01], [0, neckY + 0.04], [r, neckY - 0.01]], [0.045, 0.055, 0.045]);
          p.limb(color, [[r * 0.5, neckY + 0.03], [r * 0.8, neckY + 0.24]], [0.045, 0.05]);
          p.line(distinct(color, [white, line], 90), 0.022, [r * 0.62, neckY + 0.2], [r * 0.96, neckY + 0.19]);
        };
        const human = (k: number, cx: number, foot: number, size: number, target: Dot, mirror: boolean, child: boolean) => {
          const wear = wearOf(look, cellAt(row, col, 20 + k), sky, bright);
          Object.assign(wear, { hat: 'bobble', child, sleeve: 0.95, legs: 'trousers', top: distinct(wear.skin, [bright[wrap(k + col, bright.length)], white, line], 85) });
          const s = mirror ? -1 : 1;
          const to: Dot = [((target[0] - cx) * s) / size, (target[1] - foot) / size];
          const shoulder: Dot = [0.02, -0.7];
          const a = Math.atan2(to[1] - shoulder[1], to[0] - shoulder[0]);
          pen.at(cx, foot, size, (p) => drawPerson(p, wear, { hip: [0, -0.46], neck: [0.01, -0.78], hands: [polar(0.29, a + 0.7, ...shoulder), polar(0.3, a - 0.06, ...shoulder)], feet: [[-0.09, 0], [0.1, 0]], nod: -0.25, mood: k % 2 ? 'smile' : 'laugh' }, {
            chest: (c) => scarf(c, wear.hatColor, 0.02, 0.07),
            held: [(h) => mallet(h, a + 0.5, lerpColor(wood, white, 0.4), wear.trim), (h) => mallet(h, a, lerpColor(wood, white, 0.4), wear.trim)],
          }), 0, mirror, 0.018);
        };
        const beast = (k: number, kind: Beast, cx: number, foot: number, size: number, feel: Feel) => {
          const hide = hideOf(kind, tones, look, own[k]);
          const color = distinct(hide.base, [bright[wrap(k + col * 2, bright.length)], white, line], 90);
          pen.at(cx, foot, size, (p) => {
            beastSits(p, kind, hide, feel, [[-0.33, -0.7], [0.33, -0.7]]);
            scarf(p, color, -0.52, 0.13);
            p.at(-0.33, -0.7, 1.1, (h) => mallet(h, -1.75, lerpColor(wood, white, 0.4), color));
            p.at(0.33, -0.7, 1.1, (h) => mallet(h, -1.3, lerpColor(wood, white, 0.4), color));
          }, 0, false, 0.02);
        };
        const kinds: readonly Beast[] = ['fox', 'rabbit', 'bear', 'cat', 'mouse', 'pig'];
        const kindOf = (k: number) => kinds[wrap(col * 2 + row + k + Math.floor(firstBeast * 6), 6)];
        if (own[0] < players) {
          human(0, at(0) + 0.02, ground + 0.06, 0.82, [at(2) + 0.06, roofY + long(2) * 0.94], false, false);
          ringing(2, 0.92);
        }
        if (own[1] < players) beast(1, kindOf(0), at(3) + 0.08, ground + 0.08, 0.62, 'happy');
        if (n === 0) {
          if (own[2] < players) {
            crate(at(5) + 0.04, 0.24);
            human(2, at(5) + 0.04, ground - 0.2, 0.74, [at(7) + 0.02, roofY + long(7) * 0.95], false, true);
            ringing(7, 0.92);
          }
          // The woodpecker has the solo and hangs on the beam
          const red = single ? white : tone(4, 0.54);
          pen.at(at(8) + 0.24, roofY + 0.4, 0.44, (p) => birdStands(p, 'pecker', { body: distinct(sky, [white], 0), wing: line, belly: red, beak: red }, false, 0.05), 0.28, false, 0.028);
          for (const a of [2.6, 3.1, 3.7]) pen.line(sun, 0.02, polar(0.1, a, at(8) + 0.02, roofY + 0.2), polar(0.17, a, at(8) + 0.02, roofY + 0.2));
          if (own[3] < players) beast(3, kindOf(2), at(8) + 0.12, ground + 0.08, 0.56, 'awake');
        } else {
          // Somebody has licked one of the notes and cannot let go
          const wear = wearOf(look, cellAt(row, col, 30), sky, bright);
          Object.assign(wear, { hat: 'bobble', child: true, sleeve: 0.95, legs: 'trousers', style: 0 });
          const cx = at(licked) - 0.11;
          const [lx, ly] = [at(licked) - 0.01, roofY + long(licked) * 0.6];
          crate(cx - 0.02, ground - ly - 0.56);
          pen.at(cx - 0.02, ly + 0.61, 0.76, (p) => drawPerson(p, wear, { hip: [-0.04, -0.46], neck: [0, -0.76], hands: [[0.2, -0.5], [-0.22, -0.56]], feet: [[-0.1, 0], [0.06, 0]], arms: [1, -1], nod: 0.06, mood: 'open' }, {
            chest: (c) => scarf(c, wear.hatColor, 0.02, 0.07),
            head: (h) => h.limb(single ? by(0.6) : tone(352, 0.62), [[0.54, 0.56], [0.78, 0.8], [1.02, 0.7], [1.16, 0.44]], [0.1, 0.12, 0.12, 0.1], 0.05),
          }), 0, false, 0.018);
          // The sun plays too, and the note drips
          const [sx, sy] = [at(9) + 0.28, roofY + 0.5];
          pen.disc(withAlpha(sun, 0.16), sx, sy, 0.34);
          for (let i = 0; i < 12; i++) pen.limb(sun, [polar(0.17, i * 0.5236, sx, sy), polar(i % 2 ? 0.25 : 0.29, i * 0.5236, sx, sy)], [0.03, 0.012], 0);
          pen.ball(sun, sx, sy, 0.17);
          for (const s of [-1, 1]) {
            pen.arc(line, 0.017, sx - 0.02 + s * 0.06, sy - 0.02, 0.03, Math.PI * 1.1, Math.PI * 1.9);
            pen.disc(single ? by(0.6) : tone(10, 0.6), sx - 0.02 + s * 0.1, sy + 0.035, 0.026, 0.018);
          }
          pen.arc(line, 0.017, sx - 0.02, sy + 0.01, 0.06, 0.3, Math.PI - 0.3);
          pen.limb(sun, [[sx - 0.14, sy - 0.02], [sx - 0.2, sy - 0.1]], [0.024, 0.02], 0.008);
          pen.at(sx - 0.2, sy - 0.1, 0.55, (h) => mallet(h, -2.1, white, sun), 0, false, 0.02);
          for (const [i, dy] of [[9, 0.1], [9, 0.27], [8, 0.16], [9, 0.46]] as const) {
            const [dx, dyy] = [at(i), roofY + long(i) + dy];
            pen.blob(wet, [[dx, dyy - 0.05], [dx + 0.026, dyy + 0.01], [dx, dyy + 0.032], [dx - 0.026, dyy + 0.01]], 0.007);
          }
          pen.ball(wet, at(9) - 0.04, ground + 0.07, 0.2, 0.04, 0, 0.008);
          if (own[4] < players) beast(4, kindOf(4), at(8) - 0.02, ground + 0.1, 0.52, 'happy');
        }
        // The conductor gets smaller from roof to roof
        const size = [0.86, 0.66, 0.46][wrap(col + row * 2 + Math.floor(own[9] * 0.99), 3)];
        const cloth = bright[wrap(col + row + 1, bright.length)];
        pen.at(x + 1.16, ground + 0.14, 1, (p) => snowman(p, size, snow, shade, single ? by(0.6) : tone(22, 0.6), cloth, line, wet));
      }
    }
    ctx.restore();
  },
};
