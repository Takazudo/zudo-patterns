import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'seamSize', label: 'Seam Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripeDesigns', label: 'Stripe Designs', min: 3, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'miners', label: 'Miners', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
};// ── Candy ─────────

type Sweet = readonly [string, string, string];

/** A round sweet with a radius of one: a swirl, a humbug with curved stripes, or a target */
function sweet(pen: Pen, kind: number, [a, b, c]: Sweet, shine: string) {
  pen.ball(a, 0, 0, 1);
  pen.clip((k) => k.arc(0, 0, 0.98, 0, TAU), () => {
    if (kind === 0) for (let i = 0; i < 6; i++) pen.form(i % 2 ? c : b, (k) => {
      const t = i * (TAU / 6);
      k.moveTo(0, 0);
      k.quadraticCurveTo(...polar(0.7, t + 0.7), ...polar(1.1, t));
      k.lineTo(...polar(1.25, t + 0.26));
      k.lineTo(...polar(1.1, t + 0.52));
      k.quadraticCurveTo(...polar(0.7, t + 1.2), 0, 0);
    }, 0);
    else if (kind === 1) for (const x of [-0.72, -0.24, 0.24, 0.72]) pen.stroke(b, 0.22, (k) => {
      k.moveTo(x * 0.5, -1.1);
      k.quadraticCurveTo(x * 2, 0, x * 0.5, 1.1);
    });
    else {
      pen.disc(b, 0, 0, 0.72);
      pen.disc(c, 0, 0, 0.42);
    }
  });
  pen.stroke(shine, 0.13, (k) => k.arc(0, 0, kind === 2 ? 0.85 : 0.7, Math.PI * 1.1, Math.PI * 1.4));
}

/** Fills a strip from `x0` to `x1` with one of nine stripe designs; `at(x, v)` maps to the bent seam, `v` from 0 to 1 */
function stripes(pen: Pen, design: number, [a, b, c]: Sweet, x0: number, x1: number, high: number, at: (x: number, v: number) => Dot) {
  const tile = (step: number, draw: (x: number, i: number) => void) => {
    for (let i = Math.floor(x0 / step) - 2; i * step < x1 + high; i++) draw(i * step, i);
  };
  const quad = (color: string, x: number, w: number, v0: number, v1: number, lean = 0) => pen.facet(color, at(x + lean * v0, v0), at(x + w + lean * v0, v0), at(x + w + lean * (v0 + v1) / 2, (v0 + v1) / 2), at(x + w + lean * v1, v1), at(x + lean * v1, v1), at(x + lean * (v0 + v1) / 2, (v0 + v1) / 2));
  const band = (color: string, v0: number, v1: number) => pen.form(color, (k) => {
    const n = Math.ceil((x1 - x0) / 0.16);
    for (let i = 0; i <= n; i++) k.lineTo(...at(mix(x0, x1, i / n), v0));
    for (let i = n; i >= 0; i--) k.lineTo(...at(mix(x0, x1, i / n), v1));
    k.closePath();
  }, 0);
  if (design === 0) tile(0.3, (x, i) => quad(wrap(i, 3) ? b : c, x, 0.15, 0, 1, -high * 0.8));
  else if (design === 1) for (const [v, w, t] of [[0.1, 0.14, 0], [0.34, 0.08, 1], [0.52, 0.16, 0], [0.8, 0.08, 1]]) band(t ? c : b, v, v + w);
  else if (design === 2) tile(0.24, (x, i) => pen.stroke(wrap(i, 2) ? b : c, 0.09, (k) => {
    k.moveTo(...at(x - 0.08, 0));
    k.lineTo(...at(x + 0.1, 0.5));
    k.lineTo(...at(x - 0.08, 1));
  }));
  else if (design === 3) tile(0.2, (x, i) => quad(wrap(i, 2) ? b : c, x, wrap(i, 2) ? 0.13 : 0.05, 0, 1));
  else if (design === 4) for (const [k0, v] of [0.16, 0.5, 0.84].entries()) pen.stroke(k0 === 1 ? c : b, high * 0.15, (k) => {
    for (let i = 0; i * 0.075 < x1 - x0 + 0.3; i++) k.lineTo(...at(x0 + i * 0.075, v + Math.sin((Math.floor(x0 / 0.075) + i) * 0.62) * 0.09));
  });
  else if (design === 5) {
    band(b, 0.36, 0.64);
    tile(0.34, (x, i) => {
      for (const v of [0.18, 0.82]) quad(c, x + (v > 0.5 ? 0.17 : 0), 0.15, v - 0.17, v + 0.17, 0.1);
      if (wrap(i, 2)) pen.disc(a, ...at(x, 0.5), high * 0.07);
    });
  } else if (design === 6) tile(0.42, (x) => {
    quad(b, x, 0.21, 0, 0.5, high * 0.36);
    quad(b, x, 0.21, 0.5, 1, high * -0.36);
    quad(c, x + 0.25, 0.06, 0, 0.5, high * 0.36);
    quad(c, x + 0.25, 0.06, 0.5, 1, high * -0.36);
  });
  else if (design === 7) tile(0.36, (x, i) => pen.stroke(wrap(i, 2) ? b : c, 0.13, (k) => {
    k.moveTo(...at(x, -0.05));
    k.bezierCurveTo(...at(x + 0.24, 0.3), ...at(x - 0.2, 0.7), ...at(x + 0.04, 1.05));
  }));
  else {
    tile(0.26, (x) => quad(b, x, 0.12, 0, 1, high * 0.7));
    band(c, 0, 0.13);
    band(c, 0.87, 1);
  }
}

// scheme-mode: semantic — bg tints the rock, foregrounds for candy seams and clothes
export const humbugCandyMiners: PatternGenerator = {
  name: 'humbug-candy-miners',
  displayName: 'Humbug Candy Miners',
  description:
    'Deep in the hill they mine striped sweets: bent seams of candy in every design, a miner who licked the wall and is stuck, a pit pony that gets the broken ones, a vein of mint that cools the soup, and a foreman without a tooth left.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seamSize = getParam(options, paramDefs, 'seamSize');
    const stripeDesigns = Math.round(getParam(options, paramDefs, 'stripeDesigns'));
    const miners = getParam(options, paramDefs, 'miners');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const paint = paintOf(look);
    const { by, hue, line, white, cream } = paint;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 84);
    const [slideX, slideY, firstDesign, firstStory, phase, firstTone] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // A layer is a seam of candy and the tunnel under it
    const seam = 0.5 * seamSize;
    const tunnel = 0.66;
    const down = seam + tunnel;
    const [offX, offY] = [(slideX - 0.5) * 2, (slideY - 0.5) * down];
    /** How far the hill bends the layers at x */
    const bend = (x: number) => 0.15 * Math.sin((x + offX) * 1.15 + phase * 6) + 0.06 * Math.sin((x + offX) * 2.3 + phase * 11);
    const slope = (x: number) => Math.atan(0.1725 * Math.cos((x + offX) * 1.15 + phase * 6) + 0.138 * Math.cos((x + offX) * 2.3 + phase * 11));

    const rock = lerpColor(hue(18, 0.2, 0.12), ink, night ? 0.3 : 0.2);
    const cave = lerpColor(rock, hue(20, 0.4, 0.4), 0.24);
    const glow = lerpColor(cave, hue(46, 0.8, 0.95), 0.24);
    const gold = hue(44, 0.74, 0.92);
    const wood = hue(28, 0.46, 0.5);
    const sweets: readonly Sweet[] = single
      ? [[white, by(0.35), by(0.6)], [by(0.8), by(0.3), white], [by(0.62), white, by(0.28)], [by(0.92), by(0.5), by(0.2)]]
      : [
          [white, hue(4, 0.5), hue(345, 0.72)],
          [hue(170, 0.7), white, hue(165, 0.42)],
          [cream, hue(22, 0.32), hue(28, 0.62)],
          [hue(44, 0.76), hue(4, 0.5), white],
          [hue(340, 0.76), white, hue(4, 0.46)],
          [hue(300, 0.44), hue(340, 0.8), gold],
          [white, hue(208, 0.42), hue(200, 0.7)],
          [hue(24, 0.66), cream, hue(4, 0.46)],
          [ink, white, hue(44, 0.74)],
        ];
    const mint: Sweet = single ? [white, by(0.55), by(0.75)] : [hue(165, 0.8), white, hue(168, 0.56)];

    pen.flat(rock, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const edge = (y: number, reverse = false) => {
      const n = Math.ceil(halfX / 0.09);
      return (c: Ctx) => {
        for (let i = 0; i <= n; i++) {
          const x = (reverse ? 1 : -1) * mix(halfX + 0.2, -halfX - 0.2, i / n);
          c.lineTo(x, y + bend(x));
        }
      };
    };
    const layer = (y0: number, y1: number) => (c: Ctx) => {
      edge(y0)(c);
      edge(y1, true)(c);
      c.closePath();
    };

    const across = 1.24;
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.4 < halfY; row++) {
      const y0 = row * down + offY;
      const floor = y0 + down;
      const shift = offX * 0.5 + wrap(row, 2) * across * 0.5;
      const cols = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      // ── Tunnel, with a flat light round every lamp ─────────
      pen.form(cave, layer(y0 + seam - 0.05, floor + 0.05), 0);
      pen.clip(layer(y0 + seam - 0.05, floor + 0.05), () => {
        for (let col = cols[0]; col <= cols[1]; col++) {
          const x = (col + 0.5) * across + shift;
          pen.disc(lerpColor(cave, glow, 0.5), x, y0 + seam + 0.24 + bend(x), 0.44);
          pen.disc(glow, x, y0 + seam + 0.24 + bend(x), 0.27);
        }
      });
      // Pillars of rock with sweets in it stand between the rooms
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(placeAt(row, col, 3), 4);
        const x = col * across + shift;
        if (own[0] < 0.42) {
          const [a, b] = [y0 + seam + bend(x) - 0.05, floor + bend(x) + 0.05];
          pen.blob(from(sweets, row * 2 + col + 3)[0], [[x - 0.2, a], [x + 0.2, a], [x + 0.11, (a + b) / 2], [x + 0.2, b], [x - 0.2, b], [x - 0.11, (a + b) / 2]], 0);
          pen.clip((c) => traceSmooth(c, [[x - 0.2, a], [x + 0.2, a], [x + 0.11, (a + b) / 2], [x + 0.2, b], [x - 0.2, b], [x - 0.11, (a + b) / 2]]), () => {
            for (let i = 0; i < 6; i++) pen.facet(from(sweets, row * 2 + col + 3)[1], [x - 0.3, a + i * 0.14], [x + 0.3, a - 0.12 + i * 0.14], [x + 0.3, a - 0.05 + i * 0.14], [x - 0.3, a + 0.07 + i * 0.14]);
          });
        } else {
          // Props of wood
          for (const s of [-1, 1]) pen.box(wood, x + s * 0.13 - 0.03, y0 + seam + bend(x) - 0.02, 0.06, tunnel + 0.04, 0.01);
          pen.box(lerpColor(wood, white, 0.2), x - 0.24, y0 + seam + bend(x) - 0.02, 0.48, 0.07, 0.02);
        }
      }
      // Rails
      const rail = (dy: number, color: string, w: number) => pen.stroke(color, w, edge(floor - dy));
      for (let i = Math.floor(-halfX / 0.15) - 1; i * 0.15 < halfX; i++) pen.line(wood, 0.03, [i * 0.15, floor + bend(i * 0.15) - 0.004], [i * 0.15 + 0.02, floor + bend(i * 0.15) + 0.02]);
      rail(0.02, lerpColor(by(0.62), ink, 0.1), 0.018);
    }

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.4 < halfY; row++) {
      const y0 = row * down + offY;
      const floor = y0 + down;
      const design = Math.floor((wrap(row * 4 + Math.floor(firstDesign * 9), 9) * stripeDesigns) / 9);
      const shift = offX * 0.5 + wrap(row, 2) * across * 0.5;
      const cols = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const storyOf = (col: number) => wrap(col * 2 + row * 3 + Math.floor(firstStory * 8), 8);

      // ── The seam ─────────
      const tone = from(sweets, row * 2 + firstTone * 9);
      const body = layer(y0, y0 + seam);
      pen.form(tone[0], body, 0.03);
      pen.clip(body, () => {
        stripes(pen, design, tone, -halfX - 0.3, halfX + 0.3, seam, (x, v) => [x, y0 + v * seam + bend(x)]);
        pen.stroke(withAlpha(white, 0.5), 0.03, edge(y0 + 0.045));
        pen.stroke(withAlpha(ink, 0.22), 0.08, edge(y0 + seam - 0.03));
      });
      pen.stroke(line, 0.026, edge(y0));
      pen.stroke(line, 0.026, edge(y0 + seam));
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(placeAt(row, col), 8);
        // Whole sweets sit in the seam
        const sx = col * across + shift + own[0] * 0.7;
        const r = (0.13 + own[1] * 0.06) * seamSize;
        pen.at(sx, y0 + seam * 0.5 + bend(sx), r, (p) => sweet(p, Math.floor(own[2] * 3), from(sweets, row * 2 + firstTone * 9 + 3 + Math.floor(own[3] * 4)), white), own[2] * 6, false, 0.13);
      }

      // ── Down in the tunnel ─────────
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(placeAt(row, col, 1), 6);
        const x = (col + 0.5) * across + shift;
        const story = storyOf(col);
        const key = col * 3 + row * 5 + 70;
        const flip = own[0] < 0.5;
        const roof = y0 + seam;
        pen.at(x, bend(x), 1, (q) => {
          const ground = floor - 0.02;
          // The lamp on its hook
          q.line(line, 0.014, [0, roof], [0, roof + 0.08]);
          q.box(line, -0.035, roof + 0.07, 0.07, 0.03, 0.01, 0);
          q.box(gold, -0.032, roof + 0.1, 0.064, 0.08, 0.02);
          const digger = (k: number, dx: number, pose: Pose, held?: Extras['held'], mirror = false, size = 0.54, change: Partial<Wear> = {}) => {
            if (rolls(wearAt(row, col, k, 1), 1)[0] > miners) return;
            const wear = wearOf(look, wearAt(row, col, k), cave, [hue(4, 0.54, 0.6), hue(170, 0.6, 0.75), hue(44, 0.74, 0.9), white, hue(208, 0.56, 0.5)]);
            q.at(dx, ground + 0.01, size, (p) => drawPerson(p, { ...wear, low: distinct(cave, [hue(208, 0.46, 0.55), hue(208, 0.6, 0.7), white], 70), legs: 'trousers', shoe: cream, hat: 'helmet', hatColor: from([gold, hue(4, 0.54, 0.7), white], key + k), style: wear.style === 2 ? 0 : wear.style, ...change }, pose, {
              held,
              head: (h) => {
                const dir = pose.face === 0 ? 0 : 0.62;
                h.ball(cream, dir, -0.96, 0.24, 0.24, 0, 0.08);
                h.disc(gold, dir, -0.96, 0.13);
              },
            }), 0, mirror, 0.02);
          };
          const pick2 = (h: Pen) => {
            h.line(line, 0.04, [-0.06, 0.1], [0.1, -0.2]);
            h.line(wood, 0.024, [-0.06, 0.1], [0.1, -0.2]);
            h.limb(by(single ? 0.8 : 0.7), [[-0.06, -0.24], [0.1, -0.2], [0.22, -0.08]], [0.008, 0.028, 0.008]);
          };
          const cart = (cx: number, size = 1) => q.at(cx, ground, size, (p) => {
            for (let i = 0; i < 7; i++) p.at(-0.17 + (i % 4) * 0.115 + (i > 3 ? 0.055 : 0), i > 3 ? -0.33 : -0.26, 0.075, (s) => sweet(s, i % 3, from(sweets, key + i), white), i, false, 0.14);
            p.poly(hue(208, 0.42, 0.45), [[-0.27, -0.26], [0.27, -0.26], [0.21, -0.06], [-0.21, -0.06]]);
            p.line(lerpColor(hue(208, 0.42, 0.45), white, 0.4), 0.024, [-0.25, -0.22], [0.25, -0.22]);
            for (const s of [-1, 1]) {
              p.ball(ink, s * 0.13, -0.045, 0.055);
              p.disc(cream, s * 0.13, -0.045, 0.022);
            }
          });
          const lumps = (cx: number) => {
            for (const [i, [dx, dy, r]] of ([[-0.1, -0.05, 0.06], [0.04, -0.06, 0.07], [-0.03, -0.14, 0.055], [0.15, -0.04, 0.045]] as const).entries()) q.at(cx + dx, ground + dy, r, (s) => sweet(s, i % 3, from(sweets, key + i + 2), white), i, false, 0.14);
          };
          const s = flip ? -1 : 1;
          if (story === 0) {
            // Licked the wall and is stuck to the seam
            const top = roof + 0.02;
            q.at(s * -0.15, ground, 0.54, (p) => drawPerson(p, { ...wearOf(look, wearAt(row, col, 0), cave, [hue(4, 0.54, 0.6), gold]), legs: 'trousers', low: hue(208, 0.6, 0.7), shoe: cream, style: 0 }, { ...STANCES.stand, hands: [[0.2, -0.62], [-0.16, -0.6]], face: 1, nod: -0.62, mood: 'open' }), 0, flip, 0.02);
            q.limb(hue(350, 0.62, 0.5), [[s * -0.146, ground - 0.472], [s * -0.08, ground - 0.5], [s * -0.05, ground - 0.57], [s * -0.05, top]], [0.014, 0.016, 0.016, 0.032]);
            digger(1, s * 0.22, { ...STANCES.reach, mood: 'laugh' }, undefined, !flip);
          } else if (story === 1) {
            // The pit pony gets the broken ones
            const coat2 = hue(26, 0.5, 0.6);
            const mane = distinct(coat2, [cream, ink], 90);
            q.at(s * -0.14, ground, 0.62, (p) => {
              for (const lx of [-0.2, 0.14]) p.limb(lerpColor(coat2, line, 0.34), [[lx + 0.07, -0.3], [lx + 0.07, -0.02]], [0.05, 0.045]);
              p.limb(mane, [[-0.32, -0.5], [-0.46, -0.36], [-0.42, -0.14]], [0.05, 0.06, 0.02]);
              p.blob(coat2, [[-0.32, -0.54], [0, -0.54], [0.24, -0.6], [0.3, -0.36], [0.04, -0.22], [-0.3, -0.26]]);
              for (const lx of [-0.24, 0.18]) p.limb(coat2, [[lx, -0.32], [lx, -0.02]], [0.065, 0.05]);
              p.limb(coat2, [[0.2, -0.46], [0.38, -0.74]], [0.13, 0.1]);
              p.limb(mane, [[0.12, -0.56], [0.24, -0.76], [0.36, -0.9]], [0.05, 0.06, 0.04]);
              p.poly(coat2, [[0.3, -0.84], [0.33, -1], [0.42, -0.86]]);
              p.blob(coat2, [[0.28, -0.84], [0.44, -0.88], [0.68, -0.68], [0.62, -0.56], [0.42, -0.62]]);
              p.disc(ink, 0.46, -0.77, 0.025, 0.032);
              p.disc(ink, 0.63, -0.65, 0.012);
              p.box(hue(4, 0.5, 0.85), -0.12, -0.57, 0.24, 0.2, 0.03);
              p.line(gold, 0.03, [-0.1, -0.41], [0.1, -0.41]);
            }, 0, flip, 0.024);
            digger(0, s * 0.4, { ...STANCES.reach, hands: [[0.2, -0.6], [0.25, -0.62]] }, [null, (h) => h.at(0.04, -0.03, 0.055, (p) => sweet(p, 0, from(sweets, key), white), 0, false, 0.14)], !flip, 0.48);
            lumps(s * 0.12);
          } else if (story === 2) {
            // The mint vein cools the soup
            q.blob(mint[0], [[-0.4, roof - 0.02], [-0.3, roof + 0.1], [-0.2, roof + 0.03], [-0.02, roof + 0.2], [0.12, roof + 0.03], [0.26, roof + 0.13], [0.4, roof - 0.02]]);
            for (const [dx, d] of [[-0.28, 0.06], [-0.04, 0.13], [0.24, 0.08]]) q.line(mint[2], 0.024, [dx - 0.05, roof + 0.02], [dx + 0.03, roof + d]);
            q.limb(mint[0], [[-0.02, roof + 0.25], [-0.02, roof + 0.28]], [0.008, 0.018]);
            q.poly(by(single ? 0.7 : 0.55), [[-0.16, ground - 0.2], [0.13, ground - 0.2], [0.1, ground - 0.02], [-0.13, ground - 0.02]]);
            q.ball(hue(24, 0.62, 0.85), -0.015, ground - 0.2, 0.145, 0.035);
            digger(0, -0.36, { ...STANCES.reach, hands: [[0.3, -0.56], [0.27, -0.5]] }, [(h) => h.line(wood, 0.026, [-0.02, -0.08], [0.06, 0.14]), null]);
            digger(1, 0.36, { ...STANCES.stand, hands: [[-0.16, -0.56], [0.14, -0.5]], mood: 'laugh' }, [(h) => h.box(white, -0.06, -0.03, 0.12, 0.07, [0, 0, 0.04, 0.04]), null]);
          } else if (story === 3) {
            // The foreman has no teeth left
            digger(0, 0, { ...STANCES.hips, mood: 'puff' }, undefined, false, 0.58, { style: 6, hair: white, build: 1.35, hatColor: white, top: hue(4, 0.5, 0.75) });
            if (rolls(wearAt(row, col, 0, 1), 1)[0] <= miners) q.at(0, ground - 0.522, 0.0615, (p) => {
              // An open, empty and very content mouth
              p.form(ink, (c) => {
                c.moveTo(-0.42, 0.24);
                c.quadraticCurveTo(0, 0.36, 0.42, 0.24);
                c.quadraticCurveTo(0.3, 0.8, 0, 0.8);
                c.quadraticCurveTo(-0.3, 0.8, -0.42, 0.24);
              }, 0);
              p.disc(hue(350, 0.62, 0.6), 0, 0.68, 0.2, 0.1);
            }, 0, false, 0.1);
            digger(1, s * -0.36, STANCES.up, [null, pick2], !flip);
            lumps(s * 0.36);
          } else if (story === 4) {
            cart(s * 0.14);
            digger(0, s * -0.26, { ...STANCES.walk, neck: [0.1, -0.74], hands: [[0.32, -0.5], [0.34, -0.46]], mood: 'puff' }, undefined, flip);
          } else if (story === 5) {
            digger(0, s * -0.24, { ...STANCES.up, hands: [[0.16, -0.94], [0.2, -0.86]], mood: 'open' }, [null, pick2], flip);
            digger(1, s * 0.3, { ...STANCES.climb, mood: 'laugh' }, [null, pick2], !flip, 0.5);
            lumps(s * 0.04);
          } else if (story === 6) {
            // A rest, on a sweet
            q.at(s * -0.2, ground - 0.1, 0.12, (p) => sweet(p, 0, from(sweets, key), white), 0.4, false, 0.13);
            if (own[2] < miners) q.at(s * -0.2, ground - 0.2, 0.54, (p) => drawPerson(p, { ...wearOf(look, wearAt(row, col, 4), cave, [gold, white, hue(4, 0.54, 0.6)]), legs: 'trousers', low: hue(208, 0.6, 0.7), shoe: cream, hat: 'helmet', hatColor: gold }, { ...STANCES.seat, mood: 'laugh' }, { held: [null, (h) => {
              // A stick of rock
              h.limb(white, [[0, 0.04], [0.06, -0.2]], [0.034, 0.034]);
              for (const t of [0, 0.35, 0.7]) h.line(hue(4, 0.5, 0.3), 0.026, [0.0 + t * 0.05, -0.01 - t * 0.2], [0.05 + t * 0.05, -0.04 - t * 0.2]);
            }] }), 0, flip, 0.02);
            cart(s * 0.26, 0.86);
          } else {
            digger(0, s * -0.3, STANCES.walk, [(h) => h.at(0.02, 0.1, 0.09, (p) => sweet(p, 1, from(sweets, key + 1), white), 0, false, 0.14), null], flip);
            digger(1, s * 0.02, { ...STANCES.walk, hands: [[0.12, -0.98], [-0.02, -0.98]], arms: [1, -1] }, undefined, flip, 0.5);
            q.at(s * 0.045, ground - 0.62, 0.115, (p) => sweet(p, 0, from(sweets, key + 2), white), 0.5, false, 0.13);
            digger(2, s * 0.34, { ...STANCES.wave }, undefined, flip, 0.44, { child: true, style: 7 });
          }
        }, slope(x) * 0.6);
      }
    }
    ctx.restore();
  },
};
