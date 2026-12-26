import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wheelSize', label: 'Wheel Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'turns', label: 'Turns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── The drawing machine ─────────

/** Teeth of the ring, teeth of the wheel, place of the pen on the wheel. Few turns, so that lines can be bold. */
interface Gear {
  ring: number;
  wheel: number;
  pen: number;
}
const GEARS: readonly Gear[] = [
  { ring: 7, wheel: 4, pen: 0.44 },
  { ring: 8, wheel: 5, pen: 0.32 },
  { ring: 5, wheel: 3, pen: 0.4 },
  { ring: 9, wheel: 5, pen: 0.42 },
  { ring: 7, wheel: 3, pen: 0.92 },
  { ring: 11, wheel: 6, pen: 0.46 },
  { ring: 10, wheel: 7, pen: 0.24 },
];

/** Where the pen is after an angle; the ring has a radius of one */
function penAt({ ring, wheel, pen }: Gear, angle: number): Dot {
  const r = wheel / ring;
  const back = ((1 - r) / r) * angle;
  return [(1 - r) * Math.cos(angle) + pen * r * Math.cos(back), (1 - r) * Math.sin(angle) - pen * r * Math.sin(back)];
}
const reach = ({ ring, wheel, pen }: Gear) => 1 - (wheel / ring) * (1 - pen);

/** A true gear-drawn curve. The newer line passes over the older one with a gap on both sides. */
function curve(pen: Pen, gear: Gear, radius: number, turn: number, share: number, color: string, gap: string, width: number, fill?: string) {
  const { ctx } = pen;
  const scale = radius / reach(gear);
  const total = gear.wheel * TAU;
  const steps = gear.ring * (pen.pixel > 200 ? 28 : pen.pixel > 90 ? 20 : 14);
  const count = Math.max(2, Math.round(steps * share));
  const points: Dot[] = [];
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  for (let i = 0; i <= count; i++) {
    const [x, y] = penAt(gear, (i / steps) * total);
    points.push([(x * cos - y * sin) * scale, (x * sin + y * cos) * scale]);
  }
  if (fill) {
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.fillStyle = fill;
    ctx.fill('evenodd');
  }
  ctx.lineJoin = 'round';
  const piece = 7;
  for (let i = 0; i < count; i += piece) {
    const part = points.slice(i, Math.min(count, i + piece) + 1);
    for (const [tone, w, cap] of [[gap, width * 1.75, 'butt'], [color, width, 'round']] as const) {
      ctx.beginPath();
      for (const point of part) ctx.lineTo(...point);
      ctx.strokeStyle = tone;
      ctx.lineWidth = w;
      ctx.lineCap = cap;
      ctx.stroke();
    }
  }
  return points[points.length - 1];
}

/** Traces a toothed circle */
function teeth(ctx: Ctx, x: number, y: number, r: number, count: number, depth: number, phase: number) {
  for (let i = 0; i < count; i++) for (const [at, d] of [[0.02, 0], [0.24, depth], [0.5, depth], [0.72, 0]] as const) {
    const a = phase + ((i + at) / count) * TAU;
    ctx.lineTo(x + Math.cos(a) * (r + d), y + Math.sin(a) * (r + d));
  }
  ctx.closePath();
}

interface Ship {
  look: Look;
  line: string;
  white: string;
  tones: readonly string[];
  steel: string;
  brass: string;
}

/** The nib under a vehicle: its tip stands at (0, 0), its top at (0, -0.3) */
function nib(pen: Pen, { steel, brass, line }: Ship, ink: string) {
  pen.poly(steel, [[-0.08, -0.32], [-0.09, -0.16], [0, 0], [0.09, -0.16], [0.08, -0.32]]);
  pen.facet(ink, [-0.045, -0.11], [0, 0], [0.045, -0.11]);
  pen.line(line, 0.012, [0, -0.02], [0, -0.17]);
  pen.disc(line, 0, -0.18, 0.02);
  pen.box(brass, -0.11, -0.36, 0.22, 0.07, 0.02);
}

const SIT = {
  look: { hip: [0, -0.3], neck: [0.02, -0.63], hands: [[0.36, -0.86], [0.24, -0.82]], feet: [[0.1, 0], [0.16, 0]] },
  bail: { hip: [0, -0.3], neck: [0.08, -0.6], hands: [[0.36, -0.62], [0.38, -0.54]], feet: [[0.1, 0], [0.16, 0]], mood: 'puff', nod: 0.15 },
  count: { hip: [0, -0.3], neck: [0, -0.64], hands: [[-0.25, -0.84], [0.25, -0.84]], feet: [[-0.05, 0], [0.05, 0]], face: 0, mood: 'open' },
  steer: { hip: [0, -0.3], neck: [0.03, -0.62], hands: [[0.27, -0.5], [0.3, -0.44]], feet: [[0.1, 0], [0.16, 0]] },
  row: { hip: [0, -0.3], neck: [-0.08, -0.62], hands: [[0.22, -0.46], [0.26, -0.42]], feet: [[0.1, 0], [0.16, 0]], mood: 'puff' },
} satisfies Record<string, Pose>;
const STAND = {
  puzzled: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.6], [0.14, -0.98]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'open' },
  point: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.52], [0.34, -0.84]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1] },
  push: { hip: [-0.1, -0.44], neck: [0.08, -0.72], hands: [[0.34, -0.68], [0.36, -0.58]], feet: [[-0.34, 0], [0.08, 0]], mood: 'puff' },
  carry: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.42], [0.26, -0.42]], feet: [[-0.16, 0], [0.16, 0]], mood: 'puff' },
} satisfies Record<string, Pose>;

function telescope(pen: Pen, { brass, line, steel }: Ship) {
  pen.poly(brass, [[-0.12, -0.04], [0.22, -0.06], [0.22, 0.06], [-0.12, 0.04]], 0.02);
  pen.poly(line, [[0.18, -0.08], [0.46, -0.1], [0.46, 0.1], [0.18, 0.08]], 0.02);
  pen.disc(steel, 0.47, 0, 0.03, 0.09);
}
function bucket(pen: Pen, ink: string, metal: string) {
  // The ink flies over the side
  pen.poly(metal, [[-0.12, -0.12], [0.14, -0.12], [0.1, 0.12], [-0.08, 0.12]], 0.02);
  pen.disc(ink, 0.01, -0.12, 0.12, 0.03);
}

function gull(pen: Pen, { look, white, line, brass }: Ship, map: boolean) {
  // Stands on y = 0, one unit high
  for (const x of [-0.06, 0.08]) pen.line(brass, 0.035, [x, -0.24], [x, -0.01], [x + 0.07, 0]);
  const wing = lerpColor(look.pale, line, 0.36);
  pen.blob(white, [[-0.5, -0.36], [-0.2, -0.58], [0.06, -0.72], [0.12, -0.92], [0.3, -0.98], [0.42, -0.84], [0.34, -0.6], [0.26, -0.34], [0, -0.2], [-0.26, -0.26]]);
  pen.blob(wing, [[-0.62, -0.34], [-0.24, -0.56], [0.08, -0.52], [0.06, -0.34], [-0.2, -0.28]]);
  pen.facet(line, [-0.62, -0.34], [-0.4, -0.44], [-0.36, -0.31]);
  pen.poly(brass, [[0.4, -0.88], [0.62, -0.79], [0.38, -0.77]]);
  pen.disc(line, 0.31, -0.86, 0.025);
  if (map) pen.at(0.66, -0.6, 0.3, (p) => {
    p.poly(white, [[-0.6, -0.5], [-0.2, -0.38], [0.2, -0.5], [0.6, -0.38], [0.6, 0.5], [0.2, 0.38], [-0.2, 0.5], [-0.6, 0.38]], 0.06);
    p.curve(line, 0.07, [[-0.4, 0.2], [-0.1, -0.2], [0.1, 0.2], [0.4, -0.1]]);
  });
}

// scheme-mode: semantic — bg for the paper, foregrounds for lines, crew and wheels
export const spirographPenCrew: PatternGenerator = {
  name: 'spirograph-pen-crew',
  displayName: 'Spirograph Pen Crew',
  description:
    'A tiny crew sails the pen of a drawing wheel: one looks through a telescope, one bails out ink, the captain has lost the count of the turns, a gull asks for the way, and behind them grow flowers in bold lines.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wheelSize = getParam(options, paramDefs, 'wheelSize');
    const turns = getParam(options, paramDefs, 'turns');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 112);
    const [slideX, slideY, firstGear, firstHue, firstStory, step] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.46, 1.24];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 230, 0.2), 0.25);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const paper = night ? lerpColor(bg, single ? pale : near(look, 225, 0.3), 0.12) : lerpColor(bg, white, 0.35);
    const lift = (tone: string) => lerpColor(tone, night ? white : line, 0.45);
    const tones = (single ? (night ? [by(0.92), by(0.66), by(0.8), by(0.55)] : [by(0.12), by(0.42), by(0.28), by(0.55)])
      : [near(look, 8, 0.52), near(look, 210, night ? 0.56 : 0.4), near(look, 42, night ? 0.7 : 0.6), near(look, 160, night ? 0.6 : 0.42), near(look, 300, night ? 0.66 : 0.42)]).map((tone) => (contrastRatio(tone, paper) < 1.7 ? lift(tone) : tone));
    const steel = lerpColor(pale, line, 0.2);
    const brass = single ? by(0.62) : near(look, 44, 0.62);
    const ship: Ship = { look, line, white, tones, steel, brass };

    const sea = night ? lerpColor(paper, single ? pale : near(look, 205, 0.5), 0.16) : lerpColor(paper, single ? line : near(look, 200, 0.62), single ? 0.16 : 0.42);
    pen.flat(sea, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Dotted paper
    const dots = 0.12;
    const dot = lerpColor(sea, night ? pale : line, 0.24);
    for (let j = Math.floor((-halfY - offY) / dots); j * dots + offY < halfY; j++) for (let i = Math.floor((-halfX - offX) / dots); i * dots + offX < halfX; i++) pen.flat(dot, i * dots + offX - 0.006, j * dots + offY - 0.006, 0.012, 0.012);

    const stride = pick([1, 2, 3, 4], step);
    const width1 = Math.max(0.034, 1.6 / unit);
    interface Drawing {
      x: number;
      y: number;
      tip: Dot;
      ink: string;
      own: number[];
      row: number;
      col: number;
      vehicle: number;
    }
    const drawings: Drawing[] = [];
    const corners: { x: number; y: number; row: number; col: number }[] = [];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 1.1 < halfX; col++) {
        const own = rolls(cellAt(row, col), 12);
        const [x, y] = [shift + col * across, offY + row * down];
        const place = col * 2 + row * 3;
        const gear = pickAt(GEARS, place * stride + Math.floor(firstGear * GEARS.length));
        const second = pickAt(GEARS, place * stride + 3 + Math.floor(own[0] * 3));
        const hue = col + row * 2 + Math.floor(firstHue * tones.length);
        const [a, b, c] = [0, 1, 2].map((k) => pickAt(tones, hue + k));
        const done = wrap(col + row, 3) === 0;
        const R = 0.64 * wheelSize;
        const turn = own[1] * TAU;
        const tint = (tone: string) => lerpColor(paper, tone, night ? 0.4 : 0.46);
        pen.at(x, y, 1, (p) => {
          if (done) {
            // The finest flower
            p.ball(tint(b), 0, 0, R * 1.15);
            p.disc(paper, 0, 0, R * 1.07);
            curve(p, gear, R * 1.07, turn, 1, a, paper, width1 * 1.3, tint(c));
            p.disc(paper, 0, 0, R * 0.36);
            curve(p, second, R * 0.44, -turn, 1, b, paper, width1 * 0.95, tint(a));
            p.ball(c, 0, 0, R * 0.1);
          } else {
            const share = mix(0.24, 0.94, Math.min(1, Math.max(0, turns * 1.1 - 0.05 + (own[2] - 0.5) * 0.36)));
            // Ring with the teeth inside
            const plate = lerpColor(paper, a, night ? 0.26 : 0.2);
            p.form(plate, (c2) => {
              c2.arc(0, 0, R * 1.15, 0, TAU);
              c2.closePath();
            });
            p.form(paper, (c2) => teeth(c2, 0, 0, R * 1.03, gear.ring * 6, -R * 0.045, turn));
            for (let i = 0; i < 12; i++) if (i % 3) p.disc(lerpColor(plate, line, 0.4), Math.cos((i / 12) * TAU) * R * 1.09, Math.sin((i / 12) * TAU) * R * 1.09, 0.012);
            // A finished one in the middle, then the one that the crew works on
            curve(p, second, R * 0.4, -turn, 1, c, paper, width1 * 0.85, tint(c));
            // Near the edge of the wheel the pen draws long petals through the middle
            const work: Gear = { ...gear, pen: Math.max(gear.pen, 0.84) };
            const inner = R * 0.98 * reach(work);
            const tip = curve(p, work, inner, turn, share, b, paper, width1 * 1.2);
            // The wheel at its true place, clear like plastic
            const at = share * gear.wheel * TAU + turn;
            const r = (gear.wheel / gear.ring) * R;
            const [cx, cy] = [Math.cos(at) * (R - r), Math.sin(at) * (R - r)];
            p.form(withAlpha(lerpColor(a, white, 0.35), 0.36), (c2) => teeth(c2, cx, cy, r * 0.94, gear.wheel * 6, R * 0.045, -((R - r) / r) * at), 0);
            p.stroke(deep(look, a, 0.35), 0.014, (c2) => teeth(c2, cx, cy, r * 0.94, gear.wheel * 6, R * 0.045, -((R - r) / r) * at));
            for (let i = 1; i < 5; i++) {
              const h = Math.atan2(tip[1] - cy, tip[0] - cx) + i * 1.25;
              p.ball(paper, cx + Math.cos(h) * r * (0.25 + i * 0.12), cy + Math.sin(h) * r * (0.25 + i * 0.12), 0.024);
            }
            drawings.push({ x, y, tip: [x + tip[0], y + tip[1]], ink: b, own, row, col, vehicle: wrap(col + row * 2, 3) === 1 ? 1 : 0 });
          }
        });
        corners.push({ x: x + across * 0.5, y: y + 0.34, row, col });
      }
    }

    const dress = (row: number, col: number, k: number, behind: string, captain = false) => {
      const mine = crewAt(row, col, k);
      const wear = wearOf(look, mine, behind);
      const [hat, tone] = rolls(mine, 2);
      wear.hat = captain ? 'cap' : (['bobble', 'scarf', 'none', 'straw', 'cap'] as const)[Math.floor(hat * 5)];
      wear.hatColor = pickAt([...tones, white], Math.floor(tone * 6));
      return wear;
    };

    // ── The crew in its boat or cart ─────────
    for (const { tip: [x, y], ink: wet, own, row, col, vehicle } of drawings) {
      pen.at(x, y, 0.6, (p) => {
        const hull = distinct(wet, [0, 1, 2, 3].map((k) => pickAt(tones, col + row + k)), 60);
        nib(p, ship, wet);
        const man = (k: number, pose: Pose, px: number, py: number, held?: Extras['held'], captain = false) => p.at(px, py, 0.62, (q) => drawPerson(q, dress(row, col, k, paper, captain), pose, held ? { held } : {}), 0, false, 0.034);
        if (vehicle === 0) {
          // A boat
          const flag = p;
          flag.line(line, 0.022, [-0.5, -0.5], [-0.5, -1.02]);
          flag.poly(pickAt(tones, col + 1), [[-0.5, -1.02], [-0.78, -0.93], [-0.5, -0.84]]);
          man(1, SIT.look, 0.3, -0.38, [null, (q) => telescope(q, ship)]);
          man(2, SIT.count, -0.04, -0.38, undefined, true);
          man(3, SIT.bail, -0.36, -0.38, undefined);
          p.at(-0.6, -0.72, 0.62, (q) => bucket(q, wet, steel), -1.1);
          for (const [dx, dy, s] of [[-0.74, -0.66, 0.035], [-0.8, -0.52, 0.045], [-0.76, -0.36, 0.03]]) p.ball(wet, dx, dy, s * 0.8, s, 0, 0.012);
          p.blob(hull, [[-0.62, -0.56], [0, -0.5], [0.66, -0.6], [0.5, -0.34], [0.2, -0.28], [-0.3, -0.28], [-0.52, -0.36]]);
          p.curve(white, 0.035, [[-0.55, -0.48], [0, -0.42], [0.58, -0.51]]);
        } else {
          // An ink bottle on wheels
          man(1, SIT.steer, 0.14, -0.4, undefined, own[5] < 0.5);
          p.box(lerpColor(steel, wet, 0.12), -0.46, -0.86, 0.42, 0.46, [0.1, 0.1, 0.04, 0.04]);
          p.flat(wet, -0.43, -0.64, 0.36, 0.22, 0.02);
          p.box(line, -0.35, -0.96, 0.2, 0.11, 0.02);
          p.box(hull, -0.52, -0.46, 1.02, 0.14, 0.05);
          p.line(line, 0.03, [0.36, -0.44], [0.32, -0.7]);
          p.arc(line, 0.03, 0.32, -0.7, 0.07, 0, TAU);
          for (const wx of [-0.34, 0.34]) {
            p.ball(line, wx, -0.28, 0.13);
            p.disc(brass, wx, -0.28, 0.07);
            p.disc(line, wx, -0.28, 0.025);
          }
        }
      }, (own[3] - 0.5) * 0.24, own[4] < 0.5, 0.024);
    }

    // ── On the paper between the wheels ─────────
    for (const { x, y, row, col } of corners) {
      const own = rolls(cellAt(row, col, 1), 6);
      const story = wrap(col + row * 2 + Math.floor(firstStory * 5), 5);
      if (own[0] > crew) continue;
      const man = (k: number, pose: Pose, px: number, held?: Extras['held'], captain = false, mirror = false) => pen.at(x + px, y, 0.4, (p) => drawPerson(p, dress(row, col, 10 + k, paper, captain), pose, held ? { held } : {}), 0, mirror, 0.034);
      pen.disc(lerpColor(sea, line, 0.25), x, y + 0.005, 0.24, 0.035);
      if (story === 0) {
        // The captain has lost the count at the ninth turn
        pen.box(line, x - 0.03, y - 0.34, 0.3, 0.24, 0.02);
        for (let i = 0; i < 9; i++) {
          const [tx, ty] = [x + 0.02 + (i % 5) * 0.048, y - 0.31 + Math.floor(i / 5) * 0.1];
          pen.line(i === 8 ? tones[0] : white, 0.014, [tx, ty], [tx, ty + 0.07]);
        }
        for (const lx of [0.02, 0.22]) pen.line(line, 0.02, [x + lx, y - 0.1], [x + lx, y]);
        man(0, STAND.puzzled, -0.14, undefined, true);
      } else if (story === 1) {
        pen.at(x - 0.1, y, 0.28, (p) => gull(p, ship, true), 0, false, 0.035);
        man(1, STAND.point, 0.15, undefined, false, own[1] < 0.5);
      } else if (story === 2) {
        const wet = pickAt(tones, col + row);
        const pail: (p: Pen) => void = (p) => p.at(0, 0.14, 1, (q) => bucket(q, wet, steel));
        man(2, STAND.carry, 0, [pail, pail]);
        for (let i = 0; i < 3; i++) pen.disc(wet, x + 0.16 + i * 0.07, y + 0.01 + (i % 2) * 0.02, 0.022 - i * 0.004, 0.012);
      } else if (story === 3) {
        man(3, STAND.push, -0.1);
        const tone = pickAt(tones, col);
        pen.form(tone, (c) => teeth(c, x + 0.17, y - 0.15, 0.125, 12, 0.025, own[2]));
        pen.ball(paper, x + 0.17, y - 0.15, 0.05);
        for (let i = 0; i < 4; i++) pen.disc(paper, x + 0.17 + Math.cos(i * 1.57 + own[2]) * 0.085, y - 0.15 + Math.sin(i * 1.57 + own[2]) * 0.085, 0.013);
      } else {
        man(4, STAND.point, -0.1, [null, (p) => telescope(p, ship)]);
        pen.at(x + 0.14, y, 0.2, (p) => gull(p, ship, false), 0, true, 0.04);
      }
    }
    ctx.restore();
  },
};

const pickAt = <T>(list: readonly T[], index: number): T => list[wrap(index, list.length)];
