import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'camelSize', label: 'Camel Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'archRows', label: 'Arch Rows', min: 1, max: 3, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'hours', label: 'Hours', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

function starPoints(x: number, y: number, r: number, points = 8, inner = 0.45, turn = -Math.PI / 2): Dot[] {
  return Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
}
/** Fills a box with one of the ornaments, in two colours on what is there. The rows grow from the box's middle. */
function ornament(pen: Pen, kind: number, a: string, b: string, box: Box, step: number) {
  pen.clip((c) => c.rect(box[0], box[1], box[2] - box[0], box[3] - box[1]), () => fillOrnament(pen, kind, a, b, box, step));
}
function fillOrnament(pen: Pen, kind: number, a: string, b: string, [x0, y0, x1, y1]: Box, step: number) {
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const cols = Math.ceil((x1 - x0) / 2 / step);
  const rows = Math.ceil((y1 - y0) / 2 / step);
  const s = step;
  if (kind === 0) for (let i = -rows; i <= rows; i++) pen.flat(i % 2 ? b : a, x0, cy + i * s - s * 0.25, x1 - x0, s * 0.5);
  else if (kind === 1) for (let i = -rows; i <= rows; i++) pen.stroke(i % 2 ? b : a, s * 0.3, (c) => {
    for (let k = -cols * 2 - 1; k <= cols * 2 + 1; k++) c.lineTo(cx + k * s * 0.5, cy + i * s + (k % 2 ? -0.26 : 0.26) * s);
  });
  else if (kind === 5) for (let i = -rows; i <= rows; i++) for (let k = -cols; k <= cols; k++) {
    if ((i + k) % 2 === 0) pen.flat(a, cx + (k - 0.5) * s, cy + (i - 0.5) * s, s, s);
  }
  else if (kind === 8) for (let k = -cols; k <= cols; k++) pen.flat(k % 2 ? b : a, cx + k * s - s * 0.25, y0, s * 0.5, y1 - y0);
  else if (kind === 9) for (let i = -rows - 1; i <= rows + 1; i++) for (let k = -cols; k <= cols; k++) {
    const [x, y, d] = [cx + (k - 0.5) * s, cy + i * s, k % 2 ? 0.5 * s : 0];
    const e = k % 2 ? 0 : 0.5 * s;
    pen.facet(i % 2 ? a : b, [x, y + d], [x + s, y + e], [x + s, y + e + s * 0.42], [x, y + d + s * 0.42]);
  }
  else if (kind === 11) for (let i = -rows; i <= rows; i++) pen.curve(i % 2 ? b : a, s * 0.26, Array.from({ length: cols * 2 + 3 }, (_, k): Dot => [cx + (k - cols - 1) * s * 0.7, cy + i * s + (k % 2 ? -0.24 : 0.24) * s]));
  else if (kind === 12) {
    for (let k = -cols; k <= cols; k++) pen.flat(withAlpha(a, 0.6), cx + k * s - s * 0.26, y0, s * 0.52, y1 - y0);
    for (let i = -rows; i <= rows; i++) pen.flat(withAlpha(a, 0.6), x0, cy + i * s - s * 0.26, x1 - x0, s * 0.52);
    for (let k = -cols; k <= cols; k++) pen.flat(b, cx + (k + 0.5) * s - s * 0.05, y0, s * 0.1, y1 - y0);
    for (let i = -rows; i <= rows; i++) pen.flat(b, x0, cy + (i + 0.5) * s - s * 0.05, x1 - x0, s * 0.1);
  } else for (let i = -rows; i <= rows; i++) for (let k = -cols - 1; k <= cols; k++) {
    const [x, y] = [cx + (k + (i % 2 ? 0.5 : 0)) * s, cy + i * s];
    const color = i % 2 ? b : a;
    if (kind === 2) pen.facet(color, ...starPoints(x, y, s * 0.46));
    else if (kind === 3) pen.facet(color, [x, y - s * 0.62], [x + s * 0.4, y], [x, y + s * 0.62], [x - s * 0.4, y]);
    else if (kind === 4) pen.disc(color, x, y, s * 0.27);
    else if (kind === 6) pen.form(color, (c) => {
      c.moveTo(x, y + s * 0.4);
      c.bezierCurveTo(x - s * 0.75, y - s * 0.1, x - s * 0.3, y - s * 0.55, x, y - s * 0.18);
      c.bezierCurveTo(x + s * 0.3, y - s * 0.55, x + s * 0.75, y - s * 0.1, x, y + s * 0.4);
    }, 0);
    else if (kind === 7) for (const t of [0, 1]) pen.facet(color, [x, y - s * (0.48 - t * 0.3)], [x + s * (0.26 + t * 0.1), y + s * (0.05 + t * 0.36)], [x - s * (0.26 + t * 0.1), y + s * (0.05 + t * 0.36)]);
    else if (kind === 10) {
      pen.disc(a, x, y, s * 0.44);
      pen.disc(b, x, y, s * 0.24);
    } else {
      pen.facet(a, [x, y - s * 0.5], [x + s * 0.5, y], [x, y + s * 0.5], [x - s * 0.5, y]);
      pen.facet(b, [x, y - s * 0.24], [x + s * 0.24, y], [x, y + s * 0.24], [x - s * 0.24, y]);
    }
  }
}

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

// ── Hours ─────────

interface Clock {
  rim: string;
  face: string;
  hand: string;
  mark: string;
}
/** A clock of radius one, with marks instead of numbers. A sleeping one has slipped off. */
function clock(pen: Pen, { rim, face, hand, mark }: Clock, hour: number, mood: 'smile' | 'proud' | 'oops') {
  const { look } = pen;
  pen.ball(rim, 0, 0, 1);
  pen.disc(face, 0, 0, 0.8);
  for (let i = 0; i < 12; i++) {
    const turn = (i * TAU) / 12;
    if (i % 3 === 0) pen.at(...polar(0.66, turn), 1, (p) => p.facet(mark, [0.1, 0], [0, 0.07], [-0.1, 0], [0, -0.07]), turn);
    else if (pen.pixel > 24) pen.disc(mark, ...polar(0.67, turn), 0.042);
  }
  const cheek = look.single ? lerpColor(face, hand, 0.25) : near(look, 8, 0.62);
  for (const s of [-1, 1]) {
    pen.disc(cheek, s * 0.42, 0.24, 0.12, 0.09);
    if (mood === 'proud') pen.arc(hand, 0.07, s * 0.28, 0.08, 0.1, Math.PI, TAU);
    else pen.disc(hand, s * 0.28, 0.04, 0.06, 0.08);
  }
  if (mood === 'oops') pen.disc(hand, 0, 0.38, 0.09, 0.11);
  else pen.arc(hand, 0.07, 0, 0.26, 0.17, 0.3, Math.PI - 0.3);
  // At noon both hands point up, so the long one covers the short one
  pen.line(hand, 0.09, [0, -0.06], polar(0.6, -Math.PI / 2));
  pen.line(hand, 0.13, [0, -0.06], polar(0.38, -Math.PI / 2 + (hour * TAU) / 12, 0, -0.03));
  pen.disc(rim, 0, -0.06, 0.1);
}

// ── Camels ─────────

interface Gear {
  wool: string;
  cloth: string;
  a: string;
  b: string;
  fringe: string;
  design: number;
}
type Gait = 'walk' | 'strain' | 'stand' | 'glance';

/** One hump, 1.15 units long and one high to the hump, looking to the right */
function camel(pen: Pen, { wool, cloth, a, b, fringe, design }: Gear, gait: Gait, load?: (pen: Pen) => void) {
  const { look, pixel } = pen;
  const shade = deep(look, wool, 0.2);
  const hoof = deep(look, wool, 0.62);
  const low = gait === 'strain' ? 0.09 : 0;
  const leg = (x: number, foot: number, color: string) => {
    const knee: Dot = [mix(x, foot, 0.5) + 0.03, -0.26];
    pen.limb(color, [[x, -0.5 + low], knee, [foot, -0.05]], [0.085, 0.042, 0.03]);
    pen.disc(shade, knee[0], knee[1], 0.034);
    pen.form(hoof, (c) => {
      c.moveTo(foot - 0.05, 0);
      c.quadraticCurveTo(foot - 0.04, -0.07, foot + 0.01, -0.07);
      c.quadraticCurveTo(foot + 0.08, -0.05, foot + 0.09, 0);
      c.closePath();
    });
  };
  const step = gait === 'stand' ? 0.02 : 0.12;
  leg(-0.24, -0.24 + step, shade);
  leg(0.3, 0.3 - step, shade);
  pen.curve(shade, 0.03, [[-0.4, -0.62 + low], [-0.52, -0.5 + low], [-0.5, -0.34 + low]]);
  pen.limb(hoof, [[-0.5, -0.36 + low], [-0.5, -0.27 + low]], [0.03, 0.012]);
  load?.(pen);
  // Neck and head
  const head: Dot = gait === 'strain' ? [0.78, -0.6] : gait === 'stand' ? [0.6, -1.08] : [0.68, -1.02];
  const bend: Dot = gait === 'strain' ? [0.56, -0.4] : [0.56, -0.56];
  pen.limb(wool, [[0.3, -0.6 + low], bend, [head[0] - 0.06, head[1] + 0.04]], [0.16, 0.1, 0.066]);
  pen.at(head[0], head[1], 1, (p) => {
    p.blob(shade, [[-0.1, -0.08], [-0.17, -0.17], [-0.06, -0.14]]);
    p.blob(wool, [[-0.12, -0.02], [-0.06, -0.12], [0.06, -0.12], [0.2, -0.05], [0.27, 0.03], [0.22, 0.1], [0.08, 0.1], [-0.06, 0.09]]);
    const feature = distinct(wool, [look.ink, look.pale], 90);
    const strap = distinct(wool, [cloth, a, look.ink], 70);
    p.line(strap, 0.028, [0.09, -0.09], [0.08, 0.09]);
    if (gait === 'strain') {
      p.line(feature, 0.02, [-0.01, -0.05], [0.045, -0.035]);
      p.line(feature, 0.02, [-0.01, -0.015], [0.045, -0.035]);
      p.line(feature, 0.02, [0.16, 0.06], [0.24, 0.05]);
    } else {
      p.arc(feature, 0.02, 0.02, -0.02, 0.035, Math.PI * 1.05, TAU);
      p.line(feature, 0.014, [0.05, -0.025], [0.075, -0.045]);
      p.arc(feature, 0.018, 0.17, 0.02, 0.055, 0.3, 1.9);
    }
    p.disc(feature, 0.235, 0, 0.014, 0.01);
    if (gait === 'strain') for (const [x, y] of [[-0.22, -0.2], [-0.06, -0.26], [0.12, -0.24]]) p.blob(look.single ? look.pale : near(look, 200, 0.74), [[x, y - 0.05], [x + 0.025, y + 0.01], [x, y + 0.035], [x - 0.025, y + 0.01]], 0);
  }, gait === 'strain' ? 0.3 : 0.08);
  const body: Dot[] = [[-0.42, -0.62], [-0.26, -0.76], [-0.1, -0.9], [0.06, -0.9], [0.2, -0.76], [0.4, -0.66], [0.42, -0.46], [0.16, -0.36], [-0.16, -0.38], [-0.4, -0.44]].map(([x, y]): Dot => [x, y + low]);
  pen.blob(wool, body);
  const blanket: Dot[] = [[-0.23, -0.77], [-0.1, -0.9], [0.06, -0.9], [0.18, -0.77], [0.25, -0.34], [-0.29, -0.34]].map(([x, y]): Dot => [x, y + low]);
  const shape = (c: Ctx) => {
    c.moveTo(...blanket[0]);
    c.quadraticCurveTo(-0.02, -1.02 + low, ...blanket[3]);
    c.lineTo(...blanket[4]);
    c.lineTo(...blanket[5]);
    c.closePath();
  };
  for (let i = 0; i < 8; i++) {
    const x = mix(-0.27, 0.23, i / 7);
    if (pixel > 60) pen.limb(fringe, [[x, -0.35 + low], [x, -0.27 + low]], [0.016, 0.022], 0);
  }
  pen.form(cloth, shape);
  pen.clip(shape, () => {
    ornament(pen, design, a, b, [-0.32, -0.98 + low, 0.28, -0.42 + low], design === 0 || design === 1 || design === 9 ? 0.15 : 0.17);
    pen.flat(b, -0.32, -0.425 + low, 0.62, 0.1);
    for (let i = 0; i < 7; i++) pen.facet(cloth, [-0.29 + i * 0.09, -0.345 + low], [-0.245 + i * 0.09, -0.405 + low], [-0.2 + i * 0.09, -0.345 + low]);
  });
  leg(-0.34, -0.3 - step, wool);
  leg(0.32, 0.36 + step * 0.6, wool);
}

// scheme-mode: semantic — bg tints the sand walls, foregrounds for tiles, cloths and clocks
export const clockTowerCamels: PatternGenerator = {
  name: 'clock-tower-camels',
  displayName: 'Clock Tower Camels',
  description:
    'The camels carry the hours through the city. Noon is the heaviest, four o’clock has slipped off, one camel is always early and stands about, and the tower thanks them with a bell.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const camelSize = getParam(options, paramDefs, 'camelSize');
    const archRows = Math.round(getParam(options, paramDefs, 'archRows'));
    const hours = getParam(options, paramDefs, 'hours');

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { line, white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 94);
    const [slideX, slideY, firstStory, firstCloth, firstSky] = rolls(forkRand(rand), 5);
    const archAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.011);

    const across = 1.42;
    const band = 0.13;
    const down = 1.42 + band * archRows * 0.5;
    const [offX, offY] = [slideX * across, slideY * down];
    const [x0, wide] = [-halfX - 0.1, halfX * 2 + 0.2];

    const teal = t.tone(182, 0.36, 0.28);
    const sand = night ? lerpColor(bg, t.tone(36, 0.4, 0.8), 0.55) : lerpColor(t.tone(38, 0.86, 0.88), white, 0.42);
    const tile = night ? lerpColor(teal, bg, 0.3) : teal;
    const skies = night
      ? [lerpColor(bg, t.tone(215, 0.24, 0.3), 0.6), lerpColor(bg, t.tone(182, 0.24, 0.2), 0.6), lerpColor(bg, t.tone(18, 0.3, 0.4), 0.55)]
      : [t.tone(190, 0.72, 0.62), t.tone(38, 0.78, 0.74), t.tone(16, 0.68, 0.52)];
    const ground = night ? t.tone(34, 0.34, 0.5) : t.tone(34, 0.66, 0.76);
    const paint = single ? [by(0.94), by(0.08), by(0.62), by(0.3)] : [t.red, t.gold, white, t.blue, t.green, t.violet, t.orange, teal];
    const wools = [t.tone(32, 0.62, 0.7), t.tone(26, 0.5, 0.56), cream, t.tone(22, 0.4, 0.44)];

    /** An arch with a point, `w` half as wide, that ends at `top` above the floor */
    const arch = (x: number, floor: number, w: number, top: number) => (c: Ctx) => {
      const spring = floor - top * 0.6;
      c.moveTo(x - w, floor);
      c.lineTo(x - w, spring);
      c.bezierCurveTo(x - w * 1.02, spring - top * 0.24, x - w * 0.34, spring - top * 0.3, x, floor - top);
      c.bezierCurveTo(x + w * 0.34, spring - top * 0.3, x + w * 1.02, spring - top * 0.24, x + w, spring);
      c.lineTo(x + w, floor);
      c.closePath();
    };

    ctx.fillStyle = sand;
    ctx.fillRect(x0, -halfY - 0.1, wide, halfY * 2 + 0.2);
    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    for (let row = firstRow; row * down + offY < halfY + 0.2; row++) {
      const top = row * down + offY;
      const floor = top + down;
      // ── Bands of stars and leaves above the arches ─────────
      for (let k = 0; k < archRows; k++) {
        const y = top + 0.02 + k * band;
        const dark = wrap(k + row, 2) === 0;
        const back = dark ? tile : distinct(sand, [t.gold, cream, ink], 50);
        const front = distinct(back, dark ? [cream, line] : [tile, line, cream], 90);
        pen.box(back, x0, y, wide, band * 0.9);
        const many = Math.ceil(halfX / 0.15) + 1;
        for (let i = -many; i <= many; i++) {
          const px = i * 0.15 + wrap(offX, 0.3);
          if (wrap(i, 2)) pen.facet(front, ...starPoints(px, y + band * 0.45, 0.052, 8, 0.52));
          else for (const s of [-1, 1]) pen.blob(front, [[px, y + band * 0.45 + 0.03], [px + s * 0.055, y + band * 0.45 + 0.01], [px + s * 0.06, y + band * 0.45 - 0.035], [px + s * 0.015, y + band * 0.45 - 0.02]], 0);
        }
      }
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift - across < halfX; col++) {
        const x = col * across + shift;
        const place = col * 3 + row * 4 + Math.floor(firstCloth * 8);
        const story = wrap(col + row * 2 + Math.floor(firstStory * 6), 6);
        const own = rolls(archAt(row, col), 6);
        const base = floor - 0.03;
        const high = 1.3;
        const w = 0.63;
        const sky = skies[wrap(place + Math.floor(firstSky * 3), 3)];
        const shape = arch(x, base, w, high);
        pen.form(distinct(sand, [cream, white, line], 26), arch(x, base, w + 0.055, high + 0.075));
        pen.form(sky, shape);

        // ── The corner between two arches, with a star of leaves ─────────
        const [sx, sy] = [x + across / 2, base - high * 0.93];
        pen.poly(tile, starPoints(sx, sy, 0.15, 8, 0.72));
        pen.facet(distinct(tile, [t.gold, cream, line], 90), ...starPoints(sx, sy, 0.105, 8, 0.45));
        pen.disc(tile, sx, sy, 0.026);

        pen.clip(shape, () => {
          // Roofs far away, then the ground
          const far = lerpColor(sky, night ? ink : t.tone(28, 0.6, 0.6), night ? 0.4 : 0.3);
          const near2 = lerpColor(sky, night ? ink : t.tone(28, 0.5, 0.5), night ? 0.62 : 0.5);
          for (const [dx, dw, dh] of [[-0.42, 0.16, 0.62], [0.36, 0.2, 0.56]] as const) {
            pen.flat(far, x + dx - dw, base - dh, dw * 2, dh);
            pen.form(far, (c) => {
              c.moveTo(x + dx - dw, base - dh);
              c.bezierCurveTo(x + dx - dw * 1.4, base - dh - dw * 1.1, x + dx - dw * 0.1, base - dh - dw * 1.2, x + dx, base - dh - dw * 1.8);
              c.bezierCurveTo(x + dx + dw * 0.1, base - dh - dw * 1.2, x + dx + dw * 1.4, base - dh - dw * 1.1, x + dx + dw, base - dh);
            }, 0);
          }
          for (let i = 0; i < 6; i++) pen.flat(near2, x - 0.66 + i * 0.24, base - 0.36 - (i % 3) * 0.05, 0.2, 0.4);
          pen.flat(ground, x - w, base - 0.2, w * 2, 0.22);
          pen.line(lerpColor(ground, line, 0.4), 0.014, [x - w, base - 0.2], [x + w, base - 0.2]);
        });

        const wool = distinct(sky, [wools[wrap(place, 4)], ...wools, line], 60);
        const cloth = distinct(wool, [paint[wrap(place, paint.length)], ...paint], 80);
        const a = distinct(cloth, [paint[wrap(place * 3 + 2, paint.length)], white, ...paint, line], 95);
        const b = distinct(cloth, [paint[wrap(place * 5 + 1, paint.length)], ...paint, white, line], 80);
        const gear: Gear = { wool, cloth, a, b, fringe: distinct(wool, [b, a, cloth], 60), design: [3, 1, 2, 5, 0, 4, 9, 13, 12, 6][wrap(place, 10)] };
        const rim = distinct(sky, [[t.gold, teal, t.red][wrap(place, 3)], t.gold, teal, line, cream], 85);
        const dial: Clock = { rim, face: white, hand: distinct(white, [ink, line], 100), mark: distinct(white, [t.red, ink], 90) };
        const feet = base - 0.05;
        const mirror = wrap(row, 2) === 1;
        const way = mirror ? -1 : 1;
        const size = 0.84 * camelSize;
        const driver = (dx: number, tall: number, stance: Stance, more: FolkOptions = {}) => folk(pen, folkAt(row, col), sky, x + dx * way, feet + 0.02, tall, stance, {
          colors: paint,
          mirror,
          ...more,
          wear: { legs: 'skirt', hat: own[2] < 0.6 ? 'turban' : 'scarf', hatColor: distinct(sky, [white, t.red, line], 80), sleeve: 0.95, ...more.wear },
        });

        if (story === 5) {
          // ── The tower with the bell ─────────
          const stone = distinct(sky, [cream, t.tone(32, 0.6, 0.7), line], 60);
          const lit = deep(look, stone, 0.14);
          pen.box(stone, x - 0.25, base - 0.86, 0.5, 0.84);
          ornament(pen, 13, tile, distinct(tile, [t.gold, cream], 80), [x - 0.21, base - 0.34, x + 0.21, base - 0.14], 0.1);
          pen.form(deep(look, stone, 0.75), arch(x, base - 0.02, 0.075, 0.24));
          pen.box(lit, x - 0.3, base - 0.9, 0.6, 0.06, 0.01);
          for (const s of [-1, 1]) pen.box(stone, x + s * 0.23 - 0.03, base - 1.15, 0.06, 0.26);
          pen.box(lit, x - 0.3, base - 1.19, 0.6, 0.05, 0.01);
          pen.form(tile, (c) => {
            c.moveTo(x - 0.27, base - 1.19);
            c.bezierCurveTo(x - 0.36, base - 1.36, x - 0.05, base - 1.36, x, base - 1.5);
            c.bezierCurveTo(x + 0.05, base - 1.36, x + 0.36, base - 1.36, x + 0.27, base - 1.19);
            c.closePath();
          });
          pen.ball(t.gold, x, base - 1.51, 0.03);
          pen.at(x, base - 1.14, 1, (p) => {
            p.form(distinct(sky, [t.gold, cream, line], 70), (c) => {
              c.moveTo(-0.045, 0);
              c.bezierCurveTo(-0.11, 0.05, -0.08, 0.13, -0.135, 0.19);
              c.lineTo(0.135, 0.19);
              c.bezierCurveTo(0.08, 0.13, 0.11, 0.05, 0.045, 0);
              c.closePath();
            });
            p.ball(line, 0, 0.205, 0.028);
          }, own[3] < 0.5 ? 0.3 : -0.3);
          const ring = distinct(sky, [white, line], 60);
          for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(ring, 0.022, x + s * 0.3, base - 1.02, 0.08 + k * 0.08, s > 0 ? -0.7 : Math.PI - 0.7, s > 0 ? 0.7 : Math.PI + 0.7);
          pen.at(x, base - 0.6, 0.21, (p) => clock(p, { ...dial, rim: t.gold }, Math.floor(own[4] * 11) + 1, 'proud'), 0, false, 0.05);
          continue;
        }
        pen.disc(withAlpha(ink, 0.2), x + 0.02, feet + 0.005, 0.46 * size, 0.03);
        const carried = own[0] <= hours;
        const at = (gait: Gait, hour: number, r: number, mood: 'smile' | 'proud' | 'oops', shown: boolean) => pen.at(x - 0.08 * way, feet, size, (p) => {
          camel(p, gear, gait);
          if (!shown) return;
          const y = gait === 'strain' ? -0.78 - r * 0.86 : -0.88 - r * 0.86;
          // Straps hold the hour, which must not be drawn in a mirror
          for (const s of [-1, 1]) p.line(line, 0.022, [-0.02 + s * r * 0.8, y + r * 0.4], [-0.02 + s * 0.17, gait === 'strain' ? -0.6 : -0.68]);
          p.at(-0.02, y, r, (q) => clock(q, dial, hour, mood), 0, mirror, 0.045);
        }, 0, mirror, 0.014);
        if (story === 0) {
          // Noon, the heaviest
          at('strain', 0, 0.42, 'proud', true);
        } else if (story === 1) {
          // Four o'clock lies on the ground
          at('glance', 4, 0.3, 'oops', false);
          pen.at(x + 0.43 * way, feet - 0.17, 0.2, (p) => clock(p, dial, 4, 'oops'), 0.5 * way, false, 0.055);
          for (const k of [0, 1]) pen.arc(distinct(sky, [line, white], 80), 0.016, x + 0.2 * way, feet - 0.3 - k * 0.1, 0.07, way > 0 ? -1.9 : -2.4, way > 0 ? -0.7 : -1.2);
        } else if (story === 3) {
          // Too early, and tea is all there is to do
          at('stand', 7, 0.27, 'smile', carried);
          driver(0.46, 0.66, 'think', { mirror: !mirror, wear: { child: false } });
          if (pen.pixel > 40) for (const k of [0, 1, 2]) pen.disc(distinct(sky, [white, line], 60), x + (0.36 + k * 0.03) * way, base - 1.0 - k * 0.05 + 0.02, 0.012 + k * 0.006);
        } else {
          at('walk', wrap(place, 11) + 1, 0.3, 'smile', carried);
          if (own[1] < 0.55) driver(0.5, 0.62, 'walk');
        }
      }
    }
    ctx.restore();
  },
};
