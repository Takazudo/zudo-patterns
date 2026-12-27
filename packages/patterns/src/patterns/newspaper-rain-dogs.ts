import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dogSize', label: 'Dog Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'dotScreen', label: 'Dot Screen', min: 0.7, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'rainLines', label: 'Rain', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Scene ─────────

/** Named tones made from the palette. With a single colour they differ by brightness only. */
function tonesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, alone: number) => (single ? by(alone) : near(look, hue, level));
  return {
    by,
    tone,
    line: lerpColor(ink, near(look, 20, 0.2), 0.3),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    cream: lerpColor(pale, tone(40, 0.86, 0.9), 0.4),
    red: tone(6, 0.46, 0.42),
    gold: tone(44, 0.68, 0.8),
    blue: tone(212, 0.36, 0.26),
    sky: tone(200, 0.68, 0.72),
    green: tone(156, 0.44, 0.5),
    violet: tone(300, 0.42, 0.36),
    orange: tone(20, 0.6, 0.64),
    brown: tone(22, 0.32, 0.3),
    grey: lerpColor(ink, pale, 0.55),
  };
}

/** Moves the origin to the middle of the picture. The pattern restores the canvas at the end. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim: number) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Ornament ─────────

type Box = readonly [x0: number, y0: number, x1: number, y1: number];

// ── Folk ─────────

type Stance = 'stand' | 'wave' | 'carry' | 'cheer' | 'point' | 'walk' | 'run' | 'hold' | 'sit' | 'think';
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.135, -0.42], [0.135, -0.42]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0 },
  wave: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.135, -0.42], [0.24, -1.02]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0, arms: [1, 1] },
  carry: { hip: [0, -0.475], neck: [0.02, -0.78], hands: [[0.22, -0.6], [0.24, -0.62]], feet: [[-0.1, -0.03], [0.1, -0.03]] },
  cheer: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.09, -0.03], [0.09, -0.03]], face: 0, arms: [-1, 1], mood: 'laugh' },
  point: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.1, -0.44], [0.31, -0.84]], feet: [[-0.08, -0.03], [0.08, -0.03]], mood: 'open' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.17, -0.54], [-0.13, -0.5]], feet: [[-0.16, -0.05], [0.16, -0.03]] },
  run: { hip: [0, -0.47], neck: [0.07, -0.77], hands: [[0.27, -0.66], [-0.16, -0.58]], feet: [[-0.27, -0.2], [0.2, -0.05]], mood: 'laugh' },
  hold: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.12, -0.58], [0.12, -0.58]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0, arms: [1, -1] },
  sit: { hip: [-0.06, -0.12], neck: [-0.03, -0.44], hands: [[0.14, -0.22], [0.17, -0.24]], feet: [[0.32, -0.03], [0.38, -0.03]] },
  think: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.09, -0.74]], feet: [[-0.07, -0.03], [0.07, -0.03]], nod: 0.12, mood: 'shut' },
};

interface FolkOptions {
  wear?: Partial<Wear>;
  pose?: Partial<Pose>;
  extra?: Extras;
  mirror?: boolean;
  colors?: readonly string[];
  /** Keep the feet clean of a shadow */
  floating?: boolean;
}
/** One person, `size` tall, with the feet at (x, y) */
function folk(pen: Pen, rand: Rand, behind: string, x: number, y: number, size: number, stance: Stance, { wear, pose, extra, mirror = false, colors, floating = false }: FolkOptions = {}) {
  const { look } = pen;
  const clothes = { ...wearOf(look, rand, behind, colors), ...wear };
  if (!floating) pen.disc(withAlpha(look.ink, 0.18), x, y, size * 0.2, size * 0.035);
  pen.at(x, y, size, (p) => drawPerson(p, clothes, { ...STANCES[stance], ...pose }, extra), 0, mirror, 0.021);
}

// ── Dots ─────────

/** A coarse screen of dots, turned by 45 degrees. `weight` gives the share of a full dot at each place. */
function screen(pen: Pen, color: string, [x0, y0, x1, y1]: Box, step: number, weight: (x: number, y: number) => number) {
  const { ctx, pixel } = pen;
  ctx.beginPath();
  const half = step / 2;
  for (let row = Math.floor(y0 / half); row <= Math.ceil(y1 / half); row++) {
    const y = row * half;
    for (let x = (Math.floor(x0 / step) + (row % 2 ? 0.5 : 0)) * step; x <= x1; x += step) {
      const r = step * 0.62 * Math.sqrt(Math.max(0, Math.min(1, weight(x, y))));
      if (r * pixel < 0.3) continue;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
  }
  ctx.fillStyle = color;
  ctx.fill();
}

// ── Dogs ─────────

type Pelt = 'plain' | 'spots' | 'curls' | 'shag' | 'saddle' | 'mask' | 'bib';
interface Kind {
  length: number;
  leg: number;
  chest: number;
  muzzle: number;
  head: number;
  ear: 'flop' | 'prick' | 'long' | 'tip';
  tail: 'up' | 'curl' | 'stub' | 'long' | 'ball';
  pelt: Pelt;
}
const KINDS: readonly Kind[] = [
  // Dachshund, terrier, dalmatian, poodle, bulldog, shepherd, greyhound, sheepdog, beagle
  { length: 0.94, leg: 0.13, chest: 0.21, muzzle: 0.2, head: 0.125, ear: 'long', tail: 'long', pelt: 'plain' },
  { length: 0.5, leg: 0.25, chest: 0.25, muzzle: 0.17, head: 0.14, ear: 'tip', tail: 'up', pelt: 'saddle' },
  { length: 0.62, leg: 0.31, chest: 0.26, muzzle: 0.17, head: 0.135, ear: 'flop', tail: 'long', pelt: 'spots' },
  { length: 0.5, leg: 0.32, chest: 0.25, muzzle: 0.19, head: 0.12, ear: 'long', tail: 'ball', pelt: 'curls' },
  { length: 0.58, leg: 0.17, chest: 0.31, muzzle: 0.08, head: 0.17, ear: 'tip', tail: 'stub', pelt: 'bib' },
  { length: 0.62, leg: 0.29, chest: 0.28, muzzle: 0.19, head: 0.14, ear: 'prick', tail: 'curl', pelt: 'mask' },
  { length: 0.66, leg: 0.37, chest: 0.23, muzzle: 0.22, head: 0.11, ear: 'flop', tail: 'long', pelt: 'plain' },
  { length: 0.6, leg: 0.24, chest: 0.33, muzzle: 0.12, head: 0.17, ear: 'flop', tail: 'stub', pelt: 'shag' },
  { length: 0.56, leg: 0.24, chest: 0.26, muzzle: 0.15, head: 0.14, ear: 'long', tail: 'up', pelt: 'saddle' },
];
interface Print {
  fur: string;
  black: string;
  coat: string | null;
  trim: string;
  paper: string;
  /** Width of a dot, 0 for the picture in the puddle */
  dots: number;
}

/** Stands on y = 0 and looks to the right, about 0.75 units long */
function dog(pen: Pen, { length, leg, chest, muzzle, head, ear, tail, pelt }: Kind, { fur, black, coat, trim, paper, dots }: Print, gait: number, load: 'paper' | 'umbrella' | 'none') {
  const [x0, x1] = [-length / 2, length / 2];
  const [belly, back] = [-leg, -leg - chest];
  const curly = pelt === 'curls';
  const shade = dots > 0 ? lerpColor(fur, black, 0.3) : fur;
  const foot = (x: number, step: number, color: string, hind: boolean) => {
    const wide = pelt === 'bib' || pelt === 'shag' ? 0.055 : 0.038;
    pen.limb(color, [[x, belly - 0.08], [x + step * 0.4 + (hind ? -0.035 : 0.01), belly * 0.5], [x + step, -0.03]], [hind ? 0.075 : 0.06, wide * 0.85, wide * 0.8]);
    pen.ball(color, x + step + 0.022, -0.026, 0.052, 0.03);
    if (curly) pen.ball(color, x + step * 0.9, -0.1, 0.062);
  };
  foot(x0 + 0.13, gait * 0.07, shade, true);
  foot(x1 - 0.06, -gait * 0.08, shade, false);
  // The tail, which can carry an umbrella
  const root: Dot = [x0 + 0.03, back + 0.07];
  const tip: Dot = tail === 'stub' ? [x0 - 0.07, back + 0.01] : tail === 'curl' ? [x0 + 0.03, back - 0.13] : tail === 'long' ? [x0 - 0.2, back - 0.04] : [x0 - 0.08, back - 0.17];
  pen.limb(fur, tail === 'curl' ? [root, [x0 - 0.12, back - 0.05], [x0 - 0.06, back - 0.17], tip] : [root, [(root[0] + tip[0]) / 2 - 0.03, (root[1] + tip[1]) / 2 + 0.02], tip], tail === 'curl' ? [0.05, 0.06, 0.055, 0.03] : [0.042, 0.032, 0.02]);
  if (tail === 'ball') pen.ball(fur, tip[0], tip[1], 0.075);
  const body: Dot[] = [[x0 + 0.02, back + 0.05], [x0 + length * 0.4, back + 0.02], [x1 - 0.04, back - 0.02], [x1 + 0.07, back + 0.1], [x1 + 0.02, belly + 0.02], [x0 + length * 0.55, belly - (pelt === 'plain' ? 0.05 : 0)], [x0 + 0.1, belly - 0.02], [x0 - 0.03, back + 0.16]];
  const trace = (c: Ctx) => {
    if (pelt === 'shag') {
      const n = 9;
      c.moveTo(x0 - 0.03, back + 0.12);
      c.bezierCurveTo(x0 + 0.02, back - 0.04, x1, back - 0.06, x1 + 0.08, back + 0.1);
      c.lineTo(x1 + 0.08, belly + 0.03);
      for (let i = 1; i <= n; i++) c.quadraticCurveTo(mix(x1 + 0.08, x0 - 0.05, (i - 0.5) / n), belly + 0.15, mix(x1 + 0.08, x0 - 0.05, i / n), belly + 0.03);
      c.closePath();
    } else traceSmooth(c, body);
  };
  pen.form(fur, trace);
  if (curly) for (const [x, y, r] of [[x1 - 0.03, back + 0.09, 0.13], [x0 + 0.08, back + 0.12, 0.1]]) pen.ball(fur, x, y, r);
  const all: Box = [x0 - 0.1, back - 0.1, x1 + 0.15, 0];
  if (dots > 0) pen.clip(trace, () => {
    if (pelt === 'spots') for (let i = 0; i < 11; i++) pen.disc(black, x0 + 0.05 + (i * 0.61 % 1) * length, back + 0.03 + ((i * 0.37) % 1) * chest, 0.026 + (i % 3) * 0.007);
    if (pelt === 'saddle' || pelt === 'mask') pen.blob(black, [[x0 - 0.1, back - 0.1], [x1 - 0.08, back - 0.1], [x1 - 0.12, back + 0.1], [x0 + length * 0.4, back + 0.15], [x0 - 0.05, back + 0.2]], 0);
    screen(pen, black, all, dots, (x, y) => ((y - back) / chest - 0.35) * 0.62 + (x0 - x) * 0.1);
  });
  foot(x0 + 0.06, -gait * 0.08, fur, true);
  foot(x1 - 0.02, gait * 0.09, fur, false);
  if (coat) {
    const cloth: Dot[] = [[x0 + 0.07, back + 0.03], [x0 + length * 0.5, back - 0.01], [x1 - 0.02, back - 0.045], [x1 + 0.03, back + 0.1], [x1 - 0.06, belly - 0.04], [x0 + length * 0.4, belly - 0.045], [x0 + 0.05, belly - 0.06], [x0 + 0.03, back + 0.14]];
    pen.blob(coat, cloth);
    if (dots > 0) {
      pen.clip((c) => traceSmooth(c, cloth), () => {
        screen(pen, paper, all, dots * 1.25, (_, y) => 0.5 - ((y - back) / chest) * 0.62);
        pen.flat(trim, x0, belly - 0.095, length + 0.1, 0.07);
      });
      pen.limb(trim, [[x1 - 0.045, back - 0.05], [x1 + 0.06, back + 0.05]], [0.036, 0.036]);
    }
  }
  if (load === 'umbrella') {
    const [ux, uy] = [x0 + length * 0.52, back - 0.5];
    pen.line(black, 0.022, [ux - 0.02, back + 0.02], [ux, uy]);
    pen.at(ux, uy + 0.2, 1, (p) => umbrella(p, trim, coat ?? paper, black, dots), 0.06);
  }
  // Neck and head
  const [hx, hy] = [x1 + 0.09 + (pelt === 'plain' ? 0.03 : 0), back - head * (pelt === 'bib' ? 0.35 : 0.9)];
  pen.limb(fur, [[x1 - 0.03, back + 0.1], [hx - 0.02, hy + 0.03]], [head * 0.86, head * 0.72]);
  if (coat && dots > 0) pen.limb(trim, [[x1 - 0.07, back + 0.005], [x1 + 0.08, back + 0.08]], [0.03, 0.03]);
  pen.at(hx, hy, head, (p) => {
    const long = muzzle / head;
    const dark = pelt === 'mask' || pelt === 'saddle' ? black : fur;
    const patch = distinct(fur, [black, paper], 90);
    if (ear === 'prick') p.poly(dark, [[-0.6, -0.5], [-0.35, -1.75], [0.25, -0.75]]);
    if (load === 'paper') {
      // The roll goes across the mouth
      p.at(0.62 + long * 0.8, 0.5, 1, (q) => {
        q.box(paper, -0.38, -1.35, 0.76, 2.7, 0.2);
        for (const [y, w] of [[-1.02, 0.5], [-0.74, 0.34], [-0.46, 0.46], [0.5, 0.46], [0.78, 0.3], [1.06, 0.46]]) q.flat(black, -w / 2 - 0.02, y - 0.07, w, 0.13);
        q.ball(paper, 0, 1.33, 0.37, 0.12);
        q.disc(black, 0, 1.34, 0.2, 0.05);
      }, 0.24);
    }
    if (pelt === 'curls') for (const [x, y] of [[-0.55, -0.7], [0.1, -0.95], [-0.2, -1.2]]) p.ball(fur, x, y, 0.55);
    p.blob(fur, [[-0.9, 0.1], [-0.6, -0.78], [0.2, -0.88], [0.72, -0.36], [0.7 + long * 0.75, -0.12], [0.86 + long * 0.72, 0.28], [0.6 + long * 0.4, 0.66], [0, 0.86], [-0.7, 0.72]]);
    if (pelt === 'saddle' && dots > 0) p.blob(black, [[-0.86, -0.2], [-0.5, -0.76], [0.2, -0.84], [0.5, -0.42], [0.1, 0.1], [-0.6, 0.3]], 0);
    if (pelt === 'mask' && dots > 0) p.blob(black, [[-0.6, -0.74], [0.2, -0.84], [0.66, -0.34], [0.16, -0.32], [-0.7, -0.1]], 0);
    if (load === 'paper') p.limb(fur, [[0.2, 0.5], [0.5 + long * 0.62, 0.5]], [0.3, 0.2]);
    p.disc(black, 0.8 + long * 0.74, -0.02, 0.2, 0.17);
    const eyeOn = pelt === 'saddle' && dots > 0 ? paper : patch;
    if (pelt === 'shag') {
      p.blob(fur, [[-0.8, -0.5], [0, -1.1], [0.75, -0.6], [0.66, 0.12], [0.3, -0.06], [0.05, 0.2], [-0.3, 0]]);
      for (const x of [-0.1, 0.3]) p.curve(black, 0.07, [[x - 0.1, -0.76], [x, -0.4], [x, -0.12]]);
    } else {
      p.disc(eyeOn, 0.28, -0.24, 0.12, 0.15);
      if (pelt === 'bib') p.curve(black, 0.09, [[0.12, 0.44], [0.6, 0.4], [0.8, 0.62]]);
      else if (load !== 'paper') p.arc(patch, 0.09, 0.42 + long * 0.4, 0.16, 0.34, 0.5, 1.8);
    }
    if (pelt === 'saddle' && long > 1.15 && dots > 0) p.blob(fur, [[0.8 + long * 0.4, 0.3], [0.7 + long * 0.6, 1.1], [0.5 + long * 0.3, 0.8], [0.3 + long * 0.3, 1.1], [0.3, 0.5]]);
    if (ear === 'flop') p.blob(pelt === 'shag' ? shade : dark, [[-0.35, -0.7], [-0.9, -0.55], [-1.05, 0.2], [-0.62, 0.42], [-0.3, -0.1]]);
    if (ear === 'long') p.blob(dots > 0 ? lerpColor(dark, black, 0.3) : dark, [[-0.3, -0.62], [-0.85, -0.3], [-0.95, 0.75], [-0.5, 1.05], [-0.18, 0.5], [-0.12, -0.2]]);
    if (ear === 'tip') p.poly(dots > 0 ? lerpColor(dark, paper, 0.12) : dark, [[-0.6, -0.55], [-0.5, -1.25], [0.06, -0.92], [-0.02, -0.5], [-0.2, -0.76]]);
  }, load === 'paper' ? -0.1 : 0, false, 0.11);
}

/** The canopy is one unit wide, its lowest edge lies on y = 0 */
function umbrella(pen: Pen, a: string, b: string, black: string, dots: number) {
  const r = 0.42;
  const high = 0.3;
  const dome = (c: Ctx) => {
    c.moveTo(-r, 0);
    c.bezierCurveTo(-r, -high * 1.3, r, -high * 1.3, r, 0);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(r - (i + 0.5) * r * 0.5, -0.075, r - (i + 1) * r * 0.5, 0);
    c.closePath();
  };
  pen.line(black, 0.03, [0, -high], [0, -high - 0.05]);
  pen.form(a, dome);
  pen.clip(dome, () => {
    for (const s of [-1, 1]) pen.form(b, (c) => {
      c.moveTo(0, -high);
      c.quadraticCurveTo(s * r * 0.7, -high, s * r * 0.5, 0.05);
      c.lineTo(0, 0.05);
      c.closePath();
    }, 0);
    pen.form(a, (c) => c.ellipse(0, 0, r * 0.26, high, 0, 0, TAU), 0);
    if (dots > 0) screen(pen, black, [-r, -high, r, 0], dots, (x, y) => 0.1 + x * 0.7 + (y + high) * 0.3);
  });
}

// scheme-mode: semantic — bg tints the paper, black and two of the foregrounds are the inks
export const newspaperRainDogs: PatternGenerator = {
  name: 'newspaper-rain-dogs',
  displayName: 'Newspaper Rain Dogs',
  description:
    'In the rain the news runs off the paper, and the dogs carry it home. A headline is a puddle, a photograph has got wet feet, a terrier has read the sport already, and the boy sells umbrellas.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dogSize = getParam(options, paramDefs, 'dogSize');
    const dots = 0.05 * getParam(options, paramDefs, 'dotScreen');
    const rainLines = getParam(options, paramDefs, 'rainLines');

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 84);
    const [slideX, slideY, firstStory, firstKind, firstInk] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const rainAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.014);
    const [across, down] = [1.12, 1.42];
    const [offX, offY] = [slideX * across, slideY * down];
    const [x0, wide] = [-halfX - 0.1, halfX * 2 + 0.2];

    const black = lerpColor(ink, night ? bg : ink, 0.3);
    const paper = lerpColor(white, cream, 0.3);
    const ground = night ? lerpColor(bg, t.tone(210, 0.3, 0.4), 0.45) : lerpColor(bg, cream, 0.6);
    const inkA = single ? by(night ? 0.62 : 0.5) : t.tone(8, 0.52, 0.5);
    const inkB = single ? by(night ? 0.4 : 0.72) : t.tone(firstInk < 0.5 ? 200 : 170, 0.5, 0.6);
    const pavement = lerpColor(ground, inkB, 0.42);
    const faint = lerpColor(ground, night ? paper : black, 0.17);

    ctx.fillStyle = ground;
    ctx.fillRect(x0, -halfY - 0.1, wide, halfY * 2 + 0.2);
    const firstRow = Math.floor((-halfY - offY) / down) - 1;

    // ── Behind the dogs hangs the page, and its columns run ─────────
    for (let row = firstRow; row * down + offY < halfY + 0.2; row++) {
      const top = row * down + offY;
      const street = top + down - 0.33;
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const x = col * across + shift;
        const own = rolls(cellAt(row, col, 1), 8);
        pen.flat(faint, x - 0.5, top + 0.1, 0.62 + own[0] * 0.36, 0.1);
        for (const k of [0, 1]) for (let i = 0; i < 8; i++) {
          const long = i === 7 ? 0.2 : 0.46 - ((i * 5 + k) % 4) * 0.02;
          pen.flat(faint, x - 0.5 + k * 0.54, top + 0.27 + i * 0.075, long, 0.03);
        }
        // Drops run down from the last lines
        for (const k of [0, 1, 2, 3]) pen.limb(faint, [[x - 0.46 + k * 0.27 + own[k + 1] * 0.1, top + 0.72], [x - 0.46 + k * 0.27 + own[k + 1] * 0.1, top + 0.84 + own[k + 3] * 0.12]], [0.012, 0.022], 0);
      }
      pen.flat(pavement, x0, street, wide, top + down - street);
      screen(pen, lerpColor(pavement, black, 0.5), [x0, street, x0 + wide, top + down], dots * 1.3, (_, y) => ((y - street) / 0.33) * 0.4);
      pen.flat(night ? paper : black, x0, street - 0.012, wide, 0.024);
    }

    // ── Rain ─────────
    const slope = 0.24;
    for (let row = Math.floor((-halfY - offY) / 0.5) - 1; row * 0.5 + offY < halfY + 0.5; row++) {
      for (let col = Math.floor((-halfX - offX) / 0.22) - 1; col * 0.22 + offX < halfX + 0.3; col++) {
        const [there, dx, dy, long, color] = rolls(rainAt(row, col), 5);
        if (there > rainLines) continue;
        const [x, y] = [col * 0.22 + offX + dx * 0.22, row * 0.5 + offY + dy * 0.4];
        const far = 0.14 + long * 0.2;
        pen.line(color < 0.55 ? inkB : night ? paper : black, 0.016, [x, y], [x - far * slope, y + far]);
      }
    }

    for (let row = firstRow; row * down + offY < halfY + 0.2; row++) {
      const street = row * down + offY + down - 0.33;
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const x = col * across + shift;
        const own = rolls(cellAt(row, col), 8);
        const place = col + row * 4 + Math.floor(firstKind * 9);
        const story = wrap(col + row * 3 + Math.floor(firstStory * 10), 10);
        const kind = KINDS[wrap(place, KINDS.length)];
        const left = own[1] < 0.5;
        const colors = wrap(place, 2) ? [inkA, inkB] : [inkB, inkA];
        const print: Print = {
          fur: wrap(place, 3) === 2 ? lerpColor(paper, inkA, 0.45) : wrap(place, 3) === 1 ? lerpColor(paper, black, 0.2) : paper,
          black,
          coat: own[2] < 0.55 ? colors[0] : null,
          trim: colors[1],
          paper,
          dots,
        };
        const feet = street + 0.05;
        const size = 0.92 * dogSize;
        const load = wrap(place, 5) === 1 ? 'umbrella' : 'paper';
        const puddle = (px: number, w: number, draw: (p: Pen) => void) => {
          const outline: Dot[] = [[-w, 0.02], [-w * 0.6, -0.06], [w * 0.1, -0.05], [w * 0.7, -0.07], [w * 1.02, 0.02], [w * 0.75, 0.14], [w * 0.2, 0.17], [-w * 0.55, 0.19], [-w * 0.95, 0.11]].map(([a, b]): Dot => [px + a, feet + 0.05 + b]);
          pen.blob(black, outline, night ? 0.02 : 0);
          pen.clip((c) => traceSmooth(c, outline), () => pen.at(px, feet, 1, draw, 0, false, 0));
        };
        const mirrored: Print = { ...print, fur: lerpColor(black, print.fur, 0.55), coat: print.coat && lerpColor(black, print.coat, 0.72), trim: lerpColor(black, print.trim, 0.72), paper: lerpColor(black, paper, 0.6), dots: 0 };

        if (story === 1) {
          // ── The headline is a puddle ─────────
          puddle(x + 0.02, 0.52, (p) => {
            for (const [y, a, b] of [[0.03, -0.44, 0.4], [0.1, -0.4, 0.44], [0.17, -0.3, 0.1]]) p.curve(paper, 0.036, Array.from({ length: 9 }, (_, i): Dot => [mix(a, b, i / 8), y + (i % 2 ? 0.01 : -0.01)]));
          });
          // The rest of the page above it, soft from the water
          pen.at(x + 0.02, feet - 0.04, 1, (p) => {
            const sheet = (c: Ctx) => {
              c.moveTo(-0.3, -0.86);
              c.lineTo(0.3, -0.9);
              c.bezierCurveTo(0.36, -0.6, 0.26, -0.4, 0.34, -0.12);
              for (let i = 0; i < 5; i++) {
                const a = 0.34 - i * 0.13;
                c.bezierCurveTo(a - 0.01, i % 2 ? 0.02 : 0.1, a - 0.08, i % 2 ? 0.02 : 0.1, a - 0.13, -0.12);
              }
              c.bezierCurveTo(-0.24, -0.4, -0.37, -0.6, -0.3, -0.86);
              c.closePath();
            };
            p.form(paper, sheet);
            p.clip(sheet, () => {
              p.flat(black, -0.24, -0.81, 0.46, 0.085);
              p.flat(colors[0], -0.25, -0.68, 0.24, 0.26);
              screen(p, black, [-0.25, -0.68, -0.01, -0.42], dots, (sx, sy) => 0.75 - Math.hypot(sx + 0.13, sy + 0.55) * 5);
              for (let i = 0; i < 5; i++) p.flat(black, 0.04, -0.67 + i * 0.058, 0.2 - (i % 2) * 0.03, 0.026);
              for (let i = 0; i < 6; i++) p.limb(black, [[-0.22 + i * 0.088, -0.35], [-0.22 + i * 0.09, -0.22 + (i % 3) * 0.07]], [0.026, 0.034], 0);
            });
            for (const s of [-1, 1]) p.ball(colors[1], s * 0.24, -0.84, 0.03);
          });
          continue;
        }
        if (story === 3) {
          // ── The photograph has got wet feet ─────────
          puddle(x, 0.4, (p) => {
            for (const s of [-1, 1]) p.limb(lerpColor(black, paper, 0.55), [[s * 0.09, 0], [s * 0.1, 0.09]], [0.03, 0.03]);
            p.flat(lerpColor(black, paper, 0.55), -0.24, 0.1, 0.48, 0.3);
          });
          pen.at(x, feet, 1, (p) => {
            for (const s of [-1, 1]) {
              p.limb(paper, [[s * 0.09, -0.3], [s * 0.12, -0.14], [s * 0.1, 0]], [0.032, 0.028, 0.024]);
              p.ball(paper, s * 0.13, 0.01, 0.06, 0.028);
              for (const k of [0, 1]) p.blob(inkB, [[s * (0.22 + k * 0.07), -0.1 - k * 0.03], [s * (0.24 + k * 0.07), -0.05 - k * 0.03], [s * (0.2 + k * 0.07), -0.05 - k * 0.03]], 0);
            }
            for (const s of [-1, 1]) p.limb(paper, [[s * 0.27, -0.62], [s * 0.38, -0.52], [s * 0.36, -0.7]], [0.026, 0.024, 0.03]);
            p.box(paper, -0.28, -0.98, 0.56, 0.7, 0.02);
            p.flat(colors[0], -0.23, -0.93, 0.46, 0.53);
            // On it a dog with a hat, very serious
            p.clip((c) => c.rect(-0.23, -0.93, 0.46, 0.53), () => {
              screen(p, black, [-0.23, -0.93, 0.23, -0.4], dots, (sx, sy) => 0.1 + Math.hypot(sx, sy + 0.62) * 1.5);
              p.blob(black, [[-0.2, -0.38], [-0.13, -0.5], [0.13, -0.5], [0.2, -0.38]]);
              p.facet(paper, [-0.06, -0.5], [0.06, -0.5], [0, -0.4]);
              for (const s of [-1, 1]) p.blob(lerpColor(paper, black, 0.55), [[s * 0.09, -0.76], [s * 0.17, -0.7], [s * 0.17, -0.56], [s * 0.1, -0.56]]);
              p.ball(paper, 0, -0.65, 0.115, 0.125);
              p.disc(black, 0, -0.62, 0.03, 0.022);
              for (const s of [-1, 1]) p.disc(black, s * 0.045, -0.68, 0.013, 0.016);
              p.line(black, 0.012, [-0.04, -0.56], [0.04, -0.56]);
              p.box(black, -0.08, -0.89, 0.16, 0.13, 0.02, 0);
              p.box(black, -0.14, -0.775, 0.28, 0.03, 0.01, 0);
            });
          }, 0, left);
          continue;
        }
        if (story === 5) {
          // ── The boy sells umbrellas ─────────
          puddle(x + 0.04, 0.3, (p) => {
            for (const s of [-1, 1]) p.limb(lerpColor(black, colors[1], 0.7), [[s * 0.06, 0], [s * 0.06, 0.2]], [0.04, 0.04]);
          });
          const skin = lerpColor(paper, inkA, 0.3);
          folk(pen, folkAt(row, col), ground, x + 0.04, feet + 0.02, 0.96 * dogSize, 'hold', {
            mirror: left,
            floating: true,
            pose: { hands: [[-0.13, -0.46], [0.16, -0.72]], arms: [1, -1], mood: 'laugh' },
            wear: { skin, hair: black, top: colors[0], low: black, trim: paper, shoe: distinct(ground, [colors[1], black], 60), hat: 'cap', hatColor: colors[1], style: 0, cloth: 1, legs: 'trousers', sleeve: 0.95, build: 1, child: true },
            extra: { held: [(h) => {
              // Rolled up ones under the arm
              for (const k of [0, 1, 2]) {
                h.limb([inkA, paper, inkB][k], [[-0.12 + k * 0.05, 0.16], [-0.05 + k * 0.05, -0.2]], [0.012, 0.036]);
                h.line(black, 0.016, [-0.05 + k * 0.05, -0.2], [-0.035 + k * 0.05, -0.28]);
              }
            }, (h) => {
              h.line(black, 0.02, [0, 0.05], [0, -0.42]);
              h.at(-0.05, -0.36, 0.95, (q) => umbrella(q, colors[1], paper, black, dots));
            }] },
          });
          continue;
        }
        if (story === 6) {
          // ── The terrier has read the sport already ─────────
          puddle(x, 0.36, (p) => p.flat(lerpColor(black, colors[1], 0.7), -0.2, 0.03, 0.4, 0.3));
          pen.at(x, feet, size, (p) => {
            p.box(colors[1], -0.24, -0.26, 0.4, 0.27, 0.02);
            screen(p, black, [-0.23, -0.25, 0.15, 0], dots, (_, sy) => (sy + 0.3) * 1.2);
            p.limb(paper, [[-0.24, -0.3], [-0.38, -0.36], [-0.4, -0.5]], [0.04, 0.03, 0.022]);
            const body: Dot[] = [[-0.12, -0.66], [0.04, -0.66], [0.13, -0.46], [0.12, -0.27], [-0.22, -0.27], [-0.24, -0.45]];
            p.blob(paper, body);
            p.clip((c) => traceSmooth(c, body), () => {
              p.blob(black, [[-0.3, -0.7], [-0.08, -0.7], [-0.1, -0.44], [-0.3, -0.3]], 0);
              screen(p, black, [-0.3, -0.7, 0.2, -0.25], dots, (sx) => 0.2 - sx);
            });
            p.limb(paper, [[0.02, -0.3], [0.2, -0.3], [0.24, -0.1]], [0.06, 0.05, 0.036]);
            p.ball(paper, 0.28, -0.07, 0.06, 0.03);
            p.at(-0.02, -0.77, 0.15, (h) => {
              h.blob(paper, [[-0.9, 0.1], [-0.6, -0.8], [0.2, -0.88], [0.74, -0.36], [1.5, -0.1], [1.6, 0.3], [1.4, 1], [0.9, 0.8], [0.5, 1.05], [0, 0.86], [-0.7, 0.72]]);
              h.blob(black, [[-0.86, -0.2], [-0.5, -0.76], [0.2, -0.84], [0.5, -0.42], [0.1, 0.1], [-0.6, 0.3]], 0);
              h.disc(black, 1.52, -0.02, 0.2, 0.17);
              h.arc(paper, 0.1, 0.24, -0.26, 0.17, 0.2, Math.PI - 0.2);
              h.poly(lerpColor(black, paper, 0.12), [[-0.6, -0.55], [-0.5, -1.3], [0.06, -0.94], [-0.02, -0.5], [-0.2, -0.76]]);
            }, 0.12, false, 0.11);
            // The page with the ball
            p.poly(paper, [[0.18, -0.72], [0.42, -0.79], [0.66, -0.74], [0.66, -0.28], [0.42, -0.33], [0.18, -0.26]]);
            p.line(black, 0.012, [0.42, -0.79], [0.42, -0.33]);
            p.facet(colors[0], [0.45, -0.75], [0.63, -0.71], [0.63, -0.5], [0.45, -0.53]);
            p.disc(paper, 0.54, -0.62, 0.066);
            p.facet(black, ...Array.from({ length: 5 }, (_, i) => polar(0.03, (i * TAU) / 5 - Math.PI / 2, 0.54, -0.62)));
            p.flat(black, 0.215, -0.69, 0.17, 0.045);
            for (let i = 0; i < 4; i++) {
              p.flat(black, 0.215, -0.6 + i * 0.066, 0.17 - (i % 2) * 0.04, 0.024);
              if (i < 2) p.flat(black, 0.46, -0.47 + i * 0.06, 0.16, 0.024);
            }
            p.limb(paper, [[0.02, -0.52], [0.12, -0.42], [0.22, -0.46]], [0.05, 0.042, 0.042]);
          }, 0, left);
          continue;
        }
        const gait = own[3] < 0.5 ? 1 : 0.5;
        puddle(x + (left ? -0.05 : 0.05), 0.42, (p) => p.at(left ? 0.05 : -0.05, 0.02, size, (q) => {
          q.ctx.scale(1, -0.5);
          dog(q, kind, mirrored, gait, load);
        }, 0, left, 0));
        pen.at(x, feet, size, (p) => dog(p, kind, print, gait, load), 0, left, 0.018);
        const drop = night ? paper : black;
        for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(drop, 0.014, [x + s * (0.44 + k * 0.05), feet - 0.02 - k * 0.02], [x + s * (0.47 + k * 0.07), feet - 0.08 - k * 0.03]);
      }
    }
    ctx.restore();
  },
};
