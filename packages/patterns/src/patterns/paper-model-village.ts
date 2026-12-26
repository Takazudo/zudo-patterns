import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foldLines', label: 'Fold Lines', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Draws a paper figure in passes: a shadow, the white margin that scissors left, and the print on top. */
class Cutout extends Pen {
  constructor(
    ctx: Ctx,
    look: Look,
    pixel: number,
    rim: number,
    /** Colour of the whole silhouette, or null for the print */
    readonly tone: string | null,
    /** Width of the margin in pixels */
    readonly margin: number,
  ) {
    super(ctx, look, pixel, rim);
  }
  protected override fork(pixel: number, rim: number): Pen {
    return new Cutout(this.ctx, this.look, pixel, rim, this.tone, this.margin);
  }
  override form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, tone, margin, pixel } = this;
    if (tone === null) super.form(color, trace, rim, edge);
    else if (rim > 0) {
      ctx.beginPath();
      trace(ctx);
      ctx.lineJoin = 'round';
      ctx.lineWidth = (margin * 2) / pixel;
      ctx.strokeStyle = tone;
      ctx.stroke();
      ctx.fillStyle = tone;
      ctx.fill();
    }
  }
  override stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    if (this.tone === null) super.stroke(color, width, trace);
    else super.stroke(this.tone, width + (this.margin * 2) / this.pixel, trace);
  }
  override clip(trace: (ctx: Ctx) => void, draw: () => void) {
    if (this.tone === null) super.clip(trace, draw);
  }
}

/** A figure cut out of paper. `margin` is in the units of `pen`. */
function cutOut(pen: Pen, x: number, y: number, size: number, margin: number, paper: string, shadow: string, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = 0.02) {
  const width = Math.max(1.2, margin * pen.pixel);
  const shift = (width * 0.9) / pen.pixel;
  for (const tone of [shadow, paper, null]) {
    const by = tone === shadow ? shift : 0;
    new Cutout(pen.ctx, pen.look, pen.pixel, pen.rim, tone, width).at(x + by, y + by * 1.2, size, draw, turn, mirror, rim);
  }
}

/** A hand that pinches something at (0, 0) between thumb and fingers; the arm goes to the right */
function pinchHand(pen: Pen, skin: string, sleeve: string, trim: string) {
  const crease = lerpColor(skin, pen.look.ink, 0.45);
  // Fingers behind, palm, thumb in front
  for (const [y, x, w] of [[0.42, 0.34, 0.12], [0.25, 0.2, 0.13]] as const) pen.limb(skin, [[1.2, 0.1 + y * 0.4], [0.72, y - 0.12], [x, y]], [0.2, 0.15, w]);
  pen.limb(sleeve, [[1.8, 0.02], [3.6, -0.3]], [0.46, 0.56]);
  pen.limb(trim, [[1.74, 0.02], [1.92, -0.01]], [0.48, 0.48]);
  pen.blob(skin, [[1.72, -0.34], [1.2, -0.48], [0.8, -0.4], [0.62, -0.05], [0.8, 0.3], [1.2, 0.42], [1.72, 0.34]]);
  pen.limb(skin, [[1.1, -0.32], [0.62, -0.38], [0.24, -0.2], [0.02, -0.03]], [0.2, 0.15, 0.13, 0.1]);
  pen.limb(skin, [[1.02, 0.2], [0.56, 0.26], [0.04, 0.06]], [0.18, 0.13, 0.1]);
  pen.disc(lerpColor(skin, pen.look.pale, 0.45), 0.09, -0.1, 0.07, 0.05, -0.7);
  pen.curve(crease, 0.03, [[0.98, -0.12], [0.86, 0.04], [0.92, 0.2]]);
}

// ── Folded paper, seen from a corner ─────────

type Spot = readonly [number, number, number];
const iso = (x: number, y: number, z: number): Dot => [(x - y) * 0.866, (x + y) * 0.5 - z];

type Roof = 'gable' | 'cross' | 'hip' | 'flat' | 'crenels';
type Trim = 'windows' | 'door' | 'shop' | 'clock' | 'bricks' | 'planks' | 'plain' | 'glass' | 'arch';
interface Block {
  at: Spot;
  size: Spot;
  roof: Roof;
  /** How high the roof is */
  top?: number;
  left?: Trim;
  right?: Trim;
  /** Which of the sheet's colours: wall, roof */
  paint?: readonly [number, number];
}
interface Paper {
  look: Look;
  line: string;
  white: string;
  tones: readonly string[];
  /** 0 to 1: how many of the printed fold lines show */
  folds: number;
  lit: string;
}

const HOUSES: readonly (readonly Block[])[] = [
  [{ at: [0, 0, 0], size: [0.34, 0.26, 0.2], roof: 'gable', left: 'door', right: 'windows' }, { at: [0.06, 0.05, 0.26], size: [0.06, 0.06, 0.12], roof: 'flat', left: 'bricks', right: 'bricks', paint: [2, 2] }],
  // A church
  [{ at: [0.0, 0, 0], size: [0.42, 0.22, 0.2], roof: 'gable', left: 'arch', right: 'arch' }, { at: [0.3, 0.04, 0], size: [0.16, 0.16, 0.42], roof: 'hip', top: 0.26, left: 'clock', right: 'door' }],
  // A shop with rooms above
  [{ at: [0, 0, 0], size: [0.3, 0.26, 0.36], roof: 'flat', left: 'shop', right: 'windows' }],
  // A tower to defend
  [{ at: [0.02, 0.02, 0], size: [0.24, 0.24, 0.44], roof: 'crenels', left: 'arch', right: 'bricks' }, { at: [0.22, 0.02, 0], size: [0.2, 0.18, 0.2], roof: 'crenels', left: 'door', right: 'bricks' }],
  // A town house
  [{ at: [0, 0, 0], size: [0.22, 0.24, 0.44], roof: 'cross', top: 0.16, left: 'windows', right: 'windows' }],
  // A barn
  [{ at: [0, 0, 0], size: [0.32, 0.3, 0.2], roof: 'cross', top: 0.18, left: 'planks', right: 'planks', paint: [1, 0] }],
  // The school with a clock
  [{ at: [0, 0, 0], size: [0.46, 0.22, 0.24], roof: 'hip', top: 0.13, left: 'windows', right: 'windows' }, { at: [0.15, 0.08, 0.26], size: [0.12, 0.1, 0.16], roof: 'hip', top: 0.13, left: 'clock', right: 'plain', paint: [2, 0] }],
  // Glass
  [{ at: [0, 0, 0], size: [0.4, 0.24, 0.17], roof: 'gable', top: 0.13, left: 'glass', right: 'glass', paint: [3, 3] }],
  // A mill; its sails are added later
  [{ at: [0.03, 0.03, 0], size: [0.22, 0.22, 0.36], roof: 'hip', top: 0.17, left: 'door', right: 'windows' }],
  // Two cottages in one
  [{ at: [0, 0.02, 0], size: [0.24, 0.24, 0.17], roof: 'cross', left: 'windows', right: 'door' }, { at: [0.2, 0, 0], size: [0.22, 0.24, 0.3], roof: 'gable', left: 'door', right: 'windows', paint: [2, 1] }],
  // The railway station
  [{ at: [0, 0, 0], size: [0.5, 0.2, 0.18], roof: 'gable', top: 0.1, left: 'arch', right: 'door' }, { at: [0.18, 0.06, 0.14], size: [0.14, 0.14, 0.18], roof: 'cross', top: 0.11, left: 'clock', right: 'plain' }],
  // A lighthouse of three boxes
  [{ at: [0, 0, 0], size: [0.26, 0.26, 0.2], roof: 'flat', left: 'door', right: 'bricks' }, { at: [0.035, 0.035, 0.2], size: [0.19, 0.19, 0.2], roof: 'flat', left: 'windows', right: 'plain', paint: [1, 1] }, { at: [0.07, 0.07, 0.4], size: [0.12, 0.12, 0.11], roof: 'hip', top: 0.11, left: 'glass', right: 'glass', paint: [2, 1] }],
  // A crooked inn
  [{ at: [0, 0, 0], size: [0.28, 0.28, 0.18], roof: 'flat', left: 'door', right: 'windows' }, { at: [-0.03, -0.03, 0.18], size: [0.34, 0.34, 0.16], roof: 'cross', top: 0.2, left: 'planks', right: 'windows', paint: [2, 1] }],
];
const [CHURCH, MILL] = [1, 8];

/** One printed wall; `at` gives the place for a part of the width and of the height */
function wall(pen: Pen, paper: Paper, color: string, trim: Trim, at: (u: number, v: number) => Dot, w: number, h: number, shade: number) {
  const { look, line, white, tones, lit } = paper;
  const dim = (tone: string) => lerpColor(tone, look.ink, shade);
  const panel = (tone: string, u: number, v: number, u2: number, v2: number, rim = 0.007) => pen.poly(dim(tone), [at(u, v), at(u2, v), at(u2, v2), at(u, v2)], rim);
  pen.poly(dim(color), [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
  const fine = pen.pixel > 80;
  if (trim === 'bricks' && fine) for (let j = 0; j < h / 0.05; j++) for (let i = 0; i < w / 0.08; i++) {
    if ((i * 7 + j * 5) % 4 === 0) continue;
    const [u, v] = [(i + (j % 2) * 0.5) * (0.08 / w), j * (0.05 / h)];
    if (u + 0.06 / w < 1 && v + 0.035 / h < 1) pen.facet(dim(lerpColor(color, line, 0.24)), at(u, v + 0.012 / h), at(u + 0.06 / w, v + 0.012 / h), at(u + 0.06 / w, v + 0.036 / h), at(u, v + 0.036 / h));
  }
  if (trim === 'planks') {
    for (let i = 1; i < w / 0.045; i++) pen.line(dim(lerpColor(color, line, 0.35)), 0.006, at((i * 0.045) / w, 0), at((i * 0.045) / w, 1));
    panel(white, 0.28, 0, 0.72, 0.62);
    pen.line(dim(line), 0.01, at(0.28, 0), at(0.72, 0.62));
    pen.line(dim(line), 0.01, at(0.72, 0), at(0.28, 0.62));
  }
  if (trim === 'windows' || trim === 'shop') {
    const [rows, cols] = [Math.max(1, Math.round(h / 0.15)), Math.max(2, Math.round(w / 0.12))];
    for (let j = trim === 'shop' ? 1 : 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [u, v] = [(i + 0.5) / cols, (j + 0.52) / rows];
      const [a, b] = [0.27 / cols, 0.27 / rows];
      panel((i + j) % 3 ? lit : lerpColor(tones[3], line, 0.3), u - a, v - b, u + a, v + b);
      if (fine) {
        pen.line(dim(white), 0.008, at(u, v - b), at(u, v + b));
        pen.line(dim(white), 0.008, at(u - a, v), at(u + a, v));
      }
      panel(white, u - a * 1.3, v - b * 1.35, u + a * 1.3, v - b, 0.005);
    }
  }
  if (trim === 'shop') {
    panel(lit, 0.08, 0.06, 0.6, 0.3);
    panel(tones[0], 0.68, 0, 0.9, 0.32);
    // An awning that stands out
    for (let i = 0; i < 6; i++) {
      const [a, b] = [i / 6, (i + 1) / 6];
      const low = (u: number): Dot => [at(u, 0.3)[0] - 0.05, at(u, 0.3)[1] + 0.03];
      pen.poly(i % 2 ? white : tones[0], [at(a, 0.42), at(b, 0.42), low(b), low(a)], 0.007);
    }
  }
  if (trim === 'door') {
    const wide = Math.min(0.3, 0.09 / w);
    panel(tones[0], 0.5 - wide / 2, 0, 0.5 + wide / 2, Math.min(0.72, 0.15 / h));
    pen.disc(lit, ...at(0.5 + wide * 0.28, 0.07 / h), 0.008);
    if (w > 0.2) for (const u of [0.18, 0.82]) panel(lit, u - 0.1, 0.42, u + 0.1, 0.42 + 0.075 / h);
  }
  if (trim === 'arch' || trim === 'clock') {
    const count = trim === 'clock' ? 1 : Math.max(1, Math.round(w / 0.13));
    for (let i = 0; i < count; i++) {
      const u = (i + 0.5) / count;
      const [a, v, top] = [Math.min(0.24, 0.034 / w), 0.2, Math.min(0.62, 0.13 / h + 0.2)];
      pen.form(dim(lit), (c) => {
        c.moveTo(...at(u - a, v));
        c.lineTo(...at(u - a, top));
        const [x, y] = at(u, top + 0.06 / h);
        c.quadraticCurveTo(...at(u - a, top + 0.045 / h), x, y);
        c.quadraticCurveTo(...at(u + a, top + 0.045 / h), ...at(u + a, top));
        c.lineTo(...at(u + a, v));
        c.closePath();
      }, 0.007);
    }
    if (trim === 'clock') {
      const [x, y] = at(0.5, 0.78);
      pen.ball(dim(white), x, y, 0.036, 0.04, 0, 0.009);
      pen.line(line, 0.007, [x, y], [x, y - 0.024]);
      pen.line(line, 0.007, [x, y], [x + 0.014, y + 0.008]);
    }
  }
  if (trim === 'glass') for (let i = 0; i <= 4; i++) {
    pen.line(white, 0.012, at(i / 4, 0), at(i / 4, 1));
    if (i < 3) pen.line(white, 0.012, at(0, i / 2), at(1, i / 2));
  }
}

function dashes(pen: Pen, color: string, points: readonly Dot[]) {
  const { ctx } = pen;
  const unit = Math.max(0.018, 3 / pen.pixel);
  ctx.setLineDash([unit, unit * 0.9]);
  pen.line(color, 0.012, ...points);
  ctx.setLineDash([]);
}

/** A glue tab along an edge */
function tab(pen: Pen, { white, line, folds }: Paper, a: Dot, b: Dot, out: Dot) {
  const [inset, depth] = [0.16, mix(0.35, 1.25, folds)];
  const [c, d] = [between(a, b, inset), between(a, b, 1 - inset)];
  pen.poly(white, [a, b, [d[0] + out[0] * depth, d[1] + out[1] * depth], [c[0] + out[0] * depth, c[1] + out[1] * depth]], 0.009);
  if (folds > 0.3) dashes(pen, lerpColor(white, line, 0.6), [a, b]);
}

function house(pen: Pen, paper: Paper, plan: readonly Block[], hue: number, tabs: boolean) {
  const { look, line, white, tones, folds } = paper;
  const list = [...plan].sort((a, b) => a.at[0] + a.at[1] + a.at[2] * 4 - b.at[0] - b.at[1] - b.at[2] * 4);
  for (const { at: [x, y, z], size: [w, d, h], roof, top = 0.15, left = 'windows', right = 'plain', paint = [0, 1] } of list) {
    const wallTone = lerpColor(tones[wrap(hue + paint[0], 4)], white, paint[0] === 0 ? 0.55 : 0.18);
    const roofTone = tones[wrap(hue + paint[1], 4)];
    const p = (a: number, b: number, c: number): Dot => iso(x + a, y + b, z + c);
    if (z === 0 && tabs) {
      tab(pen, paper, p(0, d, 0), p(w, d, 0), [-0.045, 0.035]);
      tab(pen, paper, p(w, d, 0), p(w, 0, 0), [0.045, 0.035]);
    }
    wall(pen, paper, wallTone, left, (u, v) => p(u * w, d, v * h), w, h, 0.08);
    wall(pen, paper, wallTone, right, (u, v) => p(w, d * (1 - u), v * h), d, h, 0.27);
    const over = 0.025;
    const rim = pen.rim;
    const [bright, mid, dark] = [lerpColor(roofTone, white, 0.16), lerpColor(roofTone, look.ink, 0.06), lerpColor(roofTone, look.ink, 0.3)];
    const tiles = (tone: string, a: Dot, b: Dot, c: Dot, e: Dot) => {
      // From the ridge (a, b) to the eave (e, c)
      pen.poly(tone, [a, b, c, e], rim);
      if (pen.pixel > 80) for (let i = 1; i < 5; i++) pen.line(lerpColor(tone, line, 0.32), 0.007, between(a, e, i / 5), between(b, c, i / 5));
    };
    if (roof === 'gable') {
      // The ridge runs along x
      pen.poly(lerpColor(wallTone, look.ink, 0.27), [p(w, d, h), p(w, d / 2, h + top), p(w, 0, h)]);
      if (tabs) tab(pen, paper, p(-over, d / 2, h + top), p(w * 0.5, d / 2, h + top), [0.02, -0.05]);
      tiles(bright, p(-over, d / 2, h + top), p(w + over, d / 2, h + top), p(w + over, d + over, h - 0.03), p(-over, d + over, h - 0.03));
      pen.poly(dark, [p(w + over, d / 2, h + top), p(w + over, -over, h - 0.03), p(w + over, -over, h - 0.05), p(w + over, d / 2, h + top - 0.026)], 0.008);
    } else if (roof === 'cross') {
      // The ridge runs along y
      pen.poly(lerpColor(wallTone, look.ink, 0.08), [p(0, d, h), p(w / 2, d, h + top), p(w, d, h)]);
      if (left !== 'planks') pen.ball(paper.lit, ...p(w / 2, d, h + top * 0.36), 0.026, 0.03, 0, 0.008);
      if (tabs) tab(pen, paper, p(w / 2, -over, h + top), p(w / 2, d * 0.5, h + top), [-0.02, -0.05]);
      tiles(mid, p(w / 2, d + over, h + top), p(w / 2, -over, h + top), p(w + over, -over, h - 0.03), p(w + over, d + over, h - 0.03));
      pen.poly(bright, [p(w / 2, d + over, h + top), p(-over, d + over, h - 0.03), p(-over, d + over, h - 0.05), p(w / 2, d + over, h + top - 0.026)], 0.008);
    } else if (roof === 'hip') {
      const tip = p(w / 2, d / 2, h + top);
      pen.poly(bright, [p(-over, d + over, h - 0.01), p(w + over, d + over, h - 0.01), tip]);
      pen.poly(dark, [p(w + over, d + over, h - 0.01), p(w + over, -over, h - 0.01), tip]);
      if (folds > 0.5) dashes(pen, white, [p(w + over, d + over, h - 0.01), tip]);
      pen.ball(paper.lit, tip[0], tip[1] - 0.012, 0.016, 0.016, 0, 0.007);
    } else {
      pen.poly(roof === 'flat' ? bright : lerpColor(wallTone, white, 0.3), [p(0, 0, h), p(w, 0, h), p(w, d, h), p(0, d, h)]);
      if (roof === 'flat') pen.poly(lerpColor(bright, look.ink, 0.12), [p(0.03, 0.03, h), p(w - 0.03, 0.03, h), p(w - 0.03, d - 0.03, h), p(0.03, d - 0.03, h)], 0);
      else for (const side of [0, 1] as const) for (let i = 0; i < 4; i++) {
        const [a, b] = [(i + 0.14) / 4, (i + 0.72) / 4];
        const q = (u: number, v: number) => (side ? p(w, d * (1 - u), h + v) : p(u * w, d, h + v));
        pen.poly(lerpColor(wallTone, look.ink, side ? 0.27 : 0.08), [q(a, 0), q(b, 0), q(b, 0.06), q(a, 0.06)], 0.01);
      }
    }
    if (folds > 0.4) {
      dashes(pen, withAlpha(white, folds), [p(0.01, d, h - 0.045), p(w, d, h - 0.045), p(w, 0.01, h - 0.045)]);
      if (roof === 'gable') dashes(pen, withAlpha(white, folds), [p(0, d * 0.62, h + top * 0.72), p(w, d * 0.62, h + top * 0.72)]);
      if (roof === 'cross') dashes(pen, withAlpha(white, folds), [p(w * 0.62, 0, h + top * 0.72), p(w * 0.62, d, h + top * 0.72)]);
    }
    // The fold at the corner
    if (folds > 0.05) dashes(pen, withAlpha(white, 0.35 + folds * 0.65), [p(w, d, 0.01), p(w, d, h - 0.01)]);
  }
}

// ── Sheets that nobody has cut yet ─────────

/** About one unit wide. The plan of a house with its folds and tabs. */
function sheet(pen: Pen, paper: Paper, hue: number, kind: number) {
  const { line, white, tones, folds, lit } = paper;
  pen.box(white, -0.5, -0.36, 1, 0.72, 0.01);
  const cut = lerpColor(line, white, 0.15);
  const wallTone = lerpColor(tones[wrap(hue, 4)], white, 0.55);
  const roof = tones[wrap(hue + 1, 4)];
  const crease = lerpColor(white, line, 0.7);
  const widths = [0.24, 0.17, 0.24, 0.17];
  const flap = (points: readonly Dot[]) => pen.poly(white, points, 0.009);
  if (kind % 2 === 0) {
    // Four walls in a row, two halves of the roof above
    let x = -0.42;
    flap([[-0.42, -0.02], [-0.47, 0.01], [-0.47, 0.17], [-0.42, 0.2]]);
    widths.forEach((w, i) => {
      pen.poly(lerpColor(wallTone, line, i % 2 ? 0.14 : 0), [[x, -0.02], [x + w, -0.02], [x + w, 0.2], [x, 0.2]], 0.011);
      if (i % 2) pen.poly(lerpColor(wallTone, line, 0.14), [[x, -0.02], [x + w / 2, -0.14], [x + w, -0.02]], 0.011);
      else {
        pen.poly(roof, [[x, -0.02], [x + w, -0.02], [x + w, -0.17], [x, -0.17]], 0.011);
        for (const k of [1, 2]) pen.line(lerpColor(roof, line, 0.3), 0.008, [x, -0.02 - k * 0.05], [x + w, -0.02 - k * 0.05]);
        flap([[x, -0.17], [x + 0.03, -0.215], [x + w - 0.03, -0.215], [x + w, -0.17]]);
      }
      flap([[x, 0.2], [x + 0.025, 0.24], [x + w - 0.025, 0.24], [x + w, 0.2]]);
      if (i === 0) pen.box(tones[0], x + 0.09, 0.08, 0.06, 0.12, 0, 0.008);
      for (const dx of i % 2 ? [0.5] : i ? [0.28, 0.72] : [0.18, 0.82]) pen.box(lit, x + w * dx - 0.022, 0.04, 0.044, 0.05, 0, 0.008);
      if (folds > 0.05) {
        dashes(pen, crease, [[x, -0.02], [x + w, -0.02]]);
        if (i) dashes(pen, crease, [[x, -0.02], [x, 0.2]]);
      }
      x += w;
    });
  } else {
    // A tower: a cross with a pointed roof
    const s = 0.16;
    for (const [i, j, tone] of [[-1, 0, 0.12], [0, 0, 0], [1, 0, 0.12], [2, 0, 0]] as const) {
      const x = -0.32 + (i + 1) * s;
      pen.poly(lerpColor(wallTone, line, tone), [[x, -0.02 + j], [x + s, -0.02 + j], [x + s, 0.24], [x, 0.24]], 0.011);
      pen.poly(roof, [[x, -0.02], [x + s / 2, -0.26], [x + s, -0.02]], 0.011);
      for (const y of [0.04, 0.14]) pen.box(lit, x + s / 2 - 0.022, y, 0.044, 0.055, 0.02, 0.008);
      flap([[x, 0.24], [x + 0.02, 0.28], [x + s - 0.02, 0.28], [x + s, 0.24]]);
      if (folds > 0.05) {
        dashes(pen, crease, [[x, -0.02], [x + s, -0.02]]);
        dashes(pen, crease, [[x + s, -0.02], [x + s, 0.24]]);
      }
    }
    flap([[-0.32, 0], [-0.37, 0.03], [-0.37, 0.19], [-0.32, 0.22]]);
    pen.ball(roof, 0.41, 0.18, 0.05);
  }
  // Where the scissors go
  dashes(pen, cut, [[-0.47, -0.3], [0.3, -0.3]]);
}

function scissors(pen: Pen, { tones, white, line, look }: Paper) {
  // One unit long, points to the left
  const steel = lerpColor(look.pale, line, 0.22);
  for (const s of [-1, 1]) {
    pen.poly(steel, [[-0.56, s * 0.13], [-0.06, s * 0.0 - 0.035], [0.08, s * -0.05], [0.02, s * -0.09], [-0.1, s * -0.01]]);
    pen.limb(tones[0], [[0.02, s * -0.03], [0.18, s * -0.12], [0.26, s * -0.16]], [0.032, 0.036, 0.04]);
    pen.ctx.lineCap = 'butt';
    pen.stroke(line, 0.092, (c) => c.ellipse(0.4, s * -0.18, 0.15, 0.1, s * -0.35, 0, TAU));
    pen.stroke(tones[0], 0.066, (c) => c.ellipse(0.4, s * -0.18, 0.15, 0.1, s * -0.35, 0, TAU));
  }
  pen.ball(white, 0, 0, 0.026);
}

function glue(pen: Pen, { tones, white, line }: Paper) {
  // Stands on y = 0 and is one unit high
  pen.poly(tones[0], [[-0.07, -0.78], [0, -1.02], [0.07, -0.78]]);
  pen.box(white, -0.22, -0.8, 0.44, 0.8, [0.14, 0.14, 0.05, 0.05]);
  pen.flat(tones[1], -0.21, -0.52, 0.42, 0.3);
  pen.ball(white, 0, -0.37, 0.085, 0.085, 0, 0.02);
  for (const s of [-1, 1]) pen.disc(line, s * 0.03, -0.39, 0.014);
  pen.arc(line, 0.016, 0, -0.365, 0.035, 0.4, Math.PI - 0.4);
}

const POSES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -0.48]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  carry: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.24, -0.64], [0.26, -0.58]], feet: [[-0.14, 0], [0.15, 0]] },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  worry: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.9], [0.13, -0.9]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open' },
  read: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.66], [0.24, -0.6]], feet: [[-0.08, 0], [0.08, 0]], nod: 0.25 },
} satisfies Record<string, Pose>;

function paperDog(pen: Pen, { look, line, white, tones }: Paper) {
  const coat = look.single ? lerpColor(look.ink, look.pale, 0.62) : near(look, 32, 0.6);
  const ear = lerpColor(coat, line, 0.5);
  pen.limb(coat, [[-0.4, -0.5], [-0.62, -0.66], [-0.6, -0.84]], [0.06, 0.05, 0.03]);
  for (const x of [-0.32, -0.16, 0.16, 0.3]) pen.box(coat, x - 0.055, -0.34, 0.11, 0.34, 0.03);
  pen.blob(coat, [[-0.44, -0.6], [0, -0.62], [0.34, -0.66], [0.42, -0.42], [0.3, -0.26], [-0.36, -0.26], [-0.48, -0.42]]);
  pen.disc(ear, -0.16, -0.5, 0.14, 0.1);
  pen.blob(coat, [[0.24, -0.96], [0.5, -0.98], [0.62, -0.82], [0.86, -0.76], [0.84, -0.62], [0.5, -0.58], [0.26, -0.68]]);
  pen.blob(ear, [[0.26, -0.94], [0.36, -0.88], [0.32, -0.56], [0.18, -0.52], [0.14, -0.74]]);
  pen.limb(tones[0], [[0.22, -0.6], [0.44, -0.54]], [0.04, 0.04]);
  pen.disc(line, 0.86, -0.74, 0.055);
  pen.disc(line, 0.54, -0.82, 0.03);
  // The glue is in good hands
  pen.at(0.74, -0.34, 0.56, (p) => glue(p, { look, line, white, tones, folds: 0, lit: white }), 1.3);
}

// scheme-mode: semantic — bg for the cutting mat, foregrounds for printed paper, the lightest tone for paper edges
export const paperModelVillage: PatternGenerator = {
  name: 'paper-model-village',
  displayName: 'Paper Model Village',
  description:
    'A village cut out of printed sheets, folded and glued: tabs stick out, one house is upside down, a paper dog keeps the glue, a giant hand puts the roof on the church, and a small cloud makes everybody nervous.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const foldLines = getParam(options, paramDefs, 'foldLines');
    const builders = getParam(options, paramDefs, 'builders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.46, 96);
    const [slideX, slideY, firstHouse, step, hue, firstStory] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.8, 0.62];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const line = lerpColor(ink, near(look, 225, 0.2), 0.25);
    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
    const tones = single ? [by(0.34), by(0.7), by(0.5), by(0.22)] : [near(look, 6, 0.5), near(look, 44, 0.74), near(look, 150, 0.46), near(look, 214, 0.4)];
    const lit = single ? by(0.9) : lerpColor(near(look, 46, 0.86), white, 0.3);
    const paper: Paper = { look, line, white, tones, folds: foldLines, lit };
    const mat = night ? lerpColor(bg, single ? pale : near(look, 165, 0.4), 0.26) : lerpColor(bg, single ? tones[0] : near(look, 165, 0.5), single ? 0.28 : 0.56);
    const shadow = lerpColor(mat, line, 0.38);

    // The cutting mat
    pen.flat(mat, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const grid = 0.1;
    for (const [half, along, off] of [[halfX, 0, offX], [halfY, 1, offY]] as const) for (let i = Math.floor((-half - off) / grid); i * grid + off < half; i++) {
      const at = i * grid + off;
      const strong = wrap(i, 5) === 0;
      if (!strong && unit < 110) continue;
      const span = along ? halfX : halfY;
      pen.line(lerpColor(mat, night ? pale : white, strong ? 0.42 : 0.16), strong ? 0.009 : 0.005, along ? [-span, at] : [at, -span], along ? [span, at] : [at, span]);
    }

    const stride = pick([2, 3, 5, 6], step);
    const count = HOUSES.length;
    const cast = (x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = 0.02) => cutOut(pen, x, y, size, 0.012, white, shadow, draw, turn, mirror, rim);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.75 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      // Flat things first
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 10);
        const [x, y] = [shift + col * across, offY + row * down];
        const kind = wrap(col + row * 2 + Math.floor(firstStory * 4), 4);
        if (kind === 3) {
          const turn = (own[0] - 0.5) * 0.7;
          pen.at(x + 0.014, y - 0.1 + 0.018, 0.74, (p) => p.box(shadow, -0.5, -0.36, 1, 0.72, 0.01, 0), turn);
          pen.at(x, y - 0.1, 0.74, (p) => sheet(p, paper, Math.floor(own[1] * 4), wrap(col + row, 2)), turn);
          if (own[2] < 0.5) pen.at(x + 0.012, y - 0.16 + 0.02, 0.6, (p) => scissors(p, { ...paper, tones: [shadow, shadow, shadow, shadow], white: shadow, line: shadow, look: { ...look, ink: shadow, pale: shadow } }), turn + (own[3] - 0.5));
          if (own[2] < 0.5) pen.at(x, y - 0.16, 0.6, (p) => scissors(p, paper), turn + (own[3] - 0.5));
        }
        // Scraps
        for (let i = 0; i < 3; i++) pen.at(x + (own[4 + i] - 0.5) * across, y + 0.12 + own[7 + (i % 2)] * 0.1, 0.03, (p) => p.poly(i % 2 ? white : tones[wrap(i + col, 4)], [[-1, -0.5], [0.8, -0.8], [0.4, 0.9]], 0.25), own[4 + i] * 6);
      }
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 14);
        const [x, y] = [shift + col * across, offY + row * down];
        const kind = wrap(col + row * 2 + Math.floor(firstStory * 4), 4);
        const place = col * 3 + row * 5;
        const wearAt = (k: number, pose: keyof typeof POSES, px: number, py: number, size: number, held?: Extras['held']) => {
          const mine = peopleAt(row, col, k);
          const wear = wearOf(look, mine, mat);
          const [hat, young] = rolls(mine, 2);
          wear.hat = (['none', 'cap', 'straw', 'none', 'bobble', 'scarf'] as const)[Math.floor(hat * 6)];
          wear.child = young < 0.25;
          // A folded stand at the feet
          pen.disc(shadow, px + 0.02, py + 0.02, 0.09, 0.022);
          pen.poly(white, [[px - 0.075, py + 0.02], [px - 0.045, py - 0.02], [px + 0.075, py - 0.02], [px + 0.05, py + 0.02]], 0.008);
          cast(px, py, size, (p) => drawPerson(p, wear, POSES[pose], held ? { held } : {}), 0, young > 0.6, 0.03);
        };
        if (kind !== 3) {
          const nth = wrap(place * stride + Math.floor(firstHouse * count), count);
          const size = 1.02 * houseSize;
          const foot = iso(0.2, 0.15, 0);
          const upside = nth !== CHURCH && nth !== MILL && own[3] < 0.16;
          // Only plain houses still read as houses when they stand on the roof
          const plan = HOUSES[upside ? pick([2, 4, 5], own[3] / 0.16) : nth];
          pen.disc(withAlpha(line, 0.3), x + 0.05, y + 0.02, 0.33 * size, 0.13 * size);
          if (upside) {
            // The reader did not wait
            pen.at(x, y - 0.22 * size, size, (p) => {
              p.at(-foot[0], foot[1] - 0.4, 1, (q) => {
                q.ctx.rotate(Math.PI);
                q.ctx.translate(-foot[0] * 2, 0);
                house(q, paper, plan, Math.floor(own[1] * 4 + hue * 4), true);
              });
            }, 0.16);
          } else {
            pen.at(x - foot[0] * size, y - foot[1] * size, size, (p) => {
              house(p, paper, plan, Math.floor(own[1] * 4 + hue * 4), own[2] < 0.8);
              if (nth === MILL) p.at(...iso(0.14, 0.25, 0.4), 0.24, (sails) => {
                for (let i = 0; i < 4; i++) sails.at(0, 0, 1, (blade) => {
                  blade.poly(white, [[0.06, -0.12], [0.3, -0.12], [0.3, -1], [0.06, -1]], 0.04);
                  for (const k of [0.34, 0.56, 0.78]) blade.line(lerpColor(white, line, 0.4), 0.03, [0.06, -k], [0.3, -k]);
                  blade.line(line, 0.06, [0, 0], [0.03, -1]);
                }, (i * Math.PI) / 2 + own[4]);
                sails.ball(tones[0], 0, 0, 0.1);
              });
              if (nth === CHURCH) {
                // A giant hand puts the roof straight
                const [tx, ty] = iso(0.38, 0.12, 0.62);
                const skin = pick(look.skins, own[5]);
                p.at(tx + 0.02, ty + 0.04, 0.2, (hand) => pinchHand(hand, skin, tones[3], white), -0.5, false, 0.05);
              }
            });
          }
        }
        // Somebody small beside it
        const [sx, sy] = [x + across * 0.5, y + 0.1];
        const story = wrap(col * 3 + row + Math.floor(firstStory * 7), 7);
        if (own[6] > builders && story !== 1) continue;
        if (story === 1) {
          // Rain is a reason to be nervous
          for (const px of [-0.06, 0.09]) wearAt(px < 0 ? 1 : 2, 'worry', sx + px, sy + px * 0.3, 0.23);
          pen.line(withAlpha(line, 0.6), 0.006, [sx, sy - 0.46], [sx, sy - 0.85]);
          cast(sx, sy - 0.42, 0.2, (cloud) => cloud.form(lerpColor(tones[3], white, 0.62), (c) => {
            c.moveTo(-0.7, 0.2);
            c.arc(-0.55, 0, 0.3, Math.PI * 0.6, Math.PI * 1.5);
            c.arc(-0.12, -0.2, 0.38, Math.PI * 1.1, Math.PI * 1.8);
            c.arc(0.42, -0.06, 0.32, Math.PI * 1.4, Math.PI * 0.4);
            c.closePath();
          }), 0, false, 0.05);
          for (const [dx, dy] of [[-0.09, 0.09], [0.0, 0.12], [0.09, 0.085]]) pen.form(tones[3], (c) => {
            c.moveTo(sx + dx, sy - 0.42 + dy - 0.035);
            c.quadraticCurveTo(sx + dx + 0.026, sy - 0.42 + dy + 0.018, sx + dx, sy - 0.42 + dy + 0.02);
            c.quadraticCurveTo(sx + dx - 0.026, sy - 0.42 + dy + 0.018, sx + dx, sy - 0.42 + dy - 0.035);
          }, 0.008);
        } else if (story === 4) {
          pen.poly(white, [[sx - 0.13, sy + 0.02], [sx - 0.09, sy - 0.02], [sx + 0.13, sy - 0.02], [sx + 0.1, sy + 0.02]], 0.008);
          cast(sx, sy, 0.24, (p) => paperDog(p, paper), 0, own[7] < 0.5, 0.035);
        } else if (story === 6) {
          pen.at(sx, sy + 0.03, 0.27, (p) => glue(p, paper), 0, false, 0.035);
          wearAt(3, 'point', sx - 0.14, sy + 0.02, 0.23);
        } else {
          const pose = (['wave', 'carry', 'point', 'read'] as const)[Math.floor(own[8] * 4)];
          const roof: Extras['held'] = [null, (p) => p.poly(tones[0], [[-0.2, 0.06], [0.06, -0.2], [0.34, 0.06]], 0.03)];
          const plan: Extras['held'] = [null, (p) => p.poly(white, [[-0.12, -0.16], [0.14, -0.12], [0.1, 0.16], [-0.14, 0.12]], 0.03)];
          wearAt(4, pose, sx - 0.05, sy, 0.24, pose === 'carry' ? roof : pose === 'read' ? plan : undefined);
          if (own[9] < 0.5) wearAt(5, 'wave', sx + 0.11, sy + 0.03, 0.22);
        }
      }
    }
    ctx.restore();
  },
};
