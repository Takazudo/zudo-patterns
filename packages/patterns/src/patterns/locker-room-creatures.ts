import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lockerSize', label: 'Locker Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'openShare', label: 'Open Share', min: 0.35, max: 0.8, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'dwellers', label: 'Dwellers', min: 5, max: 14, step: 1, defaultValue: 14 },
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

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}
type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: Coat, mood: Doze, pink: string) {
  for (const s of [-1, 1]) {
    const ear = kind === 'mask' || (kind === 'patches' && s < 0) || kind === 'cap' ? mark : kind === 'patches' ? second : base;
    pen.poly(ear, [[s * 0.18, -0.72], [s * 0.82, -1.42], [s * 1, -0.2]]);
    pen.facet(pink, [s * 0.44, -0.78], [s * 0.76, -1.12], [s * 0.82, -0.52]);
  }
  const skull: Dot[] = [[0, -0.88], [0.62, -0.76], [1.02, -0.2], [1.04, 0.24], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0.24], [-1.02, -0.2], [-0.62, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.6, 0.64, 0.4);
      pen.disc(second, 0.8, -0.58, 0.48, 0.5);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.6], [0, -0.68], [0.3, -0.6], [-0.84, 0.2], [0.84, 0.2]]) pen.disc(mark, x, y, 0.11, 0.09);
    if (kind === 'mask') pen.disc(mark, 0, 0.16, 0.7, 0.62);
    if (kind === 'cap') pen.blob(mark, [[-1.2, -0.1], [-0.4, -0.3], [0, -0.6], [0.4, -0.3], [1.2, -0.1], [0.8, -1.2], [-0.8, -1.2]], 0);
    if (kind === 'bib') pen.facet(belly, [0, -0.56], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.28) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.45, -0.04];
    const under = kind === 'mask' || (kind === 'patches' && s < 0) ? mark : base;
    if (mood === 'awake') {
      pen.ball(eye, x, y, 0.24, 0.25, 0, 0.08);
      pen.disc(look.ink, x, y + 0.01, 0.11, 0.21);
      pen.disc(look.pale, x - 0.06, y - 0.09, 0.055);
    } else pen.arc(distinct(under, [look.ink, look.pale], 95), 0.11, x, y + (mood === 'happy' ? 0.1 : -0.08), 0.21, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.disc(pink, 0, 0.22, 0.14, 0.1);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.5, 0.38 + k * 0.07], [s * 1.08, 0.36 + k * 0.17]);
}

/** Marks inside a body outline */
function furOf(pen: Pen, { mark, second, belly, kind }: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  const w = x1 - x0;
  pen.clip(trace, () => {
    if (kind === 'tabby') for (let i = 0; i < 5; i++) pen.limb(mark, [at(0.14 + i * 0.18, -0.1), at(0.16 + i * 0.18, 0.45)], [w * 0.035, w * 0.006], 0);
    if (kind === 'patches') {
      pen.disc(mark, ...at(0.25, 0.2), w * 0.2, w * 0.18);
      pen.disc(second, ...at(0.8, 0.5), w * 0.2, w * 0.24);
    }
    if (kind === 'spots') for (let i = 0; i < 12; i++) pen.disc(mark, ...at(0.1 + (i % 4) * 0.26 + (Math.floor(i / 4) % 2) * 0.12, 0.1 + Math.floor(i / 4) * 0.3), w * 0.05, w * 0.04);
    if (kind === 'bib') pen.disc(belly, ...at(0.5, 0.6), w * 0.22, w * 0.3);
    if (kind === 'cap') pen.disc(mark, ...at(0.7, 0.1), w * 0.34, w * 0.2);
  });
}
type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';

/** Rests on y = 0; a sitting cat is one unit high */
function cat(pen: Pen, look: Look, coat: Coat, rest: Rest, mood: Doze, pink: string) {
  const { base, mark, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? coat.belly : base;
  const crease = lerpColor(base, look.ink, 0.45);
  if (rest === 'sit') {
    pen.limb(end, [[0.2, -0.07], [0.44, -0.06], [0.54, -0.24], [0.46, -0.42]], [0.06, 0.06, 0.055, 0.045]);
    const body: Dot[] = [[-0.15, -0.6], [0.15, -0.6], [0.28, -0.26], [0.28, -0.02], [0, 0.02], [-0.28, -0.02], [-0.28, -0.26]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.28, -0.6, 0.28, 0]);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.09, -0.02, 0.08, 0.05);
    pen.line(crease, 0.02, [0, -0.26], [0, -0.06]);
    pen.at(0, -0.72, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'loaf') {
    const body: Dot[] = [[-0.34, -0.36], [0.1, -0.42], [0.46, -0.3], [0.5, -0.06], [0.1, 0.02], [-0.36, 0.01], [-0.48, -0.14]];
    pen.limb(end, [[0.44, -0.08], [0.3, 0.02], [0, 0.03]], [0.06, 0.06, 0.05]);
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.42, 0.5, 0]);
    pen.at(-0.26, -0.36, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'curl') {
    const body: Dot[] = [[-0.4, -0.2], [-0.1, -0.38], [0.28, -0.36], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.38, 0.46, 0]);
    pen.at(-0.22, -0.15, 0.22, (p) => catHead(p, look, coat, 'sleep', pink), -0.35, false, 0.11);
    pen.limb(end, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02], [-0.2, 0.02]], [0.06, 0.065, 0.06, 0.04]);
  } else if (rest === 'peek') {
    pen.at(0, -0.12, 0.27, (p) => catHead(p, look, coat, mood, pink), 0.12, false, 0.09);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.32, 0.08, 0.075, 0.095);
  } else {
    pen.limb(end, [[0.42, -0.46], [0.6, -0.6], [0.56, -0.86], [0.68, -0.96]], [0.055, 0.05, 0.045, 0.035]);
    for (const [x, dx] of [[-0.26, -0.08], [0.3, 0.1]] as const) pen.limb(lerpColor(base, look.ink, 0.16), [[x, -0.28], [x + dx, -0.02]], [0.07, 0.05]);
    const body: Dot[] = [[-0.36, -0.5], [0.1, -0.48], [0.42, -0.52], [0.48, -0.3], [0.3, -0.2], [-0.2, -0.2], [-0.42, -0.3]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.36, -0.52, 0.48, -0.2]);
    for (const [x, dx] of [[-0.32, 0.06], [0.36, -0.06]] as const) {
      pen.limb(base, [[x, -0.3], [x + dx, -0.03]], [0.08, 0.05]);
      pen.ball(paw, x + dx - 0.02, -0.03, 0.065, 0.04);
    }
    pen.at(-0.44, -0.62, 0.24, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  }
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
};

function coatsOf(look: Look, { by, hue, line, white }: Paint): readonly Coat[] {
  const { ink, pale, single } = look;
  const cream = lerpColor(pale, hue(34, 0.86, 1), 0.3);
  const [ginger, grey, brown] = [hue(26, 0.6, 0.66), single ? by(0.46) : by(0.52), hue(22, 0.36, 0.3)];
  const [lime, sky] = [single ? white : hue(70, 0.72), hue(195, 0.74, 0.75)];
  return [
    { base: ginger, mark: lerpColor(ginger, line, 0.34), second: white, belly: cream, eye: lime, kind: 'tabby' },
    { base: lerpColor(ink, brown, 0.3), mark: ink, second: grey, belly: white, eye: lime, kind: 'bib' },
    { base: white, mark: lerpColor(ink, brown, 0.35), second: ginger, belly: white, eye: sky, kind: 'patches' },
    { base: grey, mark: lerpColor(grey, line, 0.4), second: white, belly: lerpColor(grey, white, 0.55), eye: lime, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, eye: sky, kind: 'mask' },
    { base: lerpColor(grey, white, 0.35), mark: lerpColor(grey, line, 0.45), second: white, belly: white, eye: lime, kind: 'tabby' },
    { base: lerpColor(ginger, cream, 0.5), mark: brown, second: brown, belly: cream, eye: sky, kind: 'spots' },
    { base: white, mark: ginger, second: ginger, belly: white, eye: sky, kind: 'cap' },
  ];
}// ── The worlds, each one unit wide and `H` high ─────────

const H = 1.95;
interface World {
  look: Look;
  hue: Paint['hue'];
  line: string;
  white: string;
  cream: string;
  coat: Coat;
}

function world(pen: Pen, kind: number, { look, hue, line, white, cream, coat }: World) {
  const { ink } = look;
  const gold = hue(44, 0.72, 0.9);
  const back = (color: string) => pen.flat(color, -0.1, -0.1, 1.2, H + 0.2);
  const eyes = (x: number, y: number, gap: number, r: number) => {
    for (const s of [-1, 1]) pen.disc(ink, x + s * gap, y, r, r * 1.3);
  };
  const smile = (x: number, y: number, r: number) => pen.arc(ink, 0.022, x, y, r, 0.15 * Math.PI, 0.85 * Math.PI);
  if (kind === 0) {
    // Jungle with a tiger who minds the door
    back(hue(150, 0.24, 0.2));
    for (const [x, y, a, r, t] of [[0.05, 0.3, 0.5, 0.42, 0.36], [0.95, 0.24, 2.7, 0.42, 0.5], [0.1, 0.85, 0.1, 0.4, 0.5], [0.95, 0.9, 3.3, 0.4, 0.36], [0, 1.45, -0.5, 0.4, 0.42], [1, 1.5, 3.7, 0.4, 0.56]] as const) {
      const leaf = hue(140, t, t + 0.1);
      const tip = polar(r * 1.4, a, x, y);
      const mid = polar(r * 0.7, a, x, y);
      pen.blob(leaf, [[x, y], polar(r * 0.36, a - 1.57, ...mid), tip, polar(r * 0.36, a + 1.57, ...mid)]);
      pen.line(lerpColor(leaf, white, 0.35), 0.016, [x, y], between([x, y], tip, 0.86));
    }
    for (const [x, y, c] of [[0.76, 0.5, 4], [0.22, 1.18, 300]] as const) {
      for (let i = 0; i < 5; i++) pen.disc(hue(c, 0.56, 0.8), ...polar(0.075, i * 1.257, x, y), 0.055);
      pen.disc(gold, x, y, 0.04);
    }
    pen.at(0.52, 1.5, 0.29, (p) => catHead(p, look, { base: hue(26, 0.62, 0.7), mark: ink, second: white, belly: white, eye: hue(70, 0.72, 0.9), kind: 'tabby' }, 'awake', hue(355, 0.68, 0.62)), 0, false, 0.07);
  } else if (kind === 1) {
    // A sea with a tide
    back(hue(195, 0.74, 0.84));
    pen.disc(gold, 0.72, 0.3, 0.13);
    pen.poly(hue(4, 0.5, 0.4), [[0.5, 0.42], [0.5, 0.78], [0.22, 0.78]]);
    pen.poly(cream, [[0.54, 0.5], [0.54, 0.78], [0.76, 0.78]]);
    pen.poly(hue(22, 0.36, 0.3), [[0.2, 0.83], [0.82, 0.83], [0.7, 0.96], [0.32, 0.96]]);
    for (let k = 0; k < 4; k++) pen.form(hue(206, 0.56 - k * 0.09, 0.62 - k * 0.12), (c) => {
      const y = 0.92 + k * 0.2;
      c.moveTo(-0.1, H + 0.1);
      c.lineTo(-0.1, y);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.05 + i * 0.3 - (k % 2) * 0.1, y - 0.14, 0.2 + i * 0.3 - (k % 2) * 0.1, y);
      c.lineTo(1.3, H + 0.1);
      c.closePath();
    });
    const fish = hue(20, 0.64, 0.9);
    pen.poly(fish, [[0.3, 1.66], [0.12, 1.56], [0.12, 1.78]]);
    pen.ball(fish, 0.45, 1.67, 0.19, 0.12);
    pen.disc(ink, 0.55, 1.64, 0.022);
  } else if (kind === 2) {
    // The monster that folds the towels
    back(hue(300, 0.26, 0.24));
    const fur = hue(170, 0.52, 0.7);
    for (let i = 0; i < 5; i++) pen.box(from([hue(4, 0.52, 0.4), white, gold, hue(208, 0.5, 0.55)], i), 0.1, 1.72 - i * 0.105, 0.46, 0.1, 0.04);
    for (const s of [-1, 1]) pen.poly(gold, [[0.52 + s * 0.14, 0.52], [0.52 + s * 0.28, 0.28], [0.52 + s * 0.27, 0.6]]);
    pen.blob(fur, [[0.52, 0.42], [0.8, 0.52], [0.88, 0.9], [0.96, 1.4], [0.9, 1.84], [0.6, 1.86], [0.56, 1.3], [0.2, 1.24], [0.14, 0.8], [0.24, 0.52]]);
    pen.ball(white, 0.51, 0.72, 0.13);
    pen.disc(ink, 0.5, 0.74, 0.055, 0.07);
    pen.arc(ink, 0.024, 0.5, 0.9, 0.12, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.facet(white, [0.44, 1], [0.5, 1.02], [0.47, 1.07]);
    pen.box(hue(4, 0.52, 0.4), 0.16, 1.1, 0.48, 0.13, 0.03);
    pen.flat(white, 0.16, 1.14, 0.48, 0.03);
    for (const x of [0.16, 0.66]) pen.ball(fur, x, 1.14, 0.075);
  } else if (kind === 3) {
    // Only a locker, and very lonely
    back(hue(210, 0.62, 0.62));
    pen.flat(hue(210, 0.52, 0.52), -0.1, 1.76, 1.2, 0.4);
    pen.line(line, 0.03, [0.5, 0.3], [0.5, 0.42]);
    pen.stroke(line, 0.03, (c) => {
      c.arc(0.44, 0.44, 0.06, 0, Math.PI);
    });
    pen.stroke(line, 0.024, (c) => {
      c.moveTo(0.5, 0.42);
      c.lineTo(0.78, 0.62);
      c.lineTo(0.22, 0.62);
      c.closePath();
    });
    eyes(0.5, 1.1, 0.13, 0.04);
    pen.arc(ink, 0.03, 0.5, 1.4, 0.13, 1.2 * Math.PI, 1.8 * Math.PI);
    pen.blob(hue(200, 0.8, 0.95), [[0.69, 1.18], [0.735, 1.29], [0.69, 1.33], [0.645, 1.29]], 0.012);
  } else if (kind === 4) {
    // Outer space and its only inhabitant
    back(hue(240, 0.16, 0.08));
    for (const [x, y] of [[0.14, 0.24], [0.84, 0.5], [0.24, 0.86], [0.86, 1.1], [0.14, 1.4], [0.6, 0.16]]) pen.facet(cream, ...Array.from({ length: 8 }, (_, k) => polar(k % 2 ? 0.015 : 0.045, k * 0.785, x, y)));
    pen.stroke(gold, 0.045, (c) => c.ellipse(0.52, 0.52, 0.36, 0.09, -0.3, 0, TAU));
    pen.ball(hue(4, 0.54, 0.6), 0.52, 0.52, 0.2);
    pen.stroke(gold, 0.045, (c) => c.ellipse(0.52, 0.52, 0.36, 0.09, -0.3, 0.1, Math.PI - 0.1));
    pen.ball(lerpColor(hue(210, 0.62, 0.5), ink, 0.1), 0.5, 2.1, 0.8, 0.42);
    const green = hue(100, 0.62, 0.8);
    for (const s of [-1, 1]) {
      pen.line(line, 0.03, [0.5 + s * 0.08, 1.3], [0.5 + s * 0.17, 1.12]);
      pen.ball(gold, 0.5 + s * 0.17, 1.1, 0.04);
      pen.limb(green, [[0.5 + s * 0.12, 1.6], [0.5 + s * 0.3, 1.5], [0.5 + s * 0.32, 1.34]], [0.04, 0.035, 0.035]);
    }
    pen.blob(green, [[0.5, 1.22], [0.72, 1.34], [0.66, 1.56], [0.66, 1.78], [0.34, 1.78], [0.34, 1.56], [0.28, 1.34]]);
    eyes(0.5, 1.4, 0.09, 0.035);
    smile(0.5, 1.46, 0.07);
  } else if (kind === 5) {
    // Winter
    back(hue(205, 0.6, 0.6));
    for (const [x, y, r] of [[0.8, 0.9, 0.24], [0.2, 0.8, 0.2]]) for (let i = 0; i < 3; i++) pen.poly(hue(165, 0.4 + i * 0.05, 0.36), [[x - r * (1 - i * 0.22), y - i * 0.17 + 0.2], [x, y - i * 0.17 - 0.12], [x + r * (1 - i * 0.22), y - i * 0.17 + 0.2]]);
    pen.blob(white, [[-0.2, 1.2], [0.3, 1.04], [0.7, 1.16], [1.2, 1.02], [1.2, 2.2], [-0.2, 2.2]]);
    for (let i = 0; i < 14; i++) pen.disc(white, (i * 0.383) % 1, (i * 0.271) % 1.1, 0.026);
    pen.ball(ink, 0.5, 1.5, 0.21, 0.28);
    pen.ball(ink, 0.5, 1.2, 0.17);
    pen.disc(white, 0.5, 1.56, 0.14, 0.2);
    pen.disc(white, 0.5, 1.23, 0.12, 0.1);
    eyes(0.5, 1.2, 0.055, 0.02);
    pen.poly(gold, [[0.45, 1.24], [0.55, 1.24], [0.5, 1.31]]);
    for (const s of [-1, 1]) pen.ball(gold, 0.5 + s * 0.09, 1.78, 0.08, 0.035);
    pen.limb(hue(4, 0.5, 0.5), [[0.34, 1.34], [0.5, 1.38], [0.66, 1.34], [0.72, 1.52]], [0.035, 0.035, 0.035, 0.04]);
  } else if (kind === 6) {
    // A dragon keeps the water warm
    back(hue(12, 0.3, 0.3));
    for (const [x, h] of [[0.14, 0.4], [0.36, 0.6], [0.62, 0.5], [0.86, 0.36]]) {
      pen.blob(hue(20, 0.62, 0.7), [[x - 0.13, H + 0.1], [x - 0.1, H - h * 0.5], [x, H - h], [x + 0.1, H - h * 0.5], [x + 0.13, H + 0.1]]);
      pen.blob(gold, [[x - 0.06, H + 0.1], [x, H - h * 0.55], [x + 0.06, H + 0.1]], 0);
    }
    const skin = hue(150, 0.44, 0.5);
    pen.limb(skin, [[0.8, 1.7], [0.84, 1.2], [0.3, 1.1], [0.26, 0.74], [0.5, 0.56]], [0.15, 0.17, 0.15, 0.12, 0.13]);
    for (const [x, y] of [[0.9, 1.02], [0.6, 0.98], [0.2, 0.9]]) pen.poly(gold, [[x - 0.07, y], [x + 0.02, y - 0.12], [x + 0.08, y + 0.02]]);
    pen.blob(skin, [[0.34, 0.4], [0.56, 0.36], [0.88, 0.5], [0.9, 0.66], [0.56, 0.74], [0.34, 0.66]]);
    for (const x of [0.38, 0.52]) pen.poly(cream, [[x, 0.42], [x - 0.05, 0.22], [x + 0.08, 0.38]]);
    pen.disc(ink, 0.58, 0.5, 0.035, 0.045);
    pen.disc(ink, 0.83, 0.55, 0.02);
    pen.curve(ink, 0.022, [[0.86, 0.64], [0.7, 0.66], [0.6, 0.62]]);
  } else if (kind === 7) {
    // A cat in a theatre box
    back(hue(4, 0.32, 0.3));
    for (const s of [-1, 1]) {
      const x = 0.5 + s * 0.42;
      pen.blob(hue(4, 0.48, 0.5), [[x - 0.24, -0.1], [x + 0.24, -0.1], [x + s * 0.02 + 0.08, 0.9], [x + 0.2, 1.7], [x - 0.2, 1.7], [x + s * 0.02 - 0.08, 0.9]]);
      pen.box(gold, x - 0.12, 0.86, 0.24, 0.07, 0.03);
    }
    pen.flat(hue(24, 0.42, 0.35), -0.1, 1.62, 1.2, 0.5);
    pen.disc(lerpColor(hue(24, 0.42, 0.35), white, 0.5), 0.5, 1.7, 0.36, 0.07);
    pen.at(0.5, 1.7, 0.86, (p) => cat(p, look, coat, 'sit', 'happy', hue(355, 0.68, 0.62)), 0, false, 0.02);
  } else if (kind === 8) {
    // A desert, very dry for a bath
    back(hue(30, 0.74, 0.84));
    pen.disc(hue(8, 0.58, 0.95), 0.72, 0.4, 0.17);
    pen.blob(hue(40, 0.72, 0.7), [[-0.2, 1.3], [0.4, 1.14], [1.2, 1.36], [1.2, 2.2], [-0.2, 2.2]]);
    const plant = hue(150, 0.44, 0.36);
    pen.limb(plant, [[0.42, 1.7], [0.42, 0.68]], [0.12, 0.11]);
    pen.limb(plant, [[0.44, 1.32], [0.74, 1.3], [0.76, 1]], [0.065, 0.065, 0.06]);
    pen.limb(plant, [[0.4, 1.12], [0.14, 1.1], [0.13, 0.86]], [0.06, 0.06, 0.055]);
    eyes(0.42, 0.88, 0.05, 0.022);
    smile(0.42, 0.93, 0.05);
    for (let i = 0; i < 5; i++) pen.disc(hue(345, 0.6, 0.9), ...polar(0.05, i * 1.257, 0.42, 0.58), 0.04);
  } else if (kind === 9) {
    // Three owls
    back(hue(250, 0.22, 0.14));
    pen.ball(lerpColor(gold, white, 0.4), 0.74, 0.3, 0.16);
    pen.limb(hue(22, 0.3, 0.32), [[-0.1, 1.78], [0.5, 1.7], [1.1, 1.76]], [0.05, 0.05, 0.05]);
    pen.limb(hue(22, 0.3, 0.32), [[-0.1, 1.02], [0.5, 1.06], [0.8, 0.98]], [0.045, 0.04, 0.02]);
    for (const [x, y, r, c] of [[0.32, 1.42, 0.22, 24], [0.75, 1.5, 0.17, 208], [0.36, 0.76, 0.2, 340]]) {
      const tone = hue(c, 0.5, 0.55 + (c % 3) * 0.12);
      pen.blob(tone, [[x - r, y - r * 1.3], [x, y - r], [x + r, y - r * 1.3], [x + r * 1.05, y + r * 0.6], [x, y + r * 1.3], [x - r * 1.05, y + r * 0.6]]);
      pen.disc(lerpColor(tone, white, 0.5), x, y + r * 0.5, r * 0.55, r * 0.6);
      for (const s of [-1, 1]) {
        pen.disc(cream, x + s * r * 0.42, y - r * 0.45, r * 0.38);
        pen.disc(ink, x + s * r * 0.36, y - r * 0.45, r * 0.18);
      }
      pen.poly(gold, [[x - r * 0.14, y - r * 0.24], [x + r * 0.14, y - r * 0.24], [x, y + r * 0.1]], 0.01);
    }
  } else if (kind === 10) {
    // A mouse family on four floors
    back(hue(34, 0.7, 0.76));
    for (let i = 0; i < 3; i++) {
      const y = 0.62 + i * 0.6;
      pen.flat(hue(from([4, 208, 150], i), 0.56, 0.6 - i * 0.12), -0.1, y - 0.58, 1.2, 0.58);
      pen.box(hue(24, 0.42, 0.36), -0.1, y, 1.2, 0.05);
      const [x, g] = [i % 2 ? 0.34 : 0.66, by3(i)];
      const fur = lerpColor(white, ink, g);
      pen.curve(hue(350, 0.66, 0.8), 0.022, [[x + 0.1, y - 0.03], [x + 0.24, y - 0.02], [x + 0.28, y - 0.14]]);
      pen.blob(fur, [[x, y - 0.3], [x + 0.13, y - 0.1], [x + 0.1, y], [x - 0.1, y], [x - 0.13, y - 0.1]]);
      for (const s of [-1, 1]) pen.ball(fur, x + s * 0.1, y - 0.4, 0.075);
      pen.ball(fur, x, y - 0.3, 0.115, 0.1);
      eyes(x, y - 0.31, 0.045, 0.014);
      pen.disc(hue(350, 0.6, 0.4), x, y - 0.26, 0.018);
      const o = 1 - x;
      if (i === 0) pen.box(hue(4, 0.46, 0.3), o - 0.18, y - 0.2, 0.36, 0.2, 0.05);
      else if (i === 1) {
        pen.line(line, 0.026, [o, y], [o, y - 0.36]);
        pen.poly(gold, [[o - 0.12, y - 0.3], [o + 0.12, y - 0.3], [o + 0.06, y - 0.46], [o - 0.06, y - 0.46]]);
      } else pen.poly(gold, [[o - 0.17, y], [o + 0.17, y], [o + 0.17, y - 0.2]]);
    }
  } else if (kind === 11) {
    // Mushrooms and a snail
    back(hue(170, 0.34, 0.3));
    pen.blob(hue(120, 0.44, 0.45), [[-0.2, 1.6], [0.5, 1.5], [1.2, 1.62], [1.2, 2.2], [-0.2, 2.2]]);
    for (const [x, y, r, c] of [[0.34, 0.72, 0.3, 4], [0.76, 1.16, 0.2, 28], [0.2, 1.38, 0.14, 300]]) {
      pen.limb(cream, [[x, 1.72], [x, y]], [r * 0.3, r * 0.2]);
      const cap = hue(c, 0.52, 0.6);
      pen.form(cap, (k) => {
        k.moveTo(x - r, y);
        k.bezierCurveTo(x - r, y - r * 1.3, x + r, y - r * 1.3, x + r, y);
        k.quadraticCurveTo(x, y + r * 0.24, x - r, y);
      });
      for (const [u, v] of [[-0.5, -0.3], [0.05, -0.66], [0.5, -0.24]]) pen.disc(white, x + u * r, y + v * r, r * 0.16);
    }
    pen.limb(hue(40, 0.7, 0.9), [[0.4, 1.76], [0.66, 1.76], [0.82, 1.6]], [0.03, 0.05, 0.04]);
    pen.ball(hue(16, 0.5, 0.6), 0.56, 1.62, 0.13);
    pen.arc(line, 0.022, 0.56, 1.62, 0.07, 0, 4.6);
    for (const x of [0.8, 0.88]) pen.line(hue(40, 0.7, 0.9), 0.02, [0.83, 1.58], [x, 1.48]);
  } else if (kind === 12) {
    // An octopus with very many towels
    back(hue(212, 0.28, 0.24));
    for (const [x, y] of [[0.16, 0.3], [0.86, 0.5], [0.8, 0.2]]) pen.arc(hue(195, 0.7, 0.7), 0.02, x, y, 0.05, 0, TAU);
    const skin = hue(340, 0.6, 0.72);
    for (const [i, pts] of ([[[0.36, 1], [0.08, 1.1], [0.14, 1.5]], [[0.44, 1.05], [0.3, 1.4], [0.4, 1.76]], [[0.56, 1.05], [0.7, 1.4], [0.62, 1.76]], [[0.64, 1], [0.94, 1.1], [0.86, 1.5]]] as Dot[][]).entries()) {
      pen.limb(skin, pts, [0.09, 0.075, 0.045]);
      const [x, y] = pts[2];
      pen.box(from([gold, white, hue(4, 0.5, 0.4), hue(158, 0.5, 0.6)], i), x - 0.1, y - 0.04, 0.2, 0.18, 0.02);
    }
    pen.blob(skin, [[0.5, 0.36], [0.82, 0.56], [0.76, 0.92], [0.6, 1.1], [0.4, 1.1], [0.24, 0.92], [0.18, 0.56]]);
    eyes(0.5, 0.82, 0.13, 0.04);
    smile(0.5, 0.88, 0.09);
  } else {
    // Somebody very large lives here, with one eye
    back(hue(260, 0.4, 0.42));
    for (let i = 0; i < 26; i++) {
      const [x, y] = [(i % 4) * 0.3 + (Math.floor(i / 4) % 2) * 0.15, Math.floor(i / 4) * 0.3 + 0.1];
      pen.limb(hue(260, 0.5, 0.54), [[x, y], [x - 0.02, y + 0.14]], [0.03, 0.008], 0);
    }
    pen.ball(cream, 0.5, 0.84, 0.32, 0.28);
    pen.ball(hue(158, 0.46, 0.5), 0.46, 0.86, 0.17);
    pen.disc(ink, 0.45, 0.86, 0.09);
    pen.disc(white, 0.41, 0.8, 0.035);
    pen.form(hue(260, 0.3, 0.3), (c) => {
      c.moveTo(0.14, 0.76);
      c.quadraticCurveTo(0.5, 0.42, 0.86, 0.76);
      c.quadraticCurveTo(0.5, 0.6, 0.14, 0.76);
    });
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.ball(hue(260, 0.5, 0.54), 0.5 + s * (0.44 - k * 0.02), 1.42 + k * 0.12, 0.1, 0.055);
  }
}
const by3 = (i: number) => [0.42, 0.2, 0.6][i];

// scheme-mode: semantic — bg tints the tiles, foregrounds for doors, worlds and towels
export const lockerRoomCreatures: PatternGenerator = {
  name: 'locker-room-creatures',
  displayName: 'Locker Room Creatures',
  description:
    'Behind every locker door lives something that nobody has ever reported: a jungle, a small sea with a tide, a monster that folds the towels, an eye. One locker is only a locker and very lonely, and the swimmers look the other way.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lockerSize = getParam(options, paramDefs, 'lockerSize');
    const openShare = getParam(options, paramDefs, 'openShare');
    const dwellers = Math.round(getParam(options, paramDefs, 'dwellers'));

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const paint = paintOf(look);
    const { by, hue, line, white, cream } = paint;
    const coats = coatsOf(look, paint);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 84) * lockerSize;
    const [slideX, slideY, firstDoor, firstWorld, firstGuest] = rolls(forkRand(rand), 5);
    const lockerAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, high, down] = [0.62, 1.16, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, 0.52 + (slideY - 0.5) * 0.36];

    const doors = single
      ? [by(0.7), by(0.4), by(0.85), by(0.55), by(0.28)]
      : [hue(4, 0.5), hue(208, 0.42), hue(44, 0.7), hue(158, 0.46), hue(300, 0.44), hue(20, 0.68)];
    const metal = lerpColor(ink, look.pale, night ? 0.34 : 0.46);
    const tile = night ? lerpColor(bg, hue(200, 0.5, 0.5), 0.34) : lerpColor(bg, hue(195, 0.78, 0.8), 0.5);
    const cols = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY; row++) {
      // y is the foot of the lockers
      const y = row * down + offY;
      const top = y - high;
      // ── Tiled floor ─────────
      pen.flat(tile, -halfX - 0.1, y - 0.02, halfX * 2 + 0.2, down - high + 0.04);
      const grout = lerpColor(tile, night ? cream : line, 0.16);
      for (let i = 0; i < 3; i++) {
        pen.line(grout, 0.01, [-halfX - 0.1, y + 0.12 + i * 0.16], [halfX + 0.1, y + 0.12 + i * 0.16]);
        for (let k = cols[0] * 2; k <= cols[1] * 2; k++) pen.line(grout, 0.01, [offX + (k + (i % 2) * 0.5) * 0.31, y + 0.12 + i * 0.16], [offX + (k + (i % 2) * 0.5) * 0.31, y + 0.28 + i * 0.16]);
      }
      pen.flat(withAlpha(line, 0.24), -halfX - 0.1, y, halfX * 2 + 0.2, 0.07);
      pen.flat(metal, -halfX - 0.1, top - 0.05, halfX * 2 + 0.2, high + 0.07);
      pen.line(line, 0.014, [-halfX - 0.1, top - 0.05], [halfX + 0.1, top - 0.05]);
      pen.line(line, 0.014, [-halfX - 0.1, y + 0.02], [halfX + 0.1, y + 0.02]);

      // Open in pairs of seats, so that no open door covers another open locker
      const isOpen = (col: number) => {
        const [roll] = rolls(lockerAt(row, col), 1);
        return wrap(col + row, 2) === 0 ? roll < openShare * 1.25 : roll < (openShare - 0.35) * 0.5;
      };
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(lockerAt(row, col), 5);
        const x = col * across + offX;
        const color = from(doors, col * 2 + row * 3 + Math.floor(own[1] * 2) + Math.floor(firstDoor * 6));
        const dark = lerpColor(color, line, 0.4);
        const w = across - 0.05;
        const vent = wrap(col + row, 3);
        const lock = (p: Pen, u: number, v: number) => {
          p.ball(cream, u, v, 0.055, 0.055, 0, 0.012);
          p.arc(line, 0.012, u, v, 0.032, own[2] * 6, own[2] * 6 + 4.4);
          p.disc(line, u, v, 0.012);
        };
        if (!isOpen(col)) {
          pen.box(color, x + 0.025, top, w, high, 0.02);
          pen.flat(lerpColor(color, white, 0.2), x + 0.05, top + 0.03, w - 0.05, 0.024, 0.01);
          pen.stroke(dark, 0.01, (c) => c.roundRect(x + 0.06, top + 0.08, w - 0.07, high - 0.14, 0.02));
          for (const base of [top + 0.16, y - 0.3]) for (let i = 0; i < 4; i++) {
            if (vent === 0) pen.box(dark, x + 0.15, base + i * 0.045, w - 0.25, 0.022, 0.011, 0);
            else if (vent === 1) for (let k = 0; k < 5; k++) pen.disc(dark, x + 0.15 + k * 0.08, base + i * 0.05, 0.015);
            else pen.line(dark, 0.02, [x + 0.16, base + i * 0.05], [x + across / 2 + 0.0, base + 0.03 + i * 0.05], [x + across - 0.16, base + i * 0.05]);
          }
          lock(pen, x + w - 0.045, y - high * 0.5);
          // Numbers would be letters, so a coloured plate tells them apart
          pen.box(cream, x + across / 2 - 0.07, top + 0.42, 0.14, 0.09, 0.02, 0.008);
          const sign = distinct(cream, [from(doors, col + 2), ink], 90);
          if (vent === 0) pen.disc(sign, x + across / 2, top + 0.465, 0.026);
          else if (vent === 1) pen.facet(sign, [x + across / 2 - 0.032, top + 0.49], [x + across / 2, top + 0.436], [x + across / 2 + 0.032, top + 0.49]);
          else for (const u of [-0.022, 0.022]) pen.disc(sign, x + across / 2 + u, top + 0.465, 0.015);
        } else {
          const kind = Math.floor((wrap(col * 4 + row * 9 + Math.floor(firstWorld * 14), 14) * dwellers) / 14);
          pen.box(ink, x + 0.025, top, w, high, 0.02);
          pen.clip((c) => c.roundRect(x + 0.035, top + 0.01, w - 0.02, high - 0.02, 0.015), () => {
            pen.at(x + 0.025, top, w, (p) => world(p, kind, { look, hue, line, white, cream, coat: from(coats, col + row * 3) }), 0, false, 0.018);
            // The frame throws a flat shadow into the world
            pen.facet(withAlpha(ink, 0.3), [x, top], [x + 0.1, top + 0.08], [x + 0.1, y], [x, y]);
            pen.facet(withAlpha(ink, 0.3), [x, top], [x + across, top], [x + across, top + 0.08], [x + 0.1, top + 0.08]);
          });
        }
      }
      // The open doors swing out over the closed neighbour
      for (let col = cols[0]; col <= cols[1]; col++) {
        if (!isOpen(col)) continue;
        const own = rolls(lockerAt(row, col), 5);
        const x = col * across + offX + 0.025;
        const color = from(doors, col * 2 + row * 3 + Math.floor(own[1] * 2) + Math.floor(firstDoor * 6));
        const inner = lerpColor(color, line, 0.2);
        const reach = 0.24;
        pen.facet(withAlpha(line, 0.3), [x, top], [x - reach - 0.08, top + 0.09], [x - reach - 0.08, y], [x, y]);
        pen.poly(inner, [[x, top], [x - reach, top - 0.07], [x - reach, y + 0.09], [x, y]]);
        const at = (u: number, v: number): Dot => [x - reach * u, mix(top - 0.07 * u, y + 0.09 * u, v)];
        for (const v of [0.12, 0.17, 0.22, 0.78, 0.83, 0.88]) pen.line(lerpColor(inner, line, 0.45), 0.02, at(0.25, v), at(0.75, v));
        // Something always hangs on the door
        if (own[3] < 0.35) pen.poly(cream, [at(0.2, 0.32), at(0.8, 0.32), at(0.8, 0.46), at(0.2, 0.46)], 0.008);
        else if (own[3] < 0.7) {
          const towel = from([white, cream, hue(4, 0.5, 0.3)], col);
          pen.poly(towel, [at(0.15, 0.36), at(0.85, 0.36), at(0.85, 0.66), at(0.15, 0.66)]);
          for (const v of [0.56, 0.61]) pen.line(distinct(towel, [hue(208, 0.42, 0.4), ink], 90), 0.016, at(0.15, v), at(0.85, v));
        } else pen.ball(cream, ...at(0.5, 0.4), 0.05, 0.075);
        pen.line(lerpColor(color, white, 0.35), 0.018, at(1, 0), at(1, 1));
      }

      // ── Benches and swimmers who saw nothing ─────────
      const bench = y + 0.24;
      for (let place = Math.floor(cols[0] / 2) - 1; place * 2 <= cols[1]; place++) {
        const own = rolls(guestAt(row, place), 6);
        const x = offX + (place * 2 + wrap(row, 2) + 1) * across + (own[0] - 0.5) * 0.1;
        const kind = wrap(place * 2 + row * 3 + Math.floor(firstGuest * 5), 5);
        const wear = wearOf(look, guestAt(row, place, 1), tile, [hue(4, 0.52, 0.3), hue(208, 0.44, 0.5), hue(44, 0.7, 0.8), hue(158, 0.46, 0.4)]);
        const wrapTowel = distinct(wear.skin, [from([white, hue(170, 0.6, 0.7), hue(44, 0.76, 0.9), hue(4, 0.56, 0.4)], place + row), white, ink], 85);
        // Everybody wears a striped bathing suit and a towel round the hips
        const swimmer: Wear = { ...wear, top: distinct(wear.skin, [wear.top, ink], 95), low: wrapTowel, trim: distinct(wrapTowel, [hue(208, 0.4, 0.3), hue(4, 0.5, 0.5), ink], 90), legs: 'skirt', cloth: 1, sleeve: 0.45, shoe: hue(200, 0.5, 0.5), hat: from(['cap', 'none', 'band', 'none'] as const, place) };
        const flip = own[1] < 0.5;
        const size = 0.86;
        if (kind === 0) {
          pen.disc(withAlpha(line, 0.18), x, bench + 0.1, 0.16, 0.03);
          pen.at(x, bench + 0.1, size, (p) => drawPerson(p, swimmer, { ...STANCES.walk, mood: 'puff', nod: -0.12 }), 0, flip);
        } else if (kind === 1) {
          pen.box(hue(30, 0.6, 0.7), x - 0.34, bench - 0.06, 0.68, 0.06, 0.02);
          for (const s of [-1, 1]) pen.box(metal, x + s * 0.26 - 0.02, bench, 0.04, 0.14, 0.005);
          pen.at(x, bench - 0.06, size, (p) => drawPerson(p, swimmer, { ...STANCES.seat, mood: 'shut' }, { held: [null, (h) => {
            // A newspaper is a good wall
            h.box(white, -0.1, -0.16, 0.2, 0.26, 0.01);
            for (const v of [-0.1, -0.05, 0, 0.05]) h.line(line, 0.012, [-0.07, v], [0.07, v]);
          }] }), 0, flip);
        } else if (kind === 2) {
          // Swimming ring
          const ring = hue(4, 0.54, 0.4);
          pen.disc(withAlpha(line, 0.18), x, bench + 0.1, 0.16, 0.03);
          pen.at(x, bench + 0.1, size * 0.8, (p) => {
            drawPerson(p, { ...swimmer, child: true, style: swimmer.style === 6 ? 0 : swimmer.style }, { ...STANCES.stand, hands: [[-0.26, -0.5], [0.26, -0.5]], mood: 'open' });
            p.ball(ring, 0, -0.48, 0.23, 0.09);
            for (const a of [-0.17, -0.06, 0.06, 0.17]) p.disc(white, a, -0.45, 0.03, 0.04);
          });
        } else if (kind === 3) {
          pen.disc(withAlpha(line, 0.18), x, bench + 0.1, 0.16, 0.03);
          pen.at(x, bench + 0.1, size, (p) => drawPerson(p, swimmer, { ...STANCES.stand, hands: [[-0.1, -0.95], [0.1, -0.95]], arms: [-1, 1], mood: 'shut' }));
        } else {
          pen.at(x, bench + 0.1, 0.5, (p) => cat(p, look, from(coats, place * 3 + row), own[2] < 0.5 ? 'sit' : 'walk', 'awake', hue(355, 0.68, 0.62)), 0, flip, 0.024);
          for (let i = 0; i < 3; i++) pen.disc(withAlpha(white, 0.8), x + (flip ? 0.36 : -0.36) + i * 0.1 * (flip ? 1 : -1), bench + 0.1 + (i % 2) * 0.05, 0.034, 0.018);
        }
      }
    }
    ctx.restore();
  },
};
