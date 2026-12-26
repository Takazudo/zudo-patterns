import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trollSize', label: 'Troll Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'braidDesigns', label: 'Braid Designs', min: 1, max: 5, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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
  /** An animal's head instead of a person's, looking to the right or to us */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) {
      const { mask } = extra;
      if (face < 0) head.at(0, 0, 1, mask, 0, true);
      else mask(head);
    } else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Colours for many things ─────────

/** At least six clothes colours that differ from each other, whatever the palette holds */
function poolOf(look: Look): string[] {
  const levels = look.single ? [0.3, 0.52, 0.72, 0.4, 0.84, 0.62] : [0.5, 0.66, 0.4, 0.58, 0.74, 0.46];
  const count = Math.max(6, look.brights.length);
  return Array.from({ length: count }, (_, i) => toned(look, look.brights[i % look.brights.length], levels[(i + Math.floor(i / look.brights.length)) % levels.length]));
}

/** Two or three colours that show on each other */
function trio(look: Look, pool: readonly string[], n: number): readonly [string, string, string] {
  const first = pool[wrap(n, pool.length)];
  const second = distinct(first, [...(n % 2 ? [look.pale] : []), pool[wrap(n + 2, pool.length)], pool[wrap(n + 3, pool.length)], look.pale, look.ink], 90);
  return [first, second, distinct(second, [pool[wrap(n + 4, pool.length)], look.ink, look.pale, first], 90)];
}

// ── Bold cloth designs ─────────

const DESIGNS = 12;
/** Fills a box with one of twelve designs. The caller clips. */
function design(pen: Pen, kind: number, x: number, y: number, w: number, h: number, [a, b, c]: readonly [string, string, string]) {
  const s = Math.min(w, h);
  const [cx, cy] = [x + w / 2, y + h / 2];
  pen.flat(a, x, y, w, h);
  const grid = (cell: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    const [nx, ny] = [Math.ceil(w / cell / 2), Math.ceil(h / cell / 2)];
    for (let j = -ny; j <= ny; j++) for (let i = -nx; i <= nx; i++) draw(cx + i * cell, cy + j * cell, i, j);
  };
  switch (wrap(kind, DESIGNS)) {
    case 0: {
      const d = s / 5;
      for (let i = 0; i * d < h; i += 2) pen.flat(b, x, y + i * d + d * 0.5, w, d);
      break;
    }
    case 1:
      grid(s / 4, (px, py, i, j) => wrap(i + j, 2) === 0 && pen.flat(b, px - s / 8, py - s / 8, s / 4, s / 4));
      break;
    case 2:
      grid(s / 3, (px, py, _, j) => pen.disc(b, px + (wrap(j, 2) * s) / 6, py, s * 0.1));
      break;
    case 3: {
      const d = s / 4;
      for (let j = -1; j * d < h + d; j += 1) {
        const points: Dot[] = Array.from({ length: Math.ceil(w / d) * 2 + 3 }, (_, i): Dot => [x + (i - 1) * d * 0.5, y + j * d + (i % 2) * d * 0.55]);
        pen.line(j % 2 ? b : c, d * 0.34, ...points);
      }
      break;
    }
    case 4:
      grid(s / 2, (px, py, i, j) => {
        pen.facet(b, [px, py - s / 4], [px + s / 4, py], [px, py + s / 4], [px - s / 4, py]);
        pen.facet(wrap(i + j, 2) ? a : c, [px, py - s / 9], [px + s / 9, py], [px, py + s / 9], [px - s / 9, py]);
      });
      break;
    case 5:
      for (const [r, tone] of [[0.62, b], [0.46, a], [0.3, c], [0.14, b]] as const) pen.disc(tone, cx, cy, s * r);
      break;
    case 6: {
      const far = Math.hypot(w, h);
      for (let i = 0; i < 12; i += 1) if (i % 2) pen.facet(b, [cx, cy], polar(far, (i * TAU) / 12, cx, cy), polar(far, ((i + 1) * TAU) / 12, cx, cy));
      pen.disc(c, cx, cy, s * 0.17);
      break;
    }
    case 7: {
      const d = s / 4;
      for (let j = 0; j * d < h + d; j++) pen.curve(b, d * 0.36, Array.from({ length: Math.ceil(w / d) + 3 }, (_, i): Dot => [x + (i - 1) * d, y + j * d + (i % 2 ? 0.16 : -0.16) * d * 1.4]));
      break;
    }
    case 8:
      grid(s / 3, (px, py, i, j) => pen.facet(wrap(i + j, 2) ? b : c, [px - s / 6, py + s / 6], [px, py - s / 6], [px + s / 6, py + s / 6]));
      break;
    case 9:
      grid(s / 2, (px, py, _, j) => {
        const [fx, fy] = [px + (wrap(j, 2) * s) / 4, py];
        for (let k = 0; k < 5; k++) pen.disc(b, ...polar(s * 0.09, (k * TAU) / 5 - 1.57, fx, fy), s * 0.07);
        pen.disc(c, fx, fy, s * 0.05);
      });
      break;
    case 10: {
      const d = s / 3;
      for (let i = -3; i <= 3; i++) pen.flat(withAlpha(b, 0.6), cx + i * d - d * 0.22, y, d * 0.44, h);
      for (let i = -3; i <= 3; i++) pen.flat(withAlpha(b, 0.6), x, cy + i * d - d * 0.22, w, d * 0.44);
      for (let i = -3; i <= 3; i++) pen.flat(c, cx + i * d + d * 0.42, y, d * 0.1, h);
      for (let i = -3; i <= 3; i++) pen.flat(c, x, cy + i * d + d * 0.42, w, d * 0.1);
      break;
    }
    default: {
      const d = s / 3.2;
      for (let i = -8; i < 9; i += 2) pen.facet(b, [cx + i * d - h / 2, y], [cx + (i + 1) * d - h / 2, y], [cx + (i + 1) * d + h / 2, y + h], [cx + i * d + h / 2, y + h]);
    }
  }
}

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.43], [0.1, -0.43]], feet: [[-0.06, 0], [0.06, 0]] };
const PUSH: Pose = { hip: [-0.1, -0.42], neck: [0.06, -0.71], hands: [[0.22, -0.6], [0.3, -0.42]], feet: [[-0.3, 0], [0.05, 0]] };
const REACH: Pose = { ...STAND, hands: [[0.16, -1.03], [0.22, -0.98]], nod: -0.25 };
const KNEEL: Pose = { hip: [-0.06, -0.24], neck: [0.06, -0.54], hands: [[0.26, -0.3], [0.3, -0.24]], feet: [[-0.3, 0], [0.1, 0]] };

/** A bird on its feet, one unit tall, or flying with open wings about the origin */
function drawBird(pen: Pen, coat: string, wing: string, beak: string, fly = false, flap = 0.5) {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  if (fly) {
    pen.poly(wing, [[-0.5, -0.06], [-1.05, -0.2], [-0.95, 0.02], [-1.05, 0.18], [-0.5, 0.12]]);
    pen.limb(deep(look, wing, 0.2), [[0.08, -0.05], [0.22, -0.5 - flap * 0.4], [-0.1, -0.9 - flap * 0.3]], [0.16, 0.17, 0.02]);
    pen.blob(coat, [[0.66, -0.16], [0.4, -0.28], [0, -0.2], [-0.6, -0.02], [-0.5, 0.14], [0, 0.24], [0.5, 0.14]]);
    pen.limb(wing, [[0.02, -0.02], [-0.16, -0.5 - flap * 0.3], [-0.62, -0.84 - flap * 0.2]], [0.17, 0.18, 0.02]);
    pen.poly(beak, [[0.62, -0.13], [0.94, -0.02], [0.62, 0.04]]);
    pen.disc(dark, 0.44, -0.1, 0.05);
    return;
  }
  for (const x of [-0.06, 0.08]) pen.line(beak, 0.045, [x, -0.2], [x, 0], [x + 0.08, 0]);
  pen.poly(wing, [[-0.24, -0.36], [-0.72, -0.2], [-0.66, -0.08], [-0.16, -0.18]]);
  pen.blob(coat, [[0.16, -1], [0.34, -0.84], [0.3, -0.62], [0.34, -0.36], [0.1, -0.12], [-0.22, -0.2], [-0.34, -0.42], [-0.1, -0.64], [-0.04, -0.88]]);
  pen.blob(wing, [[0.06, -0.58], [0.1, -0.34], [-0.14, -0.22], [-0.46, -0.2], [-0.24, -0.5]]);
  pen.poly(beak, [[0.3, -0.88], [0.56, -0.78], [0.3, -0.72]]);
  pen.disc(dark, 0.18, -0.84, 0.045);
}

interface Scene {
  look: Look;
  pen: Pen;
  /** Half the picture, in units */
  halfX: number;
  halfY: number;
  pool: string[];
}
/** Puts the origin into the middle of the picture and scales it. The caller restores the context. */
function openScene(ctx: Ctx, options: PatternOptions, bg: string, fgColors: readonly string[], unit: number, rim: number): Scene {
  const look = lookOf(bg, fgColors);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { look, pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, pool: poolOf(look) };
}

/**
 * Strands that wind about each other along a smooth line. Strands that lie in
 * front are painted twice, so that each one goes over and under the others.
 */
function braid(pen: Pen, path: readonly Dot[], half: number, colors: readonly string[], turns: number, plait = true) {
  const { ctx, look, pixel } = pen;
  const spine = sampleLimb(path, path.map(() => half), pixel * half > 14 ? 14 : 8);
  const last = spine.length - 1;
  const lengths = [0];
  for (let i = 1; i <= last; i++) lengths.push(lengths[i - 1] + Math.hypot(spine[i][0] - spine[i - 1][0], spine[i][1] - spine[i - 1][1]));
  const n = colors.length;
  const wide = half * (n > 3 ? 0.78 : 0.95);
  const rim = Math.max(half * 0.13, 1 / pixel);
  const place = (i: number, j: number) => {
    const [a, b] = [spine[Math.max(0, i - 1)], spine[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const phase = (lengths[i] / lengths[last]) * turns * TAU + (j * TAU) / n;
    const out = Math.sin(phase) * half * 0.62;
    return { x: spine[i][0] - Math.sin(turn) * out, y: spine[i][1] + Math.cos(turn) * out, front: (plait ? Math.sin(phase * 2) : Math.cos(phase)) > 0 };
  };
  ctx.lineJoin = 'round';
  const strands = colors.map((_, j) => spine.map((_, i) => place(i, j)));
  const paint = (points: readonly { x: number; y: number }[], color: string, cap: CanvasLineCap) => {
    const trace = () => {
      ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x, p.y);
    };
    ctx.lineCap = cap;
    trace();
    ctx.strokeStyle = deep(look, color, 0.7);
    ctx.lineWidth = wide + rim * 2;
    ctx.stroke();
    trace();
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.stroke();
    if (pixel * half > 9) {
      trace();
      ctx.strokeStyle = light(look, color, 0.24);
      ctx.lineWidth = wide * 0.2;
      ctx.stroke();
    }
  };
  strands.forEach((points, j) => paint(points, colors[j], 'round'));
  strands.forEach((points, j) => {
    let run: typeof points = [];
    points.forEach((p, i) => {
      if (p.front) run.push(p);
      if ((!p.front || i === last) && run.length > 0) {
        if (run.length > 1) paint(run, colors[j], 'butt');
        run = [];
      }
    });
  });
}
const single = (look: Look) => look.single;

// ── Trolls. The head is two wide, the feet stand on y = 0. ─────────

interface Troll {
  skin: string;
  hair: readonly [string, string, string];
  cloth: readonly [string, string, string];
  print: number;
  mood: 'calm' | 'ouch' | 'asleep' | 'proud';
  /** What the comb found on top */
  top: 'birch' | 'nest' | 'pines' | 'none';
  /** Holds the bill */
  pays: boolean;
}
const HEAD_Y = -1.72;

function pine(pen: Pen, color: string, x: number, y: number, h: number) {
  pen.facet(deep(pen.look, color, 0.4), [x - h * 0.05, y], [x + h * 0.05, y], [x + h * 0.05, y - h * 0.2], [x - h * 0.05, y - h * 0.2]);
  for (const [from, to, w] of [[0.12, 0.56, 0.3], [0.36, 0.78, 0.23], [0.6, 1, 0.16]]) pen.facet(color, [x - h * w, y - h * from], [x, y - h * to], [x + h * w, y - h * from]);
}

function birch(pen: Pen, white: string, dark: string, leaf: string) {
  pen.limb(white, [[0, 0.1], [0.03, -0.4], [-0.03, -0.86]], [0.075, 0.06, 0.03]);
  for (const [x, y, d] of [[-0.03, -0.1, 0.07], [0.02, -0.28, 0.06], [-0.02, -0.46, 0.05]]) pen.line(dark, 0.03, [x, y], [x + d, y + 0.01]);
  for (const [x, y] of [[0.26, -0.62], [-0.28, -0.56]]) pen.limb(white, [[0, -0.36], [x, y]], [0.03, 0.018]);
  for (const [x, y, r] of [[-0.3, -0.66, 0.17], [0.3, -0.7, 0.18], [-0.12, -0.92, 0.2], [0.14, -0.96, 0.18]]) pen.ball(leaf, x, y, r, r * 0.86);
  for (const [x, y] of [[-0.34, -0.7], [0.26, -0.74], [-0.1, -0.98], [0.2, -0.92], [-0.22, -0.6]]) pen.disc(light(pen.look, leaf, 0.35), x, y, 0.035);
}

function mountain(pen: Pen, rock: string, snow: string, x: number, y: number, h: number) {
  const peak: Dot[] = [[x - h * 0.62, y], [x - h * 0.2, y - h * 0.72], [x, y - h], [x + h * 0.26, y - h * 0.6], [x + h * 0.6, y]];
  pen.poly(rock, peak);
  pen.facet(deep(pen.look, rock, 0.25), [x, y - h], [x + h * 0.26, y - h * 0.6], [x + h * 0.6, y], [x + h * 0.08, y], [x + h * 0.1, y - h * 0.5]);
  pen.facet(snow, [x, y - h], [x + h * 0.16, y - h * 0.75], [x + h * 0.05, y - h * 0.64], [x - h * 0.05, y - h * 0.74], [x - h * 0.16, y - h * 0.62], [x - h * 0.2, y - h * 0.72]);
}

function trollBack(pen: Pen, { hair }: Troll) {
  // Hair behind the ears and over the shoulders
  pen.blob(deep(pen.look, hair[0], 0.18), [[0, HEAD_Y - 1.08], [0.7, HEAD_Y - 0.95], [1.16, HEAD_Y - 0.4], [1.14, HEAD_Y + 0.3], [0.8, HEAD_Y + 0.72], [-0.8, HEAD_Y + 0.72], [-1.14, HEAD_Y + 0.3], [-1.16, HEAD_Y - 0.4], [-0.7, HEAD_Y - 0.95]]);
}

function trollBody(pen: Pen, troll: Troll, moss: string) {
  const { look } = pen;
  const { skin, cloth, print, pays } = troll;
  const shade = deep(look, skin, 0.2);
  // Big feet stick out in front
  const belly: Dot[] = [[-0.62, -1.28], [0.62, -1.28], [1.06, -0.86], [1.12, -0.34], [0.86, -0.03], [-0.86, -0.03], [-1.12, -0.34], [-1.06, -0.86]];
  pen.blob(cloth[0], belly);
  pen.clip((c) => traceSmooth(c, belly), () => {
    design(pen, print, -1.2, -1.4, 2.4, 1.5, cloth);
    pen.disc(withAlpha(look.ink, 0.14), 1.1, -0.5, 0.42, 1);
  });
  pen.form('transparent', (c) => traceSmooth(c, belly), pen.rim, deep(look, cloth[0], 0.7));
  for (const s of [-1, 1]) {
    pen.ball(skin, s * 0.64, -0.2, 0.32, 0.27);
    for (const k of [-1, 0, 1]) pen.ball(light(look, skin, 0.12), s * 0.64 + k * 0.17, -0.41 + Math.abs(k) * 0.04, 0.095);
    pen.disc(shade, s * 0.64, -0.14, 0.17, 0.12);
  }
  for (const s of [-1, 1]) {
    const up = pays && s > 0;
    pen.limb(skin, up ? [[s * 0.86, -1.02], [s * 1.18, -0.76], [s * 0.86, -0.72]] : [[s * 0.86, -1.02], [s * 1.12, -0.74], [s * 0.44, -0.66]], [0.17, 0.15, 0.12]);
    if (up) {
      mountain(pen, lerpColor(look.ink, look.pale, 0.55), look.pale, 0.68, -0.76, 0.74);
      pen.ball(skin, 0.68, -0.68, 0.26, 0.11);
      for (const k of [-1, 0, 1]) pen.limb(skin, [[0.68 + k * 0.17, -0.66], [0.68 + k * 0.22, -0.8]], [0.055, 0.045]);
    } else for (const k of [-1, 0, 1]) pen.limb(skin, [[s * 0.44, -0.66], [s * 0.26, -0.68 + k * 0.1]], [0.07, 0.05]);
  }
  pen.ball(moss, -0.94, -1.14, 0.17, 0.09, -0.6);
}

function trollFace(pen: Pen, troll: Troll, moss: string, pineTone: string) {
  const { look } = pen;
  const { skin, hair, mood } = troll;
  const dark = distinct(skin, [look.ink, look.pale], 90);
  const y = HEAD_Y;
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.86, y - 0.2], [s * 1.34, y - 0.36], [s * 1.42, y - 0.1], [s * 1.2, y + 0.18], [s * 0.86, y + 0.22]]);
    pen.disc(deep(look, skin, 0.25), s * 1.14, y - 0.08, 0.14, 0.11, s * -0.3);
  }
  pen.blob(skin, [[0, y - 0.82], [0.68, y - 0.66], [1, y - 0.08], [0.86, y + 0.5], [0.4, y + 0.76], [-0.4, y + 0.76], [-0.86, y + 0.5], [-1, y - 0.08], [-0.68, y - 0.66]]);
  // Mouth, with a tooth
  if (mood === 'ouch') {
    pen.blob(dark, [[-0.34, y + 0.52], [0, y + 0.44], [0.34, y + 0.52], [0, y + 0.66]], 0);
    pen.box(look.pale, -0.12, y + 0.5, 0.11, 0.09, 0.02, 0);
  } else {
    pen.curve(dark, 0.055, [[-0.44, y + 0.48], [-0.2, y + 0.58], [0.2, y + 0.58], [0.44, y + 0.46]]);
    pen.poly(look.pale, [[0.18, y + 0.57], [0.24, y + 0.41], [0.31, y + 0.54]], 0.02);
    if (mood === 'proud') pen.poly(look.pale, [[-0.31, y + 0.54], [-0.24, y + 0.4], [-0.17, y + 0.58]], 0.02);
  }
  for (const s of [-1, 1]) {
    if (mood === 'asleep') pen.arc(dark, 0.055, s * 0.5, y - 0.14, 0.13, 0.15, Math.PI - 0.15);
    else if (mood === 'proud') pen.arc(dark, 0.055, s * 0.5, y - 0.04, 0.13, Math.PI + 0.15, TAU - 0.15);
    else pen.disc(dark, s * 0.5, y - 0.08, 0.075, 0.1);
    pen.limb(hair[1], mood === 'ouch' ? [[s * 0.28, y - 0.36], [s * 0.52, y - 0.32], [s * 0.76, y - 0.18]] : [[s * 0.26, y - 0.24], [s * 0.5, y - 0.36], [s * 0.78, y - 0.24]], [0.05, 0.085, 0.03]);
    pen.disc(lerpColor(skin, near(look, 5, 0.5), 0.4), s * 0.68, y + 0.22, 0.13, 0.09);
  }
  // The nose is a hill, with a wood on it
  const hill: Dot[] = [[-0.12, y - 0.26], [0.12, y - 0.26], [0.24, y + 0.02], [0.42, y + 0.24], [0.24, y + 0.4], [-0.24, y + 0.4], [-0.42, y + 0.24], [-0.24, y + 0.02]];
  pen.blob(light(look, skin, 0.14), hill);
  pen.clip((c) => traceSmooth(c, hill), () => pen.disc(moss, -0.06, y - 0.16, 0.2, 0.2));
  for (const [x, h] of [[-0.08, 0.22], [0.05, 0.28]]) pine(pen, pineTone, x, y - 0.14, h);
  // Parting, and the hair combed to both sides
  for (const s of [-1, 1]) {
    const lock: Dot[] = [[s * -0.04, y - 1.06], [s * 0.55, y - 1.02], [s * 1.06, y - 0.6], [s * 1.18, y - 0.14], [s * 1.0, y - 0.02], [s * 0.82, y - 0.38], [s * 0.42, y - 0.62], [0, y - 0.68]];
    pen.blob(hair[s < 0 ? 0 : 1], lock);
    for (const [k, tone] of [[0.3, hair[2]], [0.62, hair[s < 0 ? 1 : 0]]] as const) pen.curve(tone, 0.08, [[s * 0.04, mix(y - 0.98, y - 0.74, k)], [s * 0.5, mix(y - 0.94, y - 0.64, k)], [s * mix(0.98, 0.86, k), mix(y - 0.56, y - 0.38, k)], [s * 1.06, y - 0.12]]);
  }
}

function comb(pen: Pen, color: string) {
  pen.box(color, -0.22, -0.07, 0.44, 0.09, 0.03, 0.02);
  for (let i = 0; i < 6; i++) pen.line(deep(pen.look, color, 0.25), 0.028, [-0.19 + i * 0.076, 0.03], [-0.19 + i * 0.076, 0.17]);
}

// scheme-mode: semantic — bg tints the evening, foregrounds for hair and clothes, greens for moss
export const trollHairBraiders: PatternGenerator = {
  name: 'troll-hair-braiders',
  displayName: 'Troll Hair Braiders',
  description:
    'Once in a hundred years the trolls have their hair braided: a birch has to come out first, a bird refuses to move, two trolls are braided together and find it practical, and the bill is paid with a mountain.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trollSize = getParam(options, paramDefs, 'trollSize');
    const designs = getParam(options, paramDefs, 'braidDesigns');
    const helpers = getParam(options, paramDefs, 'helpers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.17, 38);
    const [slideX, slideY, first, dyeing] = rolls(forkRand(rand), 4);
    const trollAt = forkPlaces(rand);
    const helpAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.028);
    const { ink, pale, single, night } = look;

    const moss = near(look, 100, night ? 0.4 : 0.5);
    const grass = single ? lerpColor(ink, pale, night ? 0.24 : 0.7) : lerpColor(near(look, 110, night ? 0.3 : 0.62), bg, 0.12);
    const woods = single ? [lerpColor(ink, pale, night ? 0.16 : 0.78), lerpColor(ink, pale, night ? 0.24 : 0.6)] : [lerpColor(near(look, 150, night ? 0.24 : 0.6), night ? bg : pale, 0.3), near(look, 150, night ? 0.26 : 0.38)];
    const sky = single ? (night ? lerpColor(ink, pale, 0.06) : pale) : night ? lerpColor(near(look, 260, 0.2), bg, 0.45) : lerpColor(near(look, 40, 0.88), pale, 0.45);
    const sun = single ? lerpColor(ink, pale, night ? 0.5 : 0.84) : near(look, 34, 0.76);
    const skins = single ? [0.5, 0.64, 0.42].map((k) => lerpColor(ink, pale, k)) : [lerpColor(near(look, 95, 0.6), near(look, 34, 0.6), 0.4), lerpColor(near(look, 210, 0.6), near(look, 60, 0.6), 0.45), lerpColor(near(look, 26, 0.6), near(look, 100, 0.5), 0.3)];
    const wood = near(look, 30, 0.5);

    const [pitch, across] = [3.12, 3.72];
    const offY = halfY / getOversampleScale(options) - 0.34 - slideY * 0.25;
    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let row = Math.floor((-halfY - offY) / pitch) - 1; row * pitch + offY - pitch < halfY; row++) {
      const ground = row * pitch + offY;
      if (ground < -halfY - 0.7) continue;
      const shift = (slideX - 0.5) * across + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      pen.flat(sky, -halfX - 0.2, ground - pitch + 0.5, halfX * 2 + 0.4, pitch);
      // The sun hangs low, between two trolls
      for (let k = from; k <= to; k++) if (wrap(k + row, 2) === 0) {
        const x = (k + 0.5) * across + shift;
        pen.disc(lerpColor(sky, sun, 0.35), x, ground - 1.5, 0.98);
        pen.disc(sun, x, ground - 1.5, 0.74);
      }
      for (const [layer, tone] of woods.entries()) {
        const gap = layer ? 0.42 : 0.3;
        for (let i = Math.floor(-halfX / gap) - 1; i * gap < halfX + gap; i++) {
          const [a, b] = rolls(treeAt(row, i, layer), 2);
          pine(pen, tone, (i + a * 0.5) * gap, ground - 0.3 + layer * 0.12, (layer ? 0.62 : 1.05) + b * 0.5);
        }
      }
      pen.form(grass, (c) => {
        c.moveTo(-halfX - 0.2, ground + 0.7);
        for (let i = 0; i <= 40; i++) {
          const x = mix(-halfX - 0.2, halfX + 0.2, i / 40);
          c.lineTo(x, ground - 0.3 + Math.sin(x * 0.9 + row + slideX * 9) * 0.09);
        }
        c.lineTo(halfX + 0.2, ground + 0.7);
        c.closePath();
      }, 0);
      for (let i = Math.floor(-halfX / 0.5) - 1; i * 0.5 < halfX + 0.5; i++) {
        const [a, b, c] = rolls(treeAt(row, i, 5), 3);
        if (c < 0.6) pen.disc(lerpColor(grass, moss, 0.5), (i + a) * 0.5, ground + 0.1 + b * 0.24, 0.13 + c * 0.1, 0.05);
        else for (const d of [-0.05, 0, 0.05]) pen.line(deep(look, grass, 0.3), 0.022, [(i + a) * 0.5 + d, ground + 0.2 + b * 0.16], [(i + a) * 0.5 + d * 2, ground + 0.08 + b * 0.16]);
      }

      const trolls = new Map<number, Troll>();
      for (let k = from; k <= to + 1; k++) {
        const [a, b, c] = rolls(trollAt(row, k), 3);
        const n = k + row * 2 + Math.floor(first * 12);
        const h = Math.floor(dyeing * pool.length) + k * 2 + row;
        const hue = pool[wrap(h, pool.length)];
        trolls.set(k, {
          skin: skins[Math.floor(a * skins.length)],
          hair: [hue, light(look, hue, 0.34), distinct(hue, [pool[wrap(h + 3, pool.length)], pool[wrap(h + 1, pool.length)], pale], 70)],
          cloth: trio(look, pool, h + 1),
          print: Math.floor(b * 997),
          mood: (['ouch', 'calm', 'proud', 'asleep'] as const)[wrap(n, 4)],
          top: (['birch', 'nest', 'none', 'pines'] as const)[wrap(n, 4)],
          pays: wrap(n, 4) === 2 || c < 0.12,
        });
      }
      const xOf = (k: number) => k * across + shift;
      const z = trollSize;
      for (let k = from; k <= to; k++) if (Math.abs(xOf(k)) < halfX + 1.8) pen.at(xOf(k), ground, z, (p) => trollBack(p, trolls.get(k)!));
      for (let k = from; k <= to; k++) if (Math.abs(xOf(k)) < halfX + 1.8) pen.at(xOf(k), ground, z, (p) => {
        const troll = trolls.get(k)!;
        p.disc(deep(look, grass, 0.25), 0, 0.02, 1.25, 0.13);
        trollBody(p, troll, moss);
        trollFace(p, troll, moss, woods[1]);
        if (troll.top === 'birch') p.at(-0.12, HEAD_Y - 0.98, 0.8, (q) => birch(q, pale, ink, near(look, 85, 0.6)), -0.14);
        if (troll.top === 'pines') for (const [x, h] of [[-0.5, 0.42], [-0.22, 0.56], [0.42, 0.46]]) pine(p, woods[1], x, HEAD_Y - 0.92 + Math.abs(x) * 0.14, h);
        if (troll.top === 'nest') {
          const straw = near(look, 38, 0.5);
          p.at(0.06, HEAD_Y - 1.24, 0.5, (q) => drawBird(q, distinct(sky, [pool[wrap(k, pool.length)], ink, pale], 80), look.single ? pale : near(look, 48, 0.76), near(look, 28, 0.62)));
          p.blob(straw, [[-0.34, HEAD_Y - 1.26], [0.38, HEAD_Y - 1.26], [0.26, HEAD_Y - 0.98], [-0.22, HEAD_Y - 0.98]]);
          for (const d of [-0.2, -0.04, 0.12]) p.line(deep(look, straw, 0.4), 0.025, [d - 0.08, HEAD_Y - 1.2], [d + 0.16, HEAD_Y - 1.06]);
        }
      });

      // Between two heads the hair is either one braid or two
      for (let k = from; k <= to; k++) {
        const [xa, xb] = [xOf(k) + 1.0 * z, xOf(k + 1) - 1.0 * z];
        const mid = (xa + xb) / 2;
        if (xb < -halfX - 1 || xa > halfX + 1) continue;
        const [a, b] = [trolls.get(k)!, trolls.get(k + 1)!];
        const own = helpAt(row, k);
        const [style, r1, r2, r3, tone] = rolls(own, 5);
        const kind = Math.floor(style * 997) % designs;
        const together = wrap(k + row, 2) === 0;
        const yTop = ground + (HEAD_Y + 0.02) * z;
        const half = 0.21;
        const strands = (hair: Troll['hair'], other = hair): string[] => (kind === 1 ? [hair[0], other[1]] : kind === 3 ? [hair[0], other[1], other[0], hair[2]] : [hair[0], other[1], hair[2]]);
        const ribbon = distinct(sky, [pool[Math.floor(tone * pool.length)], ink], 80);
        const bow = (x: number, y: number, turn = 0) => pen.at(x, y, 1, (p) => {
          for (const s of [-1, 1]) p.poly(ribbon, [[0, 0], [s * 0.26, -0.15], [s * 0.26, 0.15]]);
          p.ball(ribbon, 0, 0, 0.08);
        }, turn);
        const rings = (points: readonly Dot[]) => {
          if (kind === 2 || kind === 4) for (const [x, y] of points) {
            pen.ball(single ? pale : near(look, 46, 0.72), x, y, 0.12, kind === 2 ? 0.12 : 0.09);
            pen.disc(ribbon, x, y, 0.05);
          }
        };
        if (together) {
          // A long swing down and up again, through both of them
          const path: Dot[] = [[xa - 0.06, yTop], [xa + 0.22, yTop + 0.22], [mid, yTop + 0.72], [xb - 0.22, yTop + 0.22], [xb + 0.06, yTop]];
          braid(pen, path, half, strands(a.hair, b.hair), 2.6, kind !== 4);
          rings([path[1], path[3]]);
          bow(mid, yTop + 0.78);
        } else for (const [x, s, hair] of [[xa, 1, a.hair], [xb, -1, b.hair]] as const) {
          const path: Dot[] = [[x - s * 0.06, yTop], [x + s * 0.3, yTop + 0.24], [x + s * 0.4, yTop + 0.76], [x + s * 0.24, yTop + 1.2], [x + s * 0.5, ground - 0.1]];
          braid(pen, path, half * 0.92, strands(hair), 2.4, kind !== 4);
          rings([path[1], path[3]]);
          bow(path[4][0], path[4][1] - 0.02, s * 0.5);
        }
        // The small ones do the work
        const size = 0.66;
        const small = (x: number, y: number, pose: Pose, mirror: boolean, extra: Extras = {}, child = false) => {
          const wear = wearOf(look, own, sky, pool);
          const hat = pick(['none', 'bobble', 'scarf', 'cap', 'none'] as const, own());
          pen.at(x, y, size, (p) => drawPerson(p, { ...wear, hat, child }, pose, extra), 0, mirror, 0.026);
        };
        const tool: Extras = { held: [null, (h) => h.at(0.08, -0.06, 0.8, (q) => comb(q, near(look, 44, 0.7)), 1.2)] };
        if (r1 < helpers) {
          // On a ladder at the braid
          const [x, s] = together ? [mid - 0.42, 1] : [mid, r2 < 0.5 ? 1 : -1];
          const top = ground - 0.92;
          for (const d of [-0.12, 0.12]) pen.line(deep(look, wood, 0.2), 0.045, [x + d * 1.2, ground + 0.04], [x + d, top - 0.3]);
          for (let i = 0; i < 6; i++) pen.line(deep(look, wood, 0.2), 0.04, [x - 0.14, ground - 0.1 - i * 0.19], [x + 0.14, ground - 0.1 - i * 0.19]);
          small(x, top + 0.24, { ...REACH, hands: [[0.24, -0.8], [0.27, -0.66]], nod: -0.1 }, s < 0, tool);
        }
        if (r2 < helpers) small(together ? mid + 0.36 : xa - 0.72 * z, together ? ground + 0.1 : ground + 0.14, together ? { ...REACH, hands: [[-0.1, -1.0], [0.1, -1.02]], face: 0, arms: [1, -1], mood: 'laugh' } : { ...PUSH, hands: [[0.22, -0.6], [0.26, -0.5]] }, false, together ? {} : { held: [null, (h) => h.at(0.14, 0.1, 1.5, (q) => comb(q, near(look, 44, 0.7)), 1.3)] });
        if (r3 < helpers) {
          // One on the head of the troll on the left, pulling what is in there
          const troll = a;
          const x = xOf(k) + (troll.top === 'none' ? 0 : 0.62) * z;
          const y = ground + (HEAD_Y - (troll.top === 'none' ? 1.0 : 0.88)) * z;
          if (troll.top === 'birch') small(x, y, { hip: [0.06, -0.42], neck: [0.24, -0.66], hands: [[-0.2, -0.62], [-0.18, -0.54]], feet: [[-0.1, 0], [0.18, 0.02]], face: -1, mood: 'open' }, false);
          else if (troll.top === 'nest') small(x, y, { ...STAND, face: -1, hands: [[-0.2, -0.86], [0.1, -0.5]], mood: 'open' }, false);
          else small(x, y, { ...KNEEL, mood: 'smile' }, r2 < 0.5, tool);
        }
      }
    }
    ctx.restore();
  },
};
