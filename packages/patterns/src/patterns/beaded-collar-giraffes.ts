import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'collarRows', label: 'Collar Rows', min: 4, max: 11, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'giraffeSize', label: 'Giraffe Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'makers', label: 'Makers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
};// ── Giraffes and beads ─────────

interface Hide {
  base: string;
  patch: string;
  muzzle: string;
  horn: string;
}

/** Head in profile, looking to the right. The neck ends at (0, 0); the head is about one unit long. */
function giraffeHead(pen: Pen, look: Look, { base, patch, muzzle, horn }: Hide, mood: number, tongue: string) {
  for (const [x, lean] of [[-0.02, -0.06], [0.14, 0.04]]) {
    pen.limb(base, [[x, -0.36], [x + lean, -0.62]], [0.045, 0.036]);
    pen.ball(horn, x + lean, -0.65, 0.062);
  }
  pen.blob(base, [[-0.14, -0.3], [-0.38, -0.5], [-0.56, -0.46], [-0.42, -0.28], [-0.18, -0.18]]);
  pen.blob(lerpColor(base, tongue, 0.45), [[-0.2, -0.3], [-0.36, -0.42], [-0.46, -0.41], [-0.36, -0.31]], 0);
  if (mood === 2) pen.limb(tongue, [[0.7, 0.02], [0.76, 0.18], [0.7, 0.28]], [0.05, 0.05, 0.03]);
  const skull: Dot[] = [[-0.24, 0.1], [-0.26, -0.24], [-0.02, -0.42], [0.24, -0.38], [0.5, -0.2], [0.8, -0.13], [0.88, 0], [0.76, 0.12], [0.4, 0.13], [0.16, 0.22]];
  pen.blob(base, skull);
  pen.clip((c) => traceSmooth(c, skull), () => {
    pen.blob(muzzle, [[0.56, -0.3], [0.5, 0], [0.6, 0.26], [1, 0.3], [1, -0.3]], 0);
    pen.disc(patch, -0.14, 0.02, 0.12, 0.09);
    pen.disc(patch, -0.02, -0.34, 0.1, 0.06);
  });
  const ink = distinct(base, [look.ink, look.pale], 90);
  if (mood === 1) pen.arc(ink, 0.04, 0.2, -0.13, 0.09, Math.PI * 1.05, Math.PI * 1.95);
  else {
    pen.disc(ink, 0.2, -0.14, 0.062, 0.078);
    for (const a of [-2.5, -2, -1.5]) pen.line(ink, 0.025, polar(0.07, a, 0.2, -0.15), polar(0.14, a, 0.2, -0.15));
  }
  pen.disc(ink, 0.76, -0.06, 0.026, 0.02);
  pen.curve(ink, 0.028, [[0.8, 0.04], [0.66, 0.07], [0.52, 0.01]]);
}

/** One row of a collar: beads along a flat arc, `half` wide to each side. Tiny beads merge into a band. */
function beadRow(pen: Pen, y: number, half: number, sag: number, r: number, colors: readonly string[], design: number, row: number, line: string) {
  const at = (t: number): Dot => [Math.sin(t) * half, y + Math.cos(t) * sag];
  const arc = (color: string, w: number) => pen.stroke(color, w, (c) => {
    for (let i = 0; i <= 10; i++) c.lineTo(...at(-1.45 + i * 0.29));
  });
  arc(line, r * 2.3);
  if (r * pen.pixel < 2.6) {
    arc(colors[row % colors.length], r * 1.5);
    return;
  }
  const count = Math.max(7, Math.round((half * 2.6) / (r * 2)) | 1);
  for (let i = 0; i < count; i++) {
    const k = Math.abs(i - (count - 1) / 2);
    const pickOf = [row, k, Math.floor(row / 2) + (k % 4 === 0 ? 1 : 0), row + (k % 2), Math.floor((k + row) / 2), row % 3 === 1 ? k : row, k < 2 ? row + 1 : row, Math.floor(k / 3) + row, (k + row) % 3 === 0 ? 1 : row % 2 ? 0 : 2][design];
    pen.disc(colors[pickOf % colors.length], ...at(-1.42 + (i / (count - 1)) * 2.84), r * 0.96);
  }
}

function bird(pen: Pen, tone: string, wing: string, beak: string, ink: string) {
  pen.poly(wing, [[-0.4, 0], [-0.86, -0.1], [-0.82, 0.16]]);
  pen.ball(tone, 0, 0, 0.5, 0.4);
  pen.poly(beak, [[0.62, -0.3], [0.96, -0.2], [0.62, -0.1]]);
  pen.ball(tone, 0.4, -0.26, 0.29);
  pen.blob(wing, [[-0.42, -0.1], [0.1, -0.16], [0.1, 0.12], [-0.3, 0.2]]);
  pen.disc(ink, 0.48, -0.32, 0.06);
}

// scheme-mode: semantic — bg tints the warm sky, foregrounds for beads, hides and clothes
export const beadedCollarGiraffes: PatternGenerator = {
  name: 'beaded-collar-giraffes',
  displayName: 'Beaded Collar Giraffes',
  description:
    'The giraffes have ordered bead collars, and the makers need longer ladders every year: one collar has eleven storeys, a small giraffe is measured as a bracelet, a bird has moved in between two rows, and the bead box has fallen over.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const collarRows = Math.round(getParam(options, paramDefs, 'collarRows'));
    const giraffeSize = getParam(options, paramDefs, 'giraffeSize');
    const makers = getParam(options, paramDefs, 'makers');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const paint = paintOf(look);
    const { by, hue, line, white, cream, bright } = paint;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 92);
    const [slideX, slideY, firstDesign, firstStory] = rolls(forkRand(rand), 4);
    const neckAt = forkPlaces(rand);
    const makerAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.98, 1.92];
    const [offX, offY] = [(slideX - 0.5) * across, 0.86 + (slideY - 0.5) * 0.4];

    const sky = night ? lerpColor(bg, hue(16, 0.3, 0.3), 0.4) : lerpColor(bg, hue(30, 0.76, 0.82), 0.6);
    const hill = lerpColor(sky, hue(20, 0.5, 0.5), night ? 0.3 : 0.34);
    const soil = hue(16, 0.36, 0.34);
    const gold = hue(44, 0.7, 0.86);
    const hides: readonly Hide[] = [
      { base: hue(40, 0.76, 0.86), patch: hue(22, 0.42, 0.46), muzzle: lerpColor(cream, white, 0.4), horn: hue(20, 0.26, 0.2) },
      { base: hue(28, 0.7, 0.76), patch: hue(12, 0.36, 0.34), muzzle: cream, horn: hue(12, 0.24, 0.16) },
      { base: lerpColor(cream, hue(36, 0.8, 0.95), 0.4), patch: hue(28, 0.54, 0.58), muzzle: white, horn: hue(20, 0.3, 0.3) },
    ];
    const beads: readonly (readonly string[])[] = single
      ? [[by(0.95), by(0.2), by(0.6)], [by(0.3), by(0.8), white], [by(0.7), ink, white]]
      : [
          [hue(4, 0.5), white, hue(208, 0.36)],
          [hue(208, 0.4), gold, hue(4, 0.52), white],
          [white, hue(4, 0.48), hue(158, 0.4)],
          [hue(24, 0.64), hue(300, 0.38), cream],
          [hue(170, 0.52), white, hue(300, 0.4), gold],
          [gold, ink, hue(4, 0.5)],
        ];

    // ── Sky, sun and flat trees ─────────
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY + 0.3; row++) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      if (row !== Math.floor((-halfY - offY) / down) - 1) pen.flat(sky, -halfX - 0.1, y - down + 0.32, halfX * 2 + 0.2, down);
      for (let col = cols[0]; col <= cols[1]; col++) {
        const x = (col + 0.5) * across + shift;
        const own = rolls(neckAt(row, col, 9), 3);
        if (wrap(col + row, 4) === 0) pen.disc(lerpColor(sky, hue(8, 0.56, 0.95), 0.6), x, y - 1.02, 0.27);
        pen.disc(hill, x + 0.2, y + 0.1, 0.7, 0.42);
        if (own[0] < 0.7) {
          const top = y - 0.62 - own[1] * 0.2;
          const tree = lerpColor(hill, hue(140, 0.36, 0.4), 0.55);
          pen.limb(tree, [[x, y], [x + 0.02, top + 0.16], [x - 0.09, top]], [0.03, 0.022, 0.014], 0);
          pen.limb(tree, [[x + 0.015, top + 0.2], [x + 0.13, top + 0.02]], [0.016, 0.012], 0);
          pen.blob(tree, [[x - 0.34, top + 0.02], [x - 0.16, top - 0.11], [x + 0.16, top - 0.13], [x + 0.36, top + 0.02], [x, top + 0.05]], 0);
        }
      }

      // ── Necks like columns ─────────
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(neckAt(row, col), 7);
        const story = wrap(col + row * 2 + Math.floor(firstStory * 6), 6);
        const key = col * 5 + row * 3 + 60;
        const x = col * across + shift;
        const hide = from(hides, key);
        const flip = own[0] < 0.5;
        const tall = (1.2 + own[1] * 0.2) * (story === 0 ? 1.06 : 1);
        const count = story === 0 ? collarRows + 3 : Math.max(3, collarRows - Math.floor(own[2] * 3));
        const three = from(beads, key + Math.floor(own[3] * 2));
        const design = wrap(col * 4 + row * 5 + Math.floor(firstDesign * 9), 9);
        pen.at(x, y + 0.1, giraffeSize, (p) => {
          const neck = (c: Ctx) => {
            c.moveTo(-0.5, 0.2);
            c.bezierCurveTo(-0.44, -0.24, -0.17, -0.26, -0.135, -tall * 0.6);
            c.lineTo(-0.105, -tall);
            c.lineTo(0.105, -tall);
            c.lineTo(0.135, -tall * 0.6);
            c.bezierCurveTo(0.17, -0.26, 0.44, -0.24, 0.5, 0.2);
          };
          // The mane stands behind
          pen.ctx.save();
          p.form(hide.patch, (c) => c.roundRect(flip ? 0.08 : -0.15, -tall - 0.02, 0.07, tall * 0.7, 0.03));
          pen.ctx.restore();
          p.form(hide.base, neck);
          p.clip(neck, () => {
            for (let i = 0; i < 16; i++) {
              const v = -tall + 0.06 + Math.floor(i / 2) * 0.17;
              const wide = 0.055 + Math.max(0, v + 0.5) * 0.12;
              p.blob(hide.patch, [[-wide, -0.05], [wide * 0.6, -0.065], [wide, 0.02], [wide * 0.2, 0.06], [-wide * 0.8, 0.045]].map(([a, b]) => [a + (i % 2 ? 0.075 : -0.075) * (1 + Math.max(0, v + 0.6) * 3), v + b + (i % 2) * 0.08] as const), 0);
            }
          });
          p.at(0, -tall - 0.02, 0.44, (h) => giraffeHead(h, look, hide, Math.floor(own[4] * 3), hue(345, 0.56, 0.5)), flip ? 0.08 : -0.08, flip, 0.03);
          // The collar, the widest row first
          const r = Math.min(0.037, (tall - 0.22) / count / 2);
          const gapAt = story === 2 ? Math.floor(count / 2) : -1;
          const place = (i: number) => {
            const t = i / Math.max(1, count - 1);
            const v = -tall + 0.2 + i * r * 1.86 + (gapAt >= 0 && i > gapAt ? 0.13 : 0);
            const half = 0.155 + t ** 1.7 * (0.14 + count * 0.02);
            return [v, half] as const;
          };
          for (let i = count - 1; i >= 0; i--) {
            const [v, half] = place(i);
            beadRow(p, v, half, 0.03 + half * 0.16, r, three, design, i, line);
          }
          if (gapAt >= 0) {
            const [v, half] = place(gapAt);
            p.at(half * (flip ? -0.2 : 0.2), v + 0.12, 0.15, (b) => bird(b, hue(195, 0.6, 0.75), hue(212, 0.4, 0.4), gold, ink), 0, flip, 0.07);
          }
          // Loose ends with a drop
          const [low, wide] = place(count - 1);
          for (const u of [-0.5, 0, 0.5]) {
            const top = low + 0.05 + Math.cos(u * 1.4) * wide * 0.16;
            p.line(line, 0.02, [u * wide, top], [u * wide, top + 0.1]);
            p.ball(from(three, u ? 0 : 1), u * wide, top + 0.12, 0.034, 0.044);
          }
        }, 0);
      }

      // ── The floor of the workshop, a woven border ─────────
      pen.flat(soil, -halfX - 0.1, y + 0.1, halfX * 2 + 0.2, 0.24);
      pen.line(line, 0.014, [-halfX - 0.1, y + 0.1], [halfX + 0.1, y + 0.1]);
      const mark = lerpColor(soil, gold, 0.62);
      for (let i = Math.floor((-halfX - shift) / 0.2) - 1; i * 0.2 + shift < halfX; i++) {
        const x = i * 0.2 + shift;
        pen.facet(wrap(i, 2) ? mark : lerpColor(soil, cream, 0.7), [x, y + 0.29], [x + 0.1, y + 0.19], [x + 0.2, y + 0.29]);
      }

      // ── Makers ─────────
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(makerAt(row, col), 6);
        const story = wrap(col + row * 2 + Math.floor(firstStory * 6), 6);
        const key = col * 5 + row * 3 + 60;
        const x = col * across + shift;
        const mid = x + across / 2;
        const foot = y + 0.13;
        const wear = { ...wearOf(look, makerAt(row, col, 1), sky, [hue(4, 0.48, 0.4), hue(208, 0.42, 0.3), hue(158, 0.42, 0.7), hue(300, 0.42, 0.5), white]), hat: from(['none', 'turban', 'band', 'scarf', 'none'] as const, key) };
        const mate = { ...wearOf(look, makerAt(row, col, 2), sky, [gold, white, hue(24, 0.6, 0.6), hue(170, 0.5, 0.4)]), hat: from(['band', 'none', 'turban'] as const, key) };
        const string = (h: Pen) => {
          for (let i = 0; i < 6; i++) h.ball(from(bright, key + i), 0.02 + i * 0.045, 0.02 + Math.sin(i * 0.7) * 0.05, 0.026, 0.026, 0, 0.01);
        };
        const ladder = (from2: Dot, to: Dot) => {
          const long = Math.hypot(to[0] - from2[0], to[1] - from2[1]);
          pen.at(...from2, 1, (p) => {
            for (const s of [-1, 1]) {
              p.line(line, 0.038, [s * 0.075, 0], [s * 0.055, -long]);
              p.line(hue(34, 0.6, 0.7), 0.022, [s * 0.075, 0], [s * 0.055, -long]);
            }
            for (let i = 1; i * 0.11 < long; i++) p.line(hue(34, 0.6, 0.7), 0.02, [-0.064, -i * 0.11], [0.064, -i * 0.11]);
          }, Math.atan2(to[1] - from2[1], to[0] - from2[0]) + Math.PI / 2);
        };
        const flip = own[0] < 0.5;
        const s = flip ? -1 : 1;
        if (own[1] > makers) continue;
        if (story === 0 || story === 3) {
          // Up a long ladder
          const [a, b]: [Dot, Dot] = [[mid + s * 0.08, foot + 0.04], [mid - s * 0.24, y - 1.04]];
          ladder(a, b);
          const [mx, my] = between(a, b, 0.3 + own[2] * 0.25);
          pen.at(mx, my, 0.56, (p) => drawPerson(p, wear, STANCES.climb, { held: [null, string] }), 0, !flip);
          if (story === 0) pen.at(mid + s * 0.24, foot + 0.05, 0.56, (p) => drawPerson(p, mate, { ...STANCES.up, mood: 'open' }), 0, !flip);
        } else if (story === 1) {
          // A small giraffe, measured as a bracelet
          const hide = from(hides, key + 1);
          pen.at(mid + s * 0.13, foot + 0.05, 0.62, (p) => {
            for (const lx of [-0.15, -0.05, 0.1, 0.18]) p.limb(hide.base, [[lx, -0.3], [lx, -0.02]], [0.04, 0.026]);
            p.limb(hide.patch, [[-0.2, -0.42], [-0.32, -0.3], [-0.3, -0.2]], [0.014, 0.014, 0.03]);
            p.ball(hide.base, 0.02, -0.38, 0.23, 0.14);
            p.limb(hide.base, [[0.14, -0.42], [0.2, -0.82]], [0.09, 0.066]);
            for (const [px, py] of [[-0.08, -0.4], [0.06, -0.34], [0.05, -0.45], [0.17, -0.56], [0.19, -0.7]]) p.disc(hide.patch, px, py, 0.036, 0.03);
            p.at(0.2, -0.82, 0.34, (h) => giraffeHead(h, look, hide, 1, hue(345, 0.56, 0.5)), 0, false, 0.05);
            p.at(0.02, -0.38, 1, (q) => {
              for (let i = 0; i < 9; i++) q.ball(from(bright, key + (i % 3)), ...polar(1, -1.4 + i * 0.35).map((v, k) => v * (k ? 0.17 : 0.05)) as [number, number], 0.03, 0.03, 0, 0.01);
            });
          }, 0, flip, 0.02);
          pen.at(mid - s * 0.2, foot + 0.05, 0.6, (p) => drawPerson(p, wear, { ...STANCES.reach, hands: [[0.24, -0.5], [0.3, -0.46]], mood: 'laugh' }, { held: [null, string] }), 0, flip);
        } else if (story === 2) {
          // On the shoulders of another
          pen.at(mid, foot + 0.05, 0.6, (p) => drawPerson(p, wear, { ...STANCES.stand, hands: [[-0.1, -0.84], [0.1, -0.84]], arms: [1, -1], mood: 'puff' }));
          pen.at(mid, foot - 0.42, 0.56, (p) => drawPerson(p, { ...mate, legs: 'trousers' }, { ...STANCES.up, mood: 'laugh' }, { held: [null, string] }), 0, flip);
        } else if (story === 4) {
          // The bead box has fallen over
          const [bx, by2] = [mid - s * 0.12, foot + 0.05];
          for (let i = 0; i < 18; i++) {
            const [u, v] = [((i * 0.618) % 1), ((i * 0.377) % 1)];
            pen.ball(from(bright, key + i), bx + s * (0.1 + u * 0.5), by2 + 0.05 - v * 0.09 - Math.max(0, 0.18 - u) * 0.5, 0.032, 0.032, 0, 0.01);
          }
          pen.at(bx, by2 - 0.08, 1, (p) => {
            p.box(hue(24, 0.42, 0.5), -0.15, -0.13, 0.26, 0.24, 0.02);
            p.box(ink, 0.06, -0.12, 0.05, 0.22, 0.01, 0);
            p.facet(gold, [-0.13, 0], [-0.05, -0.09], [0.03, 0], [-0.05, 0.09]);
          }, 0.12, flip);
          pen.at(mid - s * 0.32, foot + 0.05, 0.6, (p) => drawPerson(p, wear, STANCES.shrug), 0, flip);
        } else {
          // Sits and threads
          pen.box(hue(20, 0.4, 0.46), mid - 0.12, foot - 0.16, 0.24, 0.2, 0.03);
          pen.at(mid, foot - 0.16, 0.66, (p) => drawPerson(p, wear, { ...STANCES.seat, nod: 0.15 }, { held: [null, string] }), 0, flip);
          pen.ball(gold, mid - s * 0.28, foot + 0.02, 0.11, 0.05);
          for (let i = 0; i < 5; i++) pen.ball(from(bright, key + i), mid - s * 0.28 + (i - 2) * 0.034, foot - 0.02 - (i % 2) * 0.03, 0.028, 0.028, 0, 0.01);
        }
      }
    }
    ctx.restore();
  },
};
