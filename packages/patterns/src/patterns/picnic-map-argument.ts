import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mapSize', label: 'Map Size', min: 0.86, max: 1.08, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'walkers', label: 'Walkers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'mapMishaps', label: 'Map Mishaps', min: 1, max: 6, step: 1, defaultValue: 6 },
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

/** A hand with fingers; the palm is at (0, 0), one unit long, and points to the right */
function bigHand(pen: Pen, skin: string, bend = 0, thumb = 1) {
  const reach = 1 - bend * 0.35;
  pen.limb(skin, [[0, thumb * 0.14], [0.2, thumb * 0.4], [0.42, thumb * 0.44]], [0.13, 0.105, 0.08]);
  for (const [i, long] of [0.86, 1, 0.94, 0.76].entries()) {
    const y = (i - 1.5) * -0.165 * thumb;
    pen.limb(skin, [[0.2, y], [0.2 + long * 0.42 * reach, y * 1.12 + bend * 0.05], [0.2 + long * 0.78 * reach, y * 1.1 + bend * 0.26]], [0.1, 0.092, 0.074]);
  }
  pen.blob(skin, [[-0.32, -0.2], [0.05, -0.32], [0.32, -0.3], [0.36, 0], [0.32, 0.3], [0.05, 0.32], [-0.32, 0.2]], 0);
  pen.curve(deep(pen.look, skin, 0.3), 0.022, [[0.02, thumb * 0.22], [0.12, thumb * 0.04], [0.06, thumb * -0.18]]);
}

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

interface Atlas {
  meadow: string;
  field: string;
  wood: string;
  tree: string;
  water: string;
  hill: string;
  peak: string;
  road: string;
  paper: string;
}

/** An ant that climbs, about one unit long, to the left */
function ant(pen: Pen, color: string) {
  for (const x of [-0.1, 0.06, 0.22]) for (const s of [-1, 1]) pen.line(color, 0.05, [x, 0], [x + s * 0.07 - 0.04, 0.16], [x + s * 0.16 - 0.04, 0.34]);
  pen.disc(color, 0.36, -0.06, 0.24, 0.17);
  pen.disc(color, 0.04, -0.02, 0.13, 0.1);
  pen.disc(color, -0.24, -0.1, 0.17, 0.15);
  for (const a of [-2.3, -1.8]) pen.line(color, 0.035, [-0.26, -0.2], polar(0.28, a, -0.26, -0.2));
  pen.disc(pen.look.single ? pen.look.pale : '#ffffff', -0.3, -0.12, 0.05);
}

// scheme-mode: semantic — bg tints the paper and the grass, foregrounds for roads and coats, greens and blues for the map
export const picnicMapArgument: PatternGenerator = {
  name: 'picnic-map-argument',
  displayName: 'Picnic Map Argument',
  description:
    'Four people hold one map and point in four directions, and the wind has a fifth idea. A river of lemonade runs over the north, an ant takes the crumbs for mountains, and the dog has long been there.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mapSize = getParam(options, paramDefs, 'mapSize');
    const walkers = getParam(options, paramDefs, 'walkers');
    const mishaps = Math.round(getParam(options, paramDefs, 'mapMishaps'));

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const tones = tonesOf(look);
    const { tone, by, line, white } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385, 92);
    const [slideX, slideY, firstColor, firstSlot] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.78, 2.14];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.9 + 0.2];

    const bright = single ? [by(0.3), by(0.84), by(0.16), by(0.6)] : look.brights;
    const count = bright.length;
    const colorAt = (n: number) => bright[wrap(n + Math.floor(firstColor * 7), count)];
    const grass = single ? by(night ? 0.26 : 0.6) : lerpColor(tone(135, night ? 0.28 : 0.56), bg, night ? 0.15 : 0.08);
    const blade = lerpColor(grass, night ? white : ink, 0.24);
    const paper = single ? by(night ? 0.84 : 0.97) : lerpColor(white, tone(44, 0.84), 0.4);
    const atlas: Atlas = {
      paper,
      meadow: single ? by(night ? 0.62 : 0.86) : lerpColor(tone(110, 0.74), paper, 0.35),
      field: single ? by(night ? 0.7 : 0.92) : lerpColor(tone(48, 0.8), paper, 0.25),
      wood: single ? by(0.56) : lerpColor(tone(135, 0.56), paper, 0.12),
      tree: single ? by(0.32) : tone(140, 0.4),
      water: single ? by(0.44) : tone(205, 0.56),
      hill: single ? by(0.74) : lerpColor(tone(28, 0.66), paper, 0.35),
      peak: single ? by(0.6) : tone(24, 0.56),
      road: single ? by(0.18) : tone(8, 0.5),
    };
    const shaded = Object.fromEntries(Object.entries(atlas).map(([key, color]) => [key, lerpColor(color, single ? ink : tone(230, 0.3), 0.19)])) as unknown as Atlas;
    const lemon = single ? by(0.98) : lerpColor(tone(52, 0.84), tone(46, 0.74), 0.35);
    const lemonEdge = single ? by(0.3) : tone(42, 0.6);
    const glass = single ? by(0.7) : lerpColor(white, tone(200, 0.74), 0.4);
    const crust = single ? by(0.5) : tone(30, 0.56);

    pen.flat(grass, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let j = Math.floor(-halfY / 0.34) - 1; j * 0.34 < halfY + 0.34; j++) for (let i = Math.floor(-halfX / 0.42) - 1; i * 0.42 < halfX + 0.42; i++) {
      const [a, b, k, hue] = rolls(grassAt(j, i), 4);
      const [x, y] = [(i + a) * 0.42, (j + b) * 0.34];
      if (k < 0.55) for (const dx of [-0.03, 0, 0.03]) pen.line(blade, 0.014, [x, y], [x + dx, y - 0.075 + Math.abs(dx)]);
      else if (k < 0.75) {
        for (let q = 0; q < 5; q++) pen.disc(hue < 0.5 ? white : distinct(grass, [colorAt(Math.floor(hue * 12)), white], 80), ...polar(0.032, q * 1.257, x, y), 0.02);
        pen.disc(lemonEdge, x, y, 0.017);
      }
    }

    // ── The sheet: six folds across and one along ─────────
    const [wide, high, panels] = [1.36 * mapSize, 0.78 * mapSize, 6];
    const spot = (u: number, v: number): Dot => {
      const k = Math.max(0, Math.min(panels - 0.0001, u * panels));
      const t = k - Math.floor(k);
      const ridge = Math.floor(k) % 2 ? t : 1 - t;
      return [mix(-wide, wide, u), mix(-high, high, v) + (ridge - 0.5) * 0.085];
    };
    const panel = (i: number, j: number): Dot[] => [spot(i / panels + 0.0001, j / 2), spot((i + 1) / panels - 0.0001, j / 2), spot((i + 1) / panels - 0.0001, (j + 1) / 2), spot(i / panels + 0.0001, (j + 1) / 2)];

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 0.7) * down + offY < halfY; row++) {
      const y0 = row * down + offY;
      const shift = offX + row * across * 0.42 + firstSlot * across;
      for (let seg = Math.floor((-halfX - shift) / across) - 1; shift + (seg - 0.6) * across < halfX; seg++) {
        const x0 = shift + seg * across;
        if (x0 + 2.4 < -halfX || y0 + 1.3 < -halfY) continue;
        const own = rolls(cellAt(row, seg), 16);
        const n = seg * 3 + row * 2;
        const person = (k: number, change: Partial<Wear> = {}): Wear => {
          const wear = wearOf(look, cellAt(row, seg, 20 + k), grass, bright);
          const top = distinct(wear.skin, [distinct(grass, [colorAt(n + k), colorAt(n + k + 1), white], 70), white, ink], 70);
          return { ...wear, top, trim: distinct(top, [colorAt(n + k + 3), white, ink], 90), ...change };
        };
        const finger = (skin: string, dx: number, dy: number) => (h: Pen) => {
          h.line(lerpColor(skin, ink, 0.6), 0.034, [0, 0], [dx, dy]);
          h.line(skin, 0.022, [0, 0], [dx, dy]);
        };
        // Somebody has already unpacked
        pen.at(x0 + across / 2, y0 - 0.42, 1, (p) => {
          const cloth = distinct(grass, [colorAt(n + 1), colorAt(n + 2), white], 70);
          const check = distinct(cloth, [white, ink], 80);
          const rug: Trace = (c) => [[-0.42, 0.1], [-0.3, -0.16], [0.34, -0.14], [0.44, 0.13]].forEach(([x, y]) => c.lineTo(x, y));
          p.form(cloth, (c) => {
            rug(c);
            c.closePath();
          });
          p.clip(rug, () => {
            for (const x of [-0.26, 0, 0.26]) p.facet(check, [x - 0.05, 0.14], [x * 0.78 - 0.04, -0.2], [x * 0.78 + 0.03, -0.2], [x + 0.03, 0.14]);
            p.line(check, 0.05, [-0.45, -0.01], [0.45, 0.01]);
          });
          p.arc(line, 0.05, -0.12, -0.2, 0.12, Math.PI, TAU);
          p.arc(crust, 0.028, -0.12, -0.2, 0.12, Math.PI, TAU);
          p.poly(crust, [[-0.28, -0.2], [0.04, -0.2], [0.0, 0.0], [-0.24, 0.0]]);
          for (const y of [-0.13, -0.07]) p.line(lerpColor(crust, ink, 0.35), 0.014, [-0.25, y], [0.01, y]);
          p.poly(white, [[0.12, 0.05], [0.2, -0.08], [0.29, 0.05]]);
          p.line(atlas.tree, 0.02, [0.14, 0.035], [0.27, 0.035]);
        });
        pen.at(x0, y0, 1, (p) => {
          // ── Two behind the map: one points up, one points down ─────────
          for (const [k, x, up] of [[0, -0.5, true], [1, 0.46, false]] as const) {
            const wear = person(k, { hat: k ? 'straw' : 'cap', hatColor: distinct(grass, [k ? lemonEdge : colorAt(n + 5), white], 60), child: false });
            p.at(x, -0.24, 1.02, (q) => drawPerson(q, wear, {
              hip: [0, -0.46], neck: [0, -0.78], hands: up ? [[0.12, -1.12], [0.17, -0.54]] : [[-0.18, -0.54], [0.24, -0.6]], arms: up ? [-1, -1] : [1, -1], feet: [[-0.06, -0.04], [0.06, -0.04]], face: 0, nod: up ? -0.12 : 0.1, mood: up ? 'open' : 'laugh',
            }, { held: up ? [finger(wear.skin, 0.02, -0.09), null] : [null, finger(wear.skin, 0.03, 0.09)] }), 0, false, 0.013);
          }

          // ── The map ─────────
          p.at(0.03, 0.05, 1, (q) => q.poly(lerpColor(grass, ink, 0.3), [spot(0, 0), ...Array.from({ length: panels * 2 + 1 }, (_, i) => spot(i / (panels * 2), 0)), ...Array.from({ length: panels * 2 + 1 }, (_, i) => spot(1 - i / (panels * 2), 1))], 0));
          const layout = rolls(cellAt(row, seg, 1), 14);
          const patch = (u: number, v: number, r: number, wobble: number): Dot[] => Array.from({ length: 9 }, (_, i): Dot => {
            const far = r * (0.85 + 0.22 * Math.sin(i * 2.4 + wobble * 9));
            const [cx, cy] = spot(u, v);
            const [px, py] = polar(far, (i / 9) * TAU);
            return [cx + px * 1.25, cy + py * 0.8];
          });
          const [flipU, lakeV] = [layout[0] < 0.5 ? 0 : 1, 0.66 + layout[1] * 0.1];
          const U = (u: number) => (flipU ? 1 - u : u);
          const land = (c: Atlas) => {
            p.flat(c.paper, -wide - 0.1, -high - 0.1, wide * 2 + 0.2, high * 2 + 0.2);
            const frame: Trace = (k) => k.rect(-wide + 0.06, -high - 0.2, wide * 2 - 0.12, high * 2 + 0.4);
            p.clip(frame, () => {
              const rim = Array.from({ length: panels * 2 + 1 }, (_, i) => i / (panels * 2));
              p.poly(c.meadow, [...rim.map((u) => spot(u, 0.05)), ...rim.map((u) => spot(1 - u, 0.95))], 0);
              p.clip((k) => {
                [...rim.map((u) => spot(u, 0.05)), ...rim.map((u) => spot(1 - u, 0.95))].forEach((d) => k.lineTo(...d));
                k.closePath();
              }, () => {
                p.blob(c.field, patch(U(0.5), 0.9, 0.36, layout[2]), 0);
                p.blob(c.field, patch(U(0.95), 0.2, 0.34, layout[3]), 0);
                p.blob(c.wood, patch(U(0.17), 0.3, 0.33, layout[4]), 0);
                p.blob(c.wood, patch(U(0.88), 0.82, 0.3, layout[5]), 0);
                // Hills in contour steps
                for (const [s, color] of [[0.34, c.hill], [0.24, lerpColor(c.hill, c.peak, 0.4)], [0.14, lerpColor(c.hill, c.peak, 0.8)]] as const) p.blob(color, patch(U(0.63), 0.42, s, layout[6]), 0.008);
                p.blob(c.water, patch(U(0.28), lakeV, 0.2, layout[7]), 0.01);
                p.curve(c.water, 0.045, [spot(U(0.28), lakeV), spot(U(0.42), 0.6), spot(U(0.46), 0.78), spot(U(0.6), 1.04)]);
                for (const [color, w] of [[c.road, 0.05], [c.paper, 0.026]] as const) p.curve(color, w, [spot(U(-0.02), 0.52), spot(U(0.16), 0.55), spot(U(0.36), 0.42), spot(U(0.5), 0.66), spot(U(0.74), 0.68), spot(U(1.02), 0.5)]);
              });
              // A thin grid
              for (let i = 1; i < 6; i++) p.line(lerpColor(c.meadow, c.paper, 0.6), 0.007, spot(i / 6 - 0.08, 0.05), spot(i / 6 - 0.08, 0.95));
            });
          };
          const cut = (odd: number): Trace => (c) => {
            for (let i = 0; i < panels; i++) for (let j = 0; j < 2; j++) if ((i + j) % 2 === odd) {
              const [a, ...rest] = panel(i, j);
              c.moveTo(...a);
              rest.forEach((d) => c.lineTo(...d));
              c.closePath();
            }
          };
          const edge = [...Array.from({ length: panels * 2 + 1 }, (_, i) => spot(i / (panels * 2), 0)), ...Array.from({ length: panels * 2 + 1 }, (_, i) => spot(1 - i / (panels * 2), 1))];
          p.poly(paper, edge, 0.03);
          p.clip(cut(0), () => land(atlas));
          p.clip(cut(1), () => land(shaded));
          for (let i = 1; i < panels; i++) p.line(lerpColor(paper, ink, 0.25), 0.008, spot(i / panels, 0), spot(i / panels, 1));

          // Trees and huts
          const tree = (u: number, v: number, s: number, round: boolean) => {
            const [x, y] = spot(U(u), v);
            p.line(line, 0.014, [x, y], [x, y - 0.04]);
            if (round) p.ball(atlas.tree, x, y - 0.08 * s, 0.05 * s, 0.055 * s, 0, 0.007);
            else p.poly(atlas.tree, [[x - 0.05 * s, y - 0.03], [x, y - 0.17 * s], [x + 0.05 * s, y - 0.03]], 0.007);
          };
          for (let k = 0; k < 9; k++) tree(0.07 + (k % 3) * 0.085 + Math.floor(k / 3) * 0.02, 0.2 + Math.floor(k / 3) * 0.13, 1.1, layout[4] < 0.5);
          for (let k = 0; k < 6; k++) tree(0.79 + (k % 3) * 0.075, 0.8 + Math.floor(k / 3) * 0.12, 1.1, layout[4] >= 0.5);
          for (const [k, [u, v]] of ([[0.44, 0.53], [0.4, 0.56], [0.84, 0.64]] as const).entries()) {
            const [x, y] = spot(U(u), v);
            p.box(white, x - 0.04, y - 0.06, 0.08, 0.06, 0, 0.008);
            p.poly(colorAt(k + n), [[x - 0.055, y - 0.055], [x, y - 0.11], [x + 0.055, y - 0.055]], 0.008);
          }

          // ── Mishaps ─────────
          if (mishaps >= 4) {
            // The ring of a cup has become a lake with a boat on it
            const [x, y] = spot(U(0.1), 0.8);
            p.ball(atlas.water, x, y, 0.15, 0.11, 0, 0);
            p.stroke(single ? by(0.24) : tone(22, 0.4), 0.032, (c) => c.ellipse(x, y, 0.16, 0.12, 0.1, 0.3, TAU));
            p.poly(white, [[x - 0.01, y - 0.02], [x - 0.01, y - 0.12], [x + 0.06, y - 0.02]], 0.007);
            p.poly(colorAt(n + 1), [[x - 0.06, y], [x + 0.07, y], [x + 0.04, y + 0.04], [x - 0.035, y + 0.04]], 0.007);
          }
          if (mishaps >= 6) {
            // Jam
            const [x, y] = spot(U(0.74), 0.9);
            p.blob(single ? by(0.2) : tone(350, 0.42), patch(U(0.74), 0.9, 0.09, layout[9]), 0.008);
            p.disc(single ? by(0.4) : tone(350, 0.6), x - 0.03, y - 0.02, 0.025, 0.014);
          }
          // Lemonade over the north
          {
            const river: Dot[] = [spot(U(0.34), -0.03), spot(U(0.37), 0.14), spot(U(0.5), 0.2), spot(U(0.62), 0.12), spot(U(0.76), 0.24), spot(U(0.88), 0.4), spot(U(1.0), 0.36)];
            const widths = [0.05, 0.075, 0.09, 0.07, 0.085, 0.07, 0.05];
            p.limb(lemonEdge, river, widths.map((w) => w + 0.014), 0);
            p.limb(lemon, river, widths, 0);
            for (const [u, v] of [[0.5, 0.19], [0.79, 0.27]] as const) {
              const [x, y] = spot(U(u), v);
              p.ball(lemon, x, y, 0.055, 0.055, 0, 0.012);
              for (let k = 0; k < 6; k++) p.line(white, 0.008, [x, y], polar(0.04, k * 1.047, x, y));
            }
          }

          // ── The way of the dog, who has long been there ─────────
          const [gx, gy] = spot(U(0.95), 0.62);
          ctx.save();
          ctx.setLineDash([0.035, 0.03]);
          p.curve(atlas.road, 0.02, [spot(U(0.05), 0.62), spot(U(0.2), 0.9), spot(U(0.44), 0.86), spot(U(0.62), 0.56), spot(U(0.8), 0.5), [gx, gy]]);
          ctx.restore();
          p.line(line, 0.018, [gx + 0.07, gy], [gx + 0.07, gy - 0.24]);
          p.poly(atlas.road, [[gx + 0.07, gy - 0.24], [gx + 0.18, gy - 0.2], [gx + 0.07, gy - 0.15]], 0.008);
          p.at(gx - 0.04, gy + 0.02, 0.25, (q) => beastSits(q, 'dog', hideOf('dog', tones, look, own[0]), 'happy'), 0, false, 0.034);

          if (mishaps >= 2) {
            // Crumbs, as large as mountains
            const [x, y] = spot(U(0.64), 0.42);
            for (const [dx, dy, s] of [[-0.13, 0.03, 0.8], [0.12, 0.04, 0.7], [0, 0, 1.15]]) {
              p.blob(crust, [[x + dx - 0.09 * s, y + dy + 0.04 * s], [x + dx - 0.07 * s, y + dy - 0.05 * s], [x + dx - 0.01 * s, y + dy - 0.13 * s], [x + dx + 0.07 * s, y + dy - 0.07 * s], [x + dx + 0.09 * s, y + dy + 0.03 * s]], 0.01);
              for (const [hx, hy] of [[-0.03, -0.03], [0.03, -0.06], [0.02, 0.01]]) p.disc(lerpColor(crust, ink, 0.35), x + dx + hx * s, y + dy + hy * s, 0.012 * s);
            }
            p.at(x - 0.06, y - 0.15, 0.2, (q) => ant(q, line), 0.55);
            p.line(line, 0.01, [x + 0.03, y - 0.14], [x + 0.03, y - 0.26]);
            p.facet(colorAt(n + 2), [x + 0.03, y - 0.26], [x + 0.1, y - 0.235], [x + 0.03, y - 0.21]);
          }

          // ── Tiny walkers and tiny picnics ─────────
          const places: readonly (readonly [number, number])[] = [[0.12, 0.6], [0.16, 0.61], [0.24, 0.52], [0.36, 0.52], [0.5, 0.36], [0.55, 0.8], [0.6, 0.8], [0.72, 0.78], [0.78, 0.6], [0.8, 0.62], [0.46, 0.4], [0.3, 0.32], [0.85, 0.2], [0.89, 0.21], [0.68, 0.62], [0.06, 0.18]];
          for (const [u, v, k] of [[0.5, 0.95, 0], [0.34, 0.9, 1]] as const) {
            const [x, y] = spot(U(u), v);
            const cloth = colorAt(n + 3 + k);
            p.poly(cloth, [[x - 0.13, y], [x - 0.09, y - 0.07], [x + 0.11, y - 0.07], [x + 0.14, y]], 0.008);
            p.facet(distinct(cloth, [white, ink], 80), [x - 0.04, y], [x - 0.02, y - 0.07], [x + 0.03, y - 0.07], [x + 0.03, y]);
          }
          for (const [k, [u, v]] of places.entries()) {
            const [chance, dir] = rolls(cellAt(row, seg, 40 + k), 2);
            if (chance > walkers) continue;
            const [x, y] = spot(U(u), v + 0.04);
            const wear = wearOf(look, cellAt(row, seg, 60 + k), atlas.meadow, bright);
            const face = dir < 0.5 ? -1 : 1;
            p.at(x, y, 0.235, (q) => drawPerson(q, { ...wear, child: true, cloth: 0, hat: k % 3 === 0 ? 'straw' : 'none' }, {
              hip: [0, -0.46], neck: [0, -0.76], hands: [[face * 0.16, -0.5], [face * 0.26, k % 2 ? -0.86 : -0.5]], feet: [[-0.13, -0.03], [0.13, -0.03]], face, mood: 'smile',
            }, { back: (b) => b.box(colorAt(k + n), face < 0 ? 0.02 : -0.15, 0.06, 0.13, 0.22, 0.04) }), 0, false, 0.036);
          }

          // ── The wind has a fifth idea ─────────
          if (mishaps >= 3) {
            const [cx, cy] = spot(1, 0);
            p.poly(grass, [[cx - 0.34, cy - 0.05], [cx + 0.05, cy - 0.06], [cx + 0.05, cy + 0.3]], 0);
            p.form(lerpColor(paper, ink, 0.1), (c) => {
              c.moveTo(cx - 0.34, cy + 0.0);
              c.quadraticCurveTo(cx - 0.12, cy + 0.1, cx, cy + 0.3);
              c.quadraticCurveTo(cx - 0.2, cy + 0.32, cx - 0.33, cy + 0.27);
              c.quadraticCurveTo(cx - 0.29, cy + 0.15, cx - 0.34, cy + 0.0);
            }, 0.02);
            const puff = single ? by(night ? 0.7 : 0.94) : lerpColor(white, tone(205, 0.7), 0.3);
            const [wx, wy] = [cx + 0.2, cy - 0.3];
            for (const [dx, dy, r] of [[-0.14, 0.03, 0.11], [0.14, 0.03, 0.1], [0, -0.05, 0.14], [0, 0.06, 0.12]]) p.ball(puff, wx + dx, wy + dy, r);
            p.disc(puff, wx, wy + 0.02, 0.19, 0.11);
            for (const s of [-1, 1]) p.disc(ink, wx - 0.05 + s * 0.05, wy - 0.02, 0.014, 0.02);
            p.ball(lerpColor(puff, ink, 0.55), wx - 0.09, wy + 0.055, 0.022, 0.022, 0, 0);
            for (const [k, dy] of [0.05, 0.12, 0.19].entries()) p.stroke(white, 0.02, (c) => {
              c.moveTo(wx - 0.17 - k * 0.02, wy + dy);
              c.quadraticCurveTo(wx - 0.3, wy + dy - 0.02, wx - 0.42 + k * 0.05, wy + dy + 0.03);
              c.arc(wx - 0.42 + k * 0.05, wy + dy - 0.015, 0.045, Math.PI / 2, Math.PI * 1.7);
            });
          }
          if (mishaps >= 5) {
            // A tear with a plaster over it
            const [x, y] = spot(0.36, 1);
            p.facet(grass, [x - 0.025, y + 0.03], [x + 0.005, y - 0.13], [x + 0.03, y + 0.03]);
            p.at(x, y - 0.1, 1, (q) => {
              q.box(single ? by(0.76) : tone(24, 0.72), -0.1, -0.032, 0.2, 0.064, 0.03, 0.009);
              q.flat(lerpColor(single ? by(0.76) : tone(24, 0.72), white, 0.45), -0.035, -0.032, 0.07, 0.064);
            }, -0.4);
          }

          // ── Two at the sides point left and right ─────────
          for (const [k, s] of [[2, -1], [3, 1]] as const) {
            const wear = person(k, { hat: k === 2 ? 'scarf' : 'none', legs: k === 2 ? 'skirt' : 'trousers', child: false });
            p.at(s * (wide + 0.24), 0.86, 1.06, (q) => drawPerson(q, wear, {
              hip: [0, -0.46], neck: [s * 0.02, -0.77], face: 0, nod: s * 0.12, mood: k === 2 ? 'puff' : 'open', feet: [[-0.09, -0.03], [0.09, -0.03]],
              hands: s < 0 ? [[-0.27, -0.98], [0.24, -0.5]] : [[-0.24, -0.5], [0.36, -0.52]], arms: s < 0 ? [1, -1] : [1, -1],
            }, { held: s < 0 ? [finger(wear.skin, -0.06, -0.07), null] : [null, finger(wear.skin, 0.085, 0.045)] }), 0, false, 0.013);
          }
          // Big hands of two more who want to see it
          for (const [k, u, s] of [[4, 0.14, -1], [5, 0.84, 1]] as const) {
            const wear = person(k);
            const [x, y] = spot(u, 1);
            p.limb(wear.top, [[x + s * 0.2, y + 0.74], [x + s * 0.06, y + 0.2]], [0.13, 0.11]);
            p.at(x, y + 0.08, 0.2, (q) => bigHand(q, wear.skin, 0.2, s), -Math.PI / 2 + s * -0.2, false, 0.06);
          }
          // The jug that has fallen over
          {
            const [x, y] = spot(U(0.34), 0);
            p.at(x, y - 0.12, 1, (q) => {
              const jug: Trace = (c) => {
                c.moveTo(-0.13, -0.11);
                c.quadraticCurveTo(0.0, -0.16, 0.11, -0.08);
                c.lineTo(0.17, -0.1);
                c.lineTo(0.17, 0.09);
                c.lineTo(0.11, 0.07);
                c.quadraticCurveTo(0, 0.15, -0.13, 0.1);
                c.closePath();
              };
              q.arc(line, 0.05, -0.03, -0.14, 0.07, Math.PI, TAU);
              q.arc(glass, 0.03, -0.03, -0.14, 0.07, Math.PI, TAU);
              q.form(glass, jug);
              q.clip(jug, () => q.flat(lemon, -0.2, 0.0, 0.5, 0.2));
            }, flipU ? 2.2 : 0.9, false, 0.012);
          }
        });
      }
    }
    ctx.restore();
  },
};
