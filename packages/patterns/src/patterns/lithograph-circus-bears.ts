import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bearSize', label: 'Bear Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'misprint', label: 'Misprint', min: 0.2, max: 2, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'show', label: 'Show', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Printing ─────────

/** Every ink has its own small slip, in the direction of the page */
class Press {
  private readonly known = new Map<string, Dot>();
  constructor(
    readonly paper: string,
    readonly slips: readonly Dot[],
  ) {}
  slip(color: string): Dot {
    const old = this.known.get(color);
    if (old) return old;
    const { h, s, l } = rgbToHsl(...hexToRgb(color));
    const found = this.slips[s < 14 ? (l > 60 ? 0 : 1) : 2 + (Math.floor((h + 20) / 60) % 6)];
    this.known.set(color, found);
    return found;
  }
}

/** Prints flat inks beside their lines: the paper shows on one side, the ink runs over on the other. */
class Litho extends Pen {
  constructor(
    ctx: Ctx,
    look: Look,
    pixel: number,
    rim: number,
    readonly press: Press,
    /** From the page to this plane */
    readonly back: readonly [number, number, number, number] = [1, 0, 0, 1],
  ) {
    super(ctx, look, pixel, rim);
  }
  override at(x: number, y: number, size: number, draw: (pen: Litho) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, back } = this;
    const [cos, sin] = [Math.cos(turn) / size, Math.sin(turn) / size];
    const way = mirror ? -1 : 1;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Litho(ctx, this.look, this.pixel * size, rim, this.press, [
      (back[0] * cos + back[2] * sin) * way,
      (back[1] * cos + back[3] * sin) * way,
      back[2] * cos - back[0] * sin,
      back[3] * cos - back[1] * sin,
    ]));
    ctx.restore();
  }
  override form(color: string, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, press, back } = this;
    const [sx, sy] = press.slip(color);
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 1.24, 2 / pixel);
      ctx.strokeStyle = edge ?? look.ink;
      ctx.stroke();
      ctx.fillStyle = press.paper;
      ctx.fill();
    }
    ctx.save();
    ctx.globalCompositeOperation = rim > 0 ? 'multiply' : 'source-over';
    ctx.translate(sx * back[0] + sy * back[1], sx * back[2] + sy * back[3]);
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
  /** Crayon on stone: grains that get closer where `dark` rises to 1. They never get finer than a pixel and a half. */
  crayon(color: string, [x0, y0, x1, y1]: readonly [number, number, number, number], dark: (u: number, v: number) => number, size = 0.0085, salt = 0) {
    const { ctx, pixel } = this;
    const grain = Math.max(size, 1.5 / pixel);
    const step = grain * 1.55;
    const [nx, ny] = [Math.ceil((x1 - x0) / step), Math.ceil((y1 - y0) / step)];
    if (nx * ny < 12 || nx * ny > 60000) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    let noise = 7 + nx * 31 + ny + wrap(salt, 9999) * 1013;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      noise = (noise * 16807) % 2147483647;
      if ((noise % 1000) / 1000 < dark(i / nx, j / ny)) ctx.rect(x0 + (i + ((noise >> 10) % 10) * 0.07) * step, y0 + (j + ((noise >> 14) % 10) * 0.07) * step, grain, grain);
    }
    ctx.fill();
  }
}

// ── Bears stand on y = 0 and are about four fifths of a unit tall ─────────

interface Fur {
  coat: string;
  muzzle: string;
  dark: string;
  line: string;
}
type Face = 'calm' | 'happy' | 'strain' | 'visitor';

interface BearPose {
  hip: Dot;
  neck: Dot;
  /** The far one first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  nod?: number;
  face?: Face;
}

function bearHead(pen: Litho, fur: Fur, face: Face) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.ball(fur.coat, s * 0.74, -0.7, 0.36);
    pen.disc(fur.muzzle, s * 0.74, -0.68, 0.18);
  }
  const skull: Dot[] = [[0, -0.98], [0.66, -0.8], [1, -0.12], [0.86, 0.56], [0, 0.9], [-0.86, 0.56], [-1, -0.12], [-0.66, -0.8]];
  pen.blob(fur.coat, skull);
  pen.clip((c) => traceSmooth(c, skull), () => pen.crayon(fur.dark, [-1, -1, 1, 0.9], (u, v) => (u + v - 0.9) * 0.7, 0.055));
  pen.ball(fur.muzzle, 0, 0.36, 0.5, 0.4);
  pen.blob(look.ink, [[-0.2, 0.08], [0, 0.02], [0.2, 0.08], [0.09, 0.26], [-0.09, 0.26]], 0);
  const lip = distinct(fur.muzzle, [look.ink, look.pale], 90);
  if (face === 'happy') pen.form(lip, (c) => {
    c.moveTo(-0.26, 0.38);
    c.quadraticCurveTo(0, 0.46, 0.26, 0.38);
    c.quadraticCurveTo(0, 0.84, -0.26, 0.38);
  }, 0);
  else if (face === 'strain') pen.curve(lip, 0.08, [[-0.24, 0.52], [-0.12, 0.44], [0, 0.52], [0.12, 0.44], [0.24, 0.52]]);
  else pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  const eye = distinct(fur.coat, [look.ink, look.pale], 95);
  for (const s of [-1, 1]) {
    if (face === 'strain') pen.line(eye, 0.1, [s * 0.52, -0.22], [s * 0.28, -0.12], [s * 0.52, -0.04]);
    else if (face === 'happy') pen.arc(eye, 0.1, s * 0.42, -0.06, 0.15, Math.PI * 1.1, Math.PI * 1.9);
    else pen.disc(eye, s * 0.4, -0.1, face === 'visitor' ? 0.13 : 0.1, face === 'visitor' ? 0.15 : 0.12);
    if (face === 'visitor') pen.line(eye, 0.08, [s * 0.22, -0.4], [s * 0.58, -0.46]);
  }
}

interface BearExtras {
  /** Painted on the body, clipped; the plane has its origin at the neck and the hip at y = 1 */
  dress?: (pen: Litho) => void;
  hat?: (pen: Litho) => void;
  /** Between the body and the near arm */
  front?: () => void;
  size?: number;
}

function bear(pen: Litho, fur: Fur, pose: BearPose, { dress, hat, front, size = 0.142 }: BearExtras = {}) {
  const { look } = pen;
  const { hip, neck, hands, feet, nod = 0, face = 'calm' } = pose;
  const arms = pose.arms ?? [1, -1];
  const legs = pose.legs ?? [1, -1];
  const shade = lerpColor(fur.coat, look.ink, 0.22);
  const paw = (x: number, y: number, r: number, color: string) => {
    pen.ball(color, x, y, r, r * 0.92);
    if (pen.pixel * r > 8) for (const k of [-0.45, 0, 0.45]) pen.line(look.ink, 0.007, [x + k * r, y + r * 0.35], [x + k * r * 1.1, y + r * 0.8]);
  };
  const arm = (i: 0 | 1) => {
    const start: Dot = [neck[0] + (i ? 1 : -1) * 0.115, neck[1] + 0.05];
    const color = i ? fur.coat : shade;
    pen.limb(color, [start, elbow(start, hands[i], 0.17, 0.16, arms[i]), hands[i]], [0.07, 0.056, 0.05]);
    paw(hands[i][0], hands[i][1], 0.057, color);
  };
  const leg = (i: 0 | 1) => {
    const start: Dot = [hip[0] + (i ? 1 : -1) * 0.075, hip[1] + 0.02];
    const color = i ? fur.coat : shade;
    pen.limb(color, [start, elbow(start, feet[i], 0.15, 0.14, legs[i]), feet[i]], [0.092, 0.074, 0.058]);
    pen.ball(color, feet[i][0] + (i ? 0.025 : -0.025), feet[i][1] - 0.012, 0.078, 0.046);
  };
  arm(0);
  leg(0);
  leg(1);
  const axis = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]);
  const long = Math.hypot(hip[0] - neck[0], hip[1] - neck[1]);
  pen.at(neck[0], neck[1], long, (body) => {
    const w = 0.142 / long;
    const shape: Dot[] = [[0, -0.12], [w * 0.86, 0.1], [w * 1.12, 0.6], [w * 1.12, 1.05], [w * 0.6, 1.38], [0, 1.44], [-w * 0.6, 1.38], [-w * 1.12, 1.05], [-w * 1.12, 0.6], [-w * 0.86, 0.1]];
    const trace = (c: Ctx) => traceSmooth(c, shape);
    body.form(fur.coat, trace);
    body.clip(trace, () => {
      body.disc(fur.muzzle, 0, 0.8, w * 0.66, 0.5);
      dress?.(body);
      body.crayon(fur.dark, [-w * 1.2, -0.1, w * 1.2, 1.45], (u, v) => (u * 1.1 + v * 0.7 - 0.86) * 0.75, 0.008 / long);
    });
    body.stroke(look.ink, 0.013 / long, trace);
  }, axis, false, 0.02 / long);
  pen.at(neck[0] + Math.sin(axis) * 0.11, neck[1] - Math.cos(axis) * 0.11, size, (head) => {
    bearHead(head, fur, face);
    hat?.(head);
  }, axis * 0.6 + nod, false, 0.12);
  front?.();
  arm(1);
}

// ── Costumes and things ─────────

interface Ring {
  look: Look;
  /** Strong inks: red, blue, yellow, green */
  inks: readonly string[];
  paper: string;
}

const star = (c: Ctx, x: number, y: number, r: number, turn = 0, points = 5) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * 0.46 : r, turn - Math.PI / 2 + (i / points) * Math.PI, x, y));
  c.closePath();
};
const DRESSES: readonly ((pen: Litho, a: string, b: string) => void)[] = [
  (pen, a, b) => { // Striped leotard
    pen.flat(a, -2, 0.35, 4, 0.9);
    for (let i = -3; i <= 3; i++) pen.flat(b, i * 0.24 - 0.06, 0.35, 0.12, 0.9);
    for (const s of [-1, 1]) pen.line(a, 0.14, [s * 0.34, 0.4], [s * 0.42, -0.2]);
  },
  (pen, a, b) => { // Waistcoat
    for (const s of [-1, 1]) pen.facet(a, [s * 0.12, 0.12], [s * 1, -0.2], [s * 1, 1.16], [s * 0.14, 0.94]);
    for (const y of [0.45, 0.66, 0.86]) pen.disc(b, 0.2, y, 0.045);
  },
  (pen, a, b) => { // Stars on trousers
    pen.flat(a, -2, 0.66, 4, 1);
    for (const [x, y] of [[-0.38, 0.9], [0, 1.08], [0.4, 0.86]]) pen.form(b, (c) => star(c, x, y, 0.15), 0);
    pen.line(b, 0.08, [-1, 0.68], [1, 0.68]);
  },
  (pen, a, b) => { // Diamonds
    pen.flat(a, -2, 0.1, 4, 1.05);
    for (let j = 0; j < 4; j++) for (let i = -2; i <= 2; i++) {
      const [x, y] = [(i + (j % 2) * 0.5) * 0.34, 0.2 + j * 0.27];
      pen.facet(b, [x, y - 0.26], [x + 0.16, y], [x, y + 0.26], [x - 0.16, y]);
    }
  },
];
type Topper = (pen: Litho, a: string, b: string) => void;
const HATS: readonly Topper[] = [
  (pen, a, b) => { // Cone
    pen.poly(a, [[-0.5, -0.82], [0.06, -2.1], [0.56, -0.8]]);
    for (const [x, y] of [[-0.1, -1.1], [0.2, -1.32], [0.02, -1.58]]) pen.disc(b, x, y, 0.1);
    pen.ball(b, 0.06, -2.1, 0.2);
  },
  (pen, a, b) => { // Fez
    pen.poly(a, [[-0.44, -0.8], [-0.34, -1.4], [0.34, -1.4], [0.44, -0.8]]);
    pen.line(b, 0.09, [0, -1.4], [0.5, -1.26], [0.54, -0.96]);
  },
  (pen, a, b) => { // Bow
    for (const s of [-1, 1]) pen.poly(a, [[0.4, -0.96], [0.4 + s * 0.5, -1.34], [0.4 + s * 0.5, -0.6]]);
    pen.ball(b, 0.4, -0.96, 0.16);
  },
  (pen, a, b) => { // Small top hat
    pen.box(a, -0.42, -1.72, 0.84, 0.88);
    pen.box(a, -0.72, -0.98, 1.44, 0.18, 0.08);
    pen.flat(b, -0.4, -1.18, 0.8, 0.18);
  },
];

function hive(pen: Litho, { inks, look }: Ring, x: number, y: number, r: number, turn: number) {
  pen.at(x, y, r, (h) => {
    for (const [w, k] of [[0.5, -0.78], [0.82, -0.4], [0.98, 0], [0.9, 0.4], [0.6, 0.76]]) h.box(inks[2], -w, k - 0.22, w * 2, 0.44, 0.22);
    h.disc(look.ink, 0, 0.36, 0.2, 0.26);
  }, turn, false, 0.12);
}
function bee(pen: Litho, { inks, look, paper }: Ring, x: number, y: number, r: number) {
  pen.at(x, y, r, (b) => {
    b.ball(paper, -0.1, -0.7, 0.36, 0.6, -0.4);
    b.ball(inks[2], 0, 0, 1, 0.68);
    for (const k of [-0.25, 0.25]) b.line(look.ink, 0.24, [k, -0.5], [k, 0.5]);
  }, 0.2, false, 0.2);
}
function ball(pen: Litho, { inks, paper }: Ring, x: number, y: number, r: number, turn: number, k: number) {
  pen.at(x, y, r, (b) => {
    b.ball(paper, 0, 0, 1);
    b.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
      for (const a of [0, 1, 2]) b.form(inks[(k + a) % inks.length], (c) => {
        c.moveTo(0, 0);
        c.arc(0, 0, 1.2, (a / 3) * TAU, (a / 3) * TAU + 1.05);
        c.closePath();
      }, 0);
      b.disc(inks[(k + 1) % inks.length], 0, 0, 0.26);
      b.crayon(inks[1], [-1, -1, 1, 1], (u, v) => (u + v - 1.1) * 0.6, 0.045);
    });
    b.stroke(b.look.ink, 0.07, (c) => c.arc(0, 0, 1, 0, TAU));
  }, turn, false, 0.07);
}
function wheel(pen: Litho, { inks, look, paper }: Ring, x: number, y: number, r: number) {
  pen.ball(inks[0], x, y, r);
  pen.disc(paper, x, y, r * 0.72);
  for (let i = 0; i < 8; i++) pen.line(look.ink, 0.006, [x, y], polar(r * 0.74, (i / 8) * TAU, x, y));
  pen.disc(look.ink, x, y, r * 0.16);
}

type Act = (pen: Litho, fur: Fur, ring: Ring, dress: (pen: Litho) => void, hat: (pen: Litho) => void, person: (pen: Litho, pose: Pose) => void) => void;
const ACTS: readonly Act[] = [
  // Rides a very small wheel
  (pen, fur, ring, dress, hat) => {
    wheel(pen, ring, 0, -0.075, 0.075);
    pen.line(ring.look.ink, 0.022, [0, -0.075], [0, -0.25]);
    bear(pen, fur, { hip: [0, -0.38], neck: [0.02, -0.62], hands: [[-0.36, -0.72], [0.38, -0.66]], feet: [[-0.1, -0.1], [0.1, -0.06]], arms: [-1, 1], legs: [-1, 1], nod: 0.12, face: 'happy' }, { dress, hat });
  },
  // Juggles beehives
  (pen, fur, ring, dress, hat) => {
    bear(pen, fur, { hip: [0, -0.24], neck: [0, -0.46], hands: [[-0.3, -0.56], [0.3, -0.52]], feet: [[-0.13, -0.03], [0.13, -0.03]], arms: [-1, 1], nod: -0.1 }, { dress, hat });
    for (const [x, y, t] of [[-0.31, -0.68, -0.3], [-0.26, -0.9, 0.4], [0.08, -1, -0.2], [0.36, -0.82, 0.5]]) hive(pen, ring, x, y, 0.082, t);
    for (const [x, y] of [[-0.42, -0.8], [-0.08, -0.86], [0.24, -0.98], [0.47, -0.68], [0.16, -0.78]]) bee(pen, ring, x, y, 0.024);
  },
  // Lifts the ring master
  (pen, fur, ring, dress, _, person) => {
    pen.at(0.02, -0.86, 0.52, (p) => person(p, { hip: [-0.06, 0], neck: [0.26, -0.05], hands: [[0.5, -0.2], [0.44, 0.14]], feet: [[-0.5, -0.1], [-0.52, 0.03]], legs: [1, 1], nod: -1.1, mood: 'open' }));
    bear(pen, fur, { hip: [0, -0.24], neck: [0, -0.47], hands: [[-0.2, -0.79], [0.22, -0.79]], feet: [[-0.17, -0.03], [0.17, -0.03]], arms: [-1, 1], legs: [-1, 1], face: 'strain' }, { dress });
  },
  // Drums and looks at the visitor
  (pen, fur, ring, dress, hat) => {
    bear(pen, fur, { hip: [0, -0.24], neck: [0, -0.48], hands: [[-0.34, -0.5], [0.34, -0.42]], feet: [[-0.14, -0.03], [0.14, -0.03]], arms: [-1, 1], face: 'visitor' }, {
      dress, hat, size: 0.158,
      front: () => {
        pen.ball(ring.inks[0], 0, -0.24, 0.215);
        for (let i = 0; i < 12; i++) pen.disc(ring.inks[2], ...polar(0.196, (i / 12) * TAU, 0, -0.24), 0.013);
        pen.ball(ring.paper, 0, -0.24, 0.17);
        pen.form(ring.inks[1], (c) => star(c, 0, -0.24, 0.115), 0);
        pen.clip((c) => c.arc(0, -0.24, 0.17, 0, TAU), () => pen.crayon(ring.inks[1], [-0.17, -0.41, 0.17, -0.07], (u, v) => (u + v - 1.1) * 0.5));
        for (const [x, y, x2, y2] of [[-0.36, -0.54, -0.2, -0.38], [0.36, -0.46, 0.22, -0.3]]) {
          pen.line(ring.look.ink, 0.018, [x, y], [x2, y2]);
          pen.ball(ring.inks[2], x2, y2, 0.036);
        }
      },
    });
  },
  // On a ball, with a parasol
  (pen, fur, ring, dress, hat) => {
    ball(pen, ring, 0, -0.17, 0.17, 0.4, 0);
    bear(pen, fur, { hip: [0.0, -0.53], neck: [-0.03, -0.72], hands: [[-0.34, -0.7], [0.3, -0.84]], feet: [[-0.1, -0.34], [0.09, -0.34]], arms: [-1, 1], legs: [-1, 1], nod: -0.1, face: 'happy' }, { dress, hat, size: 0.13 });
    pen.at(0.33, -0.86, 0.21, (p) => {
      p.line(ring.look.ink, 0.07, [-0.1, 0.4], [0, -0.7]);
      p.form(ring.inks[0], (c) => {
        c.moveTo(-1, -0.3);
        c.bezierCurveTo(-0.8, -1.2, 0.8, -1.2, 1, -0.3);
        c.quadraticCurveTo(0.66, -0.5, 0.34, -0.3);
        c.quadraticCurveTo(0, -0.5, -0.34, -0.3);
        c.quadraticCurveTo(-0.66, -0.5, -1, -0.3);
      });
      p.facet(ring.paper, [0, -0.96], [0.32, -0.36], [0, -0.42], [-0.32, -0.36]);
    }, 0.18, false, 0.07);
  },
  // Jumps through a hoop of stars
  (pen, fur, ring, dress, hat) => {
    const hoop = (from: number, to: number) => {
      pen.stroke(ring.look.ink, 0.062, (c) => c.ellipse(0.1, -0.44, 0.24, 0.4, 0, from, to));
      pen.stroke(ring.inks[2], 0.044, (c) => c.ellipse(0.1, -0.44, 0.24, 0.4, 0, from, to));
    };
    hoop(Math.PI * 0.5, Math.PI * 1.5);
    bear(pen, fur, { hip: [-0.16, -0.4], neck: [0.1, -0.5], hands: [[0.32, -0.7], [0.4, -0.5]], feet: [[-0.42, -0.34], [-0.4, -0.2]], arms: [1, 1], legs: [1, 1], nod: -0.5, face: 'happy' }, { dress, hat, size: 0.135 });
    hoop(-Math.PI * 0.5, Math.PI * 0.5);
    for (let i = 0; i < 7; i++) {
      const a = -1.9 + i * 0.6;
      pen.form(ring.inks[i % 2 ? 0 : 1], (c) => star(c, 0.1 + Math.cos(a) * 0.32, -0.44 + Math.sin(a) * 0.48, 0.05, i), 0.012);
    }
  },
  // Dances in a wide skirt
  (pen, fur, ring, dress, hat) => {
    bear(pen, fur, { hip: [0, -0.32], neck: [0.03, -0.54], hands: [[-0.2, -0.88], [0.26, -0.86]], feet: [[-0.02, -0.03], [0.32, -0.16]], arms: [-1, 1], legs: [1, -1], nod: 0.14, face: 'happy' }, {
      dress, hat,
      front: () => {
        for (const [w, y, k] of [[0.34, -0.2, 0], [0.27, -0.27, 2]]) pen.form(ring.inks[k], (c) => {
          c.moveTo(-0.13, -0.4);
          c.quadraticCurveTo(-w * 0.8, -0.36, -w, y);
          for (let i = 0; i < 8; i++) c.quadraticCurveTo(-w + (i + 0.5) * w * 0.25, y + 0.07, -w + (i + 1) * w * 0.25, y - (i === 7 ? 0 : 0.005));
          c.quadraticCurveTo(w * 0.8, -0.36, 0.13, -0.4);
          c.closePath();
        });
      },
    });
  },
  // Three cubs in a tower
  (pen, fur, ring, dress, hat) => {
    const cub = (y: number, k: number) => pen.at((k % 2 ? 0.02 : -0.01), y, 0.58, (p) => {
      bear(p, k % 2 ? { ...fur, coat: lerpColor(fur.coat, ring.paper, 0.28) } : fur, k === 2
        ? { hip: [0, -0.24], neck: [0, -0.44], hands: [[-0.34, -0.66], [0.34, -0.66]], feet: [[-0.13, -0.03], [0.13, -0.03]], arms: [-1, 1], face: 'happy' }
        : { hip: [0, -0.24], neck: [0, -0.42], hands: [[-0.25, -0.24], [0.25, -0.24]], feet: [[-0.16, -0.03], [0.16, -0.03]], face: k ? 'calm' : 'strain' }, { dress, ...(k === 2 ? { hat } : {}), size: 0.17 });
    }, 0, false, 0.032);
    cub(0, 0);
    cub(-0.35, 1);
    cub(-0.7, 2);
  },
  // Lifts weights with one paw
  (pen, fur, ring, dress) => {
    pen.line(ring.look.ink, 0.034, [-0.34, -0.86], [0.42, -0.94]);
    bear(pen, fur, { hip: [0, -0.24], neck: [-0.02, -0.47], hands: [[-0.22, -0.3], [0.05, -0.88]], feet: [[-0.17, -0.03], [0.19, -0.03]], arms: [1, 1], legs: [-1, 1], nod: -0.12, face: 'visitor' }, { dress });
    for (const [x, y, k] of [[-0.35, -0.86, 1], [0.44, -0.94, 1]]) {
      pen.ball(ring.inks[k], x, y, 0.105);
      pen.clip((c) => c.arc(x, y, 0.105, 0, TAU), () => pen.crayon(ring.paper, [x - 0.1, y - 0.1, x + 0.1, y + 0.1], (u, v) => (0.8 - u - v) * 0.8));
    }
  },
];

// scheme-mode: semantic — bg or the darkest ink for the tent, foregrounds for the inks, the lightest tone for the paper
export const lithographCircusBears: PatternGenerator = {
  name: 'lithograph-circus-bears',
  displayName: 'Lithograph Circus Bears',
  description:
    'An old circus print pulled in a hurry, with crayon grain and inks that slipped: a bear on a very small wheel, one juggles beehives, a strong one lifts the ring master, and the drummer looks at you.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bearSize = getParam(options, paramDefs, 'bearSize');
    const misprint = getParam(options, paramDefs, 'misprint');
    const show = getParam(options, paramDefs, 'show');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 70);
    const [slideX, slideY, firstAct, step, swirl, tentRoll] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const clothesAt = forkPlaces(rand);

    const paper = lerpColor(pale, single ? pale : near(look, 44, 0.85), 0.12);
    const inks = [near(look, 6, 0.44), near(look, 214, 0.26), near(look, 44, 0.74), near(look, 150, 0.4)];
    if (single) inks.splice(0, 4, lerpColor(ink, pale, 0.4), lerpColor(ink, pale, 0.14), lerpColor(ink, pale, 0.76), lerpColor(ink, pale, 0.55));
    const brown = single ? lerpColor(ink, pale, 0.5) : near(look, 22, 0.36);
    const coats = [brown, lerpColor(brown, inks[2], 0.55), lerpColor(ink, pale, 0.2), lerpColor(pale, brown, 0.14), lerpColor(brown, inks[0], 0.35)];
    const slip = 0.017 * misprint;
    const slips = Array.from({ length: 8 }, (_, i) => polar(slip * (i < 2 ? 0.35 : 0.7 + (i % 3) * 0.3), swirl * TAU + i * 2.4));
    const press = new Press(paper, slips);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Litho(ctx, look, unit, 0.02, press);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.98, 1.34];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 2, 4, 5, 7], step);
    const ring: Ring = { look, inks, paper };

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - down < halfY; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground + 0.205 - down;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const kind = wrap(row + Math.floor(tentRoll * 3), 3);
      const tent = night ? lerpColor(bg, inks[[1, 3, 0][kind]], 0.3) : lerpColor(paper, inks[[2, 0, 3][kind]], single ? 0.12 : 0.34);
      const beam = night ? lerpColor(bg, inks[[1, 3, 0][kind]], 0.62) : paper;

      // Rays behind every star of the show
      pen.flat(tent, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      const haze = night ? inks[2] : inks[[0, 0, 1][kind]];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - across / 2, top, across, down);
        ctx.clip();
        for (let i = 0; i < 9; i++) {
          const a = Math.PI + ((i + 0.25) / 9) * Math.PI;
          pen.facet(beam, [x, ground - 0.12], polar(1.6, a, x, ground - 0.12), polar(1.6, a + Math.PI / 18, x, ground - 0.12));
        }
        ctx.restore();
        pen.crayon(haze, [x - across / 2, top + 0.1, x + across / 2, top + 0.75], (_, v) => (0.42 - v * 0.6) * 0.62, 0.009, col * 7 + row * 31);
      }

      // The ring, its floor and its border of stars
      const sand = night ? lerpColor(ink, inks[2], single ? 0.35 : 0.62) : lerpColor(paper, inks[2], single ? 0.5 : 0.72);
      pen.box(sand, -halfX - 0.1, ground - 0.09, halfX * 2 + 0.2, 0.2);
      for (let col = from; col <= to; col++) pen.crayon(lerpColor(sand, ink, 0.5), [shift + (col - 0.5) * across, ground - 0.08, shift + (col + 0.5) * across, ground + 0.07], (_, v) => 0.06 + v * 0.3, 0.01, col * 5 + row * 17);
      const border = inks[[0, 1, 0][kind]];
      pen.box(border, -halfX - 0.1, ground + 0.055, halfX * 2 + 0.2, 0.125);
      for (let i = Math.floor((-halfX - shift) / 0.16) - 1; i * 0.16 + shift < halfX + 0.1; i++) {
        if (wrap(i, 2)) pen.form(distinct(border, [inks[2], paper]), (c) => star(c, shift + i * 0.16, ground + 0.11, 0.042), 0);
        else pen.disc(distinct(border, [paper, ink]), shift + i * 0.16, ground + 0.11, 0.018);
      }

      // Curtains in bows
      const cloth = inks[[1, 0, 3][kind]];
      for (let col = from * 2; col <= to * 2; col++) {
        const x = shift + (col + 0.5) * across * 0.5;
        const w = across * 0.25;
        pen.form(cloth, (c) => {
          c.moveTo(x - w, top - 0.02);
          c.lineTo(x + w, top - 0.02);
          c.quadraticCurveTo(x, top + 0.36, x - w, top - 0.02);
        });
        for (const k of [0.35, 0.65]) pen.stroke(lerpColor(cloth, ink, 0.4), 0.012, (c) => {
          c.moveTo(x - w * 0.94, top);
          c.quadraticCurveTo(x, top + 0.36 * k, x + w * 0.94, top);
        });
        pen.stroke(inks[2], 0.026, (c) => {
          c.moveTo(x - w, top);
          c.quadraticCurveTo(x, top + 0.38, x + w, top);
        });
      }

      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 10);
        const x = shift + col * across;
        // A tassel, bunting or an empty banner between two bears
        const gap = x + across / 2;
        pen.limb(inks[2], [[gap, top - 0.02], [gap, top + 0.2]], [0.026, 0.034]);
        if (own[0] < show) {
          if (own[1] < 0.4) {
            // Lanterns of stars
            for (const [dx, dy, r] of [[0, -0.86, 0.075], [-0.09, -0.7, 0.042], [0.08, -0.66, 0.036]]) pen.form(inks[own[2] < 0.5 ? 2 : 0], (c) => star(c, gap + dx, ground + dy, r, own[2]), 0.014);
          } else if (own[1] < 0.72) {
            pen.form(paper, (c) => {
              c.moveTo(gap - 0.2, ground - 0.9);
              c.quadraticCurveTo(gap, ground - 0.8, gap + 0.2, ground - 0.9);
              c.lineTo(gap + 0.17, ground - 0.82);
              c.lineTo(gap + 0.2, ground - 0.76);
              c.quadraticCurveTo(gap, ground - 0.66, gap - 0.2, ground - 0.76);
              c.lineTo(gap - 0.17, ground - 0.82);
              c.closePath();
            }, 0.014);
          }
          // Something on the floor
          if (own[3] < 0.36) ball(pen, ring, gap, ground - 0.09, 0.085, own[4] * 6, Math.floor(own[4] * 4));
          else if (own[3] < 0.68) {
            const drum = inks[own[4] < 0.5 ? 0 : 3];
            pen.poly(drum, [[gap - 0.15, ground + 0.02], [gap - 0.12, ground - 0.13], [gap + 0.12, ground - 0.13], [gap + 0.15, ground + 0.02]]);
            for (const k of [-1, 0, 1]) pen.facet(paper, [gap + k * 0.08, ground - 0.12], [gap + k * 0.08 + 0.035, ground - 0.055], [gap + k * 0.08, ground + 0.01], [gap + k * 0.08 - 0.035, ground - 0.055]);
            pen.ball(paper, gap, ground - 0.13, 0.125, 0.03);
          } else for (const s of [-1, 1]) wheel(pen, ring, gap + s * 0.05, ground - 0.06 + s * 0.02, 0.06);
        }
        const act = ACTS[wrap((col + row * 4) * stride + Math.floor(firstAct * ACTS.length), ACTS.length)];
        const coat = coats[wrap(col * 3 + row + Math.floor(own[5] * 2), coats.length)];
        const fur: Fur = {
          coat,
          muzzle: lerpColor(coat, paper, 0.62),
          dark: contrastRatio(coat, ink) > 2 ? lerpColor(coat, ink, 0.62) : lerpColor(coat, paper, 0.35),
          line: ink,
        };
        const pool = inks.map((_, i) => inks[(i + Math.floor(own[6] * 4)) % 4]);
        const a = distinct(coat, pool, 90);
        const b = distinct(a, [inks[2], paper, ink], 100);
        const wear = wearOf(look, clothesAt(row, col), tent);
        Object.assign(wear, { hat: 'top', hatColor: ink, top: inks[0], low: paper, legs: 'trousers', shoe: ink, cloth: 0, sleeve: 0.95, trim: inks[2], style: 0, build: 1.05 });
        pen.disc(lerpColor(sand, ink, 0.42), x, ground + 0.005, 0.27 * bearSize, 0.03);
        pen.at(x, ground, bearSize * 1.06, (spot) => act(spot, fur, ring, (p) => pick(DRESSES, own[7])(p, a, b), (p) => pick(HATS, own[8])(p, distinct(coat, [pool[1], pool[2], pool[0]], 90), distinct(pool[1], [inks[2], paper])), (p, pose) => p.at(0, 0, 1, (q) => drawPerson(q, wear, pose), 0, false, 0.03)), 0, own[9] < 0.5);
      }
    }
    ctx.restore();
  },
};
