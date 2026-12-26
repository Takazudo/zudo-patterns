import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tramSize', label: 'Tram Size', min: 0.84, max: 1.08, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'speedSteps', label: 'Speed Steps', min: 1, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Slanted planes of light and shade inside an outline */
function planes(pen: Pen, trace: Trace, color: string, [x0, y0, x1, y1]: Box, step: number, lean: number) {
  const { look } = pen;
  const h = y1 - y0;
  pen.clip(trace, () => {
    for (let i = -1; x0 + i * step < x1 + step; i++) {
      const x = x0 + i * step;
      const shade = wrap(i, 3) === 0 ? lerpColor(color, look.pale, 0.28) : wrap(i, 3) === 1 ? lerpColor(color, look.ink, 0.2) : null;
      if (shade) pen.facet(shade, [x, y1], [x + step * (0.55 + 0.3 * wrap(i, 2)), y1], [x + step * 0.7 + lean * h, y0], [x + lean * h, y0]);
    }
  });
}

interface Livery {
  body: string;
  band: string;
  roof: string;
  pane: string;
}

/** A tram that runs to the right, 2.3 units long, on y = 0. A ghost has only its shape and its last window. */
function tram(pen: Pen, { body, band, roof, pane }: Livery, wheel: string, ghost: boolean) {
  const shell: Trace = (c) => {
    c.moveTo(-1.12, -0.14);
    c.lineTo(-1.16, -0.78);
    c.quadraticCurveTo(-1.14, -0.92, -1, -0.92);
    c.lineTo(0.98, -0.92);
    c.quadraticCurveTo(1.12, -0.92, 1.18, -0.7);
    c.lineTo(1.26, -0.3);
    c.quadraticCurveTo(1.24, -0.14, 1.12, -0.14);
    c.closePath();
  };
  for (const x of [-0.78, -0.44, 0.44, 0.78]) {
    pen.ball(wheel, x, -0.1, 0.11);
    if (ghost) continue;
    pen.disc(band, x, -0.1, 0.04);
    for (const k of [1, 2]) pen.arc(wheel, 0.018, x - k * 0.05, -0.1, 0.11 + k * 0.012, Math.PI * 0.6, Math.PI * 1.4);
  }
  pen.form(body, shell);
  planes(pen, shell, body, [-1.2, -0.92, 1.3, -0.14], 0.3, 0.3);
  pen.clip(shell, () => {
    pen.flat(band, -1.3, -0.4, 2.7, 0.09);
    if (!ghost) pen.flat(lerpColor(band, pen.look.ink, 0.25), -1.3, -0.33, 2.7, 0.03);
  });
  pen.poly(roof, [[-1.12, -0.9], [-1.0, -1.02], [0.96, -1.02], [1.1, -0.9]]);
  for (let i = 0; i < (ghost ? 1 : 6); i++) pen.box(pane, -1.06 + i * 0.345, -0.8, 0.29, 0.36, 0.04);
  if (!ghost) pen.poly(pane, [[1.0, -0.8], [1.1, -0.79], [1.17, -0.46], [1.0, -0.45]]);
}

function bell(pen: Pen, color: string, dark: string) {
  pen.ball(dark, 0.04, 0.44, 0.13);
  pen.form(color, (c) => {
    c.moveTo(-0.44, 0.36);
    c.quadraticCurveTo(-0.3, 0.22, -0.28, -0.1);
    c.bezierCurveTo(-0.26, -0.56, 0.26, -0.56, 0.28, -0.1);
    c.quadraticCurveTo(0.3, 0.22, 0.44, 0.36);
    c.quadraticCurveTo(0, 0.46, -0.44, 0.36);
  });
  pen.facet(lerpColor(color, pen.look.pale, 0.5), [-0.16, -0.34], [-0.04, -0.4], [-0.1, 0.3], [-0.26, 0.26]);
  pen.line(dark, 0.06, [-0.33, 0.24], [0.33, 0.24]);
  pen.arc(dark, 0.07, 0, -0.5, 0.09, 0, TAU);
}

/** Runs to the right with twelve legs, on y = 0, about one unit long */
function dogRuns(pen: Pen, hide: Hide, tints: readonly string[]) {
  for (const [k, tint] of tints.entries()) for (const [x, side] of [[-0.3, -1], [0.26, 1]] as const) for (const s of [-1, 1]) {
    const reach = side * 0.2 + s * 0.16 + (k - 1) * 0.15;
    pen.limb(tint, [[x, -0.36], [x + reach * 0.4 - 0.03, -0.2], [x + reach, -0.03 - Math.abs(reach) * 0.16]], [0.09, 0.052, 0.036], k === tints.length - 1 ? undefined : 0.008);
  }
  for (const [k, a] of [-2.7, -2.4, -2.1].entries()) pen.limb(tints[k], [[-0.4, -0.46], polar(0.36, a, -0.4, -0.46)], [0.05, 0.025]);
  pen.blob(hide.base, [[-0.46, -0.52], [0, -0.56], [0.38, -0.6], [0.44, -0.36], [0.1, -0.28], [-0.4, -0.28]]);
  pen.disc(hide.mark, -0.12, -0.46, 0.15, 0.09);
  pen.line(pen.look.single ? hide.mark : hide.pink, 0.06, [0.3, -0.6], [0.38, -0.36]);
  pen.at(0.52, -0.66, 0.23, (p) => beastHead(p, 'dog', hide, 'gape'), 0.12, false, 0.09);
}

// scheme-mode: semantic — bg tints the slanted planes, foregrounds for trams, coats and hats
export const futuristTramRush: PatternGenerator = {
  name: 'futurist-tram-rush',
  displayName: 'Futurist Tram Rush',
  description:
    'The tram is so fast that it is in four places at once. Hats stay behind in the air, a dog has twelve legs, one gentleman reads calmly in the middle of it, and the bell arrives before the tram.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tramSize = getParam(options, paramDefs, 'tramSize');
    const steps = Math.round(getParam(options, paramDefs, 'speedSteps'));
    const passengers = getParam(options, paramDefs, 'passengers');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const tones = tonesOf(look);
    const { tone, by, white } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 90);
    const [slideX, slideY, firstColor, firstSlot] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const planeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [6.25, 1.5];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.6 + 0.55];

    const bright = single ? [by(0.4), by(0.84), by(0.6), by(0.26)] : look.brights;
    const count = bright.length;
    const air = single ? [by(night ? 0.2 : 0.78), by(night ? 0.27 : 0.86), by(night ? 0.14 : 0.7)] : night
      ? [lerpColor(bg, tone(220, 0.4), 0.3), lerpColor(bg, tone(265, 0.42), 0.36), lerpColor(bg, ink, 0.25)]
      : [lerpColor(bg, tone(40, 0.76), 0.5), lerpColor(bg, tone(20, 0.72), 0.4), lerpColor(bg, tone(200, 0.7), 0.5)];
    const middle = air[0];
    const street = single ? by(night ? 0.36 : 0.54) : lerpColor(tone(215, night ? 0.4 : 0.46), bg, 0.25);
    const rail = single ? by(night ? 0.7 : 0.2) : lerpColor(ink, white, night ? 0.7 : 0.15);
    const wheel = single ? by(0.12) : lerpColor(ink, tone(225, 0.3), 0.3);
    const gold = single ? by(0.76) : tone(44, 0.72);
    const paneColor = single ? by(night ? 0.9 : 0.94) : lerpColor(tone(48, 0.86), white, 0.35);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.5 < halfY; row++) {
      const y0 = row * down + offY;
      if (y0 + 0.4 < -halfY) continue;
      const m = wrap(row, 2) ? -1 : 1;
      const shift = offX * m + row * 2.3 + firstSlot * across;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;

      // ── Air in slanted planes, the street and its rails ─────────
      const strip: Trace = (c) => c.rect(-halfX - 0.1, y0 - down + 0.2, halfX * 2 + 0.2, down + 0.02);
      pen.clip(strip, () => {
        pen.flat(middle, -halfX - 0.1, y0 - down, halfX * 2 + 0.2, down + 0.3);
        for (let i = Math.floor((-halfX - 1.4) / 0.46) - 1; i * 0.46 < halfX + 0.6; i++) {
          const [k, a, b] = rolls(planeAt(row, i), 3);
          const x = i * 0.46;
          const color = k < 0.72 ? air[Math.floor(k * 4.1)] : lerpColor(middle, bright[Math.floor((k - 0.72) * 3.57 * count)], 0.34);
          pen.at(0, y0, 1, (p) => p.facet(color, [x, 0.22], [x + 0.2 + a * 0.4, 0.22], [x + 0.9 + b * 0.36, -down], [x + 0.7, -down]), 0, m < 0);
        }
      });
      pen.box(street, -halfX - 0.1, y0 - 0.04, halfX * 2 + 0.2, 0.25);
      for (let i = Math.floor(-halfX / 0.34) - 1; i * 0.34 < halfX + 0.34; i++) pen.at(0, y0, 1, (p) => p.facet(lerpColor(street, ink, 0.18), [i * 0.34, 0.2], [i * 0.34 + 0.14, 0.2], [i * 0.34 + 0.24, -0.03], [i * 0.34 + 0.12, -0.03]), 0, m < 0);
      for (const y of [0.0, 0.1]) pen.line(rail, 0.024, [-halfX - 0.1, y0 + y], [halfX + 0.1, y0 + y]);
      pen.line(rail, 0.018, [-halfX - 0.1, y0 - 1.21], [halfX + 0.1, y0 - 1.21]);

      for (let seg = from; seg <= to; seg++) {
        const own = rolls(cellAt(row, seg), 12);
        const slot = (at: number, reach: number, draw: (p: Pen) => void, dy = 0) => {
          const x = (shift + seg * across + at) * m;
          if (Math.abs(x) <= halfX + reach) pen.at(x, y0 + dy, 1, draw, 0, m < 0);
        };
        const n = seg * 2 + row * 3 + Math.floor(firstColor * 7);
        const body = distinct(middle, [bright[wrap(n, count)], bright[wrap(n + 1, count)], ink, white], 90);
        const band = distinct(body, [bright[wrap(n + 2, count)], gold, white, ink], 95);
        const livery: Livery = { body, band, roof: distinct(body, [lerpColor(band, ink, 0.3), ink, white], 60), pane: distinct(body, [paneColor, white, ink], 80) };
        const faded = (color: string, k: number) => lerpColor(color, middle, Math.min(0.78, 0.2 + k * 0.15));
        const person = (k: number, behind: string, change: Partial<Wear> = {}): Wear => {
          const wear = wearOf(look, cellAt(row, seg, 20 + k), behind, bright);
          const hair = distinct(behind, [wear.hair, single ? by(0.3) : tone(24, 0.36)], 40);
          return { ...wear, hair, hat: 'none', hatColor: distinct(middle, [bright[wrap(n + k, count)], bright[wrap(n + k + 1, count)], ink], 80), ...change };
        };
        const hat = (p: Pen, x: number, y: number, kind: Hat, color: string, turn: number, lines = true) => {
          if (lines) for (const [k, dy] of [-0.08, 0, 0.08].entries()) p.line(k % 2 ? rail : white, 0.016, [x + 0.16, y + dy], [x + 0.3 + (k % 2) * 0.12, y + dy + 0.01]);
          p.at(x, y + 0.1, 0.135, (q) => drawHat(q, kind, color, false), turn, false, 0.12);
        };

        slot(0.1, 3, (p) => p.at(0, 0, tramSize, (t) => {
          ctx.save();
          // Everything leans into the ride
          ctx.transform(1, 0, -0.17, 1, 0, 0);
          for (let k = steps - 1; k > 0; k--) t.at(-k * 0.33, -k * 0.012, 1, (g) => {
            tram(g, { body: faded(livery.body, k), band: faded(livery.band, k), roof: faded(livery.roof, k), pane: faded(livery.pane, k) }, faded(wheel, k), true);
            // The same passenger again
            const wear = person(1, livery.pane);
            const pale = { ...wear, skin: faded(wear.skin, k - 0.6), hair: faded(wear.hair, k - 0.6) };
            g.clip((c) => c.rect(-1.06, -0.8, 0.29, 0.36), () => g.at(-0.92, -0.6, 0.1, (h) => drawHead(h, pale, 1, 'open'), -0.2, false, 0.09));
          });
          // Light in front of it
          t.facet(lerpColor(middle, white, 0.6), [1.2, -0.38], [2.25, -0.64], [2.25, 0.02], [1.2, -0.28]);
          t.line(rail, 0.026, [-0.1, -1.02], [-0.42, -1.2]);
          t.line(rail, 0.026, [-0.52, -1.2], [-0.32, -1.2]);
          tram(t, livery, wheel, false);
          t.ball(white, 1.21, -0.34, 0.07);
          for (let i = 0; i < 6; i++) {
            const x = -0.915 + i * 0.345;
            const calm = i === 3;
            if (!calm && i !== 0 && own[i] > passengers) continue;
            const wear = person(i + 1, livery.pane, calm ? { hat: 'top', hatColor: ink, style: 6, child: false } : {});
            t.clip((c) => c.rect(x - 0.145, calm ? -1.1 : -0.8, 0.29, calm ? 0.66 : 0.36), () => {
              t.limb(wear.top, [[x - 0.02, -0.49], [x, -0.4]], [0.085, 0.13]);
              t.at(x - (calm ? 0 : 0.03), calm ? -0.585 : -0.6, calm ? 0.095 : 0.11, (h) => drawHead(h, wear, 1, calm ? 'shut' : pick(['open', 'laugh', 'smile', 'puff'] as const, own[i + 6 - (i > 3 ? 1 : 0)])), calm ? 0 : -0.22, false, 0.1);
            });
            if (calm) {
              // Reads, and nothing moves here
              t.poly(white, [[x + 0.0, -0.56], [x + 0.1, -0.53], [x + 0.2, -0.57], [x + 0.2, -0.37], [x + 0.1, -0.33], [x + 0.0, -0.36]]);
              t.line(rail, 0.01, [x + 0.1, -0.53], [x + 0.1, -0.33]);
              for (const dy of [0, 0.045, 0.09]) {
                t.line(rail, 0.011, [x + 0.025, -0.5 + dy], [x + 0.075, -0.485 + dy]);
                t.line(rail, 0.011, [x + 0.125, -0.485 + dy], [x + 0.175, -0.5 + dy]);
              }
              t.ball(wear.skin, x + 0.0, -0.43, 0.032);
            }
          }
          ctx.restore();
        }));
        // Hats stay behind in the air
        slot(-1.05, 0.9, (p) => {
          hat(p, 0.0, -1.2, 'straw', distinct(middle, [gold, ink], 60), -0.4);
          hat(p, -0.52, -1.0, 'cap', distinct(middle, [bright[wrap(n + 3, count)], ink], 80), -0.8);
          hat(p, 0.62, -1.27, 'top', distinct(middle, [ink, white], 80), 0.5);
        });
        const runs = (at: number, k: number, change: Partial<Wear>, mood: Mood, hands: readonly [Dot, Dot], size: number) => slot(at, 1, (p) => {
          const wear = person(k, middle, { legs: 'trousers', ...change });
          for (let g = Math.min(3, steps - 1); g >= 0; g--) {
            const f = (color: string) => (g ? faded(color, g - 0.2) : color);
            const swing = [0.24, 0.1, -0.08, -0.22][g];
            const tint: Wear = g ? { ...wear, skin: f(wear.skin), hair: f(wear.hair), top: f(wear.top), low: f(wear.low), trim: f(wear.trim), shoe: f(wear.shoe), hatColor: f(wear.hatColor), cloth: 0 } : wear;
            p.at(-g * 0.115, 0, size, (q) => drawPerson(q, tint, {
              hip: [0, -0.46], neck: [0.13, -0.75], face: 1, mood,
              hands: g ? [[0.3 - g * 0.04, -0.56], [-0.12 + g * 0.05, -0.5]] : hands,
              feet: [[-0.3 + (0.24 - swing) * 0.4, -0.2 + g * 0.03], [swing, -0.05 - (g % 2) * 0.03]],
            }), 0, false, 0.015);
          }
        });
        // One runs after a hat
        runs(-2.14, 7, { hat: 'none' }, 'open', [[0.36, -0.86], [0.3, -0.98]], 0.92);
        if (own[4] < passengers) runs(-2.78, 8, { child: true }, 'laugh', [[0.32, -0.62], [-0.14, -0.54]], 0.68);
        // The bell arrives before the tram
        slot(1.84, 0.6, (p) => {
          for (const [k, r] of [0.33, 0.42].entries()) for (const a of [-0.55, 0.55, Math.PI - 0.55, Math.PI + 0.55]) p.arc(k ? white : rail, 0.022, 0, -0.74, r, a - 0.24, a + 0.24);
          for (let k = Math.min(2, steps - 1); k > 0; k--) p.at(-k * 0.12, -0.74, 0.44, (q) => bell(q, faded(gold, k), faded(wheel, k)), 0.3 - k * 0.3, false, 0.026);
          p.at(0, -0.74, 0.44, (q) => bell(q, gold, wheel), 0.35, false, 0.03);
        });
        slot(2.5, 0.8, (p) => {
          const hide = hideOf('dog', tones, look, own[10]);
          p.at(0, 0.06, 0.72, (q) => dogRuns(q, hide, [lerpColor(hide.base, middle, 0.62), lerpColor(hide.base, middle, 0.34), hide.base]), 0, false, 0.018);
        });
      }
    }
    ctx.restore();
  },
};
