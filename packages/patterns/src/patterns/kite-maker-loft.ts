import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'kiteSize', label: 'Kite Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tails', label: 'Tails', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'makers', label: 'Makers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

interface Loft {
  look: Look;
  line: string;
  white: string;
  wood: string;
}
type Print = 'smile' | 'owl' | 'fish' | 'tiger' | 'sun' | 'moon' | 'quarters' | 'rings' | 'flower' | 'bird' | 'star' | 'heart' | 'butterfly' | 'zigzag' | 'cross';
const PRINTS: readonly Print[] = ['tiger', 'quarters', 'owl', 'flower', 'smile', 'rings', 'fish', 'sun', 'zigzag', 'bird', 'heart', 'moon', 'star', 'butterfly'];

const DIAMOND: readonly Dot[] = [[0, -0.42], [0.37, -0.06], [0, 0.55], [-0.37, -0.06]];
const DELTA: readonly Dot[] = [[0, -0.42], [0.46, 0.22], [0.12, 0.2], [0, 0.4], [-0.12, 0.2], [-0.46, 0.22]];

/** What is painted on the paper. The cross of the sticks is at (0, -0.06). */
function paint(pen: Pen, { look, line, white }: Loft, print: Print, colors: readonly string[]) {
  const [base, a, b, c] = colors;
  const dark = distinct(base, [line, white], 100);
  const eyes = (y: number, gap: number, r: number, shut = false) => {
    for (const s of [-1, 1]) {
      if (shut) pen.arc(dark, 0.022, s * gap, y, r, 0.2, Math.PI - 0.2);
      else {
        pen.disc(white, s * gap, y, r * 1.5, r * 1.6);
        pen.disc(look.ink, s * gap, y + r * 0.2, r * 0.75, r * 0.95);
      }
    }
  };
  if (print === 'smile') {
    pen.facet(a, [0, -0.5], [0.5, -0.06], [0.3, -0.2], [0, -0.26], [-0.3, -0.2], [-0.5, -0.06]);
    eyes(-0.05, 0.13, 0.04, true);
    for (const s of [-1, 1]) pen.disc(b, s * 0.2, 0.06, 0.045);
    pen.form(dark, (x) => {
      x.moveTo(-0.13, 0.08);
      x.quadraticCurveTo(0, 0.12, 0.13, 0.08);
      x.quadraticCurveTo(0, 0.3, -0.13, 0.08);
    }, 0);
  } else if (print === 'owl') {
    for (let j = 0; j < 4; j++) for (let i = -3; i <= 3; i++) pen.arc(a, 0.022, i * 0.1 + (j % 2) * 0.05, 0.14 + j * 0.09, 0.05, 0, Math.PI);
    pen.facet(a, [0, -0.5], [0.4, -0.05], [0.1, -0.16], [0, -0.05], [-0.1, -0.16], [-0.4, -0.05]);
    for (const s of [-1, 1]) {
      pen.disc(b, s * 0.12, -0.05, 0.11);
      pen.disc(white, s * 0.12, -0.05, 0.08);
      pen.disc(look.ink, s * 0.115, -0.045, 0.045);
    }
    pen.facet(c, [-0.045, 0.02], [0.045, 0.02], [0, 0.12]);
  } else if (print === 'fish') {
    for (let j = 0; j < 7; j++) for (let i = -3; i <= 3; i++) pen.arc(j % 2 ? a : b, 0.03, i * 0.12 + (j % 2) * 0.06, 0 + j * 0.08, 0.055, 0, Math.PI);
    pen.facet(a, [0, -0.5], [0.4, -0.06], [0, -0.02], [-0.4, -0.06]);
    eyes(-0.14, 0.1, 0.035);
    pen.disc(dark, 0, -0.28, 0.05, 0.03);
  } else if (print === 'tiger') {
    for (const s of [-1, 1]) for (const [y, w] of [[-0.02, 0.2], [0.09, 0.17], [0.2, 0.12]]) pen.limb(dark, [[s * 0.42, y - 0.03], [s * (0.36 - w * 0.6), y + 0.02]], [0.034, 0.006], 0);
    for (const x of [-0.07, 0, 0.07]) pen.limb(dark, [[x, -0.42], [x * 0.7, -0.22 + Math.abs(x)]], [0.024, 0.006], 0);
    eyes(-0.06, 0.12, 0.036);
    for (const s of [-1, 1]) pen.disc(white, s * 0.055, 0.15, 0.08, 0.065);
    pen.facet(b, [-0.05, 0.06], [0.05, 0.06], [0, 0.12]);
    pen.curve(dark, 0.018, [[-0.1, 0.17], [-0.05, 0.2], [0, 0.14], [0.05, 0.2], [0.1, 0.17]]);
  } else if (print === 'sun') {
    for (let i = 0; i < 12; i++) pen.facet(i % 2 ? a : b, [0, -0.04], polar(0.7, i * 0.524 - 0.14, 0, -0.04), polar(0.7, i * 0.524 + 0.14, 0, -0.04));
    pen.disc(c, 0, -0.04, 0.16);
    const on = distinct(c, [line, white], 90);
    for (const s of [-1, 1]) pen.disc(on, s * 0.055, -0.06, 0.016, 0.022);
    pen.arc(on, 0.016, 0, -0.04, 0.07, 0.4, Math.PI - 0.4);
  } else if (print === 'moon') {
    pen.disc(a, 0, 0, 0.2);
    pen.disc(base, 0.09, -0.04, 0.17);
    for (const [x, y] of [[0.16, -0.12], [0.1, 0.1], [-0.02, 0.3], [0, -0.28], [-0.22, -0.1]]) pen.facet(b, [x, y - 0.045], [x + 0.03, y], [x, y + 0.045], [x - 0.03, y]);
  } else if (print === 'quarters') {
    pen.facet(a, [0, -0.5], [0.5, -0.06], [0, -0.06]);
    pen.facet(a, [0, 0.6], [-0.5, -0.06], [0, -0.06]);
    pen.facet(b, [0, -0.24], [0.17, -0.06], [0, 0.2], [-0.17, -0.06]);
    pen.disc(c, 0, -0.05, 0.06);
  } else if (print === 'rings') for (const [k, tone] of [[0.82, a], [0.6, b], [0.38, base], [0.18, c]] as const) pen.facet(tone, [0, -0.06 - 0.36 * k], [0.37 * k, -0.06], [0, -0.06 + 0.61 * k], [-0.37 * k, -0.06]);
  else if (print === 'flower') {
    pen.line(b, 0.03, [0, 0], [0, 0.6]);
    for (const s of [-1, 1]) pen.disc(b, s * 0.07, 0.26, 0.075, 0.03, -s * 0.6);
    for (let i = 0; i < 7; i++) pen.disc(a, ...polar(0.11, i * 0.898, 0, -0.06), 0.068);
    pen.disc(c, 0, -0.06, 0.06);
  } else if (print === 'bird') {
    pen.facet(a, [0, -0.36], [0.08, -0.16], [0.36, -0.1], [0.09, 0.02], [0.06, 0.2], [0.13, 0.42], [0, 0.34], [-0.13, 0.42], [-0.06, 0.2], [-0.09, 0.02], [-0.36, -0.1], [-0.08, -0.16]);
    pen.facet(b, [0, -0.1], [0.05, 0.02], [0, 0.2], [-0.05, 0.02]);
    pen.disc(c, 0, -0.22, 0.03);
  } else if (print === 'star') {
    const points: Dot[] = Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.09 : 0.22, i * 0.628 - Math.PI / 2, 0, -0.02));
    pen.facet(a, ...points);
    for (const [x, y] of [[0, 0.3], [0, 0.4]]) pen.disc(b, x, y, 0.028);
    pen.disc(c, 0, -0.02, 0.05);
  } else if (print === 'heart') {
    pen.form(a, (x) => {
      x.moveTo(0, 0.28);
      x.bezierCurveTo(-0.42, -0.02, -0.2, -0.32, 0, -0.12);
      x.bezierCurveTo(0.2, -0.32, 0.42, -0.02, 0, 0.28);
    }, 0);
    for (const s of [-1, 1]) pen.arc(distinct(a, [line, white], 90), 0.018, s * 0.08, 0, 0.03, Math.PI, TAU);
    pen.arc(distinct(a, [line, white], 90), 0.018, 0, 0.04, 0.05, 0.3, Math.PI - 0.3);
  } else if (print === 'butterfly') {
    for (const s of [-1, 1]) {
      pen.disc(a, s * 0.14, -0.1, 0.14, 0.12);
      pen.disc(b, s * 0.15, -0.1, 0.06);
      pen.disc(c, s * 0.1, 0.1, 0.09, 0.1);
    }
    pen.limb(dark, [[0, -0.2], [0, 0.18]], [0.022, 0.014], 0);
  } else if (print === 'zigzag') for (let j = 0; j < 6; j++) pen.stroke([a, b, c][j % 3], 0.045, (x) => {
    for (let i = 0; i <= 8; i++) x.lineTo(-0.4 + i * 0.1, -0.26 + j * 0.13 + (i % 2) * 0.07);
  });
  else for (const s of [-1, 1]) {
    // Not dry yet and in a bad mood
    pen.line(dark, 0.03, [s * 0.18, -0.14], [s * 0.05, -0.08]);
    pen.disc(dark, s * 0.11, -0.02, 0.03, 0.036);
    pen.curve(dark, 0.026, [[-0.1, 0.17], [0, 0.11], [0.1, 0.17]]);
  }
}

function kite(pen: Pen, loft: Loft, delta: boolean, print: Print, colors: readonly string[], tail: readonly Dot[], bows: number) {
  const { line, white, wood } = loft;
  const shape = delta ? DELTA : DIAMOND;
  const low = shape[delta ? 3 : 2];
  // Tail with its bows, in the pitch of the line
  const path: Dot[] = [low, ...tail.map(([x, y]): Dot => [low[0] + x, low[1] + y])];
  pen.curve(line, 0.014, path);
  for (let i = 0; i < bows; i++) {
    const t = ((i + 0.7) / (bows + 0.4)) * (path.length - 1);
    const k = Math.min(path.length - 2, Math.floor(t));
    const [x, y] = between(path[k], path[k + 1], t - k);
    const turn = Math.atan2(path[k + 1][1] - path[k][1], path[k + 1][0] - path[k][0]);
    pen.at(x, y, 1, (p) => {
      for (const s of [-1, 1]) p.poly(colors[1 + (i % 3)], [[0, 0], [-0.034, s * 0.075], [0.034, s * 0.075]]);
      p.disc(line, 0, 0, 0.014);
    }, turn);
  }
  pen.poly(colors[0], shape, 0.03);
  pen.clip((c) => {
    for (const point of shape) c.lineTo(...point);
    c.closePath();
  }, () => {
    paint(pen, loft, print, colors);
    pen.facet(withAlpha(line, 0.13), [0, -0.5], [0.6, -0.06], [0, 0.6]);
    // The sticks show through, the seam goes round
    pen.line(wood, 0.018, [0, -0.44], [0, 0.56]);
    if (delta) for (const s of [-1, 1]) pen.line(wood, 0.016, [0, -0.42], [s * 0.46, 0.22]);
    else pen.line(wood, 0.018, [-0.38, -0.06], [0.38, -0.06]);
    pen.stroke(white, 0.03, (c) => {
      for (const point of shape) c.lineTo(...point);
      c.closePath();
    });
  });
}

const TASKS = {
  glue: { hip: [-0.02, -0.46], neck: [0.04, -0.77], hands: [[0.2, -0.56], [0.28, -0.6]], feet: [[-0.09, 0], [0.08, 0]], nod: 0.2, mood: 'smile' },
  pull: { hip: [-0.04, -0.44], neck: [-0.14, -0.74], hands: [[0.12, -0.92], [0.06, -0.82]], feet: [[0.12, 0], [-0.16, 0]], mood: 'puff', nod: -0.2 },
  hat: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -1.06], [0.2, -1.08]], feet: [[-0.07, 0], [0.08, 0]], face: 0, mood: 'open' },
  point: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -1]], feet: [[-0.09, 0], [0.08, 0]], arms: [1, -1], mood: 'smile' },
  carry: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.16, -0.62], [0.2, -0.52]], feet: [[-0.16, 0], [0.15, 0]] },
  fly: { hip: [0.06, -0.42], neck: [0.02, -0.74], hands: [[-0.03, -1.06], [0.04, -1.04]], feet: [[-0.02, 0.02], [0.22, -0.04]], mood: 'laugh', face: 1, arms: [-1, 1] },
} satisfies Record<string, Pose>;

// scheme-mode: semantic — bg for the light in the loft, foregrounds for paper kites, browns for wood
export const kiteMakerLoft: PatternGenerator = {
  name: 'kite-maker-loft',
  displayName: 'Kite Maker Loft',
  description:
    'In the loft of the kite maker nothing stays on the table: a kite takes the hat off a customer, a tail runs away through the window, a large one lifts the apprentice, two are not yet dry and quarrel, and the roof is open.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kiteSize = getParam(options, paramDefs, 'kiteSize');
    const tails = getParam(options, paramDefs, 'tails');
    const makers = getParam(options, paramDefs, 'makers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.45, 98);
    const [slideX, slideY, firstPrint, firstTone, firstScene, firstShape] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.86, 1.4];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.6) * down];

    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 20, 0.2), 0.25);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const wood = single ? by(0.36) : lerpColor(near(look, 28, 0.42), ink, 0.1);
    const loft: Loft = { look, line, white, wood };
    const wall = night ? lerpColor(bg, single ? pale : near(look, 28, 0.45), 0.24) : lerpColor(bg, single ? ink : near(look, 30, 0.66), single ? 0.2 : 0.42);
    const sky = single ? (night ? by(0.4) : by(0.86)) : night ? near(look, 225, 0.4) : near(look, 200, 0.78);
    const tones = single ? [by(0.94), by(0.3), by(0.66), by(0.48), by(0.16)] : [near(look, 4, 0.52), near(look, 46, 0.7), near(look, 208, 0.42), near(look, 158, 0.46), white, near(look, 300, 0.44), near(look, 22, 0.66)];

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    interface Lift {
      x: number;
      y: number;
      row: number;
      col: number;
      own: number[];
    }
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.6 < halfY; row++) {
      const top = row * down + offY;
      const ground = top + down - 0.1;
      const slip = wrap(row, 2) * across * 0.5;
      // Boards of the wall
      for (let i = Math.floor((-halfX - offX) / 0.215) - 1; i * 0.215 + offX < halfX; i++) pen.line(lerpColor(wall, line, 0.14), 0.01, [i * 0.215 + offX, top], [i * 0.215 + offX, ground]);
      // The roof is open: windows with sky, a shaft of light under each
      const wide = across * 3;
      for (let i = Math.floor((-halfX - offX) / wide) - 1; i * wide + offX < halfX + wide; i++) {
        const x = i * wide + offX + slip + across * wrap(row, 3) * 0.5;
        const pane: Dot[] = [[x - 0.42, top + 0.1], [x + 0.46, top + 0.1], [x + 0.6, top + 0.62], [x - 0.28, top + 0.62]];
        pen.facet(withAlpha(single ? pale : near(look, 48, 0.86), night ? 0.12 : 0.34), pane[3], pane[2], [x + 1.15, ground], [x + 0.05, ground]);
        pen.poly(wood, [[x - 0.47, top + 0.06], [x + 0.5, top + 0.06], [x + 0.66, top + 0.66], [x - 0.31, top + 0.66]]);
        pen.poly(sky, pane);
        for (const [cx, cy, r] of [[-0.1, 0.44, 0.09], [0.02, 0.38, 0.11], [0.16, 0.44, 0.1]]) pen.disc(lerpColor(sky, white, 0.7), x + cx, top + cy, r, r * 0.7);
        for (const [bx, by2] of [[0.26, 0.22], [0.36, 0.28]]) pen.stroke(line, 0.014, (c) => {
          c.moveTo(x + bx - 0.05, top + by2 - 0.02);
          c.quadraticCurveTo(x + bx - 0.02, top + by2 - 0.04, x + bx, top + by2);
          c.quadraticCurveTo(x + bx + 0.02, top + by2 - 0.04, x + bx + 0.05, top + by2 - 0.02);
        });
      }
      // Rafters
      for (let i = Math.floor((-halfX - offX) / (across * 2)) - 1; i * across * 2 + offX < halfX + across * 2; i++) {
        const x = i * across * 2 + offX + slip;
        pen.box(lerpColor(wood, wall, 0.2), x - 0.05, top, 0.1, ground - top, 0);
        for (const s of [-1, 1]) pen.poly(lerpColor(wood, wall, 0.12), [[x + s * 0.05, top + 0.42], [x + s * 0.05, top + 0.3], [x + s * 0.36, top], [x + s * 0.48, top]]);
      }
      // Floor beam: it is the ceiling of the next row
      pen.box(wood, -halfX - 0.2, ground, halfX * 2 + 0.4, 0.11, 0);
      pen.line(lerpColor(wood, white, 0.3), 0.012, [-halfX - 0.2, ground + 0.022], [halfX + 0.2, ground + 0.022]);
      for (let i = Math.floor((-halfX - offX) / 0.43) - 1; i * 0.43 + offX < halfX; i++) pen.disc(line, i * 0.43 + offX, ground + 0.065, 0.012);

      const shift = offX + slip;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const lifted: Lift[] = [];
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 10);
        const x = shift + col * across;
        const high = wrap(col, 2) === 0;
        // Same cycle as the people below
        const scene = wrap(col * 2 + row * 3 + Math.floor(firstScene * 9), 9);
        const y = top + (scene === 1 ? 0.3 : high ? 0.5 : 0.62);
        const wet = scene === 4 || scene === 6;
        const print: Print = wet ? 'cross' : PRINTS[wrap(col * 3 + row * 5 + Math.floor(firstPrint * PRINTS.length), PRINTS.length)];
        const t = col + row * 2 + Math.floor(firstTone * tones.length);
        const base = tones[wrap(t, tones.length)];
        const colors = [base];
        for (const k of [1, 2, 4]) colors.push(distinct(base, [tones[wrap(t + k, tones.length)], tones[wrap(t + k + 1, tones.length)], white, line], 95));
        const s = (scene === 1 ? 0.92 * Math.min(1, kiteSize) : 0.98 * kiteSize);
        const swing = own[1] < 0.5 ? 1 : -1;
        const long = mix(0.35, 1, tails);
        const tail = ([[0.1 * swing, 0.09], [-0.03 * swing, 0.19], [0.13 * swing, 0.27], [0.3 * swing, 0.21 + 0.06 * own[2]], [0.44 * swing, 0.3]] satisfies Dot[]).slice(0, scene === 1 ? 1 : 2 + Math.round(long * 3));
        const turn = wet ? (scene === 4 ? 0.24 : -0.24) : (own[3] - 0.5) * 0.34;
        // The string goes to a hook in the ceiling
        pen.line(line, 0.009, [x, top], [x, y - 0.06]);
        pen.at(x, y, s, (p) => kite(p, loft, wrap(col * 2 + row + Math.floor(firstShape * 5), 5) === 2, print, colors, tail, scene === 1 ? 0 : Math.round(tails * 6)), turn, false, 0.012);
        if (wet) for (const [dx, dy] of [[-0.12, 0.34], [0.05, 0.62], [0.16, 0.28]]) pen.form(colors[1], (c) => {
          c.moveTo(x + dx, y + dy - 0.04);
          c.quadraticCurveTo(x + dx + 0.03, y + dy + 0.014, x + dx, y + dy + 0.022);
          c.quadraticCurveTo(x + dx - 0.03, y + dy + 0.014, x + dx, y + dy - 0.04);
        }, 0.008);
        lifted.push({ x, y, row, col, own });
      }

      // ── The people under the kites ─────────
      for (const { x, y, col, own } of lifted) {
        const scene = wrap(col * 2 + row * 3 + Math.floor(firstScene * 9), 9);
        const px = x + across * 0.5;
        const wear = wearOf(look, cellAt(row, col, 1), wall);
        const t = col + row * 2 + Math.floor(firstTone * tones.length);
        const [a, b, c] = [2, 3, 5].map((k) => tones[wrap(t + k, tones.length)]);
        if (own[0] > makers && scene !== 0) continue;
        const man = (task: keyof typeof TASKS, at: number, extra: Extras = {}, feet = ground, size = 0.6, mirror = false) => {
          if (feet === ground) pen.disc(withAlpha(line, 0.2), at, feet, 0.13, 0.022);
          pen.at(at, feet, size, (p) => drawPerson(p, wear, TASKS[task], extra), 0, mirror, 0.024);
        };
        const table = (at: number) => {
          for (const s of [-1, 1]) pen.box(lerpColor(wood, line, 0.2), at + s * 0.2 - 0.018, ground - 0.24, 0.036, 0.24, 0);
          pen.box(lerpColor(wood, white, 0.14), at - 0.27, ground - 0.28, 0.54, 0.05, 0.01);
        };
        const rolls3 = (at: number, foot: number) => {
          for (const [i, tone] of [a, b, c].entries()) {
            pen.box(tone, at - 0.1 + i * 0.075, foot - 0.3 - (i % 2) * 0.05, 0.065, 0.3 + (i % 2) * 0.05, 0.02);
            pen.disc(white, at - 0.0675 + i * 0.075, foot - 0.29 - (i % 2) * 0.05, 0.02, 0.01);
          }
        };
        if (scene === 0) {
          // The kite has the hat already
          wear.hat = 'none';
          const hat = distinct(wear.hair, [b, a, line], 70);
          pen.curve(line, 0.01, [[x + 0.1, y + 0.4], [x + 0.26, y + 0.36], [px - 0.02, y + 0.02]]);
          pen.at(px, y + 0.05, 0.085, (p) => drawHat(p, 'straw', hat, true), 0.35, false, 0.12);
          man('hat', px, {}, ground, 0.62);
        } else if (scene === 1) {
          // Nobody holds the apprentice down
          const lowest = y + 0.5 * Math.min(1, kiteSize);
          wear.child = true;
          man('fly', x, {}, lowest + 0.49, 0.44);
          pen.line(line, 0.012, [x, lowest], [x, lowest + 0.03]);
        } else if (scene === 2 || scene === 7) {
          man('glue', px - 0.2, { held: [null, (p) => {
            p.line(wood, 0.026, [-0.02, -0.06], [0.05, 0.1]);
            p.limb(a, [[0.05, 0.1], [0.07, 0.15]], [0.022, 0.012]);
          }] });
          table(px + 0.14);
          pen.poly(b, [[px - 0.02, ground - 0.3], [px + 0.14, ground - 0.36], [px + 0.34, ground - 0.3], [px + 0.14, ground - 0.27]]);
          pen.box(white, px + 0.26, ground - 0.4, 0.09, 0.12, 0.015);
          pen.flat(a, px + 0.262, ground - 0.36, 0.086, 0.045);
        } else if (scene === 3) {
          man('pull', px + 0.05);
          pen.curve(line, 0.01, [[px + 0.1, ground - 0.52], [px + 0.2, ground - 0.62], [x + across - 0.03, y + 0.45]]);
        } else if (scene === 5) {
          man('carry', px - 0.02, { held: [null, (p) => {
            for (const [i, tone] of [a, b, c].entries()) p.limb(tone, [[-0.2 + i * 0.05, 0.1 - i * 0.06], [0.34 + i * 0.05, -0.12 - i * 0.06]], [0.035, 0.035]);
          }] });
        } else if (scene === 8) {
          man('point', px - 0.1);
          rolls3(px + 0.2, ground);
        } else {
          // A basket with rolls of paper, and the cat of the house
          rolls3(px + 0.02, ground - 0.02);
          pen.poly(lerpColor(wood, white, 0.3), [[px - 0.14, ground - 0.2], [px + 0.18, ground - 0.2], [px + 0.14, ground], [px - 0.1, ground]]);
          for (const dy of [0.06, 0.13]) pen.line(wood, 0.012, [px - 0.12, ground - dy], [px + 0.16, ground - dy]);
        }
      }
    }
    ctx.restore();
  },
};
