import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'craterSize', label: 'Crater Size', min: 0.85, max: 1.12, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'heightBands', label: 'Height Bands', min: 3, max: 8, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'campers', label: 'Campers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Palette ─────────

/** Named tones of the palette. With a single foreground colour they are steps between ink and pale. */
interface Paint {
  by: (level: number) => string;
  /** The palette's colour closest to a hue, at a brightness; `mono` is the step for a single colour */
  hue: (hue: number, level: number, mono?: number) => string;
  line: string;
  white: string;
  cream: string;
  bright: string[];
}

function paintOf(look: Look): Paint {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const hue = (h: number, level: number, mono = level) => (single ? by(mono) : near(look, h, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  return {
    by,
    hue,
    line: lerpColor(ink, hue(20, 0.2), 0.3),
    white,
    cream: lerpColor(pale, hue(38, 0.84, 0.94), 0.5),
    bright: single ? [by(0.88), by(0.34), by(0.66), by(0.5), by(0.78), by(0.24)] : [hue(4, 0.52), hue(44, 0.68), hue(208, 0.42), hue(158, 0.46), hue(300, 0.44), hue(20, 0.7)],
  };
}
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];
type Stance = 'stand' | 'wave' | 'cheer' | 'hips' | 'reach' | 'up' | 'walk' | 'think' | 'seat' | 'floor' | 'climb' | 'shrug';

/** Common ways to stand, with the feet on y = 0. Who has a `seat` sits on y = 0 with the legs below. */
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.25, -0.98]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh', arms: [1, 1] },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.24, -0.98], [0.24, -0.98]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh', arms: [-1, 1] },
  hips: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.52], [0.1, -0.52]], feet: [[-0.09, 0], [0.09, 0]], face: 0 },
  reach: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.27, -0.76], [0.29, -0.68]], feet: [[-0.09, 0], [0.09, 0]] },
  up: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.99], [0.26, -0.94]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.2 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.17, -0.55], [-0.12, -0.5]], feet: [[-0.16, -0.02], [0.15, 0]] },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.12, -0.58], [0.1, -0.79]], feet: [[-0.07, 0], [0.07, 0]], nod: 0.1, mood: 'puff' },
  seat: { hip: [0, -0.05], neck: [0, -0.37], hands: [[0.24, -0.24], [0.26, -0.2]], feet: [[0.2, 0.2], [0.24, 0.2]] },
  floor: { hip: [0, -0.07], neck: [-0.03, -0.39], hands: [[0.2, -0.26], [0.24, -0.22]], feet: [[0.34, -0.03], [0.38, -0.03]] },
  climb: { hip: [0, -0.42], neck: [0.03, -0.74], hands: [[0.17, -0.94], [0.19, -0.78]], feet: [[0.14, -0.12], [0.1, 0.02]], nod: -0.15 },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.25, -0.64], [0.25, -0.64]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open' },
};// ── On the map ─────────

/** A round outline that keeps its bumps at every size, so that height bands never cross */
function rimPoints(own: readonly number[], x: number, y: number, r: number): Dot[] {
  return Array.from({ length: 14 }, (_, i) => {
    const a = (i / 14) * TAU;
    const bump = 1 + 0.07 * Math.sin(a * 2 + own[0] * 6) + 0.05 * Math.sin(a * 3 + own[1] * 6) + 0.025 * Math.sin(a * 5 + own[2] * 6);
    return [x + Math.cos(a) * r * bump, y + Math.sin(a) * r * bump * 0.9];
  });
}

function goat(pen: Pen, look: Look, body: string, dark: string, horn: string) {
  for (const x of [-0.22, 0.16]) pen.limb(dark, [[x + 0.07, -0.3], [x + 0.08, 0]], [0.045, 0.035]);
  pen.blob(body, [[-0.36, -0.56], [0, -0.6], [0.3, -0.62], [0.34, -0.34], [0, -0.24], [-0.34, -0.3]]);
  pen.poly(body, [[-0.34, -0.54], [-0.5, -0.66], [-0.38, -0.42]]);
  for (const x of [-0.26, 0.22]) pen.limb(body, [[x, -0.34], [x, 0]], [0.055, 0.04]);
  pen.limb(body, [[0.26, -0.52], [0.4, -0.8]], [0.13, 0.09]);
  pen.limb(horn, [[0.38, -0.92], [0.28, -1.1], [0.14, -1.1]], [0.045, 0.04, 0.015]);
  pen.blob(body, [[0.3, -0.92], [0.46, -0.98], [0.72, -0.8], [0.68, -0.7], [0.44, -0.72]]);
  pen.poly(body, [[0.32, -0.9], [0.18, -0.86], [0.32, -0.8]]);
  pen.poly(lerpColor(body, look.pale, 0.5), [[0.5, -0.72], [0.62, -0.7], [0.54, -0.54]]);
  pen.disc(distinct(body, [look.ink, look.pale], 90), 0.5, -0.86, 0.032);
}

function tent(pen: Pen, tone: string, second: string, inside: string, line: string) {
  pen.poly(lerpColor(tone, line, 0.25), [[0, -0.62], [0.5, -0.5], [0.74, 0], [0.4, 0.03]]);
  pen.poly(tone, [[0, -0.62], [0.42, 0.04], [-0.42, 0.04]]);
  for (const [a, b] of [[0.16, 0.34], [0.6, 0.8]]) pen.facet(second, [-0.42 * a, -0.62 + 0.66 * a], [0.42 * a, -0.62 + 0.66 * a], [0.42 * b, -0.62 + 0.66 * b], [-0.42 * b, -0.62 + 0.66 * b]);
  pen.poly(inside, [[0, -0.36], [0.15, 0.04], [-0.15, 0.04]]);
  pen.line(line, 0.03, [0, -0.62], [0, -0.72]);
}

function rowBoat(pen: Pen, tone: string, inner: string, half: number) {
  pen.ball(inner, 0, -0.12, half * 0.96, 0.07);
  pen.form(tone, (c) => {
    c.moveTo(-half, -0.14);
    c.quadraticCurveTo(0, 0, half, -0.14);
    c.quadraticCurveTo(half * 0.8, 0.14, half * 0.5, 0.14);
    c.lineTo(-half * 0.5, 0.14);
    c.quadraticCurveTo(-half * 0.8, 0.14, -half, -0.14);
  });
}

// scheme-mode: semantic — bg tints the lowland, foregrounds for heights, lakes, tents and clothes
export const craterLakeCampers: PatternGenerator = {
  name: 'crater-lake-campers',
  displayName: 'Crater Lake Campers',
  description:
    'Every old volcano has a lake, and every lake has somebody who found it first: tents on the rim, a rowing boat with a brass band, one crater that is still warm and is used for eggs, and a cloud that takes a bath.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const craterSize = getParam(options, paramDefs, 'craterSize');
    const heightBands = Math.round(getParam(options, paramDefs, 'heightBands'));
    const campers = getParam(options, paramDefs, 'campers');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const paint = paintOf(look);
    const { by, hue, line, white, cream, bright } = paint;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 84);
    const [slideX, slideY, firstStory, firstLake] = rolls(forkRand(rand), 4);
    const craterAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.62, 1.3];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const low = night ? lerpColor(bg, hue(140, 0.34, 0.3), 0.6) : hue(120, 0.66, 0.78);
    const mid = night ? hue(60, 0.44, 0.4) : lerpColor(hue(46, 0.8, 0.62), cream, 0.25);
    const highest = night ? hue(18, 0.48, 0.55) : hue(16, 0.5, 0.4);
    /** Lowland green, then sand, then the red of the rim */
    const heightTone = (t: number) => (t < 0.5 ? lerpColor(low, mid, t * 2) : lerpColor(mid, highest, t * 2 - 1));
    const lakes = single ? [by(0.3), by(0.2), by(0.38)] : [hue(200, 0.46), hue(174, 0.48), hue(222, 0.38), hue(190, 0.58)];
    const gold = hue(44, 0.72, 0.92);
    const wood = hue(24, 0.38, 0.3);

    interface Crater {
      x: number;
      y: number;
      r: number;
      own: number[];
      col: number;
      row: number;
      story: number;
    }
    const craterOf = (col: number, row: number): Crater => {
      const own = rolls(craterAt(row, col), 9);
      return {
        x: offX + (col + wrap(row, 2) * 0.5) * across + (own[3] - 0.5) * 0.24,
        y: offY + row * down + (own[4] - 0.5) * 0.2,
        r: (0.37 + own[5] * 0.12) * craterSize,
        own,
        col,
        row,
        story: wrap(col * 3 + row * 4 + Math.floor(firstStory * 7), 7),
      };
    };
    const craters: Crater[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      for (let col = Math.floor((-halfX - offX) / across) - 2; col * across + offX < halfX + across; col++) craters.push(craterOf(col, row));
    }

    // ── Heights: all lowest bands first, so that neighbours grow together ─────────
    pen.flat(low, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let i = 1; i <= heightBands; i++) {
      const t = i / heightBands;
      const tone = heightTone(t);
      ctx.beginPath();
      for (const { x, y, r, own } of craters) traceSmooth(ctx, rimPoints(own, x, y, r + 0.46 * (1 - t) + 0.1));
      ctx.lineWidth = Math.max(0.02, 1.4 / unit);
      ctx.strokeStyle = lerpColor(tone, line, 0.2);
      ctx.stroke();
      ctx.fillStyle = tone;
      ctx.fill();
    }

    // ── Paths from lake to lake ─────────
    const trail = lerpColor(cream, white, 0.4);
    for (const a of craters) {
      const b = craterOf(a.col + 1, a.row);
      const c = craterOf(a.col + (wrap(a.row, 2) ? 1 : 0), a.row + 1);
      for (const [k, to] of [b, c].entries()) {
        if (k && a.own[6] < 0.35) continue;
        const [dx, dy] = [to.x - a.x, to.y - a.y];
        const far = Math.hypot(dx, dy);
        const [ux, uy] = [dx / far, dy / far];
        const start: Dot = [a.x + ux * a.r * 1.04, a.y + uy * a.r * 0.95];
        const end: Dot = [to.x - ux * to.r * 1.04, to.y - uy * to.r * 0.95];
        const bend = (a.own[7] - 0.5) * 0.5 + (a.own[7] < 0.5 ? -0.08 : 0.08);
        const points: Dot[] = [start, [mix(start[0], end[0], 0.33) - uy * bend, mix(start[1], end[1], 0.33) + ux * bend], [mix(start[0], end[0], 0.67) + uy * bend, mix(start[1], end[1], 0.67) - ux * bend], end];
        pen.curve(lerpColor(mid, line, 0.42), 0.052, points);
        pen.curve(trail, 0.03, points);
      }
    }

    // ── Trees as round dots ─────────
    const cell = 0.21;
    const [woodDark, woodLight] = [hue(145, 0.34, 0.3), hue(130, 0.46, 0.5)];
    for (let j = Math.floor((-halfY - offY) / cell) - 1; j * cell + offY < halfY + cell; j++) for (let i = Math.floor((-halfX - offX) / cell) - 1; i * cell + offX < halfX + cell; i++) {
      const own = rolls(treeAt(j, i), 4);
      const [x, y] = [i * cell + offX + own[0] * 0.12, j * cell + offY + own[1] * 0.12];
      if (own[2] < 0.35) continue;
      let near2 = 9;
      for (const c of craters) near2 = Math.min(near2, Math.hypot(x - c.x, (y - c.y) / 0.9) - c.r);
      if (near2 < 0.3) continue;
      const r = 0.05 + own[3] * 0.035;
      pen.ball(own[3] < 0.5 ? woodDark : woodLight, x, y, r, r, 0, 0.009);
      pen.disc(lerpColor(woodLight, white, 0.24), x - r * 0.25, y - r * 0.3, r * 0.36);
    }

    // ── Craters with their lakes ─────────
    for (const { x, y, r, own, col, row, story } of craters) {
      if (Math.abs(x) > halfX + 0.9 || Math.abs(y) > halfY + 1) continue;
      const warm = story === 3;
      const inner = lerpColor(highest, line, 0.45);
      const lake = warm ? hue(14, 0.52, 0.75) : from(lakes, col + row * 2 + Math.floor(firstLake * 4));
      pen.blob(lerpColor(highest, white, 0.3), rimPoints(own, x, y, r * 1.08), 0.016);
      pen.blob(inner, rimPoints(own, x, y, r * 0.98), 0.01);
      pen.blob(lerpColor(inner, highest, 0.4), rimPoints(own, x, y + 0.02, r * 0.92), 0);
      // Water stands in bands as well
      for (const [k, s] of [0.86, 0.68, 0.46].entries()) pen.blob(warm ? lerpColor(lake, hue(46, 0.8, 0.98), k * 0.42) : lerpColor(lake, k ? ink : white, k ? (k - 0.6) * 0.17 : 0.3), rimPoints(own, x, y + 0.03, r * s), k ? 0 : 0.01);
      if (warm) continue;
      for (const [u, v, w] of [[-0.42, -0.3, 0.09], [0.3, -0.42, 0.07], [0.44, 0.36, 0.08], [-0.3, 0.48, 0.06]]) pen.curve(lerpColor(lake, white, 0.6), 0.014, [[x + u * r - w, y + v * r], [x + u * r - w / 2, y + v * r - 0.018], [x + u * r, y + v * r], [x + u * r + w / 2, y + v * r - 0.018], [x + u * r + w, y + v * r]]);
    }

    // ── Who found them ─────────
    const sorted = [...craters].sort((a, b) => a.y - b.y);
    for (const { x, y, r, own, col, row, story } of sorted) {
      if (Math.abs(x) > halfX + 1.1 || Math.abs(y) > halfY + 1.2) continue;
      const key = col * 3 + row * 5 + 70;
      const side = own[8] < 0.5 ? -1 : 1;
      const person = (k: number, px: number, py: number, pose: Pose, size = 0.42, held?: Extras['held'], flip = false, shade = true) => {
        const mine = rolls(wearAt(row, col, k, 1), 2);
        if (mine[0] > campers) return;
        const wear = wearOf(look, wearAt(row, col, k), mid, [hue(4, 0.5, 0.2), hue(212, 0.38, 0.35), white, hue(300, 0.42, 0.3), hue(44, 0.74, 0.8)]);
        if (shade) pen.disc(withAlpha(line, 0.24), px, py, size * 0.2, size * 0.06);
        pen.at(px, py, size, (p) => drawPerson(p, { ...wear, hat: from(['straw', 'none', 'cap', 'bobble', 'none', 'scarf'] as const, key + k) }, pose, { held }), 0, flip, 0.024);
      };
      const camp = (px: number, py: number, k: number) => {
        pen.disc(withAlpha(line, 0.22), px + 0.05, py + 0.01, 0.26, 0.06);
        pen.at(px, py, 0.44, (p) => tent(p, from(bright, key + k), cream, ink, line), 0, side < 0, 0.028);
      };
      const nanny = (px: number, py: number, k: number, size = 0.34) => {
        const fur = from([white, lerpColor(ink, cream, 0.2), hue(12, 0.34, 0.35)], key + k);
        pen.disc(withAlpha(line, 0.22), px, py, size * 0.36, size * 0.09);
        pen.at(px, py, size, (p) => goat(p, look, fur, lerpColor(fur, line, 0.3), hue(40, 0.56, 0.45)), 0, (key + k) % 2 === 0, 0.036);
      };
      // Goats and walkers on the slopes
      if (own[7] < 0.62) nanny(x - side * (r + 0.24), y - r * 0.55, 0);
      if (own[6] < 0.45) nanny(x + side * (r + 0.05), y + r + 0.2, 1, 0.3);
      if (story === 0) {
        // A tent on the rim, and somebody proud of it
        camp(x + side * (r + 0.14), y - r * 0.5, 0);
        person(0, x + side * (r * 0.62), y - r * 0.78, STANCES.cheer, 0.44);
        // Swimmer
        const sx = x - side * r * 0.24;
        for (const k of [0, 1]) pen.stroke(withAlpha(white, 0.7), 0.012, (c) => c.ellipse(sx, y + 0.12, 0.13 + k * 0.05, 0.035 + k * 0.014, 0, 0, TAU));
        pen.clip((c) => c.rect(sx - 0.3, y - 0.4, 0.6, 0.52), () => person(1, sx, y + 0.36, STANCES.wave, 0.44, undefined, side < 0, false));
      } else if (story === 1) {
        // The brass band has a boat
        const gown = hue(4, 0.48, 0.3);
        pen.disc(withAlpha(ink, 0.22), x, y + 0.2, 0.34, 0.06);
        pen.ball(lerpColor(wood, ink, 0.4), x, y + 0.07, 0.31, 0.05);
        for (const [k, dx] of [-0.2, 0, 0.2].entries()) {
          const wear = { ...wearOf(look, wearAt(row, col, k), from(lakes, key), [gown]), top: gown, trim: gold, cloth: 0, hat: 'cap' as const, hatColor: gown, sleeve: 0.95 };
          pen.at(x + dx, y + 0.22, 0.46, (p) => drawPerson(p, wear, { ...STANCES.reach, hands: [[0.12, -0.72], [0.18, -0.7]], mood: 'puff' }, { held: [null, (h) => {
            if (k === 1) {
              h.ball(gold, 0.04, 0.06, 0.12, 0.12);
              h.disc(lerpColor(gold, line, 0.3), 0.04, 0.06, 0.05);
              h.limb(gold, [[0.12, 0.02], [0.16, -0.16], [0.14, -0.26]], [0.03, 0.05, 0.12]);
            } else h.limb(gold, [[-0.12, -0.13], [0.12, -0.08], [0.24, -0.06]], [0.018, 0.025, 0.09]);
          }] }), 0, k === 2, 0.022);
        }
        pen.at(x, y + 0.2, 0.76, (p) => rowBoat(p, hue(208, 0.36, 0.7), wood, 0.46), 0, false, 0.018);
        for (const [dx, dy] of [[-0.3, -0.4], [0.02, -0.5], [0.3, -0.38]]) {
          pen.ball(cream, x + dx, y + dy, 0.03, 0.024, -0.3, 0.008);
          pen.line(cream, 0.014, [x + dx + 0.026, y + dy], [x + dx + 0.026, y + dy - 0.1], [x + dx + 0.07, y + dy - 0.075]);
        }
        person(4, x + side * (r + 0.16), y + r * 0.62, STANCES.cheer, 0.4);
      } else if (story === 2) {
        // A cloud takes a bath
        const cy = y + 0.02;
        pen.ball(withAlpha(white, 0.5), x, cy + 0.12, r * 0.66, 0.07, 0, 0);
        const puff = lerpColor(white, hue(200, 0.8, 0.96), 0.2);
        const cloud = (c: Ctx) => {
          c.moveTo(x - 0.27, cy + 0.12);
          c.bezierCurveTo(x - 0.4, cy + 0.02, x - 0.3, cy - 0.12, x - 0.18, cy - 0.09);
          c.bezierCurveTo(x - 0.17, cy - 0.26, x + 0.06, cy - 0.28, x + 0.09, cy - 0.14);
          c.bezierCurveTo(x + 0.24, cy - 0.2, x + 0.38, cy, x + 0.27, cy + 0.12);
          c.closePath();
        };
        pen.form(puff, cloud, 0.018);
        for (const s of [-1, 1]) {
          pen.arc(ink, 0.016, x + s * 0.075, cy - 0.03, 0.03, Math.PI * 1.1, Math.PI * 1.9);
          pen.disc(hue(355, 0.7, 0.7), x + s * 0.13, cy + 0.02, 0.026, 0.017);
        }
        pen.arc(ink, 0.016, x, cy, 0.036, 0.1 * Math.PI, 0.9 * Math.PI);
        // With a duck
        pen.ball(gold, x + r * 0.62, cy + 0.17, 0.062, 0.042);
        pen.ball(gold, x + r * 0.62 + 0.04, cy + 0.105, 0.036);
        pen.poly(hue(16, 0.56, 0.3), [[x + r * 0.62 + 0.07, cy + 0.095], [x + r * 0.62 + 0.11, cy + 0.11], [x + r * 0.62 + 0.07, cy + 0.125]], 0.008);
        // A towel is ready
        person(0, x - side * (r + 0.12), y + r * 0.7, { ...STANCES.reach, mood: 'laugh' }, 0.44, [null, (h) => h.box(hue(4, 0.52, 0.4), -0.03, -0.05, 0.22, 0.34, 0.03)], side < 0);
        camp(x + side * (r + 0.18), y + r * 0.2, 1);
      } else if (story === 3) {
        // Still warm: eggs
        for (const [k, [dx, dy]] of ([[-0.16, -0.02], [0.05, -0.1], [0.2, 0.06], [0, 0.1]] as const).entries()) {
          pen.ball(white, x + dx, y + dy + 0.02, 0.052, 0.066, (k - 1.5) * 0.4);
          pen.disc(lerpColor(white, line, 0.12), x + dx + 0.015, y + dy + 0.04, 0.026, 0.03);
        }
        for (const dx of [-0.18, 0.02, 0.22]) pen.curve(withAlpha(white, 0.85), 0.026, [[x + dx, y - 0.2], [x + dx + 0.04, y - 0.3], [x + dx - 0.03, y - 0.4], [x + dx + 0.03, y - 0.52]]);
        person(0, x + side * (r + 0.08), y + r * 0.42, { ...STANCES.reach, hands: [[0.24, -0.6], [0.28, -0.56]] }, 0.48, [null, (h) => {
          h.line(line, 0.03, [0, 0], [0.34, 0.12]);
          h.ball(line, 0.42, 0.14, 0.11, 0.045);
          h.ball(white, 0.42, 0.09, 0.05, 0.06);
        }], side > 0);
        person(1, x - side * (r + 0.12), y + r * 0.66, STANCES.floor, 0.46, [null, (h) => h.box(white, -0.03, -0.04, 0.09, 0.07, 0.02)], side < 0);
      } else if (story === 4) {
        // An angler and what he does not see
        const bx = x - 0.04;
        pen.disc(withAlpha(ink, 0.22), bx, y + 0.14, 0.3, 0.05);
        person(0, bx - 0.04, y + 0.02, { ...STANCES.seat, mood: 'sleep', nod: 0.2 }, 0.5, [null, (h) => {
          h.line(line, 0.024, [-0.04, 0.05], [0.44, -0.34]);
          h.line(cream, 0.01, [0.44, -0.34], [0.48, 0.16]);
        }], side < 0, false);
        pen.at(bx, y + 0.13, 0.7, (p) => rowBoat(p, hue(4, 0.48, 0.6), wood, 0.4), 0, false, 0.02);
        const fx = bx + (side < 0 ? -1 : 1) * 0.24;
        pen.blob(gold, [[fx - 0.05, y + 0.24], [fx - 0.02, y + 0.1], [fx + 0.05, y + 0.06], [fx + 0.09, y + 0.12], [fx + 0.06, y + 0.24]]);
        pen.disc(ink, fx + 0.05, y + 0.11, 0.013);
        camp(x + side * (r + 0.08), y - r * 0.66, 2);
        person(1, x - side * (r + 0.13), y + r * 0.66, STANCES.up, 0.42, undefined, side < 0);
      } else if (story === 5) {
        // Two found it at the same time
        for (const s of [-1, 1]) {
          const px = x + s * (r + 0.06);
          const py = y - r * 0.36;
          const tone = s < 0 ? hue(4, 0.5, 0.3) : hue(212, 0.4, 0.6);
          pen.line(line, 0.026, [px, py], [px, py - 0.5]);
          pen.poly(tone, [[px, py - 0.5], [px + s * 0.24, py - 0.44], [px + s * 0.18, py - 0.38], [px + s * 0.24, py - 0.31], [px, py - 0.29]]);
          pen.disc(cream, px + s * 0.09, py - 0.4, 0.03);
          person(s + 1, px + s * 0.15, py + 0.06, s < 0 ? STANCES.hips : STANCES.shrug, 0.44);
        }
        pen.at(x, y + 0.1, 0.62, (p) => {
          p.ball(hue(44, 0.74, 0.92), 0, 0, 0.32, 0.12);
          p.ball(lerpColor(lakes[0], ink, 0.1), 0, 0, 0.17, 0.05);
          for (let i = 0; i < 6; i++) p.disc(hue(4, 0.5, 0.35), ...([Math.cos(i * 1.047) * 0.25, Math.sin(i * 1.047) * 0.085] as const), 0.04, 0.025);
        }, 0, false, 0.02);
      } else {
        // Two tents, a fire, and swimmers in a row
        camp(x + side * (r + 0.12), y - r * 0.42, 3);
        const [fx, fy] = [x - side * (r + 0.1), y + r * 0.74];
        for (const s of [-1, 1]) pen.limb(wood, [[fx - s * 0.07, fy + 0.01], [fx + s * 0.07, fy - 0.03]], [0.018, 0.018]);
        pen.blob(hue(16, 0.58, 0.6), [[fx - 0.06, fy - 0.04], [fx - 0.05, fy - 0.12], [fx, fy - 0.22], [fx + 0.05, fy - 0.12], [fx + 0.06, fy - 0.04]]);
        pen.blob(gold, [[fx - 0.03, fy - 0.04], [fx, fy - 0.13], [fx + 0.03, fy - 0.04]], 0);
        person(0, fx - side * 0.2, fy, STANCES.floor, 0.44, undefined, side < 0);
        for (const [k, dx] of [-0.17, 0.02, 0.2].entries()) {
          if (Math.abs(dx) > r * 0.6) continue;
          const wear = wearOf(look, wearAt(row, col, k + 5), from(lakes, key));
          const hy = y + 0.04 + (k % 2) * 0.06;
          pen.stroke(withAlpha(white, 0.75), 0.013, (c) => c.ellipse(x + dx, hy + 0.05, 0.08, 0.024, 0, 0, TAU));
          pen.clip((c) => c.rect(x + dx - 0.2, hy - 0.3, 0.4, 0.35), () => pen.at(x + dx, hy, 0.06, (p) => drawHead(p, { ...wear, hat: k === 1 ? 'cap' : 'none' }, 0, k === 2 ? 'laugh' : 'smile'), 0, false, 0.15));
        }
      }
    }
    ctx.restore();
  },
};
