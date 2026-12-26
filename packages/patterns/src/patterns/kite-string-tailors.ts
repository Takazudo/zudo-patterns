import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'kiteSize', label: 'Kite Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paperDesigns', label: 'Paper Designs', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'tailors', label: 'Tailors', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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
const WALK: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.16, -0.5], [-0.12, -0.48]], feet: [[-0.17, -0.02], [0.15, 0]] };
/** On a seat at the height of 0.26 */
const SIT: Pose = { hip: [0, -0.28], neck: [-0.02, -0.6], hands: [[0.18, -0.38], [0.2, -0.34]], feet: [[0.22, 0], [0.27, 0]] };
const REACH: Pose = { ...STAND, hands: [[0.16, -1.03], [0.22, -0.98]], nod: -0.25 };
const KNEEL: Pose = { hip: [-0.06, -0.24], neck: [0.06, -0.54], hands: [[0.26, -0.3], [0.3, -0.24]], feet: [[-0.3, 0], [0.1, 0]] };

interface Gait {
  /** Phase of the walk, in turns. Leave it out to stand. */
  step?: number;
  /** The head: -1 at the ground, 0 forward, 1 raised */
  nose?: number;
  mood?: 'open' | 'shut' | 'happy';
  /** Back legs folded */
  sit?: boolean;
}

interface Goat {
  coat: string;
  mark: string;
  horn: string;
  spots?: boolean;
}
function drawGoat(pen: Pen, { coat, mark, horn, spots = false }: Goat, { step, nose = 0.6, mood = 'open' }: Gait = {}, held?: (pen: Pen) => void) {
  const { look } = pen;
  const shade = deep(look, coat, 0.18);
  const dark = distinct(coat, [look.ink, look.pale], 90);
  const swing = (phase: number) => (step === undefined ? 0 : Math.sin((step + phase) * TAU) * 0.13);
  const leg = (x: number, phase: number, tone: string, back: boolean) => {
    const dx = swing(phase);
    pen.limb(tone, [[x, -0.5], [x + dx * 0.4 + (back ? -0.04 : 0.01), -0.26], [x + dx, -0.05]], [back ? 0.09 : 0.065, 0.036, 0.03]);
    if (tone === coat) pen.disc(coat, x + (back ? 0.02 : -0.01), -0.52, back ? 0.094 : 0.07);
    pen.poly(look.ink, [[x + dx - 0.035, -0.06], [x + dx + 0.035, -0.06], [x + dx + 0.055, 0], [x + dx - 0.035, 0]], 0.012);
  };
  pen.limb(coat, [[-0.4, -0.66], [-0.5, -0.76], [-0.5, -0.86]], [0.05, 0.05, 0.02]);
  leg(0.22, 0.5, shade, false);
  leg(-0.26, 0, shade, true);
  const body: Dot[] = [[-0.42, -0.6], [-0.34, -0.74], [0, -0.71], [0.26, -0.76], [0.38, -0.6], [0.3, -0.42], [0, -0.38], [-0.3, -0.42]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    if (spots) for (const [x, y, r] of [[-0.24, -0.64, 0.12], [0.08, -0.54, 0.1], [0.28, -0.7, 0.08]]) pen.disc(mark, x, y, r * 1.2, r);
    else pen.flat(mark, -0.08, -0.9, 0.2, 0.7);
  });
  leg(-0.32, 0.5, coat, true);
  leg(0.28, 0, coat, false);
  const to: Dot = [0.46 + (nose < 0 ? 0.1 : 0), mix(-0.72, nose < 0 ? -0.24 : -1.02, Math.abs(nose))];
  pen.limb(coat, [[0.28, -0.62], to], [0.13, 0.085]);
  pen.disc(coat, 0.24, -0.59, 0.12);
  pen.at(to[0], to[1], 0.13, (head) => {
    for (const [dx, tone] of [[0.2, deep(look, horn, 0.3)], [0, horn]] as const) head.limb(tone, [[-0.1 + dx, -0.7], [-0.4 + dx, -1.5], [-1.15 + dx, -1.9]], [0.24, 0.2, 0.05]);
    head.limb(shade, [[-0.4, -0.4], [-1.2, -0.3]], [0.2, 0.08]);
    head.blob(coat, [[-0.1, -0.95], [0.6, -0.6], [1.35, 0.1], [1.5, 0.45], [1.15, 0.72], [0.4, 0.62], [-0.5, 0.7], [-0.86, 0]]);
    head.disc(mark, 1.18, 0.3, 0.26, 0.3, -0.6);
    if (mood === 'shut') head.arc(dark, 0.13, 0.32, -0.22, 0.18, 0.2, Math.PI - 0.2);
    else if (mood === 'happy') head.arc(dark, 0.13, 0.32, -0.1, 0.18, Math.PI + 0.2, TAU - 0.2);
    else head.disc(dark, 0.32, -0.18, 0.13, 0.16);
    head.curve(dark, 0.09, [[1.36, 0.5], [1, 0.52], [0.76, 0.4]]);
    head.poly(horn, [[0.5, 0.62], [1, 0.68], [0.6, 1.6]], 0.08);
    head.limb(coat, [[-0.42, -0.35], [-1.15, 0.05]], [0.22, 0.08]);
    if (held) head.at(1.35, 0.56, 1 / 0.13, held);
  }, nose < 0 ? 0.75 : 0.12, false, pen.rim / 0.13);
}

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

// ── Kites, about the middle of the cross, 0.62 to the top ─────────

const KITE: readonly Dot[] = [[0, -0.62], [0.52, -0.08], [0, 0.72], [-0.52, -0.08]];

function tail(pen: Pen, from: Dot, long: number, sway: number, color: string, bow: string) {
  const at = (t: number): Dot => [from[0] + Math.sin(t * 5 + sway * 6) * 0.16 * t + (sway - 0.5) * t * 0.5, from[1] + t * long];
  const points = Array.from({ length: 9 }, (_, i) => at(i / 8));
  pen.curve(color, 0.03, points);
  for (const i of [2, 4, 6, 8]) {
    const [x, y] = points[i];
    pen.at(x, y, 1, (p) => {
      p.poly(i % 4 ? bow : color, [[0, 0], [-0.14, -0.08], [-0.14, 0.08]], 0.014);
      p.poly(i % 4 ? bow : color, [[0, 0], [0.14, -0.08], [0.14, 0.08]], 0.014);
    }, (sway - 0.5) * 1.2 + (i % 4 ? 0.4 : -0.3));
  }
}

function drawKite(pen: Pen, kind: number, colors: readonly [string, string, string]) {
  const { look } = pen;
  pen.poly(colors[0], KITE);
  pen.clip((c) => {
    for (const p of KITE) c.lineTo(...p);
    c.closePath();
  }, () => {
    design(pen, kind, -0.54, -0.64, 1.08, 1.38, colors);
    // One side lies in the light
    pen.facet(withAlpha(look.ink, 0.12), [0, -0.7], [0.6, -0.7], [0.6, 0.8], [0, 0.8]);
    // The seam, sewn by hand
    for (let i = 0; i < 4; i++) {
      const [a, b] = [KITE[i], KITE[(i + 1) % 4]];
      for (let k = 0; k < 7; k++) pen.line(look.pale, 0.022, between(between(a, b, (k + 0.25) / 7), [0, 0], 0.11), between(between(a, b, (k + 0.75) / 7), [0, 0], 0.11));
    }
  });
}

/** Only the sticks. The paper is still on the roof. */
function drawFrame(pen: Pen, wood: string) {
  for (const [tone, w] of [[deep(pen.look, wood, 0.65), 0.07], [wood, 0.042]] as const) {
    pen.line(tone, w, [0, -0.62], [0, 0.72]);
    pen.curve(tone, w, [[-0.52, -0.08], [0, -0.2], [0.52, -0.08]]);
    pen.stroke(tone, w * 0.5, (c) => {
      for (const p of KITE) c.lineTo(...p);
      c.closePath();
    });
  }
  pen.disc(pen.look.pale, 0, -0.2, 0.06);
}

function drawShirt(pen: Pen, color: string, trim: string) {
  pen.poly(color, [[-0.16, -0.4], [0.16, -0.4], [0.6, -0.16], [0.48, 0.1], [0.28, 0], [0.3, 0.5], [-0.3, 0.5], [-0.28, 0], [-0.48, 0.1], [-0.6, -0.16]]);
  for (const y of [0.1, 0.24, 0.38]) pen.flat(trim, -0.27, y - 0.03, 0.54, 0.06);
  pen.poly(trim, [[-0.16, -0.4], [0, -0.22], [0.16, -0.4]]);
  for (const y of [-0.12, 0]) pen.disc(pen.look.ink, 0, y, 0.022);
}

// ── On the roofs ─────────

interface Loft {
  look: Look;
  pool: readonly string[];
  sky: string;
  wood: string;
  kinds: number;
  rand: Rand;
}
const skein = (pool: readonly string[], i: number) => pool[wrap(i, pool.length)];

function spool(pen: Pen, wood: string, thread: string, size = 1) {
  pen.at(0, 0, size, (p) => {
    p.box(thread, -0.07, -0.09, 0.14, 0.18, 0.03);
    for (const y of [-0.13, 0.08]) p.box(wood, -0.11, y, 0.22, 0.05, 0.02);
    for (const y of [-0.04, 0.02]) p.line(deep(p.look, thread, 0.35), 0.012, [-0.06, y], [0.06, y + 0.02]);
  }, 0.4);
}

/** What flies above a scene and from where it is held */
type Flight = 'kite' | 'frame' | 'shirt' | 'tail' | 'none';
interface Job {
  flight: Flight;
  hand: Dot;
  draw: (pen: Pen, loft: Loft) => void;
}
const JOBS: readonly Job[] = [
  {
    // A sewing machine, and the cloth runs over the edge of the table
    flight: 'none', hand: [0, 0],
    draw(pen, { look, pool, sky, wood, kinds, rand }) {
      const wear = wearOf(look, rand, sky, pool);
      const cloth = trio(look, pool, Math.floor(rand() * 60));
      pen.box(wood, -0.62, -0.26, 0.28, 0.06, 0.02);
      for (const x of [-0.6, -0.38]) pen.line(deep(look, wood, 0.3), 0.035, [x, -0.2], [x, 0]);
      for (const x of [-0.12, 0.6]) pen.line(deep(look, wood, 0.3), 0.045, [x, -0.38], [x, 0]);
      pen.at(-0.48, 0, 1, (p) => drawPerson(p, wear, { ...SIT, hands: [[0.3, -0.48], [0.36, -0.46]], mood: 'smile' }));
      const drape: Dot[] = [[0.02, -0.46], [0.5, -0.47], [0.76, -0.44], [0.86, -0.1], [0.66, 0.02], [0.56, -0.12], [0.6, -0.36], [0.02, -0.38]];
      pen.box(wood, -0.2, -0.42, 0.88, 0.06, 0.02);
      pen.blob(cloth[0], drape);
      pen.clip((c) => traceSmooth(c, drape), () => design(pen, Math.floor(rand() * kinds), 0, -0.5, 0.9, 0.55, cloth));
      const iron = distinct(sky, [look.ink, look.pale], 90);
      pen.form(iron, (c) => {
        c.moveTo(0.1, -0.44);
        c.lineTo(0.42, -0.44);
        c.lineTo(0.42, -0.78);
        c.lineTo(0.02, -0.78);
        c.lineTo(0.02, -0.6);
        c.lineTo(0.12, -0.6);
        c.lineTo(0.12, -0.68);
        c.lineTo(0.3, -0.68);
        c.lineTo(0.3, -0.5);
        c.lineTo(0.1, -0.5);
        c.closePath();
      }, 0.012);
      pen.line(iron, 0.02, [0.07, -0.6], [0.07, -0.45]);
      pen.ball(near(look, 44, 0.7), 0.47, -0.65, 0.08);
      pen.box(skein(pool, 1), 0.18, -0.88, 0.08, 0.1, 0.015);
    },
  },
  {
    // Out of all, the goat holds the spool
    flight: 'kite', hand: [0.56, -0.86],
    draw(pen, { look, pool, sky, wood, rand }) {
      const coat = distinct(sky, [pick([look.pale, near(look, 24, 0.3), lerpColor(look.ink, look.pale, 0.3)], rand()), look.pale, look.ink], 90);
      pen.at(0, 0, 0.92, (p) => drawGoat(p, { coat, mark: distinct(coat, [near(look, 24, 0.36), look.ink, look.pale], 80), horn: distinct(sky, [near(look, 36, 0.4), look.ink], 60), spots: true }, { nose: 0.7, mood: 'happy' }, (h) => h.at(0.05, 0.04, 0.66, (q) => spool(q, wood, skein(pool, 2)))));
    },
  },
  {
    // By mistake it is his shirt
    flight: 'shirt', hand: [0.22, -0.72],
    draw(pen, { look, pool, sky, wood, rand }) {
      const wear = wearOf(look, rand, sky, pool);
      pen.at(0, 0, 0.84, (p) => drawPerson(p, { ...wear, child: true, style: wear.style === 6 ? 0 : wear.style, top: wear.skin, trim: wear.skin, cloth: 0, legs: 'shorts', sleeve: 0 }, { ...STAND, hands: [[0.16, -0.72], [0.24, -0.84]], mood: 'laugh', nod: -0.3 }, {
        chest: (c) => {
          for (const x of [-0.045, 0.05]) c.line(wear.low, 0.03, [x, 0], [x * 0.9, 0.3]);
          c.box(look.pale, -0.075, 0.05, 0.15, 0.27, 0.04, 0.014);
        },
        held: [null, (h) => spool(h, wood, skein(pool, 0), 0.8)],
      }));
    },
  },
  {
    // Glue
    flight: 'none', hand: [0, 0],
    draw(pen, { look, pool, sky, kinds, rand }) {
      const wear = wearOf(look, rand, sky, pool);
      // Lying on the roof, so it is flat
      pen.ctx.save();
      pen.ctx.translate(0.42, -0.1);
      pen.ctx.scale(1.1, 0.34);
      pen.ctx.rotate(1.35);
      drawKite(pen, Math.floor(rand() * kinds), trio(look, pool, Math.floor(rand() * 60)));
      pen.ctx.restore();
      pen.at(-0.34, 0, 1, (p) => drawPerson(p, wear, { ...KNEEL, hands: [[0.3, -0.24], [0.42, -0.26]] }, { held: [null, (h) => {
        h.line(near(look, 34, 0.5), 0.03, [-0.06, -0.12], [0.06, 0.06]);
        h.box(look.pale, 0.03, 0.04, 0.09, 0.07, 0.02, 0.014);
      }] }));
      pen.box(skein(pool, 3), -0.86, -0.22, 0.22, 0.22, 0.04);
      pen.ball(look.pale, -0.75, -0.22, 0.11, 0.035);
    },
  },
  {
    // The wind has taken it before the paper was on
    flight: 'frame', hand: [0.3, -0.98],
    draw(pen, { look, pool, sky, wood, rand }) {
      const wear = wearOf(look, rand, sky, pool);
      for (const [k, x] of [[0, 0.46], [1, 0.6], [2, 0.53]] as const) pen.at(x, k === 2 ? -0.2 : -0.07, 1, (p) => {
        p.box(skein(pool, k + 1), -0.26, -0.07, 0.52, 0.14, 0.06);
        p.ball(look.pale, 0.26, 0, 0.045, 0.07);
      });
      pen.at(-0.14, 0, 1, (p) => drawPerson(p, wear, { ...WALK, hands: [[0.34, -0.9], [0.4, -0.96]], mood: 'open', nod: -0.35 }, { held: [null, (h) => spool(h, wood, skein(pool, 4), 0.8)] }));
    },
  },
  {
    // Only the tail got away
    flight: 'tail', hand: [0.26, -1.02],
    draw(pen, { look, pool, sky, rand }) {
      const wear = wearOf(look, rand, sky, pool);
      pen.at(0, 0, 1, (p) => drawPerson(p, { ...wear, hat: 'scarf' }, { ...REACH, feet: [[-0.12, 0], [0.1, -0.02]], mood: 'open' }));
      pen.poly(skein(pool, 2), [[-0.64, -0.26], [-0.28, -0.26], [-0.34, 0], [-0.58, 0]]);
      for (const [x, y, k] of [[-0.56, -0.28, 0], [-0.46, -0.33, 1], [-0.36, -0.28, 3]]) pen.ball(skein(pool, k), x, y, 0.08);
      for (const y of [-0.17, -0.09]) pen.line(deep(look, skein(pool, 2), 0.35), 0.018, [-0.6, y], [-0.32, y]);
    },
  },
  {
    // A painter with a kite as large as himself
    flight: 'none', hand: [0, 0],
    draw(pen, { look, pool, sky, kinds, wood, rand }) {
      const wear = wearOf(look, rand, sky, pool);
      pen.line(deep(look, wood, 0.3), 0.045, [0.6, -0.5], [0.8, 0]);
      pen.at(0.36, -0.55, 0.76, (p) => drawKite(p, Math.floor(rand() * kinds), trio(look, pool, Math.floor(rand() * 60))));
      pen.at(-0.3, 0, 1, (p) => drawPerson(p, { ...wear, hat: 'straw', hatColor: near(look, 46, 0.76) }, { ...STAND, hands: [[0.1, -0.46], [0.32, -0.66]] }, { held: [(h) => {
        h.box(skein(pool, 4), -0.06, 0.03, 0.14, 0.15, 0.02);
        h.arc(look.ink, 0.016, 0.01, 0.03, 0.06, Math.PI, TAU);
      }, (h) => h.line(look.ink, 0.026, [-0.05, 0.04], [0.12, -0.08])] }));
    },
  },
];

/** The flat roof with its parapet and the wall below. It begins at x = 0, people stand on y = 0. */
function drawHouse(pen: Pen, wide: number, wall: string, trim: string, night: string, low: number, own: readonly number[]) {
  const { look } = pen;
  pen.box(wall, 0, 0.03, wide, low);
  pen.flat(deep(look, wall, 0.14), wide - 0.12, 0.05, 0.12, low);
  pen.box(trim, -0.05, 0, wide + 0.1, 0.1, 0.02);
  const n = Math.round(wide / 0.3);
  for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n) * wide;
    if (own[0] < 0.5) pen.facet(trim, [x - 0.09, 0.17], [x, 0.26], [x + 0.09, 0.17]);
    else pen.disc(trim, x, 0.2, 0.05);
  }
  const windows = Math.max(2, Math.round(wide / 0.62));
  for (let i = 0; i < windows; i++) {
    const x = ((i + 0.5) / windows) * wide;
    pen.form(trim, (c) => c.roundRect(x - 0.16, 0.36, 0.32, 0.8, [0.16, 0.16, 0, 0]), 0.012);
    pen.form(wrap(i + Math.floor(own[1] * 7), 3) ? night : near(look, 46, 0.8), (c) => c.roundRect(x - 0.11, 0.41, 0.22, 0.8, [0.11, 0.11, 0, 0]), 0);
  }
}

// scheme-mode: semantic — bg tints the evening, foregrounds for paper and clothes
export const kiteStringTailors: PatternGenerator = {
  name: 'kite-string-tailors',
  displayName: 'Kite String Tailors',
  description:
    'The kites are sewn on the flat roofs, and the wind steals the unfinished ones: one has only sticks, one is only a tail, a boy flies his shirt by mistake, a goat holds the spool, and two kites have married high above the town.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kiteSize = getParam(options, paramDefs, 'kiteSize');
    const kinds = getParam(options, paramDefs, 'paperDesigns');
    const tailors = getParam(options, paramDefs, 'tailors');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.165, 42);
    const [slideX, slideY, first, dye, wed] = rolls(forkRand(rand), 5);
    const jobAt = forkPlaces(rand);
    const houseAt = forkPlaces(rand);
    const kiteAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.02);
    const { ink, pale, single, night } = look;

    const pitch = 3.2;
    // A row of roofs always stands at the lower edge of the visible picture
    const offY = halfY / getOversampleScale(options) - 0.4 - slideY * 0.35;
    const wood = near(look, 32, 0.56);
    const skies = single
      ? [0.86, 0.91, 0.95, 0.99].map((k) => lerpColor(ink, pale, night ? 0.3 - (k - 0.86) : k))
      : night
        ? [lerpColor(near(look, 275, 0.24), bg, 0.35), lerpColor(near(look, 320, 0.32), bg, 0.25), lerpColor(near(look, 350, 0.42), bg, 0.2), lerpColor(near(look, 20, 0.52), bg, 0.15)]
        : [near(look, 12, 0.68), near(look, 22, 0.76), near(look, 36, 0.83), near(look, 46, 0.9)].map((c, i) => lerpColor(c, pale, 0.2 + i * 0.1));
    const thread = distinct(skies[1], [ink, pale], 110);
    const walls = single ? [0.3, 0.42, 0.24].map((k) => lerpColor(ink, pale, k)) : [near(look, 16, 0.42), near(look, 210, 0.36), near(look, 34, 0.5), near(look, 300, 0.34), near(look, 160, 0.38)];
    const trimTone = (wall: string) => distinct(wall, [lerpColor(near(look, 44, 0.84), pale, 0.4), pale, ink], 90);

    const [r0, r1] = [Math.floor((-halfY - offY) / pitch) - 1, Math.ceil((halfY - offY) / pitch) + 1];
    for (let row = r0; row <= r1; row++) {
      const ground = row * pitch + offY;
      if (ground < -halfY - 1.2 || ground - pitch > halfY + 0.3) continue;
      const top = ground - pitch + 0.9;
      // The evening in warm bands
      skies.forEach((tone, i) => {
        const y = top + (i * (pitch - 1)) / 4;
        pen.form(tone, (c) => {
          c.moveTo(-halfX - 0.2, i ? y : top);
          for (let k = 0; k <= 24; k++) {
            const x = mix(-halfX - 0.2, halfX + 0.2, k / 24);
            c.lineTo(x, i ? y + Math.sin(x * 0.7 + i * 2 + row + slideX * 6) * 0.12 : top);
          }
          c.lineTo(halfX + 0.2, ground + 0.4);
          c.lineTo(-halfX - 0.2, ground + 0.4);
          c.closePath();
        }, 0);
      });
      // A far town in the haze
      const haze = lerpColor(skies[3], single ? ink : near(look, 340, 0.4), 0.2);
      for (let k = Math.floor(-halfX / 0.9) - 1; k * 0.9 < halfX + 1; k++) {
        const [h, w, dome] = rolls(houseAt(row, k, 7), 3);
        const x = k * 0.9;
        const high = 0.34 + h * 0.42;
        pen.flat(haze, x, ground - high, 0.5 + w * 0.45, high + 0.3);
        if (dome < 0.35) {
          pen.form(haze, (c) => c.arc(x + 0.34, ground - high, 0.2, Math.PI, TAU), 0);
          pen.line(haze, 0.03, [x + 0.34, ground - high - 0.18], [x + 0.34, ground - high - 0.34]);
        }
      }

      // Houses, and on each of them a job or two
      const spots: { x: number; y: number; n: number }[] = [];
      const wideOf = 3.1;
      const shift = (slideX - 0.5) * wideOf + wrap(row, 2) * 1.6;
      for (let k = Math.floor((-halfX - shift) / wideOf) - 1; k * wideOf + shift < halfX + 0.5; k++) {
        const own = rolls(houseAt(row, k), 4);
        const x = k * wideOf + shift;
        const step = wrap(k + row, 2) ? 0.16 : -0.08;
        const wall = walls[wrap(k * 2 + row * 3 + Math.floor(dye * 5), walls.length)];
        pen.at(x, ground + step, 1, (p) => drawHouse(p, wideOf, wall, trimTone(wall), distinct(trimTone(wall), [deep(look, wall, 0.5), ink], 60), 0.9, own));
        for (const j of [0, 1]) spots.push({ x: x + 0.78 + j * 1.52, y: ground + step, n: k * 2 + j });
      }
      // The sky holds one kite above each place, high and low in turn
      const crowd: (() => void)[] = [];
      for (const { x, y, n } of spots) {
        if (Math.abs(x) > halfX + 1.8) continue;
        const own = jobAt(row, n);
        const [here, flip, lean, tone, roll, bend] = rolls(own, 6);
        const job = JOBS[wrap(n * 2 + row * 3 + Math.floor(first * 7), 7)];
        const mirror = flip < 0.5;
        const [k1, k2, k3] = rolls(kiteAt(row, n), 3);
        const busy = here < tailors;
        const flight: Flight = busy && job.flight !== 'none' ? job.flight : 'kite';
        const kx = x + (mirror ? -1 : 1) * (0.34 + (k1 - 0.5) * 0.16);
        const ky = ground - (wrap(n, 2) ? 2.08 : 1.66) + (k2 - 0.5) * 0.14;
        const turn = (lean - 0.5) * 0.9;
        const colors = trio(look, pool, Math.floor(tone * 600));
        const married = wrap(n + row * 2 + Math.floor(wed * 6), 6) === 0;
        const size = kiteSize * 0.86;
        const sky = skies[2];
        if (busy) {
          const from: Dot = [x + (mirror ? -1 : 1) * job.hand[0], y + job.hand[1]];
          if (job.flight !== 'none') pen.stroke(thread, 0.02, (c) => {
            c.moveTo(...from);
            c.quadraticCurveTo(from[0] + (mirror ? -1 : 1) * (0.5 + bend * 0.4), from[1] - 0.12, kx, ky);
          });
          else pen.stroke(thread, 0.02, (c) => {
            c.moveTo(kx, ky);
            c.quadraticCurveTo(kx + (bend - 0.5), ky + 0.9, x + (bend < 0.5 ? -1.5 : 1.5), ground - 0.3);
          });
          crowd.push(() => pen.at(x, y, 1, (p) => job.draw(p, { look, pool: pool.map((_, i) => skein(pool, i + n)), sky, wood, kinds, rand: own }), 0, mirror));
        }
        if (married && flight === 'kite') {
          // They met up here
          for (const s of [-1, 1]) pen.at(kx + s * 0.42 * size, ky, size * 0.82, (p) => {
            tail(p, [0, 0.72], 0.55, s < 0 ? 0.2 : 0.8, thread, colors[s < 0 ? 0 : 1]);
            const own = trio(look, pool, Math.floor(tone * 600) + (s < 0 ? 0 : 3));
            drawKite(p, wrap(Math.floor(roll * kinds) + (s < 0 ? 0 : 2), kinds), own);
            p.ball(pale, 0, -0.02, 0.27, 0.27, 0, 0.018);
            for (const e of [-1, 1]) p.arc(ink, 0.035, e * 0.1, -0.02, 0.055, Math.PI + 0.2, TAU - 0.2);
            p.arc(ink, 0.03, 0, 0.04, 0.09, 0.3, Math.PI - 0.3);
            if (s < 0) p.at(0, -0.44, 0.22, (h) => drawHat(h, 'top', ink, true), 0, false, 0.08);
            else p.blob(withAlpha(pale, 0.9), [[0, -0.68], [0.34, -0.4], [0.66, 0.34], [0.36, 0.26], [0.2, -0.24], [-0.2, -0.3]], 0.014);
          }, -s * 0.12);
          pen.at(kx, ky - 0.78 * size, 0.15, (p) => p.form(near(look, 355, 0.5), (c) => {
            c.moveTo(0, 0.8);
            c.bezierCurveTo(-1.6, -0.2, -0.7, -1.2, 0, -0.45);
            c.bezierCurveTo(0.7, -1.2, 1.6, -0.2, 0, 0.8);
          }, 0.12));
        } else pen.at(kx, ky, size, (p) => {
          if (flight === 'tail') tail(p, [-0.1, -0.55], 1.3, k3, colors[0], colors[1]);
          else if (flight === 'frame') {
            drawFrame(p, wood);
            tail(p, [0, 0.72], 0.6, k3, thread, colors[1]);
          } else if (flight === 'shirt') drawShirt(p, distinct(sky, [colors[0], pale, ink], 90), colors[1]);
          else {
            tail(p, [0, 0.72], 0.75, k3, thread, colors[1]);
            drawKite(p, Math.floor(roll * kinds), colors);
          }
        }, turn);
        // Birds between
        if (k3 < 0.6) pen.at(kx + (mirror ? 0.95 : -0.95) * (0.8 + k1 * 0.1), ky + (wrap(n, 2) ? 0.5 : -0.45), 0.24, (p) => drawBird(p, distinct(sky, [lerpColor(ink, pale, 0.12), pale], 90), distinct(sky, [lerpColor(ink, pale, 0.3), pale], 80), near(look, 40, 0.6), true, k2), 0, k2 < 0.5);
      }
      for (const draw of crowd) draw();
      pen.flat(lerpColor(ink, near(look, 20, 0.2), 0.3), -halfX - 0.2, ground + 0.86, halfX * 2 + 0.4, 0.1);
    }
    ctx.restore();
  },
};
