import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chandelierSize', label: 'Chandelier Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sparkle', label: 'Sparkle', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'monkeys', label: 'Monkeys', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Glass and brass ─────────

/** Light, middle and dark faces of one glass */
type Glass = readonly [string, string, string];
interface Salon {
  look: Look;
  line: string;
  white: string;
  brass: string;
  brassLight: string;
  brassDark: string;
  glasses: readonly Glass[];
  flame: string;
  glow: string;
}

/** A cut drop that hangs from (0, 0) and is one unit long */
function drop(pen: Pen, [lit, mid, dark]: Glass, white: string, plain: boolean) {
  const outline: Dot[] = [[0, 0], [0.2, 0.3], [0.31, 0.6], [0.17, 0.88], [0, 1], [-0.17, 0.88], [-0.31, 0.6], [-0.2, 0.3]];
  pen.poly(mid, outline);
  pen.facet(lit, [0, 0], [-0.2, 0.3], [-0.31, 0.6], [-0.08, 0.56]);
  pen.facet(dark, [0.31, 0.6], [0.17, 0.88], [0, 1], [0.08, 0.56]);
  if (plain) return;
  pen.facet(white, [0, 0.02], [-0.08, 0.56], [0.08, 0.56]);
  pen.facet(lerpColor(mid, dark, 0.4), [-0.31, 0.6], [-0.17, 0.88], [0, 1], [-0.08, 0.56]);
}

/** A bead with eight sides */
function bead(pen: Pen, x: number, y: number, r: number, [lit, , dark]: Glass) {
  const at = (i: number): Dot => polar(r, (i + 0.5) * (Math.PI / 4), x, y);
  pen.poly(lit, [0, 1, 2, 3, 4, 5, 6, 7].map(at));
  pen.facet(dark, at(0), at(1), at(2), at(3));
}

/** Beads on a string between two hooks */
function beads(pen: Pen, a: Dot, b: Dot, sag: number, r: number, glass: Glass) {
  const count = Math.max(3, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1] + sag) / (r * 2.1)));
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    bead(pen, mix(a[0], b[0], t), mix(a[1], b[1], t) + sag * 4 * t * (1 - t), r, glass);
  }
}

function candle(pen: Pen, { brass, white, flame, glow, brassDark }: Salon, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.disc(withAlpha(glow, 0.32), 0, -0.86, 0.42, 0.46);
    p.box(white, -0.1, -0.62, 0.2, 0.6, 0.03);
    p.form(flame, (c) => {
      c.moveTo(0, -1.12);
      c.bezierCurveTo(0.2, -0.82, 0.14, -0.64, 0, -0.62);
      c.bezierCurveTo(-0.14, -0.64, -0.2, -0.82, 0, -1.12);
    }, 0.04);
    p.disc(white, 0, -0.74, 0.05, 0.09);
    p.blob(brass, [[-0.3, -0.08], [0, -0.05], [0.3, -0.08], [0.16, 0.1], [0, 0.14], [-0.16, 0.1]]);
    p.line(brassDark, 0.04, [-0.2, 0.02], [0.2, 0.02]);
  });
}

function stem(pen: Pen, { brass, brassLight, brassDark }: Salon, from: number, to: number, bulbs: readonly (readonly [number, number])[]) {
  pen.box(brass, -0.018, from, 0.036, to - from);
  for (const [y, r] of bulbs) {
    pen.ball(brass, 0, y, r, r * 0.72);
    pen.disc(brassLight, -r * 0.3, y - r * 0.2, r * 0.3, r * 0.22);
    pen.arc(brassDark, 0.008, 0, y, r * 0.7, 0.3, 1.4);
  }
}

/** A band that goes round, seen a little from below */
function hoop(pen: Pen, { brass, brassLight }: Salon, y: number, rx: number, high: number, jewel: string) {
  pen.blob(brass, [[-rx, y - high / 2], [0, y - high * 0.2], [rx, y - high / 2], [rx, y + high / 2], [0, y + high * 0.85], [-rx, y + high / 2]]);
  pen.curve(brassLight, 0.008, [[-rx * 0.96, y - high * 0.26], [0, y + high * 0.06], [rx * 0.96, y - high * 0.26]]);
  for (let i = -3; i <= 3; i++) pen.disc(jewel, (i / 3.6) * rx, y + high * 0.36 * (1 - (i / 3.6) ** 2) + high * 0.08, high * 0.19);
}

type Lamp = (pen: Pen, salon: Salon, glass: Glass, second: Glass) => void;
/** Each hangs from (0, -0.8) and is about 1.1 wide */
const LAMPS: readonly { draw: Lamp; seats: readonly Dot[]; grips: readonly Dot[] }[] = [
  {
    // Two floors of branches with candles
    seats: [[0.36, -0.02], [-0.18, -0.42]],
    grips: [[-0.46, 0.1], [0.2, 0.26]],
    draw(pen, salon, glass, second) {
      const plain = pen.pixel < 110;
      const branch = (x: number, y: number, from: number) => {
        for (const [tone, w] of [[deep(salon.look, salon.brass, 0.7), 0.046], [salon.brass, 0.028]] as const) pen.stroke(tone, w, (c) => {
          c.moveTo(0, from);
          c.bezierCurveTo(x * 0.3, from + 0.2, x * 0.98, from + 0.16, x, y);
        });
      };
      for (const [y, from, ends, size] of [[-0.36, -0.3, [0.3, 0.16], 0.2], [0.02, 0.1, [0.56, 0.38, 0.19], 0.23]] as const) {
        for (const x of ends) for (const s of [-1, 1]) branch(s * x, y, from);
        for (let i = 0; i + 1 < ends.length; i++) for (const s of [-1, 1]) beads(pen, [s * ends[i], y + 0.03], [s * ends[i + 1], y + 0.03], 0.1, 0.015, glass);
        for (const x of ends) for (const s of [-1, 1]) {
          for (const dx of [-0.045, 0.045]) pen.at(s * x + dx, y + 0.02, 0.12, (p) => drop(p, second, salon.white, true), 0, false, 0.08);
          pen.at(s * x, y + 0.03, 0.17, (p) => drop(p, glass, salon.white, plain), 0, false, 0.06);
          candle(pen, salon, s * x, y, size);
        }
      }
      stem(pen, salon, -0.8, 0.34, [[-0.62, 0.05], [-0.3, 0.075], [-0.14, 0.05], [0.1, 0.1], [0.28, 0.06]]);
      pen.at(0, 0.32, 0.26, (p) => drop(p, second, salon.white, false), 0, false, 0.05);
    },
  },
  {
    // A crown, a tent of beads and a basket of drops
    seats: [[0.28, -0.1], [-0.34, -0.08]],
    grips: [[0.52, 0.03], [-0.3, 0.2]],
    draw(pen, salon, glass, second) {
      stem(pen, salon, -0.8, -0.56, [[-0.68, 0.04]]);
      for (let i = -5; i <= 5; i++) {
        const t = i / 5;
        const [x0, x1] = [Math.sin(t * 1.4) * 0.15, Math.sin(t * 1.45) * 0.5];
        const count = 13;
        for (let k = 0; k <= count; k++) {
          const v = k / count;
          bead(pen, mix(x0, x1, v ** 1.7), mix(-0.5, 0, v), 0.014 + v * 0.007, i % 2 ? glass : second);
        }
      }
      hoop(pen, salon, -0.53, 0.17, 0.07, second[1]);
      for (let i = -2; i <= 2; i++) pen.at(i * 0.07, -0.56, 0.11, (p) => drop(p, glass, salon.white, true), Math.PI + i * 0.2, false, 0.08);
      for (let row = 3; row >= 0; row--) {
        const n = 4 - row;
        const y = 0.02 + row * 0.115;
        for (let i = -n; i <= n; i++) pen.at((i / n) * (0.46 - row * 0.115), y + (1 - (i / n) ** 2) * 0.05, 0.19, (p) => drop(p, (i + row) % 2 ? glass : second, salon.white, pen.pixel < 110), 0, false, 0.055);
      }
      pen.at(0, 0.45, 0.24, (p) => drop(p, second, salon.white, false), 0, false, 0.05);
      hoop(pen, salon, 0, 0.53, 0.09, glass[1]);
      for (const x of [-0.5, -0.26, 0, 0.26, 0.5]) candle(pen, salon, x, -0.04 + (0.25 - x * x) * 0.1, 0.2);
    },
  },
  {
    // Three rings like a fountain
    seats: [[0.4, 0.02], [-0.24, -0.24]],
    grips: [[-0.5, 0.2], [0.14, 0.3]],
    draw(pen, salon, glass, second) {
      stem(pen, salon, -0.8, 0.1, [[-0.68, 0.045]]);
      for (const s of [-1, 1]) {
        pen.line(salon.brassDark, 0.016, [0, -0.66], [s * 0.24, -0.42]);
        pen.line(salon.brassDark, 0.016, [s * 0.24, -0.4], [s * 0.4, -0.18]);
        pen.line(salon.brassDark, 0.016, [s * 0.4, -0.14], [s * 0.55, 0.08]);
      }
      for (const [y, rx, n, long] of [[-0.4, 0.25, 4, 0.25], [-0.16, 0.41, 6, 0.27], [0.1, 0.56, 8, 0.34]] as const) {
        for (let i = -n; i <= n; i++) {
          const x = Math.sin((i / n) * 1.45) * rx;
          pen.at(x, y + (1 - (x / rx) ** 2) * 0.04, long * (i % 2 ? 0.8 : 1), (p) => drop(p, i % 2 ? second : glass, salon.white, pen.pixel < 110), 0, false, 0.045);
        }
        hoop(pen, salon, y, rx + 0.02, 0.085, second[1]);
      }
    },
  },
  {
    // Glass bells on bent branches and a great cut ball
    seats: [[0.3, -0.26], [-0.3, -0.26]],
    grips: [[0.6, 0.12], [-0.42, 0.18]],
    draw(pen, salon, glass, second) {
      for (const x of [0.6, 0.4, 0.2]) for (const s of [-1, 1]) {
        const y = 0.02 + (0.6 - x) * 0.32;
        for (const [tone, w] of [[deep(salon.look, salon.brass, 0.7), 0.05], [salon.brass, 0.032]] as const) pen.stroke(tone, w, (c) => {
          c.moveTo(0, -0.1);
          c.bezierCurveTo(s * x * 0.4, -0.4, s * x * 1.05, -0.36, s * x, y - 0.06);
        });
        pen.disc(withAlpha(salon.glow, 0.3), s * x, y + 0.14, 0.15);
        pen.at(s * x, y, 0.2, (p) => {
          const [lit, mid, dark] = x === 0.4 ? second : glass;
          p.blob(mid, [[-0.14, -0.3], [0.14, -0.3], [0.3, 0.1], [0.56, 0.44], [0.28, 0.56], [0, 0.46], [-0.28, 0.56], [-0.56, 0.44], [-0.3, 0.1]]);
          p.facet(lit, [-0.12, -0.26], [-0.02, -0.26], [-0.12, 0.44], [-0.28, 0.5], [-0.44, 0.42]);
          p.facet(dark, [0.06, -0.26], [0.13, -0.26], [0.44, 0.42], [0.28, 0.5], [0.14, 0.44]);
          p.ball(salon.flame, 0, 0.56, 0.15);
          p.box(salon.brass, -0.18, -0.42, 0.36, 0.17, 0.05);
        }, 0, false, 0.05);
      }
      stem(pen, salon, -0.8, 0.12, [[-0.64, 0.05], [-0.44, 0.09], [-0.12, 0.12]]);
      for (const s of [-1, 0, 1]) pen.at(s * 0.07, -0.42, 0.16, (p) => drop(p, second, salon.white, true), -s * 0.5, false, 0.06);
      // The ball
      const [lit, mid, dark] = glass;
      const [x, y, r] = [0, 0.27, 0.17];
      pen.ball(mid, x, y, r);
      for (let i = 0; i < 6; i++) {
        const [a, b] = [i * (TAU / 6) + 0.3, (i + 1) * (TAU / 6) + 0.3];
        pen.facet(i < 2 ? dark : i < 4 ? lit : i === 4 ? salon.white : mid, polar(r * 0.98, a, x, y), polar(r * 0.98, (a + b) / 2, x, y), polar(r * 0.98, b, x, y), polar(r * 0.5, b, x, y), polar(r * 0.5, a, x, y));
      }
      pen.at(0, 0.45, 0.2, (p) => drop(p, second, salon.white, false), 0, false, 0.05);
    },
  },
];

// ── Monkeys ─────────

interface Fur {
  coat: string;
  face: string;
  mark: string;
  /** 0 a plain round head, 1 a dark cap, 2 a mane, 3 white whiskers and a tuft */
  kind: number;
}
type Cheer = 'smile' | 'open' | 'busy';
interface Climb {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  tail: readonly Dot[];
  cheer: Cheer;
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  head?: number;
}

/** Limbs are longer than those of people. The neck is about one third below the top. */
function monkey(pen: Pen, { look }: Salon, { coat, face, mark, kind }: Fur, vest: string, trim: string, climb: Climb, held?: (pen: Pen) => void, wearing?: (head: Pen) => void) {
  const { hip, neck, hands, feet, tail, cheer, arms = [1, -1], legs = [1, -1], head = 0 } = climb;
  const dark = distinct(face, [look.ink, look.pale], 90);
  pen.limb(coat, tail, tail.map((_, i) => 0.026 - i * 0.002));
  const axis = Math.atan2(neck[1] - hip[1], neck[0] - hip[0]);
  const across = (t: number, d: number): Dot => [mix(neck[0], hip[0], t) - Math.sin(axis) * d, mix(neck[1], hip[1], t) + Math.cos(axis) * d];
  const arm = (i: 0 | 1) => {
    const start = across(0.12, i ? 0.07 : -0.07);
    pen.limb(i ? coat : lerpColor(coat, look.ink, 0.14), [start, elbow(start, hands[i], 0.21, 0.21, arms[i]), hands[i]], [0.04, 0.034, 0.028]);
    pen.ball(face, hands[i][0], hands[i][1], 0.034);
  };
  arm(0);
  for (const i of [0, 1] as const) {
    const start = across(0.95, i ? 0.05 : -0.05);
    pen.limb(coat, [start, elbow(start, feet[i], 0.2, 0.2, legs[i]), feet[i]], [0.055, 0.042, 0.03]);
    pen.ball(face, feet[i][0], feet[i][1], 0.044, 0.032);
  }
  const body = [across(0, 0.05), across(0.3, 0.1), across(0.75, 0.115), across(1.1, 0.07), across(1.1, -0.07), across(0.75, -0.115), across(0.3, -0.1), across(0, -0.05)];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(lerpColor(coat, face, 0.55), ...across(0.6, 0), 0.06, 0.13, axis - Math.PI / 2);
    // An open waistcoat
    for (const s of [-1, 1]) {
      pen.facet(vest, across(-0.1, s * 0.03), across(-0.1, s * 0.16), across(0.82, s * 0.16), across(0.82, s * 0.036), across(0.34, s * 0.05));
      pen.line(trim, 0.014, across(-0.05, s * 0.03), across(0.34, s * 0.05), across(0.82, s * 0.036));
    }
  });
  const up = axis;
  pen.at(neck[0] + Math.cos(up) * 0.12, neck[1] + Math.sin(up) * 0.12, 0.145, (p) => {
    if (kind === 2) for (let i = 0; i < 12; i++) p.poly(mark, [polar(0.8, i * 0.524 - 0.36), polar(1.42, i * 0.524), polar(0.8, i * 0.524 + 0.36)], 0.06);
    for (const s of [-1, 1]) {
      p.ball(coat, s * 1.02, 0.02, 0.34, 0.38);
      p.disc(face, s * 1.02, 0.04, 0.19, 0.22);
    }
    p.ball(coat, 0, 0, 1, 0.96);
    if (kind === 1) p.blob(mark, [[0, -1.08], [0.72, -0.8], [0.8, -0.3], [0.2, -0.42], [0, -0.2], [-0.2, -0.42], [-0.8, -0.3], [-0.72, -0.8]], 0.04);
    if (kind === 3) p.poly(mark, [[-0.3, -0.86], [-0.2, -1.4], [0, -1.12], [0.22, -1.42], [0.3, -0.86]], 0.05);
    // The face has the form of a heart above and a muzzle below
    for (const s of [-1, 1]) p.disc(face, s * 0.32, -0.1, 0.42, 0.44);
    p.disc(face, 0, 0.4, 0.66, 0.46);
    if (kind === 3) for (const s of [-1, 1]) p.limb(mark, [[s * 0.18, 0.4], [s * 0.66, 0.46], [s * 0.96, 0.86]], [0.07, 0.13, 0.03], 0);
    for (const s of [-1, 1]) {
      if (cheer === 'busy') p.arc(dark, 0.1, s * 0.32, -0.04, 0.13, 0.15, Math.PI - 0.15);
      else p.disc(dark, s * 0.32, -0.06, 0.1, 0.14);
      p.disc(dark, s * 0.09, 0.2, 0.045, 0.035);
    }
    if (cheer === 'open') p.disc(dark, 0, 0.54, 0.2, 0.2);
    else p.arc(dark, 0.09, 0, 0.3, 0.32, 0.2 * Math.PI, 0.8 * Math.PI);
    wearing?.(p);
  }, axis + Math.PI / 2 + head, false, 0.1);
  arm(1);
  if (held) pen.at(hands[1][0], hands[1][1], 1, held);
}

/** Seated ones have their seat at (0, 0), the others hold on at (0, 0) */
const CLIMBS = {
  polish: { hip: [0, -0.06], neck: [0.02, -0.36], hands: [[-0.2, -0.14], [0.25, -0.12]], feet: [[-0.1, 0.24], [0.1, 0.25]], tail: [[-0.05, 0], [-0.2, 0.1], [-0.18, 0.32], [-0.3, 0.38]], cheer: 'busy' },
  admire: { hip: [0, -0.06], neck: [-0.02, -0.36], hands: [[-0.2, -0.1], [0.13, -0.48]], feet: [[-0.1, 0.24], [0.1, 0.24]], tail: [[0.05, 0], [0.22, 0.08], [0.22, 0.3], [0.34, 0.3]], cheer: 'smile' },
  jewels: { hip: [0, -0.06], neck: [0, -0.36], hands: [[-0.2, -0.36], [0.2, -0.36]], feet: [[-0.1, 0.24], [0.1, 0.24]], tail: [[0.05, 0], [-0.2, 0.1], [-0.24, 0.3], [-0.12, 0.38]], cheer: 'smile', arms: [-1, 1] },
  hang: { hip: [0.12, 0.62], neck: [0.08, 0.32], hands: [[0, 0], [0.32, 0.34]], feet: [[0.02, 0.92], [0.28, 0.84]], tail: [[0.12, 0.66], [-0.08, 0.7], [-0.16, 0.92], [-0.06, 1]], cheer: 'busy', arms: [-1, 1] },
  swing: { hip: [0.52, 0.42], neck: [0.26, 0.26], hands: [[0, 0], [0.36, 0]], feet: [[0.86, 0.34], [0.84, 0.54]], tail: [[0.54, 0.46], [0.62, 0.66], [0.84, 0.7], [0.92, 0.84]], cheer: 'open', arms: [-1, 1], head: 0.9 },
} satisfies Record<string, Climb>;
type Task = keyof typeof CLIMBS;
const SEATED: readonly Task[] = ['polish', 'jewels', 'admire'];

// scheme-mode: semantic — bg tints the wall, foregrounds for glass and waistcoats, warm tones for brass
export const chandelierMonkeyPolish: PatternGenerator = {
  name: 'chandelier-monkey-polish',
  displayName: 'Chandelier Monkey Polish',
  description:
    'Once a year the monkeys polish the chandeliers: one looks through a drop of glass, one wears earrings now, one swings too far and it snows glass, a butler holds out a net, and spots of light dance over the wall.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chandelierSize = getParam(options, paramDefs, 'chandelierSize');
    const sparkle = getParam(options, paramDefs, 'sparkle');
    const monkeys = getParam(options, paramDefs, 'monkeys');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 112);
    const [slideX, slideY, firstLamp, firstGlass, firstTask, firstFur] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const lightAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.5, 1.24];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 230, 0.2), 0.25);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.55);
    const wall = single ? lerpColor(bg, night ? pale : ink, night ? 0.14 : 0.42) : night ? lerpColor(bg, near(look, 200, 0.34), 0.45) : lerpColor(near(look, 205, 0.36), bg, 0.14);
    const damask = lerpColor(wall, white, 0.09);
    const brass = single ? by(0.6) : near(look, 42, 0.58);
    const glassOf = (hue: number, level: number): Glass => {
      const mid = single ? by(level) : near(look, hue, level);
      return [lerpColor(mid, white, 0.62), mid, lerpColor(mid, line, 0.42)];
    };
    const salon: Salon = {
      look, line, white, brass,
      brassLight: lerpColor(brass, white, 0.5),
      brassDark: lerpColor(brass, line, 0.45),
      glasses: [glassOf(200, 0.74), glassOf(350, 0.68), glassOf(160, 0.66), glassOf(48, 0.78), glassOf(290, 0.7)],
      flame: single ? white : near(look, 26, 0.64),
      glow: single ? white : near(look, 48, 0.84),
    };
    const furs: readonly Fur[] = single
      ? [{ coat: by(0.3), face: by(0.78), mark: by(0.1), kind: 0 }, { coat: by(0.7), face: by(0.2), mark: by(0.9), kind: 3 }, { coat: by(0.5), face: by(0.9), mark: by(0.15), kind: 1 }, { coat: by(0.6), face: by(0.88), mark: by(0.4), kind: 2 }]
      : [
          { coat: near(look, 22, 0.36), face: lerpColor(near(look, 28, 0.76), pale, 0.2), mark: ink, kind: 0 },
          { coat: lerpColor(ink, pale, 0.68), face: lerpColor(ink, near(look, 25, 0.3), 0.4), mark: white, kind: 3 },
          { coat: lerpColor(near(look, 30, 0.72), pale, 0.35), face: lerpColor(near(look, 24, 0.84), pale, 0.3), mark: near(look, 20, 0.24), kind: 1 },
          { coat: near(look, 26, 0.55), face: lerpColor(near(look, 24, 0.8), pale, 0.25), mark: near(look, 24, 0.4), kind: 2 },
        ];

    // The wall with its paper
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const print = 0.31;
    for (let j = Math.floor((-halfY - offY) / print) - 1; j * print + offY < halfY + print; j++) for (let i = Math.floor((-halfX - offX) / print) - 1; i * print + offX < halfX + print; i++) {
      const [x, y] = [(i + wrap(j, 2) / 2) * print + offX, j * print + offY];
      pen.form(damask, (c) => {
        c.moveTo(x, y - 0.13);
        c.bezierCurveTo(x + 0.02, y - 0.04, x + 0.11, y - 0.05, x + 0.06, y + 0.05);
        c.quadraticCurveTo(x + 0.03, y + 0.09, x, y + 0.13);
        c.quadraticCurveTo(x - 0.03, y + 0.09, x - 0.06, y + 0.05);
        c.bezierCurveTo(x - 0.11, y - 0.05, x - 0.02, y - 0.04, x, y - 0.13);
      }, 0);
    }
    // The light goes dancing
    const spot = 0.34;
    for (let j = Math.floor((-halfY - offY) / spot) - 1; j * spot + offY < halfY + spot; j++) for (let i = Math.floor((-halfX - offX) / spot) - 1; i * spot + offX < halfX + spot; i++) {
      const [chance, dx, dy, tone, turn, size] = rolls(lightAt(j, i), 6);
      if (chance > sparkle * 0.85) continue;
      const color = lerpColor(wall, pick(salon.glasses, tone)[0], 0.55);
      pen.at((i + dx) * spot + offX, (j + dy) * spot + offY, mix(0.05, 0.1, size), (p) => (tone < 0.5 ? p.facet(color, [-1, 0], [0, -0.6], [1, 0], [0, 0.6]) : p.disc(color, 0, 0, 0.9, 0.5)), turn * 3);
    }

    const butlers: (() => void)[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 12);
        const [x, y] = [shift + col * across, offY + row * down];
        const nth = wrap(col + row * 2 + Math.floor(firstLamp * 4), 4);
        const lamp = LAMPS[nth];
        const g = col * 2 + row + Math.floor(firstGlass * 5);
        const [glass, second] = [salon.glasses[wrap(g, 5)], salon.glasses[wrap(g + (nth % 2 ? 0 : 3), 5)]];
        const size = 1.02 * chandelierSize;
        // The chain goes up between the lamps of the row above
        for (let k = 0; k < 9; k++) pen.stroke(salon.brassDark, 0.014, (c) => c.ellipse(x, y - 0.8 * size - k * 0.075, k % 2 ? 0.01 : 0.024, 0.042, 0, 0, TAU));
        pen.at(x, y, size, (p) => lamp.draw(p, salon, glass, second === glass ? salon.glasses[wrap(g + 2, 5)] : second));

        const animal = (k: number, task: Task, at: Dot, mirror: boolean) => {
          if (own[k] > monkeys) return;
          const fur = furs[wrap(col * 3 + row + k + Math.floor(firstFur * 4), 4)];
          const vest = distinct(fur.coat, [...look.brights.slice(Math.floor(own[k + 4] * look.brights.length)), ...look.brights, white, line], 70);
          const trim = distinct(vest, [salon.brassLight, line], 60);
          const cloth: (p: Pen) => void = (p) => p.blob(white, [[-0.03, -0.02], [0.05, -0.05], [0.1, 0.02], [0.08, 0.13], [0.01, 0.1], [-0.06, 0.14], [-0.07, 0.04]]);
          const lens: (p: Pen) => void = (p) => p.at(0.02, -0.12, 0.2, (q) => drop(q, glass, white, false), 0, false, 0.05);
          const rings: (p: Pen) => void = (p) => {
            for (const s of [-1, 1]) p.at(s * 1.06, 0.3, 1.25, (q) => drop(q, second, white, false), 0, false, 0.06);
          };
          pen.at(x + at[0] * size, y + at[1] * size, 0.56, (p) => monkey(p, salon, fur, vest, trim, CLIMBS[task], task === 'polish' || task === 'hang' ? cloth : task === 'admire' ? lens : undefined, task === 'jewels' ? rings : undefined), 0, mirror, 0.02);
        };
        const story = wrap(col + row * 2 + Math.floor(firstTask * 3), 3);
        animal(0, SEATED[story], lamp.seats[0], own[8] < 0.5);
        animal(1, SEATED[wrap(story + 1, 3)], lamp.seats[1], own[9] < 0.5);
        animal(2, 'hang', lamp.grips[1], lamp.grips[1][0] < 0);
        const far = wrap(col + row, 2) === 0;
        animal(3, far ? 'swing' : 'hang', lamp.grips[0], lamp.grips[0][0] < 0);

        // It snows glass
        for (let i = 0; i < 6; i++) {
          const [fx, fy, turn, tone] = rolls(cellAt(row, col, 1 + i), 4);
          if (fx > 0.25 + sparkle * 0.75) continue;
          pen.at(x + across * (0.32 + (i % 3) * 0.13), y + (fy - 0.3) * down * 0.9, 0.1, (p) => drop(p, pick(salon.glasses, tone), white, true), turn * TAU, false, 0.08);
        }
        // The butler waits below with a net
        if (wrap(col + row * 2 + Math.floor(firstTask * 7), 3) === 0) {
          const mine = cellAt(row, col, 9);
          const wear = wearOf(look, mine, wall);
          Object.assign(wear, { top: lerpColor(line, ink, 0.4), low: lerpColor(line, white, 0.2), trim: white, legs: 'trousers', hat: 'none', cloth: 0, sleeve: 1, style: wear.style === 6 ? 6 : 0 });
          const [bx, foot] = [x + across * 0.5 + (own[10] < 0.5 ? 0.16 : -0.16), y + 0.5];
          butlers.push(() => pen.at(bx, foot, 0.6, (p) => {
            // On a ladder
            for (const s of [-1, 1]) p.line(salon.brassDark, 0.04, [s * 0.14, -0.02], [s * 0.2, 0.7]);
            for (let k = 0; k < 4; k++) p.line(salon.brassDark, 0.035, [-0.15 - k * 0.015, 0.03 + k * 0.18], [0.15 + k * 0.015, 0.03 + k * 0.18]);
            drawPerson(p, wear, { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.2, -0.82], [0.26, -0.72]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.3, mood: 'open' }, {
              chest: (c) => {
                c.facet(white, [-0.03, 0.02], [0.05, 0.02], [0.03, 0.2]);
                for (const s of [-1, 1]) c.poly(salon.glasses[1][1], [[0.02, 0.04], [0.02 + s * 0.06, 0.01], [0.02 + s * 0.06, 0.08]], 0.012);
              },
              held: [null, (h) => {
                h.line(salon.brassDark, 0.03, [-0.1, 0.12], [0.24, -0.34]);
                h.at(0.36, -0.42, 0.22, (n) => {
                  n.form(withAlpha(white, 0.55), (c) => {
                    c.moveTo(-0.9, 0);
                    c.bezierCurveTo(-0.7, 1.4, 0.5, 1.6, 0.9, 0);
                    c.closePath();
                  }, 0.05, line);
                  for (const k of [-0.5, 0, 0.5]) n.curve(withAlpha(line, 0.6), 0.04, [[k, 0], [k * 0.9, 0.6], [k * 0.4, 1.05]]);
                  n.stroke(salon.brass, 0.14, (c) => c.ellipse(0, 0, 0.9, 0.24, 0, 0, TAU));
                }, 0.2);
              }],
            });
          }, 0, own[10] < 0.5, 0.022));
        }
        // Glints
        for (let i = 0; i < 5; i++) {
          const [gx, gy, gs] = rolls(cellAt(row, col, 20 + i), 3);
          if (i / 5 >= sparkle) continue;
          pen.at(x + (gx - 0.5) * 1.1, y + (gy - 0.55) * 0.9, mix(0.05, 0.09, gs), (p) => p.poly(white, [[0, -1], [0.18, -0.18], [1, 0], [0.18, 0.18], [0, 1], [-0.18, 0.18], [-1, 0], [-0.18, -0.18]], 0));
        }
      }
    }
    for (const draw of butlers) draw();
    ctx.restore();
  },
};
