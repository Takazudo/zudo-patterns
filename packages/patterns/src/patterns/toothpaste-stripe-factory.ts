import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeSize', label: 'Stripe Size', min: 0.7, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'tubeKinds', label: 'Tube Kinds', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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
};// ── Streams of paste ─────────

/** Ways from the spout of the vat (0.66, -0.98) down into the tube at x = 2.5, and the rollers they pass */
interface Way {
  points: readonly Dot[];
  rollers: readonly (readonly [number, number, number])[];
}
const WAYS: readonly Way[] = [
  { points: [[0.66, -0.99], [0.75, -0.99], [1.02, -1.12], [1.3, -0.96], [1.58, -0.82], [1.86, -0.97], [2.1, -1.2], [2.36, -1.2], [2.5, -1], [2.5, -0.77]], rollers: [[1.02, -0.86, 0.13], [1.58, -1.08, 0.13], [2.22, -0.98, 0.1]] },
  { points: [[0.66, -0.99], [0.8, -0.98], [1.12, -0.86], [1.5, -0.8], [1.86, -0.9], [2.02, -1.12], [2.24, -1.25], [2.44, -1.14], [2.5, -0.95], [2.5, -0.77]], rollers: [[1.62, -1.06, 0.14], [2.26, -1, 0.11]] },
  { points: [[0.66, -0.99], [0.76, -1.01], [0.92, -1.17], [1.16, -1.18], [1.34, -1], [1.5, -0.84], [1.7, -0.84], [1.86, -1], [2.04, -1.2], [2.32, -1.22], [2.49, -1.04], [2.5, -0.77]], rollers: [[1.04, -0.93, 0.12], [1.6, -1.09, 0.12], [2.18, -0.97, 0.11]] },
];

/** Middle line with the direction across it, evenly enough for wide bands */
function sampleWay(points: readonly Dot[], steps: number): { x: number; y: number; nx: number; ny: number }[] {
  const spots = sampleLimb(points, [0], steps);
  return spots.map(([x, y], i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return { x, y, nx: -(b[1] - a[1]) / far, ny: (b[0] - a[0]) / far };
  });
}

function stream(pen: Pen, spots: ReturnType<typeof sampleWay>, wide: number, tones: readonly string[], line: string) {
  const run = (off: number) => (c: Ctx) => {
    for (const { x, y, nx, ny } of spots) c.lineTo(x + nx * off, y + ny * off);
  };
  const { ctx } = pen;
  const lay = (tone: string, width: number, off: number) => {
    ctx.strokeStyle = tone;
    ctx.lineWidth = width;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    run(off)(ctx);
    ctx.stroke();
  };
  lay(line, wide + 0.028, 0);
  const one = wide / tones.length;
  for (const [i, tone] of tones.entries()) lay(tone, one * (i === tones.length - 1 ? 1 : 1.12), -wide / 2 + (i + 0.5) * one);
  lay(withAlpha(pen.look.pale, 0.5), wide * 0.06, -wide * 0.36);
}

/** Stands on its cap at y = 0 and is 0.62 high. An open one shows the paste at the top. */
function tube(pen: Pen, kind: number, open: boolean, body: string, deco: string, line: string, cap: string, paste: readonly string[]) {
  const top = open ? 0.23 : 0.25;
  pen.box(cap, -0.075, -0.1, 0.15, 0.1, [0.01, 0.01, 0.025, 0.025]);
  for (const x of [-0.035, 0, 0.035]) pen.line(deep(pen.look, cap, 0.4), 0.01, [x, -0.08], [x, -0.02]);
  const trace = (c: Ctx) => {
    c.moveTo(-top, -0.62);
    c.lineTo(top, -0.62);
    c.lineTo(0.18, -0.17);
    c.quadraticCurveTo(0.1, -0.12, 0.055, -0.1);
    c.lineTo(-0.055, -0.1);
    c.quadraticCurveTo(-0.1, -0.12, -0.18, -0.17);
    c.closePath();
  };
  pen.form(body, trace);
  pen.clip(trace, () => {
    if (kind === 0) {
      // A tooth
      pen.flat(deco, -0.3, -0.5, 0.6, 0.28);
      pen.blob(pen.look.pale, [[-0.08, -0.45], [0, -0.42], [0.08, -0.45], [0.095, -0.36], [0.055, -0.25], [0.02, -0.32], [-0.02, -0.32], [-0.055, -0.25], [-0.095, -0.36]]);
    } else if (kind === 1) for (const y of [-0.52, -0.38, -0.24]) pen.line(deco, 0.055, [-0.3, y], [0.3, y - 0.08]);
    else if (kind === 2) {
      // A smile
      pen.disc(deco, 0, -0.37, 0.14);
      for (const s of [-1, 1]) pen.disc(line, s * 0.045, -0.4, 0.017, 0.024);
      pen.arc(line, 0.02, 0, -0.37, 0.075, 0.12 * Math.PI, 0.88 * Math.PI);
    } else if (kind === 3) for (let i = 0; i < 12; i++) pen.disc(deco, -0.18 + (i % 4) * 0.12 + (Math.floor(i / 4) % 2) * 0.06, -0.5 + Math.floor(i / 4) * 0.13, 0.036);
    else if (kind === 4) {
      // A leaf of mint
      pen.flat(deco, -0.3, -0.7, 0.3, 0.7);
      for (const s of [-1, 1]) pen.disc(s < 0 ? body : deco, s * 0.07, -0.37, 0.095, 0.05, s * -0.7);
    } else pen.facet(deco, ...Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.065 : 0.15, k * 0.628 - Math.PI / 2, 0, -0.36)));
  });
  if (open) {
    pen.ball(line, 0, -0.62, top, 0.06);
    pen.clip((c) => c.ellipse(0, -0.62, top - 0.02, 0.045, 0, 0, TAU), () => {
      for (const [i, tone] of paste.entries()) pen.flat(tone, -top + (i * top * 2) / paste.length, -0.7, (top * 2) / paste.length + 0.005, 0.2);
    });
  } else {
    pen.box(lerpColor(body, line, 0.16), -top - 0.012, -0.68, top * 2 + 0.024, 0.08, 0.012);
    for (let i = -4; i < 5; i++) pen.line(withAlpha(line, 0.5), 0.01, [i * 0.054, -0.66], [i * 0.054, -0.62]);
  }
}

function toothbrush(pen: Pen, tone: string, white: string, long: number) {
  pen.limb(tone, [[0, 0.1], [0, -long]], [0.022, 0.017]);
  pen.box(white, 0.012, -long - 0.01, 0.05, 0.12, 0.012, 0.009);
  for (const k of [0.02, 0.05, 0.08]) pen.line(tone, 0.008, [0.018, -long + k], [0.056, -long + k]);
}

// scheme-mode: semantic — bg tints the hall, foregrounds for paste, tubes and overalls
export const toothpasteStripeFactory: PatternGenerator = {
  name: 'toothpaste-stripe-factory',
  displayName: 'Toothpaste Stripe Factory',
  description:
    'How do the stripes get into the tube: in the factory a man paints them by hand, a worm of red has escaped, the taster smiles without a break, and one tube has been filled with three sorts of blue.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripeSize = getParam(options, paramDefs, 'stripeSize');
    const tubeKinds = Math.round(getParam(options, paramDefs, 'tubeKinds'));
    const workers = getParam(options, paramDefs, 'workers');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { by, hue, line, white, cream } = paintOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 78);
    const [slideX, slideY, firstStory, firstMix, firstTube] = rolls(forkRand(rand), 5);
    const at = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.12, 1.52];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.6 + 0.74];

    const [red, blue, green, pink, gold, violet, teal, orange] = [hue(4, 0.5, 0.36), hue(212, 0.4, 0.3), hue(145, 0.48, 0.46), hue(345, 0.68, 0.7), hue(46, 0.76, 0.84), hue(280, 0.42, 0.34), hue(180, 0.52, 0.52), hue(24, 0.62, 0.62)];
    const blues = [hue(212, 0.28, 0.2), hue(205, 0.48, 0.46), hue(198, 0.72, 0.76)];
    const mixes: readonly (readonly string[])[] = [[red, white, blue], [green, white, teal], [pink, white, orange], [violet, white, gold], [red, white, green], [blue, white, pink], [orange, cream, red], [teal, white, violet]];
    const walls = single ? (night ? [by(0.16), by(0.22)] : [by(0.95), by(0.87)]) : night ? [hue(210, 0.22, 0.16), hue(170, 0.24, 0.2)] : [hue(48, 0.9, 0.95), hue(195, 0.85, 0.88)];
    const steel = single ? by(night ? 0.5 : 0.7) : hue(210, night ? 0.5 : 0.68);
    const steelDark = lerpColor(steel, ink, 0.32);
    const floor = night ? hue(20, 0.34, 0.3) : hue(20, 0.46, 0.5);
    const wide = 0.28;
    const count = Math.max(3, Math.min(7, Math.round(5 / stripeSize)));

    const cells: { x: number; y: number; row: number; col: number; story: number; key: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY + 0.2; row++) {
      const y = row * down + offY;
      const shift = offX + wrap(row * 2, 5) * across * 0.2;
      const wall = walls[wrap(row, 2)];
      // ── The hall ─────────
      pen.flat(wall, -halfX - 0.1, y - down + 0.1, halfX * 2 + 0.2, down);
      const tile = across / 12;
      for (let i = Math.floor((-halfX - shift) / tile) - 1; i * tile + shift < halfX; i++) for (let k = 0; k < 6; k++) if (wrap(i + k, 2)) pen.flat(lerpColor(wall, night ? white : blue, 0.07), i * tile + shift, y - down + 0.1 + k * tile, tile, Math.min(tile, down - k * tile));
      pen.flat(floor, -halfX - 0.1, y - 0.06, halfX * 2 + 0.2, 0.18);
      for (let i = Math.floor((-halfX - shift) / 0.26) - 1; i * 0.26 + shift < halfX; i++) pen.facet(gold, [i * 0.26 + shift, y + 0.12], [i * 0.26 + shift + 0.13, y + 0.12], [i * 0.26 + shift + 0.18, y + 0.07], [i * 0.26 + shift + 0.05, y + 0.07]);
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX; col++) cells.push({ x: col * across + shift, y, row, col, story: wrap(col + row * 2 + Math.floor(firstStory * 4), 4), key: col * 3 + row * 5 + 60 });
    }

    // ── Machines ─────────
    for (const { x, y, story, key } of cells) pen.at(x, y, 1, (p) => {
      const mix = story === 3 ? blues : from(mixes, key + Math.floor(firstMix * 8));
      const tones = story === 3 ? Array.from({ length: count }, (_, i) => blues[Math.floor((i * 3) / count)]) : Array.from({ length: count }, (_, i) => (i % 2 ? mix[1] : mix[i % 4 ? 2 : 0]));
      const way = from(WAYS, story === 0 ? 1 : key);
      // Vat with one glass for every colour
      for (const s of [0.08, 0.56]) p.box(steelDark, s - 0.03, -0.62, 0.06, 0.6);
      p.box(steelDark, 0.56, -1.17, 0.2, 0.36, 0.03);
      p.form(steel, (c) => {
        c.moveTo(-0.02, -1.24);
        c.lineTo(0.66, -1.24);
        c.lineTo(0.66, -0.7);
        c.quadraticCurveTo(0.32, -0.42, -0.02, -0.7);
        c.closePath();
      });
      p.box(steelDark, -0.06, -1.29, 0.76, 0.08, 0.03);
      for (const [i, tone] of mix.entries()) {
        const gx = 0.12 + i * 0.2;
        p.ball(tone, gx, -0.95, 0.085, 0.14);
        p.facet(withAlpha(white, 0.55), [gx - 0.05, -0.98], [gx - 0.02, -1.05], [gx, -1.05], [gx - 0.045, -0.92]);
      }
      p.ball(white, 0.32, -0.68, 0.06);
      p.line(red, 0.016, [0.32, -0.68], polar(0.045, key, 0.32, -0.68));
      // Rollers on posts behind the paste
      for (const [rx, ry, r] of way.rollers) {
        p.line(steelDark, 0.05, [rx, ry], [rx, ry > -1.02 ? ry + 0.3 : -1.42]);
        p.ball(gold, rx, ry, r);
        p.ball(steelDark, rx, ry, r * 0.36);
        for (let i = 0; i < 3; i++) p.line(steelDark, 0.018, polar(r * 0.4, key + i * 2.09, rx, ry), polar(r * 0.8, key + i * 2.09, rx, ry));
      }
      // The tube that is filled, then the paste
      const pastes = tones.slice().reverse();
      const kindOf = (i: number) => Math.floor((wrap(key * 5 + i * 2 + Math.floor(firstTube * 6), 6) * tubeKinds) / 6);
      const bodyOf = (i: number) => from([white, pink, cream, teal, gold], key + i);
      const decoOf = (i: number) => distinct(bodyOf(i), [from([red, blue, green, violet], key + i), white, line], 80);
      p.box(steelDark, 2.24, -0.16, 0.52, 0.12, 0.03);
      p.at(2.5, -0.14, 1.04, (q) => tube(q, story === 3 ? 2 : kindOf(0), true, story === 3 ? white : bodyOf(0), story === 3 ? blues[2] : decoOf(0), line, story === 3 ? blues[0] : red, pastes));
      const spots = sampleWay(way.points, p.pixel > 110 ? 7 : 4);
      if (story === 0) {
        // Up to the painter the paste is white
        const cut = Math.floor(spots.length * 0.41);
        stream(p, spots.slice(cut), wide, tones, line);
        stream(p, spots.slice(0, cut + 1), wide, [white], line);
      } else stream(p, spots, wide, tones, line);
      p.box(steel, 0.63, -1.17, 0.09, 0.36, 0.03);
      // Ready ones
      for (const [i, tx] of [2.94].entries()) p.at(tx, -0.04, 0.86, (q) => tube(q, kindOf(i + 1), false, bodyOf(i + 1), decoOf(i + 1), line, from([red, blue, green], key + i), mix));
    });

    // ── Who works here ─────────
    for (const { x, y, row, col, story, key } of cells) {
      const own = rolls(at(row, col), 8);
      const wall = walls[wrap(row, 2)];
      const wear = (i: number): Wear => {
        const base = wearOf(look, at(row, col, 2 + i), wall, [blue, red, teal, gold, green]);
        return { ...base, low: distinct(wall, [distinct(base.top, [blue, line, cream], 70), line], 60), hat: 'cap', hatColor: distinct(wall, [distinct(base.hair, [white, gold, red], 80), line], 50), sleeve: 0.95, legs: 'trousers', cloth: i % 2 ? 1 : 0, style: base.style === 6 ? 0 : base.style };
      };
      const man = (dx: number, size: number, i: number, pose: Pose, extra: Extras = {}, mirror = false) => pen.at(x + dx, y - 0.02, size, (p) => drawPerson(p, wear(i), pose, extra), 0, mirror, 0.016);
      const size = 0.76;
      if (story === 0) {
        // Paints the stripes by hand
        man(1.36, 0.86, 0, { ...STANCES.up, hands: [[-0.2, -0.5], [0.16, -1.02]], mood: 'smile' }, {
          held: [(p) => {
            p.box(white, -0.08, 0.01, 0.15, 0.14, 0.02);
            p.flat(red, -0.075, 0.02, 0.14, 0.04);
            p.arc(line, 0.012, -0.005, 0.02, 0.07, Math.PI, TAU);
          }, (p) => {
            p.line(line, 0.026, [-0.03, 0.08], [0.02, -0.07]);
            p.limb(red, [[0.02, -0.07], [0.05, -0.15]], [0.034, 0.012]);
          }],
        });
        for (const [i, tone] of [red, blue, green].entries()) {
          pen.box(tone, x + 0.9 + i * 0.13 - 0.06, y - 0.17, 0.12, 0.14, 0.015);
          pen.ball(lerpColor(tone, white, 0.3), x + 0.9 + i * 0.13, y - 0.17, 0.06, 0.022);
        }
        if (own[1] < workers) man(1.92, size, 1, { ...STANCES.think, mood: 'open', nod: -0.2 }, {}, true);
      } else if (story === 1) {
        // A worm of red is on its way to the door
        const worm: Dot[] = [[0.84, -0.09], [1, -0.12], [1.1, -0.3], [1.22, -0.32], [1.31, -0.13], [1.44, -0.1], [1.53, -0.28], [1.64, -0.4]];
        pen.limb(red, worm.map(([a, b]): Dot => [x + a, y + b]), [0.02, 0.055, 0.06, 0.06, 0.06, 0.06, 0.06, 0.075]);
        for (const s of [-1, 1]) {
          pen.disc(white, x + 1.655 + s * 0.03, y - 0.43, 0.027, 0.032);
          pen.disc(ink, x + 1.662 + s * 0.03, y - 0.43, 0.013);
        }
        pen.arc(ink, 0.013, x + 1.66, y - 0.385, 0.028, 0.1 * Math.PI, 0.9 * Math.PI);
        man(0.72, size, 0, { ...STANCES.walk, hands: [[0.26, -0.72], [0.3, -0.62]], mood: 'open' }, {
          held: [null, (p) => {
            // With a net
            p.line(line, 0.022, [-0.1, 0.06], [0.24, -0.16]);
            p.blob(withAlpha(white, 0.75), [[0.22, -0.2], [0.42, -0.16], [0.4, 0.06], [0.28, 0.08]]);
            p.ball(withAlpha(white, 0.4), 0.32, -0.17, 0.12, 0.045, 0.2);
          }],
        });
        if (own[1] < workers) man(1.97, size, 1, { ...STANCES.cheer, mood: 'open' });
      } else if (story === 2) {
        // The taster smiles without a break
        man(1.36, 0.92, 0, { ...STANCES.wave, hands: [[-0.16, -0.5], [0.26, -0.72]], mood: 'shut' }, {
          head: (p) => {
            p.box(white, -0.56, 0.2, 1.12, 0.5, [0.1, 0.1, 0.3, 0.3], 0.09);
            for (const k of [-0.28, 0, 0.28]) p.line(line, 0.045, [k, 0.24], [k, 0.66]);
            p.line(line, 0.04, [-0.52, 0.44], [0.52, 0.44]);
          },
          held: [null, (p) => toothbrush(p, green, white, 0.3)],
        });
        for (const [dx, dy, r] of [[-0.27, -0.92, 0.05], [-0.36, -0.78, 0.032]]) pen.facet(gold, ...Array.from({ length: 8 }, (_, k) => polar(k % 2 ? r * 0.35 : r, k * 0.785, x + 1.36 + dx, y + dy)));
        if (own[1] < workers) man(1.92, size, 1, { ...STANCES.reach, hands: [[0.22, -0.56], [0.26, -0.48]] }, {
          held: [null, (p) => {
            p.box(cream, -0.1, -0.06, 0.24, 0.13, 0.02);
            for (const k of [0, 1, 2]) p.at(-0.05 + k * 0.07, -0.05, 0.6, (q) => toothbrush(q, [red, blue, gold][k], white, 0.24));
          }],
        }, true);
      } else {
        // Three sorts of blue; somebody will have to explain that
        man(1.86, size + 0.04, 0, { ...STANCES.shrug, mood: 'open' });
        if (own[1] < workers) man(1.3, size, 1, { ...STANCES.hips, mood: 'puff', face: 1, arms: [1, -1], nod: 0.1 });
      }
      // Turns the wheel at the vat
      if (own[2] < workers && story !== 1) man(0.6, size * 0.95, 2, { ...STANCES.reach, hands: [[0.2, -0.62], [0.14, -0.44]], mood: own[3] < 0.5 ? 'smile' : 'puff' }, {
        held: [(p) => {
          p.arc(red, 0.034, -0.02, 0.09, 0.13, 0, TAU);
          for (let i = 0; i < 3; i++) p.line(red, 0.022, [-0.02, 0.09], polar(0.12, i * 2.09, -0.02, 0.09));
        }, null],
      }, true);
      // Puts the caps on
      if (own[4] < workers) man(3.2 + (own[5] - 0.5) * 0.06, size * 0.95, 3, own[6] < 0.5 ? { ...STANCES.reach, hands: [[0.2, -0.6], [0.24, -0.5]] } : { ...STANCES.wave, face: -1 }, {
        held: [null, (p) => p.box(from([red, gold, blue], key), -0.045, -0.07, 0.09, 0.08, 0.015)],
      }, own[6] < 0.5);
    }
    ctx.restore();
  },
};
