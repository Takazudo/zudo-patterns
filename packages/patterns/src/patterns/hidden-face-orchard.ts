import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'faces', label: 'Faces', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── The orchard. A tree is one unit tall and stands on y = 0. ─────────

interface Orchard {
  pen: Pen;
  look: Look;
  line: string;
  sky: string;
  /** Leaves from dark to light */
  leaf: readonly [string, string, string];
  bark: string;
  meadow: string;
  fruit: string;
  wood: string;
  night: boolean;
  /** A small person of the harvest, by number */
  picker: (pen: Pen, x: number, y: number, size: number, k: number, pose: keyof typeof STANCES, turn?: boolean, held?: Extras['held']) => void;
}

const STANCES = {
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.16, -0.56], [0.2, -0.6]], feet: [[-0.17, -0.02], [0.16, 0]] },
  reach: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.12, -1.1], [0.24, -1.06]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.3, mood: 'open' },
  carry: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.22, -0.56], [0.24, -0.6]], feet: [[-0.13, 0], [0.14, 0]] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.22, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  sit: { hip: [0, -0.1], neck: [-0.03, -0.42], hands: [[0.16, -0.2], [0.2, -0.16]], feet: [[0.32, 0.08], [0.36, 0.1]], legs: [-1, -1] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.2, -0.98], [0.22, -0.82]], feet: [[0.1, -0.16], [0.06, 0]] },
  sleep: { hip: [0.2, -0.05], neck: [-0.12, -0.12], hands: [[0.06, -0.12], [0.14, -0.1]], feet: [[0.58, -0.12], [0.62, -0.1]], legs: [-1, -1], mood: 'sleep', face: 0, nod: -1.1 },
} satisfies Record<string, Pose>;

type Puff = readonly [x: number, y: number, r: number];
const CROWNS: readonly (readonly Puff[])[] = [
  [[-0.33, -0.56, 0.16], [0.33, -0.56, 0.16], [-0.3, -0.76, 0.18], [0.3, -0.76, 0.18], [0, -0.88, 0.2], [0, -0.62, 0.26], [-0.16, -0.54, 0.15], [0.16, -0.54, 0.15]],
  [[-0.28, -0.54, 0.15], [0.28, -0.54, 0.15], [-0.26, -0.76, 0.16], [0.26, -0.76, 0.16], [-0.12, -0.95, 0.15], [0.13, -0.95, 0.14], [0, -1.08, 0.12], [0, -0.7, 0.26], [-0.13, -0.53, 0.14], [0.13, -0.53, 0.14]],
  [[-0.4, -0.6, 0.15], [0.4, -0.6, 0.15], [-0.3, -0.84, 0.19], [0.3, -0.84, 0.19], [0, -0.74, 0.19], [-0.18, -0.6, 0.2], [0.18, -0.6, 0.2], [0, -0.58, 0.16]],
  [[-0.42, -0.68, 0.14], [0.42, -0.68, 0.14], [-0.2, -0.82, 0.17], [0.2, -0.82, 0.17], [0, -0.86, 0.17], [-0.3, -0.56, 0.15], [0.3, -0.56, 0.15], [0, -0.6, 0.24], [-0.14, -0.54, 0.15], [0.14, -0.54, 0.15]],
];

function foliage({ pen, leaf, line }: Orchard, puffs: readonly Puff[], leaves: readonly number[]) {
  const all = (shift: number, scale: number, more: number) => (c: Ctx) => {
    for (const [x, y, r] of puffs) {
      c.moveTo(x + shift + r * scale + more, y + shift);
      c.arc(x + shift, y + shift, r * scale + more, 0, TAU);
    }
  };
  pen.form(line, all(0, 1, Math.max(0.011, 1.1 / pen.pixel)), 0);
  pen.form(leaf[0], all(0, 1, 0), 0);
  pen.clip(all(0, 1, 0), () => {
    pen.form(leaf[1], all(-0.03, 0.9, 0), 0);
    for (const [x, y, r] of puffs.slice(0, 7)) pen.form(leaf[2], (c) => {
      c.arc(x - r * 0.24, y - r * 0.26, r * 0.62, Math.PI * 0.8, Math.PI * 1.85);
      c.quadraticCurveTo(x - r * 0.2, y - r * 0.44, x - r * 0.24 + Math.cos(Math.PI * 0.8) * r * 0.62, y - r * 0.26 + Math.sin(Math.PI * 0.8) * r * 0.62);
    }, 0);
    // Single leaves
    if (pen.pixel > 90) for (let i = 0; i + 1 < leaves.length; i += 2) pen.disc(leaf[i % 4 ? 0 : 2], (leaves[i] - 0.5) * 1.05, -0.42 - leaves[i + 1] * 0.7, 0.021, 0.009, i);
  });
}

function apple(pen: Pen, x: number, y: number, r: number, color: string, leaf: string, line: string) {
  pen.at(x, y, r, (p) => {
    p.form(color, (c) => traceSmooth(c, [[0, -0.72], [0.5, -0.94], [0.98, -0.4], [0.8, 0.5], [0.3, 0.94], [0, 0.84], [-0.3, 0.94], [-0.8, 0.5], [-0.98, -0.4], [-0.5, -0.94]]), 0.14, line);
    if (p.pixel < 7) return;
    p.disc(light(p.look, color, 0.5), -0.42, -0.36, 0.2, 0.28, 0.5);
    p.line(line, 0.13, [0, -0.7], [0.12, -1.2]);
    p.disc(leaf, 0.42, -1.12, 0.34, 0.16, -0.3);
  });
}

function basket({ pen, wood, line, fruit, leaf }: Orchard, x: number, y: number, w: number) {
  for (const [dx, dy] of [[-0.3, -0.62], [0.3, -0.62], [0, -0.74]]) apple(pen, x + dx * w, y + dy * w, w * 0.22, fruit, leaf[1], line);
  pen.poly(wood, [[x - w / 2, y - w * 0.56], [x + w / 2, y - w * 0.56], [x + w * 0.38, y], [x - w * 0.38, y]]);
  for (const k of [0.2, 0.4]) pen.line(lerpColor(wood, line, 0.45), 0.007, [x - w * 0.44, y - w * k], [x + w * 0.44, y - w * k]);
}

function ladder({ pen, wood, line }: Orchard, from: Dot, to: Dot, bend: number, wide = 0.034, rungs = 7) {
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const at = (t: number, side: number): Dot => {
    const [x, y] = between(from, to, t);
    // Wider in the middle, like a grin
    const out = side * wide * (bend ? 0.62 + Math.sin(t * Math.PI) * 0.7 : 1) + Math.sin(t * Math.PI) * bend;
    return [x - Math.sin(turn) * out, y + Math.cos(turn) * out];
  };
  const rail = (side: number) => Array.from({ length: 9 }, (_, i) => at(i / 8, side));
  const paint = (color: string, more: number) => {
    for (let i = 0; i < rungs; i++) pen.line(color, 0.013 + more, at((i + 0.7) / (rungs + 0.4), -1), at((i + 0.7) / (rungs + 0.4), 1));
    for (const side of [-1, 1]) pen.curve(color, 0.019 + more, rail(side));
  };
  paint(line, Math.max(0.014, 2 / pen.pixel));
  paint(wood, 0);
}

/** A bird that sits, one unit long, looks to the right */
function bird(pen: Pen, x: number, y: number, size: number, color: string, breast: string, line: string, turn = false) {
  pen.at(x, y, size, (p) => {
    p.poly(lerpColor(color, line, 0.25), [[-0.3, 0.1], [-0.72, 0.3], [-0.62, 0.02]]);
    p.blob(color, [[0.3, -0.42], [0.46, -0.16], [0.3, 0.24], [-0.05, 0.36], [-0.42, 0.14], [-0.1, -0.14], [0.05, -0.38]]);
    p.disc(breast, 0.22, 0.1, 0.16, 0.2);
    p.form(lerpColor(color, line, 0.3), (c) => c.ellipse(-0.12, 0.06, 0.24, 0.12, 0.3, 0, TAU), 0.03);
    p.poly(distinct(color, [near(p.look, 40, 0.7), p.look.pale, line]), [[0.44, -0.24], [0.68, -0.14], [0.44, -0.08]], 0.03);
    p.disc(distinct(color, [line, p.look.pale]), 0.26, -0.2, 0.05);
  }, 0, turn, 0.06);
}

// ── Faces ─────────

interface FacePlan {
  crown: number;
  eyes: 'birds' | 'owls' | 'nests' | 'apples' | 'huts';
  brows: 'branch' | 'pickers' | 'bush' | 'swallows';
  nose: 'long' | 'round' | 'hook' | 'broad';
  mouth: 'ladder' | 'hammock' | 'cart' | 'pond' | 'fence' | 'rope';
  cheeks: 'apples' | 'baskets' | 'flowers';
  /** Bushes under the chin */
  beard: boolean;
  /** Lifts one eye and one brow */
  slant: number;
}
const PLANS: readonly FacePlan[] = [
  { crown: 0, eyes: 'birds', brows: 'branch', nose: 'round', mouth: 'ladder', cheeks: 'apples', beard: false, slant: 0 },
  { crown: 1, eyes: 'owls', brows: 'pickers', nose: 'long', mouth: 'pond', cheeks: 'baskets', beard: true, slant: 0 },
  { crown: 2, eyes: 'apples', brows: 'bush', nose: 'broad', mouth: 'hammock', cheeks: 'flowers', beard: false, slant: 0.03 },
  { crown: 3, eyes: 'nests', brows: 'swallows', nose: 'hook', mouth: 'fence', cheeks: 'apples', beard: true, slant: -0.03 },
  { crown: 1, eyes: 'huts', brows: 'branch', nose: 'broad', mouth: 'rope', cheeks: 'flowers', beard: false, slant: 0 },
  { crown: 0, eyes: 'owls', brows: 'bush', nose: 'hook', mouth: 'ladder', cheeks: 'baskets', beard: true, slant: 0.03 },
  { crown: 2, eyes: 'birds', brows: 'pickers', nose: 'round', mouth: 'cart', cheeks: 'apples', beard: false, slant: 0 },
  { crown: 3, eyes: 'apples', brows: 'branch', nose: 'long', mouth: 'hammock', cheeks: 'baskets', beard: true, slant: -0.02 },
  { crown: 1, eyes: 'birds', brows: 'swallows', nose: 'round', mouth: 'pond', cheeks: 'flowers', beard: false, slant: 0.02 },
];

/** The trunk, whose foot is a nose */
function trunk({ pen, bark, line }: Orchard, kind: FacePlan['nose'], foot: number) {
  const [w, flare] = { long: [0.036, 0.085], round: [0.044, 0.105], hook: [0.042, 0.09], broad: [0.056, 0.13] }[kind];
  const lean = kind === 'hook' ? 0.035 : 0;
  pen.form(bark, (c) => {
    c.moveTo(-w * 0.8, -0.8);
    c.bezierCurveTo(-w, -0.6, -w * 0.8 + lean, foot - 0.16, -flare + lean, foot - 0.045);
    c.bezierCurveTo(-flare * 1.35 + lean, foot + 0.03, -flare * 0.6 + lean, foot + 0.045, -flare * 0.42 + lean, foot + 0.01);
    c.quadraticCurveTo(lean, foot + 0.05, flare * 0.42 + lean, foot + 0.01);
    c.bezierCurveTo(flare * 0.6 + lean, foot + 0.045, flare * 1.35 + lean, foot + 0.03, flare + lean, foot - 0.045);
    c.bezierCurveTo(w * 0.8 + lean * 2.4, foot - 0.16, w, -0.6, w * 0.8, -0.8);
    c.closePath();
  });
  const dark = lerpColor(bark, line, 0.55);
  for (const s of [-1, 1]) pen.disc(line, s * flare * 0.52 + lean, foot - 0.012, 0.02, 0.013, s * -0.4);
  for (const [x, y, h] of [[-0.012, -0.62, 0.12], [0.014, -0.52, 0.1], [-0.006, foot - 0.16, 0.08]]) pen.curve(dark, 0.008, [[x, y], [x + 0.008, y + h / 2], [x - 0.002, y + h]]);
  pen.curve(light(pen.look, bark, 0.3), 0.012, [[-w * 0.5 + lean, foot - 0.2], [-flare * 0.52 + lean, foot - 0.09]]);
}

function faceTree(orchard: Orchard, plan: FacePlan, own: readonly number[], harvest: number) {
  const { pen, look, line, sky, leaf, bark, meadow, fruit, wood, night, picker } = orchard;
  const foot = -0.3;
  const hill = lerpColor(meadow, look.pale, night ? 0.08 : 0.24);
  // A green hill under the crown is the lower half of the head
  const mound = (c: Ctx) => {
    c.moveTo(-0.56, 0.1);
    c.bezierCurveTo(-0.42, 0.02, -0.42, -0.2, -0.36, -0.44);
    c.lineTo(0.36, -0.44);
    c.bezierCurveTo(0.42, -0.2, 0.42, 0.02, 0.56, 0.1);
    c.closePath();
  };
  pen.form(hill, mound, 0.011, lerpColor(hill, line, 0.45));
  pen.flat(hill, -0.55, 0.075, 1.1, 0.035);
  pen.clip(mound, () => {
    pen.disc(lerpColor(hill, leaf[1], 0.3), 0.36, -0.1, 0.16, 0.5, 0.12);
    pen.disc(lerpColor(hill, leaf[0], 0.45), 0, -0.44, 0.44, 0.1);
    if (pen.pixel > 80) for (let i = 0; i < 20; i++) {
      const [x, y] = [(own[6 + (i % 8)] - 0.5) * 0.8 + Math.sin(i) * 0.06, -0.34 + i * 0.022];
      pen.line(lerpColor(hill, leaf[1], 0.7), 0.007, [x, y], [x - 0.008, y - 0.022]);
    }
  });
  if (plan.beard) for (const [k, tone] of [line, leaf[0], leaf[1]].entries()) for (let i = 0; i < 9; i++) {
    const [x, y] = [(i - 4) * 0.066, 0.075 - Math.abs(i - 4) ** 2 * 0.0075];
    pen.disc(tone, x - (k > 1 ? 0.012 : 0), y - (k > 1 ? 0.014 : 0), [0.061, 0.05, 0.034][k]);
  }
  foliage(orchard, CROWNS[plan.crown], own.slice(6));

  // Sky shows through the leaves: the whites of the eyes
  const glow = night ? lerpColor(sky, look.pale, 0.14) : lerpColor(sky, look.pale, 0.55);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.185, -0.57 - s * plan.slant];
    if (night) {
      // Closed: a bent branch with hanging leaves
      pen.curve(line, 0.034, [[x - 0.1, y - 0.01], [x, y + 0.045], [x + 0.1, y - 0.01]]);
      pen.curve(bark, 0.018, [[x - 0.1, y - 0.01], [x, y + 0.045], [x + 0.1, y - 0.01]]);
      for (const k of [-0.075, -0.026, 0.026, 0.075]) pen.form(leaf[2], (c) => c.ellipse(x + k * 1.15, y + 0.074 - Math.abs(k) * 0.4, 0.011, 0.029, -k * 5, 0, TAU), 0.008, line);
      continue;
    }
    const hole = (c: Ctx) => {
      c.moveTo(x - 0.115, y + 0.012);
      c.bezierCurveTo(x - 0.07, y - 0.09, x + 0.07, y - 0.09, x + 0.115, y + 0.012);
      c.bezierCurveTo(x + 0.06, y + 0.078, x - 0.06, y + 0.078, x - 0.115, y + 0.012);
    };
    pen.form(glow, hole, 0.016, line);
    pen.clip(hole, () => {
      if (plan.eyes === 'birds') bird(pen, x + 0.004, y + 0.002, 0.125, near(look, 210, 0.3), near(look, 20, 0.6), line, s < 0);
      else if (plan.eyes === 'apples') apple(pen, x, y + 0.008, 0.052, fruit, leaf[2], line);
      else if (plan.eyes === 'nests') {
        bird(pen, x, y - 0.012, 0.1, lerpColor(line, look.pale, 0.12), near(look, 30, 0.6), line, s > 0);
        pen.form(wood, (c) => c.ellipse(x, y + 0.026, 0.06, 0.032, 0, 0, Math.PI), 0.01);
      } else if (plan.eyes === 'owls') pen.at(x, y, 0.062, (p) => {
        p.blob(lerpColor(bark, look.pale, 0.2), [[-0.7, -1], [0, -0.7], [0.7, -1], [0.86, 0], [0.6, 1.3], [-0.6, 1.3], [-0.86, 0]]);
        for (const k of [-1, 1]) {
          p.ball(near(look, 46, 0.78), k * 0.36, -0.2, 0.33, 0.33, 0, 0.1);
          p.disc(line, k * 0.32, -0.18, 0.15);
        }
        p.facet(line, [-0.12, 0.05], [0.12, 0.05], [0, 0.34]);
      }, 0, false, 0.14);
      else {
        // A tree house with a lamp
        pen.box(wood, x - 0.045, y - 0.035, 0.09, 0.1, 0, 0.01);
        pen.poly(fruit, [[x - 0.062, y - 0.03], [x, y - 0.078], [x + 0.062, y - 0.03]], 0.01);
        pen.flat(near(look, 48, 0.88), x - 0.02, y - 0.012, 0.04, 0.045);
      }
    });
    pen.stroke(leaf[0], 0.024, (c) => {
      c.moveTo(x - 0.128, y + 0.006);
      c.bezierCurveTo(x - 0.075, y - 0.105, x + 0.075, y - 0.105, x + 0.128, y + 0.006);
    });
  }
  trunk(orchard, plan.nose, foot);

  // Eyebrows
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.19, -0.7 - s * plan.slant * 1.6];
    const arch: Dot[] = [[s * 0.03, y + 0.05], [x, y - 0.012], [x + s * 0.13, y + 0.03]];
    if (plan.brows === 'bush') {
      for (const [k, tone, more] of [[0, line, 0.012], [1, lerpColor(leaf[0], line, 0.45), 0]] as const) for (let i = 0; i < 5; i++) pen.disc(tone, x + (i - 2) * 0.046, y + 0.022 + Math.abs(i - 2 + s * 0.6) * 0.012, 0.033 + more - k * 0.001);
    } else if (plan.brows === 'swallows') {
      for (const dx of [-0.07, 0.06]) pen.form(line, (c) => {
        const [a, b] = [x + dx, y + Math.abs(dx) * 0.3];
        c.moveTo(a - 0.075, b - 0.016);
        c.quadraticCurveTo(a - 0.03, b - 0.036, a, b);
        c.quadraticCurveTo(a + 0.03, b - 0.036, a + 0.075, b - 0.016);
        c.quadraticCurveTo(a + 0.03, b - 0.012, a, b + 0.034);
        c.quadraticCurveTo(a - 0.03, b - 0.012, a - 0.075, b - 0.016);
      }, 0);
    } else pen.limb(bark, arch, [0.026, 0.021, 0.01], 0.014);
    if (plan.brows === 'pickers' && !night) {
      const way = s > 0;
      picker(pen, x - 0.05, y - 0.002, 0.13, s + 3, 'walk', way);
      picker(pen, x + 0.055, y + 0.008, 0.125, s + 6, s > 0 ? 'reach' : 'walk', way);
    }
  }

  // Cheeks
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.27, -0.245];
    if (plan.cheeks === 'apples') apple(pen, x, y, 0.066, fruit, leaf[1], line);
    else if (plan.cheeks === 'baskets') basket(orchard, x, y + 0.05, 0.14);
    else {
      for (let i = 0; i < 6; i++) pen.disc(near(look, 350, 0.6), ...polar(0.045, (i / 6) * TAU, x, y), 0.023);
      for (let i = 0; i < 6; i++) pen.disc(near(look, 46, 0.84), ...polar(0.045, (i / 6) * TAU, x, y), 0.008);
      pen.disc(near(look, 350, 0.72), x, y, 0.03);
    }
  }

  // The mouth
  const my = -0.15;
  if (plan.mouth === 'ladder') ladder(orchard, [-0.21, my - 0.045], [0.21, my - 0.06], 0.095, 0.036, 8);
  else if (plan.mouth === 'hammock') {
    for (const s of [-1, 1]) pen.limb(bark, [[s * 0.215, my + 0.06], [s * 0.215, my - 0.08]], [0.012, 0.012], 0.01);
    const cloth = near(look, 6, 0.44);
    picker(pen, 0.02, my + 0.02, 0.2, 9, 'sleep');
    const trace = (c: Ctx) => {
      c.moveTo(-0.215, my - 0.075);
      c.quadraticCurveTo(0, my + 0.09, 0.215, my - 0.075);
      c.quadraticCurveTo(0, my + 0.21, -0.215, my - 0.075);
    };
    pen.form(cloth, trace);
    pen.clip(trace, () => {
      for (let i = -4; i <= 4; i++) pen.line(distinct(cloth, [look.pale, look.ink]), 0.016, [i * 0.05, my - 0.1], [i * 0.044, my + 0.16]);
    });
  } else if (plan.mouth === 'pond') {
    pen.ball(lerpColor(near(look, 210, 0.3), line, 0.2), 0, my + 0.03, 0.105, 0.064);
    pen.disc(near(look, 205, 0.56), 0, my + 0.044, 0.084, 0.042);
    pen.at(-0.01, my + 0.03, 0.05, (p) => {
      p.blob(look.pale, [[-1, -0.2], [-0.2, 0], [0.2, -0.7], [0.7, -0.8], [0.8, -0.3], [0.6, 0.4], [-0.6, 0.4]]);
      p.poly(near(look, 30, 0.6), [[0.8, -0.6], [1.2, -0.46], [0.8, -0.34]]);
      p.disc(line, 0.6, -0.56, 0.09);
    }, 0, false, 0.12);
  } else if (plan.mouth === 'fence') {
    const at = (t: number): Dot => [-0.19 + t * 0.38, my + 0.045 - Math.sin(t * Math.PI) * 0.05];
    for (const dy of [0.012, 0.05]) pen.limb(wood, [0, 0.33, 0.67, 1].map((t): Dot => [at(t)[0], at(t)[1] + dy]), [0.009, 0.009, 0.009, 0.009], 0.01);
    for (let i = 0; i < 8; i++) {
      const [x, y] = at((i + 0.5) / 8);
      pen.poly(lerpColor(wood, look.pale, 0.35), [[x - 0.015, y + 0.07], [x - 0.015, y - 0.02], [x, y - 0.04], [x + 0.015, y - 0.02], [x + 0.015, y + 0.07]], 0.01);
    }
  } else if (plan.mouth === 'cart') {
    pen.limb(wood, [[0.12, my + 0.02], [0.23, my - 0.05]], [0.01, 0.01], 0.01);
    for (let i = 0; i < 6; i++) apple(pen, -0.125 + i * 0.05, my - 0.006 - (i % 2) * 0.014, 0.03, fruit, leaf[1], line);
    pen.form(near(look, 6, 0.42), (c) => {
      c.moveTo(-0.18, my);
      c.lineTo(0.17, my);
      c.quadraticCurveTo(0.13, my + 0.1, 0, my + 0.1);
      c.quadraticCurveTo(-0.14, my + 0.1, -0.18, my);
    });
    for (const x of [-0.08, 0.08]) {
      pen.ball(wood, x, my + 0.1, 0.034);
      pen.disc(line, x, my + 0.1, 0.01);
    }
  } else {
    // A rope with washing
    pen.curve(line, 0.009, [[-0.22, my - 0.05], [0, my + 0.035], [0.22, my - 0.05]]);
    for (let i = 0; i < 6; i++) {
      const x = -0.16 + i * 0.064;
      const y = my + 0.034 - (x / 0.22) ** 2 * 0.085;
      pen.box(i % 2 ? near(look, 6, 0.46) : look.pale, x - 0.026, y, 0.052, 0.055 + (i % 3) * 0.008, 0.006, 0.01);
    }
  }

  // Fruit in the hair, and people on ladders at the side
  const count = Math.round(5 + harvest * 9);
  const spots: readonly Dot[] = [[-0.36, -0.66], [0.38, -0.6], [-0.12, -0.92], [0.16, -0.88], [-0.28, -0.84], [0.3, -0.78], [0.02, -0.8], [-0.42, -0.54], [0.42, -0.72], [0.04, -1], [-0.2, -0.76], [0.1, -0.74], [-0.05, -0.68], [0.24, -0.92]];
  spots.slice(0, count).forEach(([x, y], i) => {
    if (y > -0.79 && Math.abs(Math.abs(x) - 0.19) < 0.13 && y > -0.75) return;
    apple(pen, x + (own[i % 6] - 0.5) * 0.03, y, 0.028, fruit, leaf[2], line);
  });
  if (own[0] < harvest * 0.75) {
    const s = own[1] < 0.5 ? -1 : 1;
    ladder(orchard, [s * 0.5, 0.05], [s * 0.38, -0.56], 0, 0.03, 9);
    if (!night) picker(pen, s * 0.455, -0.16, 0.215, 1, 'climb', s > 0);
  }
}

/** It has seen it */
function cow({ pen, look, line }: Orchard, x: number, y: number, size: number, turn: boolean, asleep: boolean) {
  const hide = look.pale;
  const patch = lerpColor(look.ink, near(look, 20, 0.2), 0.4);
  pen.at(x, y, size, (p) => {
    p.curve(line, 0.05, [[-0.6, -0.72], [-0.74, -0.5], [-0.7, -0.24]]);
    p.disc(line, -0.69, -0.2, 0.06, 0.1);
    for (const dx of [-0.42, -0.24, 0.2, 0.38]) {
      p.box(hide, dx - 0.055, -0.36, 0.11, 0.36, 0.03);
      p.flat(line, dx - 0.055, -0.07, 0.11, 0.07, 0.02);
    }
    const body: Dot[] = [[-0.6, -0.74], [0, -0.78], [0.42, -0.76], [0.52, -0.5], [0.38, -0.27], [-0.4, -0.27], [-0.62, -0.42]];
    p.blob(hide, body);
    p.clip((c) => traceSmooth(c, body), () => {
      p.disc(patch, -0.34, -0.68, 0.24, 0.17, 0.3);
      p.disc(patch, 0.14, -0.42, 0.18, 0.13, -0.3);
    });
    p.blob(near(look, 350, 0.72), [[-0.24, -0.3], [-0.08, -0.31], [-0.1, -0.19], [-0.22, -0.19]]);
    p.at(0.5, -0.84, 0.24, (h) => {
      for (const s of [-1, 1]) {
        h.form(lerpColor(look.pale, look.ink, 0.35), (c) => {
          c.moveTo(s * 0.34, -0.66);
          c.quadraticCurveTo(s * 0.86, -0.8, s * 0.72, -1.26);
          c.quadraticCurveTo(s * 0.56, -0.96, s * 0.2, -0.86);
          c.closePath();
        });
        h.ball(s < 0 ? patch : hide, s * 0.98, -0.42, 0.38, 0.18, s * 0.35);
      }
      const skull: Dot[] = [[0, -0.92], [0.56, -0.76], [0.6, -0.1], [0.42, 0.5], [-0.42, 0.5], [-0.6, -0.1], [-0.56, -0.76]];
      h.blob(hide, skull);
      h.clip((c) => traceSmooth(c, skull), () => h.disc(patch, -0.52, -0.42, 0.42, 0.52, 0.2));
      h.ball(near(look, 350, 0.72), 0, 0.5, 0.56, 0.36);
      for (const s of [-1, 1]) {
        h.disc(line, s * 0.2, 0.46, 0.08, 0.1);
        const tone = distinct(s < 0 ? patch : hide, [line, look.pale]);
        if (asleep) h.arc(tone, 0.1, s * 0.32, -0.28, 0.13, 0.2, Math.PI - 0.2);
        else h.disc(tone, s * 0.32, -0.24, 0.12, 0.16);
      }
      h.line(line, 0.07, [-0.12, 0.7], [0.12, 0.7]);
    }, 0, false, 0.12);
  }, 0, turn, 0.045);
}

/** Only a tree, with the crown one looks at first */
function plainTree(orchard: Orchard, own: readonly number[], harvest: number) {
  const { pen, bark, fruit, leaf, line, picker, night } = orchard;
  pen.limb(bark, [[0, 0.02], [0.01, -0.3], [0, -0.7]], [0.1, 0.055, 0.045]);
  for (const s of [-1, 1]) pen.limb(bark, [[0, -0.32], [s * 0.18, -0.48], [s * 0.24, -0.66]], [0.036, 0.028, 0.02]);
  foliage(orchard, CROWNS[Math.floor(own[2] * 4)].filter(([x, y]) => Math.abs(x) + Math.abs(y + 0.7) > 0.1), own.slice(6));
  for (let i = 0; i < 6 + harvest * 9; i++) apple(pen, Math.sin(i * 2.4) * 0.36, -0.76 + Math.cos(i * 1.7) * 0.2, 0.03, fruit, leaf[2], line);
  ladder(orchard, [0.26, 0.04], [0.14, -0.6], 0, 0.034, 9);
  if (!night) picker(pen, 0.2, -0.14, 0.23, 1, 'climb', false);
  basket(orchard, -0.24, 0.04, 0.16);
}

// scheme-mode: semantic — bg for the sky, foregrounds by hue for leaves, meadow and fruit
export const hiddenFaceOrchard: PatternGenerator = {
  name: 'hidden-face-orchard',
  displayName: 'Hidden Face Orchard',
  description:
    'An orchard at harvest that looks back: the foot of a trunk is a nose, two apples are cheeks, a bent ladder is a grin and pickers walk along an eyebrow. A cow has noticed, and at night the faces close their eyes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const faces = getParam(options, paramDefs, 'faces');
    const harvest = getParam(options, paramDefs, 'harvest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.41, 74);
    const [slideX, slideY, firstPlan, step, hour, tint] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const pickerAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.06, 1.2];
    const offX = (slideX - 0.5) * across;
    const offY = 0.52 + (slideY - 0.5) * 0.3;
    const stride = pick([1, 2, 4, 5, 7], step);
    const line = lerpColor(ink, near(look, 220, 0.2), 0.25);
    const wood = single ? toned(look, look.brights[0], 0.76) : near(look, 40, 0.68);

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - down * 1.05 < halfY; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      // Morning, evening, night
      const time = wrap(row + Math.floor(hour * 3), 3);
      const night = time === 2;
      const sky = [
        lerpColor(bg, near(look, 200, look.night ? 0.32 : 0.8), 0.45),
        lerpColor(bg, near(look, 30, look.night ? 0.36 : 0.78), 0.5),
        lerpColor(near(look, 225, 0.2), ink, 0.3),
      ][time];
      const far = [near(look, 170, 0.62), near(look, 14, 0.56), near(look, 215, 0.3)][time];
      const green = wrap(row + Math.floor(tint * 2), 2) ? near(look, 145, 0.4) : near(look, 100, 0.44);
      const leafAt = (level: number) => toned(look, green, night ? level * 0.62 : level);
      const meadow = toned(look, near(look, 125, 0.5), night ? 0.3 : 0.64);
      const top = ground + 0.13 - down;
      pen.flat(sky, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      // Sun or moon, clouds and hills
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 7), 5);
        const x = shift + (col + 0.5) * across;
        if (wrap(col + row, 3) === 0) {
          pen.disc(lerpColor(sky, night ? pale : near(look, 46, 0.84), 0.35), x, top + 0.24, 0.17);
          pen.disc(night ? pale : near(look, 46, 0.86), x, top + 0.24, 0.115);
        } else if (night) for (let i = 0; i < 4; i++) pen.disc(pale, x + (own[i] - 0.5) * 0.5, top + 0.1 + own[(i + 2) % 5] * 0.3, 0.012);
        else pen.form(lerpColor(sky, pale, 0.55), (c) => {
          const y = top + 0.2 + own[0] * 0.12;
          for (const [dx, r] of [[-0.1, 0.05], [0, 0.075], [0.1, 0.055]]) c.arc(x + dx, y, r, Math.PI, TAU);
          c.closePath();
        }, 0);
        for (const [k, tone] of [[0, 0.3], [1, 0.55]] as const) pen.disc(lerpColor(sky, far, tone), x + (own[1 + k] - 0.5) * 0.6, ground + 0.02, 0.62 - k * 0.12, 0.5 - k * 0.2 + own[3 + k] * 0.08);
      }
      pen.form(meadow, (c) => c.rect(-halfX - 0.1, ground - 0.13, halfX * 2 + 0.2, down * 0.4), 0.013, line);
      for (let i = Math.floor((-halfX - shift) / 0.265) - 1; i * 0.265 + shift < halfX + 0.2; i++) {
        const [a, b] = rolls(cellAt(row, i, 8), 2);
        const x = shift + i * 0.265 + a * 0.1;
        pen.disc(lerpColor(meadow, leafAt(0.36), 0.5), x, ground - 0.02 + b * 0.12, 0.1, 0.012);
        if (a < harvest) apple(pen, x, ground + 0.08 - b * 0.06, 0.022, near(look, 8, 0.44), leafAt(0.5), line);
      }

      const orchardAt = (spot: Pen, col: number, own: readonly number[]): Orchard => ({
        pen: spot, look, line, sky, meadow, wood, night,
        leaf: [leafAt(0.3), leafAt(0.44), leafAt(0.6)],
        bark: toned(look, single ? look.brights[0] : near(look, 22, 0.32), night ? 0.24 : 0.34),
        fruit: single ? toned(look, look.brights[0], night ? 0.7 : 0.8) : near(look, own[3] < 0.6 ? 6 : 44, night ? 0.46 : own[3] < 0.6 ? 0.46 : 0.72),
        picker: (p, x, y, size, k, pose, turn = false, held) => {
          const mine = pickerAt(row, col, k);
          const wear = wearOf(look, mine, leafAt(0.44));
          const [hat, child] = rolls(mine, 2);
          wear.hat = (['straw', 'scarf', 'cap', 'none', 'straw', 'turban'] as const)[Math.floor(hat * 6)];
          wear.child = child < 0.2;
          p.at(x, y, size, (q) => drawPerson(q, wear, STANCES[pose], held ? { held } : {}), 0, turn, 0.05);
        },
      });
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 28);
        const x = shift + col * across;
        const plan = PLANS[wrap((col + row * 4) * stride + Math.floor(firstPlan * PLANS.length), PLANS.length)];
        pen.disc(lerpColor(meadow, line, 0.35), x, ground + 0.05, 0.4 * treeSize, 0.045);
        pen.at(x, ground + (own[4] - 0.5) * 0.04, treeSize, (spot) => {
          const orchard = orchardAt(spot, col, own);
          if (own[5] < faces) faceTree(orchard, plan, own, harvest);
          else plainTree(orchard, own, harvest);
        }, 0, own[2] < 0.5);
      }
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 3), 5);
        const orchard = orchardAt(pen, col, own);
        const x = shift + (col + 0.5) * across + (own[1] - 0.5) * 0.06;
        const y = ground + 0.09;
        if (wrap(col + row * 2, 3) === 0) cow(orchard, x, y, 0.3, own[2] < 0.5, night);
        else if (own[0] < harvest && !night) {
          orchard.picker(pen, x - 0.07, y, 0.25, 20, own[2] < 0.5 ? 'carry' : 'wave', false, own[2] < 0.5 ? [null, (p) => basket({ ...orchard, pen: p }, 0.06, 0.12, 0.26)] : undefined);
          if (own[3] < 0.7) orchard.picker(pen, x + 0.13, y - 0.02, 0.24, 21, 'walk', true);
          basket(orchard, x + 0.02, y + 0.03, 0.11);
        } else for (const dx of [-0.08, 0.09]) basket(orchard, x + dx, y + 0.01, 0.14);
      }
    }
    ctx.restore();
  },
};
