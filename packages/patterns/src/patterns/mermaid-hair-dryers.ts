import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hairWaves', label: 'Hair Waves', min: 0.4, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** The outline of a limb with round ends, to fill and to clip */
function limbShape(points: readonly Dot[], widths: readonly number[], steps = 8): (c: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  return (c) => {
    for (const [i, [x, y, w]] of spots.entries()) c.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
    c.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
    for (let i = last; i >= 0; i--) c.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
    c.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
    c.closePath();
  };
}

/** A thick line with a dark edge */
function ribbon(pen: Pen, color: string, width: number, points: readonly Dot[], edge = pen.rim) {
  pen.curve(deep(pen.look, color, 0.72), width + Math.max(edge, 1.2 / pen.pixel) * 1.3, points);
  pen.curve(color, width, points);
}

// ── In the salon ─────────

/** A scallop shell: the hinge at the origin, opening upwards, radius one */
function shell(pen: Pen, color: string, rib: string, ribs = 7) {
  const turn = (i: number) => Math.PI * (1.04 + (i / ribs) * 0.92);
  pen.form(color, (c) => {
    c.moveTo(0, 0);
    for (let i = 0; i < ribs; i++) {
      const [x, y] = polar(1, turn(i));
      const [mx, my] = polar(1.17, turn(i + 0.5));
      const [ex, ey] = polar(1, turn(i + 1));
      c.lineTo(x, y);
      c.quadraticCurveTo(mx, my, ex, ey);
    }
    c.closePath();
  });
  for (let i = 1; i < ribs; i++) pen.line(rib, 0.055, polar(0.16, turn(i)), polar(0.97, turn(i)));
}

interface Fish {
  tail: string;
  mark: string;
  fin: string;
  design: number;
  cape: string;
  capeMark: string;
}

/** The hood stands behind and closes over the head */
function dryer(pen: Pen, color: string, rib: string, steel: string, front: boolean) {
  if (!front) {
    pen.limb(steel, [[-0.3, -0.4], [-0.32, -1.1], [-0.18, -1.34], [0, -1.32]], [0.02, 0.02, 0.02, 0.02]);
    pen.disc(deep(pen.look, color, 0.6), 0, -0.98, 0.25, 0.13);
    return;
  }
  pen.at(0, -0.9, 0.33, (p) => shell(p, color, rib, 7), 0, false, 0.04);
  pen.limb(light(pen.look, color, 0.42), [[-0.31, -0.93], [0, -0.985], [0.31, -0.93]], [0.034, 0.036, 0.034]);
}

/** Sits with the floor at y = 0 and about one unit high; the tail lies to the right */
function mermaid(pen: Pen, wear: Wear, { tail, mark, fin, design, cape, capeMark }: Fish, mood: Mood, hands: readonly [Dot, Dot], held: (pen: Pen) => void) {
  const { look } = pen;
  // Fluke, then the tail in front of the chair
  pen.at(0.47, -0.2, 1, (p) => {
    p.blob(fin, [[0, 0.04], [-0.1, -0.12], [-0.13, -0.27], [0, -0.17], [0.05, -0.12]]);
    p.blob(fin, [[0, 0.04], [0.08, -0.12], [0.21, -0.23], [0.17, -0.06], [0.08, 0.04]]);
    for (const [x, y] of [[-0.08, -0.18], [0.13, -0.13]]) p.line(deep(look, fin, 0.32), 0.012, [0, 0], [x, y]);
  });
  const trace = limbShape([[0, -0.36], [0.06, -0.2], [0.2, -0.09], [0.4, -0.1], [0.47, -0.19]], [0.13, 0.13, 0.095, 0.05, 0.03]);
  pen.form(tail, trace);
  pen.clip(trace, () => {
    if (design === 0) for (let i = 0; i < 6; i++) for (let k = 0; k < 8; k++) {
      const [x, y] = [-0.12 + k * 0.085 + (i % 2) * 0.042, -0.42 + i * 0.07];
      pen.arc(mark, 0.017, x, y, 0.042, 0.05, Math.PI - 0.05);
    }
    else ornament(pen, design, mark, distinct(tail, [fin, mark], 60), [-0.2, -0.5, 0.52, 0.04], 0.105);
  });
  // The cape of the salon
  const cloak: Dot[] = [[-0.05, -0.73], [0.05, -0.73], [0.15, -0.62], [0.2, -0.36], [0.13, -0.3], [0, -0.33], [-0.13, -0.3], [-0.2, -0.36], [-0.15, -0.62]];
  pen.limb(wear.skin, [[0, -0.68], [0, -0.78]], [0.038, 0.034]);
  pen.blob(cape, cloak);
  pen.clip((c) => traceSmooth(c, cloak), () => {
    for (const y of [-0.36, -0.42]) pen.curve(capeMark, 0.02, [[-0.22, y], [0, y + 0.02], [0.22, y]]);
  });
  pen.limb(capeMark, [[-0.055, -0.725], [0, -0.71], [0.055, -0.725]], [0.018, 0.018, 0.018]);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.11, -0.52];
    pen.limb(wear.skin, [from, elbow(from, hands[i], 0.13, 0.13, i ? -1 : 1), hands[i]], [0.03, 0.026, 0.022]);
    pen.ball(wear.skin, hands[i][0], hands[i][1], 0.028);
  }
  pen.at(0, -0.87, 0.115, (p) => drawHead(p, wear, 0, mood), 0, false, 0.12);
  held(pen);
}

// ── The staff, about one unit large ─────────

function crab(pen: Pen, color: string, steel: string) {
  const { look } = pen;
  const eye = distinct(color, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.limb(deep(look, color, 0.2), [[s * 0.3, -0.2], [s * (0.56 + k * 0.06), -0.26 + k * 0.08], [s * (0.6 - k * 0.1), 0]], [0.045, 0.04, 0.02]);
    pen.limb(color, [[s * 0.32, -0.34], [s * 0.58, -0.5], [s * 0.52, -0.74]], [0.06, 0.055, 0.05]);
    pen.limb(color, [[s * 0.13, -0.4], [s * 0.15, -0.66]], [0.03, 0.03]);
    pen.ball(look.pale, s * 0.15, -0.7, 0.085);
    pen.disc(look.ink, s * 0.15 + 0.02, -0.7, 0.042);
  }
  pen.blob(color, [[-0.42, -0.3], [-0.24, -0.5], [0.24, -0.5], [0.42, -0.3], [0.24, -0.08], [-0.24, -0.08]]);
  pen.arc(eye, 0.04, 0, -0.3, 0.11, 0.1 * Math.PI, 0.9 * Math.PI);
  // One claw is a claw, the other holds the scissors
  pen.form(color, (c) => {
    c.moveTo(-0.52, -0.7);
    c.bezierCurveTo(-0.86, -0.8, -0.74, -1.16, -0.52, -1.1);
    c.lineTo(-0.56, -0.92);
    c.lineTo(-0.38, -1.06);
    c.bezierCurveTo(-0.24, -0.9, -0.36, -0.68, -0.52, -0.7);
  });
  for (const s of [-1, 1]) {
    pen.stroke(deep(look, color, 0.5), 0.06, (c) => c.arc(0.52 + s * 0.1, -0.76, 0.075, 0, TAU));
    pen.poly(steel, [[0.52 + s * 0.06, -0.84], [0.52 - s * 0.2, -1.34], [0.52 - s * 0.05, -0.92]]);
  }
}

function octopus(pen: Pen, color: string, mark: string, comb: string) {
  const { look } = pen;
  const eye = distinct(color, [look.ink, look.pale], 90);
  for (const [i, points] of ([
    [[-0.2, -0.3], [-0.44, -0.1], [-0.6, -0.16]],
    [[0.2, -0.3], [0.44, -0.1], [0.6, -0.16]],
    [[-0.1, -0.26], [-0.2, 0], [-0.36, 0]],
    [[0.1, -0.26], [0.2, 0], [0.36, 0]],
    [[-0.24, -0.42], [-0.6, -0.4], [-0.66, -0.74]],
    [[0.24, -0.42], [0.6, -0.4], [0.66, -0.78]],
  ] as readonly Dot[][]).entries()) {
    pen.limb(i < 2 ? deep(look, color, 0.2) : color, points, [0.1, 0.075, 0.035]);
  }
  pen.blob(color, [[0, -1.08], [0.3, -0.94], [0.32, -0.6], [0.2, -0.3], [-0.2, -0.3], [-0.32, -0.6], [-0.3, -0.94]]);
  for (const [x, y, r] of [[-0.12, -0.94, 0.06], [0.1, -0.98, 0.045], [0.2, -0.84, 0.035]]) pen.disc(mark, x, y, r);
  for (const s of [-1, 1]) pen.disc(eye, s * 0.12, -0.62, 0.045, 0.065);
  pen.arc(eye, 0.035, 0, -0.52, 0.08, 0.1 * Math.PI, 0.9 * Math.PI);
  pen.at(0.68, -0.86, 1, (p) => {
    p.box(comb, -0.16, -0.05, 0.36, 0.08, 0.02);
    for (let i = 0; i < 6; i++) p.line(comb, 0.03, [-0.13 + i * 0.06, 0.03], [-0.13 + i * 0.06, 0.14]);
  }, -0.4);
  pen.at(-0.68, -0.84, 1, (p) => {
    p.box(comb, -0.05, -0.02, 0.1, 0.26, 0.04);
    p.ball(light(look, comb, 0.3), 0, -0.14, 0.12, 0.15);
  }, 0.3);
}

function smallFish(pen: Pen, color: string, mark: string) {
  const { look } = pen;
  pen.poly(mark, [[-0.3, 0], [-0.62, -0.24], [-0.54, 0], [-0.62, 0.24]]);
  const body = (c: Ctx) => c.ellipse(0, 0, 0.42, 0.26, 0, 0, TAU);
  pen.form(color, body);
  pen.clip(body, () => {
    for (const x of [-0.18, 0]) pen.line(mark, 0.07, [x, -0.3], [x - 0.04, 0.3]);
  });
  const eye = distinct(color, [look.ink, look.pale], 90);
  pen.disc(eye, 0.22, -0.05, 0.05, 0.06);
  pen.arc(eye, 0.03, 0.3, 0.02, 0.07, 0.2 * Math.PI, 0.9 * Math.PI);
}

function bubble(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.disc(withAlpha(color, 0.28), x, y, r);
  pen.arc(color, 0.01, x, y, r, 0, TAU);
  pen.arc(color, 0.014, x, y, r * 0.62, Math.PI * 1.05, Math.PI * 1.45);
}

// scheme-mode: semantic — bg tints the water, foregrounds for hair, shells and tails
export const mermaidHairDryers: PatternGenerator = {
  name: 'mermaid-hair-dryers',
  displayName: 'Mermaid Hair Dryers',
  description:
    'At the bottom of the sea hair is never dry, but the salon is always full. An eel is the curling iron, a crab cuts only one side, a shell blows bubbles, and a sailor under the last hood wants to look new.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const hairWaves = getParam(options, paramDefs, 'hairWaves');
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { single, night } = look;
    const t = tonesOf(look);
    const { line, white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.355, 92);
    const [slideX, slideY, firstHair, firstTail, firstStory] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.011);
    const [across, down] = [1.18, 1.42];
    const [offX, offY] = [slideX * across, slideY * down];

    const seas = night
      ? [lerpColor(bg, t.tone(195, 0.4, 0.5), 0.42), lerpColor(bg, t.tone(215, 0.36, 0.4), 0.5)]
      : [lerpColor(bg, t.tone(190, 0.62, 0.62), 0.62), lerpColor(bg, t.tone(205, 0.52, 0.5), 0.6)];
    const hairs: readonly (readonly [string, string])[] = single
      ? [[by(0.16), by(0.34)], [by(0.94), by(0.72)], [by(0.42), by(0.6)]]
      : [
          [t.tone(6, 0.44, 0), t.tone(16, 0.6, 0)],
          [t.tone(44, 0.72, 0), t.tone(38, 0.56, 0)],
          [t.tone(290, 0.32, 0), t.tone(300, 0.5, 0)],
          [lerpColor(look.ink, t.blue, 0.22), t.tone(215, 0.4, 0)],
          [t.tone(158, 0.34, 0), t.tone(155, 0.54, 0)],
          [t.tone(20, 0.28, 0), t.tone(22, 0.44, 0)],
        ];
    const paints = single ? [by(0.88), by(0.3), by(0.62), by(0.12)] : [t.red, t.gold, white, t.violet, t.green, t.orange, t.blue];
    const steel = lerpColor(white, line, 0.24);
    const foam = lerpColor(white, seas[0], 0.12);

    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    const [x0, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
    // ── Water in scallops, sand ─────────
    for (let row = firstRow; row * down + offY < halfY + 0.4; row++) {
      const floor = row * down + offY + down;
      const sea = seas[wrap(row, 2)];
      pen.flat(sea, x0, floor - down, wide, down);
      const arc = lerpColor(sea, night ? look.pale : white, night ? 0.13 : 0.32);
      const count = Math.ceil(halfX / 0.36) + 1;
      for (let i = 0; i < 4; i++) for (let k = -count; k <= count; k++) {
        const [x, y] = [(k + (i % 2 ? 0.5 : 0)) * 0.36, floor - down + 0.2 + i * 0.13];
        pen.disc(sea, x, y, 0.18);
        for (const r of [0.165, 0.105, 0.05]) pen.arc(arc, 0.016, x, y, r, Math.PI, TAU);
      }
      const sand = lerpColor(sea, t.tone(40, 0.74, 0.86), night ? 0.44 : 0.62);
      pen.curve(sand, 0.1, Array.from({ length: 2 * count + 3 }, (_, k): Dot => [(k - count - 1) * 0.36, floor - 0.1 + (wrap(k - count, 2) ? 0.025 : -0.025)]));
      pen.flat(sand, x0, floor - 0.12, wide, 0.12);
    }

    for (let row = firstRow; row * down + offY < halfY + 0.4; row++) {
      const floor = row * down + offY + down;
      const sea = seas[wrap(row, 2)];
      const shift = offX + wrap(row, 2) * across * 0.5;
      const first = Math.floor((-halfX - shift) / across) - 2;
      const last = Math.ceil((halfX - shift) / across) + 1;
      const placeOf = (col: number) => col + row * 4;
      const hairOf = (col: number) => hairs[wrap(placeOf(col) * 2 + Math.floor(firstHair * hairs.length) + (wrap(col, 2) ? 1 : 0), hairs.length)];
      const storyOf = (col: number) => wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
      const sailor = (col: number) => storyOf(col) === 5;
      const ground = floor - 0.05;

      // ── Shell mirrors, dryers and chairs ─────────
      for (let col = first; col <= last; col++) {
        const x = shift + col * across;
        const place = placeOf(col);
        const frame = distinct(sea, [paints[wrap(place * 2 + 1, paints.length)], ...paints], 80);
        pen.at(x + across * 0.5, floor - 0.86, 0.29, (p) => {
          p.at(0, 0.16, 1.2, (q) => shell(q, frame, deep(look, frame, 0.32)));
          p.ball(lerpColor(sea, white, 0.62), 0, -0.36, 0.56, 0.46);
          p.line(white, 0.07, [-0.24, -0.3], [0.06, -0.6]);
        }, 0, false, 0.035);
        const seat = distinct(sea, [paints[wrap(place + 3, paints.length)], ...paints], 80);
        pen.at(x, ground, figureSize, (p) => {
          const hood = distinct(sea, [paints[wrap(place * 3 + 2, paints.length)], ...paints], 80);
          dryer(p, hood, deep(look, hood, 0.36), steel, false);
          p.blob(seat, [[-0.24, -0.74], [0.24, -0.74], [0.29, -0.3], [0.2, -0.2], [-0.2, -0.2], [-0.29, -0.3]]);
          p.limb(steel, [[0, -0.2], [0, -0.03]], [0.035, 0.035]);
          p.box(steel, -0.17, -0.035, 0.34, 0.04, 0.02);
          p.box(deep(look, seat, 0.2), -0.28, -0.28, 0.56, 0.1, 0.05);
        });
      }

      // ── Hair in waves, over to the next chair ─────────
      for (let col = first; col <= last; col++) {
        if (sailor(col)) continue;
        const [dark, bright] = hairOf(col);
        const x = shift + col * across;
        const own = rolls(cellAt(row, col), 8);
        const strands = 5;
        for (let k = strands - 1; k >= 0; k--) {
          const bump = 0.07 * hairWaves;
          const points: Dot[] = [[x + 0.04, ground - 0.93 * figureSize], [x + 0.13 + k * 0.014, ground - (0.86 - k * 0.02) * figureSize]];
          for (let i = 0; i < 13; i++) {
            const u = i / 12;
            const low = Math.sin(Math.min(1, u * 1.25) * Math.PI * 0.5);
            points.push([x + 0.2 + u * (across - 0.12) - k * 0.03, ground - 0.68 + low * 0.24 + k * 0.066 + - Math.sin((i * Math.PI) / 3) * bump * 1.15]);
          }
          points.push([x + across + 0.2 - k * 0.06, ground - 0.3 + k * 0.05]);
          ribbon(pen, k % 2 ? bright : dark, 0.08, points);
        }
        const story = storyOf(col);
        if (own[0] <= helpers && story === 1) {
          // The eel is warm enough to curl
          const [ex, ey] = [x + across * 0.52, ground - 0.42];
          const eel = distinct(dark, [t.green, t.gold, ...paints], 100);
          const coil: Dot[] = [[ex + 0.36, ey + 0.32], [ex + 0.2, ey + 0.2], [ex + 0.16, ey - 0.16], [ex + 0.04, ey - 0.22], [ex - 0.02, ey + 0.18], [ex - 0.12, ey + 0.2], [ex - 0.14, ey - 0.2], [ex - 0.06, ey - 0.38], [ex + 0.08, ey - 0.42]];
          const trace = limbShape(coil, [0.012, 0.03, 0.045, 0.047, 0.048, 0.048, 0.046, 0.046, 0.055]);
          pen.form(eel, trace);
          const eye = distinct(eel, [look.ink, look.pale], 90);
          pen.disc(eye, ex + 0.08, ey - 0.435, 0.013, 0.016);
          pen.arc(eye, 0.009, ex + 0.1, ey - 0.415, 0.022, 0.1, 2.2);
          for (const k of [0, 1, 2]) pen.line(white, 0.012, [ex + 0.18 + k * 0.05, ey - 0.42 + k * 0.05], [ex + 0.22 + k * 0.05, ey - 0.46 + k * 0.05]);
        }
      }

      // ── Under the hoods ─────────
      for (let col = first; col <= last; col++) {
        const x = shift + col * across;
        const own = rolls(cellAt(row, col), 8);
        const place = placeOf(col);
        const story = storyOf(col);
        const [dark] = hairOf(col);
        const design = [0, 1, 4, 3, 0, 9, 10, 11, 8][wrap(place + Math.floor(firstTail * 9), 9)];
        const tail = distinct(sea, [paints[wrap(place * 2 + Math.floor(firstTail * 7), paints.length)], ...paints], 95);
        const mark = distinct(tail, [paints[wrap(place + 2, paints.length)], cream, line], 95);
        const fin = distinct(tail, [paints[wrap(place + 4, paints.length)], cream, line], 70);
        const cape = distinct(tail, [cream, ...paints], 80);
        const hood = distinct(sea, [paints[wrap(place * 3 + 2, paints.length)], ...paints], 80);
        const mood: Mood = own[1] < 0.3 ? 'shut' : own[1] < 0.45 ? 'laugh' : 'smile';
        const wear: Wear = { ...wearOf(look, folkAt(row, col), sea), hair: dark, hat: 'none', style: 0 };
        wear.skin = distinct(cape, [wear.skin, ...look.skins], 45);
        pen.at(x, ground, figureSize, (p) => {
          if (sailor(col)) {
            // He wants to look new
            const hair = distinct(wear.skin, look.hairs, 60);
            drawPerson(p, { ...wear, hair, style: 6, top: white, trim: t.blue, cloth: 1, low: distinct(white, [t.blue, line], 90), legs: 'trousers', shoe: line, sleeve: 0.95 }, {
              hip: [0, -0.36], neck: [0, -0.74], hands: [[-0.17, -0.4], [0.17, -0.4]], feet: [[-0.16, -0.03], [0.16, -0.03]], face: 0, mood: 'laugh',
            });
            for (const [fx, fy, r] of [[-0.09, -0.99, 0.07], [0.09, -0.99, 0.07], [0, -1.02, 0.09]]) p.ball(foam, fx, fy, r);
          } else {
            const what = wrap(place, 4);
            mermaid(p, wear, { tail, mark, fin, design, cape, capeMark: distinct(cape, [tail, line], 70) }, mood, what === 0 ? [[-0.1, -0.44], [0.1, -0.44]] : what === 1 ? [[-0.12, -0.38], [0.25, -0.66]] : [[-0.16, -0.38], [0.12, -0.5]], (q) => {
              if (what === 0) {
                // A magazine with pictures of fish
                for (const s of [-1, 1]) {
                  q.poly(white, [[0, -0.42], [s * 0.15, -0.46], [s * 0.15, -0.3], [0, -0.26]]);
                  q.disc(paints[wrap(place + (s > 0 ? 1 : 2), paints.length)], s * 0.075, -0.36, 0.036, 0.024);
                }
              } else if (what === 1) q.at(0.26, -0.7, 0.12, (r) => {
                r.limb(steel, [[-0.06, 0.4], [0, 0]], [0.09, 0.09]);
                r.ball(paints[wrap(place + 1, paints.length)], 0, -0.4, 0.56);
                r.disc(lerpColor(sea, white, 0.7), 0, -0.4, 0.4);
              }, 0, false, 0.08);
              else {
                q.box(paints[wrap(place + 2, paints.length)], 0.09, -0.56, 0.085, 0.09, [0.01, 0.01, 0.03, 0.03]);
                q.line(white, 0.012, [0.12, -0.56], [0.17, -0.68]);
              }
            });
          }
          dryer(p, hood, deep(look, hood, 0.36), steel, true);
        });
        for (let k = 0; k < 5; k++) bubble(pen, white, x + 0.3 + Math.sin(k * 2.1 + own[2] * 6) * 0.09, floor - 1.02 - k * 0.075, 0.018 + ((k * 7) % 5) * 0.006);

        // ── The staff ─────────
        const gx = x + across * 0.66;
        if (own[0] <= helpers) {
          const paint = distinct(sea, [paints[wrap(place + 5, paints.length)], ...paints], 90);
          if (story === 0 || story === 4) {
            pen.at(gx, floor + 0.01, 0.42, (p) => crab(p, distinct(dark, [t.red, t.orange, white], 60), steel), 0, false, 0.03);
            // Cut on this side only
            for (let k = 0; k < 4; k++) pen.limb(dark, [[gx + 0.3 + k * 0.045, floor - 0.03 - (k % 2) * 0.03], [gx + 0.34 + k * 0.045, floor - 0.05 - (k % 2) * 0.03]], [0.014, 0.006]);
          } else if (story === 2 || story === 6) pen.at(gx, floor + 0.01, 0.5, (p) => octopus(p, distinct(dark, [paint, ...paints], 100), cream, distinct(sea, [cream, t.gold, line], 90)), 0, own[3] < 0.5, 0.026);
          else if (story === 3) {
            // The shell that blows
            pen.at(gx + 0.08, floor - 0.02, 0.24, (p) => {
              const tone = distinct(sea, [t.gold, cream], 80);
              p.at(0, 0, 1, (q) => shell(q, tone, deep(look, tone, 0.34), 6), 0.7);
              p.at(-0.1, 0.02, 0.9, (q) => shell(q, light(look, tone, 0.35), deep(look, tone, 0.3), 6), -1.25);
              p.ball(white, 0.06, -0.24, 0.17);
            }, 0, false, 0.045);
            for (const [bx, by2, r] of [[-0.22, 0.3, 0.05], [-0.32, 0.46, 0.075], [-0.12, 0.56, 0.055], [-0.26, 0.7, 0.1], [0.04, 0.42, 0.035]]) bubble(pen, white, gx + bx, floor - by2, r);
          } else pen.at(gx - 0.1, floor - 0.18, 0.3, (p) => smallFish(p, paint, distinct(paint, [cream, line], 90)), -0.2, own[3] < 0.5, 0.04);
        }
        if (own[4] <= helpers) pen.at(x + across * (own[5] < 0.5 ? 0.4 : 0.62), floor - 1.26, 0.17, (p) => smallFish(p, distinct(sea, [paints[wrap(place + 1, paints.length)], ...paints], 80), cream), (own[6] - 0.5) * 0.4, own[7] < 0.5, 0.06);
      }
    }
    ctx.restore();
  },
};
