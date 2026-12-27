import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'waveSize', label: 'Wave Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coatTones', label: 'Coat Tones', min: 1, max: 5, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'boats', label: 'Boats', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Scene ─────────

/** Named tones made from the palette. With a single colour they differ by brightness only. */
function tonesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, alone: number) => (single ? by(alone) : near(look, hue, level));
  return {
    by,
    tone,
    line: lerpColor(ink, near(look, 20, 0.2), 0.3),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    cream: lerpColor(pale, tone(40, 0.86, 0.9), 0.4),
    red: tone(6, 0.46, 0.42),
    gold: tone(44, 0.68, 0.8),
    blue: tone(212, 0.36, 0.26),
    sky: tone(200, 0.68, 0.72),
    green: tone(156, 0.44, 0.5),
    violet: tone(300, 0.42, 0.36),
    orange: tone(20, 0.6, 0.64),
    brown: tone(22, 0.32, 0.3),
    grey: lerpColor(ink, pale, 0.55),
  };
}

/** Moves the origin to the middle of the picture. The pattern restores the canvas at the end. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim: number) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Folk ─────────

type Stance = 'stand' | 'wave' | 'carry' | 'cheer' | 'point' | 'walk' | 'run' | 'hold' | 'sit' | 'think';
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.135, -0.42], [0.135, -0.42]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0 },
  wave: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.135, -0.42], [0.24, -1.02]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0, arms: [1, 1] },
  carry: { hip: [0, -0.475], neck: [0.02, -0.78], hands: [[0.22, -0.6], [0.24, -0.62]], feet: [[-0.1, -0.03], [0.1, -0.03]] },
  cheer: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.09, -0.03], [0.09, -0.03]], face: 0, arms: [-1, 1], mood: 'laugh' },
  point: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.1, -0.44], [0.31, -0.84]], feet: [[-0.08, -0.03], [0.08, -0.03]], mood: 'open' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.17, -0.54], [-0.13, -0.5]], feet: [[-0.16, -0.05], [0.16, -0.03]] },
  run: { hip: [0, -0.47], neck: [0.07, -0.77], hands: [[0.27, -0.66], [-0.16, -0.58]], feet: [[-0.27, -0.2], [0.2, -0.05]], mood: 'laugh' },
  hold: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.12, -0.58], [0.12, -0.58]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0, arms: [1, -1] },
  sit: { hip: [-0.06, -0.12], neck: [-0.03, -0.44], hands: [[0.14, -0.22], [0.17, -0.24]], feet: [[0.32, -0.03], [0.38, -0.03]] },
  think: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.09, -0.74]], feet: [[-0.07, -0.03], [0.07, -0.03]], nod: 0.12, mood: 'shut' },
};

interface FolkOptions {
  wear?: Partial<Wear>;
  pose?: Partial<Pose>;
  extra?: Extras;
  mirror?: boolean;
  colors?: readonly string[];
  /** Keep the feet clean of a shadow */
  floating?: boolean;
}
/** One person, `size` tall, with the feet at (x, y) */
function folk(pen: Pen, rand: Rand, behind: string, x: number, y: number, size: number, stance: Stance, { wear, pose, extra, mirror = false, colors, floating = false }: FolkOptions = {}) {
  const { look } = pen;
  const clothes = { ...wearOf(look, rand, behind, colors), ...wear };
  if (!floating) pen.disc(withAlpha(look.ink, 0.18), x, y, size * 0.2, size * 0.035);
  pen.at(x, y, size, (p) => drawPerson(p, clothes, { ...STANCES[stance], ...pose }, extra), 0, mirror, 0.021);
}

// ── Waves that are dogs ─────────

interface Water {
  sea: string;
  deepSea: string;
  shine: string;
  foam: string;
  nose: string;
}
type Trick = 'fetch' | 'play' | 'shake' | 'sit' | 'howl' | 'lick';

/** Round lumps of foam along a line */
function foamLine(pen: Pen, color: string, spots: readonly (readonly [number, number, number])[]) {
  for (const [x, y, r] of spots) pen.ball(color, x, y, r);
  for (const [x, y, r] of spots) pen.disc(color, x, y, r * 0.92);
}

/** A dog's head of water, looking to the right, about one unit from the neck to the nose */
function waveHead(pen: Pen, { sea, shine, foam, nose }: Water, trick: Trick, ear: number) {
  const { look } = pen;
  const eye = distinct(sea, [look.ink, look.pale], 90);
  const open = trick === 'fetch' || trick === 'howl' || trick === 'lick';
  // The far ear, the jaw, then the head with its long nose
  pen.limb(deep(look, foam, 0.14), [[-0.1, -0.3], [-0.24, -0.5], [-0.42, -0.42]], [0.09, 0.12, 0.05]);
  if (open) {
    pen.blob(deep(look, sea, 0.24), [[0, 0.06], [0.3, 0.08], [0.56, 0.24], [0.5, 0.36], [0.22, 0.33], [-0.02, 0.24]]);
    if (trick !== 'fetch') pen.limb(look.single ? foam : near(look, 355, 0.6), [[0.2, 0.14], [0.46, 0.24], trick === 'lick' ? [0.66, 0.46] : [0.56, 0.24]], [0.07, 0.07, 0.055]);
  }
  pen.blob(sea, [[-0.32, -0.06], [-0.18, -0.34], [0.1, -0.36], [0.26, -0.2], [0.56, -0.14], [0.68, -0.02], [0.6, 0.12], [0.3, 0.16], [0.08, 0.26], [-0.24, 0.24]]);
  pen.curve(shine, 0.05, [[-0.12, -0.24], [0.06, -0.27], [0.2, -0.16]]);
  // The end of the nose is foam, with a small smile below it
  pen.blob(foam, [[0.44, -0.12], [0.64, -0.06], [0.63, 0.08], [0.46, 0.13], [0.38, 0]], 0);
  if (!open) pen.curve(eye, 0.035, [[0.6, 0.09], [0.42, 0.13], [0.3, 0.07]]);
  pen.ball(nose, 0.67, -0.07, 0.085, 0.07);
  if (trick === 'sit' || trick === 'howl' || trick === 'shake') pen.arc(eye, 0.045, 0.16, -0.08, 0.07, Math.PI * 1.05, Math.PI * 1.95);
  else {
    pen.disc(eye, 0.17, -0.1, 0.048, 0.062);
    pen.disc(distinct(eye, [look.pale, look.ink], 90), 0.185, -0.125, 0.017);
  }
  // The near ear is a crest that hangs over
  pen.blob(foam, [[-0.06, -0.34], [-0.24, -0.4], [-0.4 - ear * 0.1, -0.2 - ear * 0.24], [-0.42 - ear * 0.16, 0.06 - ear * 0.36], [-0.28 - ear * 0.06, 0.14 - ear * 0.3], [-0.16, -0.06]]);
  pen.curve(deep(look, foam, 0.24), 0.03, [[-0.16, -0.24], [-0.28 - ear * 0.1, -0.14 - ear * 0.2], [-0.32 - ear * 0.12, 0.02 - ear * 0.3]]);
}

/** The whole wave: a curl with a head, two paws and a tail of foam. It leaves the water at y = 0 and is about one unit high. */
function waveDog(pen: Pen, water: Water, trick: Trick, ear: number, carries: (pen: Pen) => void) {
  const { look } = pen;
  const { sea, deepSea, shine, foam } = water;
  const tail: Dot[] = trick === 'sit' ? [[-0.6, 0], [-0.78, -0.2], [-0.7, -0.36]] : [[-0.62, -0.06], [-0.84, -0.34], [-0.72, -0.62], [-0.56, -0.6]];
  pen.limb(sea, tail, tail.length > 3 ? [0.13, 0.1, 0.08, 0.05] : [0.12, 0.09, 0.05]);
  const [tx, ty] = tail[tail.length - 1];
  foamLine(pen, foam, [[tx - 0.05, ty + 0.05, 0.07], [tx + 0.07, ty + 0.03, 0.065], [tx + 0.01, ty - 0.05, 0.08]]);
  const head: Dot = trick === 'play' ? [0.4, -0.42] : trick === 'howl' ? [0.22, -0.98] : trick === 'sit' ? [0.2, -0.9] : [0.3, -0.82];
  const body: Dot[] = trick === 'play'
    ? [[-0.78, 0.12], [-0.72, -0.36], [-0.5, -0.64], [-0.2, -0.6], [0.06, -0.44], [0.42, -0.44], [0.52, -0.16], [0.6, 0.12]]
    : [[-0.82, 0.12], [-0.68, -0.2], [-0.42, -0.44], [-0.16, -0.66], [head[0] - 0.26, head[1] - 0.16], [head[0] + 0.08, head[1]], [0.3, -0.46], [0.36, -0.2], [0.6, 0.12]];
  const trace = (c: Ctx) => traceSmooth(c, body);
  pen.form(sea, trace);
  // Lines of the water along the back
  pen.clip(trace, () => {
    pen.blob(deepSea, [[0.7, 0.2], [0.3, -0.24], [0.02, -0.3], [-0.24, -0.1], [-0.3, 0.2]], 0);
    for (const k of [0, 1, 2]) pen.curve(k === 1 ? foam : shine, 0.04, body.slice(0, trick === 'play' ? 6 : 6).map(([x, y]): Dot => [x + 0.1 + k * 0.095, y + 0.08 + k * 0.07]));
  });
  // Paws with toes of foam
  const paws: readonly (readonly Dot[])[] = trick === 'play'
    ? [[[0.3, -0.12], [0.6, -0.02], [0.82, -0.03]], [[0.16, -0.06], [0.44, 0.05], [0.66, 0.05]]]
    : trick === 'sit' ? [[[0.2, -0.36], [0.28, -0.16], [0.3, 0]], [[0.04, -0.34], [0.08, -0.14], [0.09, 0.02]]]
      : [[[0.26, -0.4], [0.52, -0.42], [0.62, -0.28]], [[0.12, -0.32], [0.36, -0.22], [0.5, -0.06]]];
  for (const [i, paw] of paws.entries()) {
    pen.limb(i ? sea : deep(look, sea, 0.16), paw, [0.12, 0.1, 0.08]);
    const [px, py] = paw[2];
    foamLine(pen, foam, [[px - 0.06, py + 0.04, 0.06], [px + 0.07, py + 0.02, 0.06], [px + 0.01, py + 0.045, 0.066]]);
  }
  // A mane of foam behind the ears
  if (trick !== 'play') foamLine(pen, foam, [[head[0] - 0.42, head[1] + 0.12, 0.085], [head[0] - 0.34, head[1] - 0.06, 0.095], [head[0] - 0.5, head[1] + 0.3, 0.075]]);
  else foamLine(pen, foam, [[-0.56, -0.62, 0.08], [-0.4, -0.67, 0.085], [-0.68, -0.5, 0.075]]);
  pen.at(head[0], head[1], 0.72, (p) => {
    waveHead(p, water, trick, ear);
    carries(p);
  }, trick === 'howl' ? -0.62 : trick === 'play' ? 0.06 : trick === 'sit' ? -0.1 : 0.02, false, 0.03);
}

// ── Boats ─────────

interface Craft {
  hull: string;
  band: string;
  sail: string;
  mark: string;
}
/** One unit long with the water line at y = 0 */
function boat(pen: Pen, kind: number, { hull, band, sail, mark }: Craft) {
  const { look } = pen;
  const mast = lerpColor(look.ink, look.pale, 0.2);
  if (kind === 0) {
    pen.line(mast, 0.035, [0, -0.1], [0, -0.92]);
    pen.poly(sail, [[0.04, -0.9], [0.42, -0.24], [0.04, -0.24]]);
    pen.poly(mark, [[-0.04, -0.8], [-0.32, -0.24], [-0.04, -0.24]]);
  } else if (kind === 1) {
    pen.box(sail, -0.26, -0.42, 0.4, 0.28, 0.02);
    for (const x of [-0.19, -0.03]) pen.box(mark, x, -0.35, 0.1, 0.1, 0.02);
    pen.box(band, 0.2, -0.56, 0.12, 0.4, 0.01);
    pen.flat(sail, 0.2, -0.5, 0.12, 0.08);
  } else if (kind === 2) {
    pen.line(mast, 0.035, [-0.02, -0.1], [-0.02, -0.86]);
    pen.box(sail, -0.3, -0.8, 0.56, 0.5, [0.02, 0.02, 0.12, 0.12]);
    for (const x of [-0.2, 0, 0.17]) pen.flat(mark, x - 0.04, -0.79, 0.08, 0.48);
  } else pen.box(sail, -0.2, -0.3, 0.34, 0.14, 0.03);
  pen.form(hull, (c) => {
    c.moveTo(-0.5, -0.2);
    c.lineTo(0.52, -0.2);
    c.quadraticCurveTo(0.44, 0.08, 0.28, 0.1);
    c.lineTo(-0.34, 0.1);
    c.quadraticCurveTo(-0.46, 0.06, -0.5, -0.2);
  });
  pen.limb(band, [[-0.48, -0.19], [0.5, -0.19]], [0.032, 0.032]);
}

function anchor(pen: Pen, steel: string) {
  pen.stroke(steel, 0.12, (c) => {
    c.moveTo(0, -0.62);
    c.lineTo(0, 0.56);
    c.moveTo(-0.5, 0.18);
    c.quadraticCurveTo(-0.36, 0.6, 0, 0.6);
    c.quadraticCurveTo(0.36, 0.6, 0.5, 0.18);
    c.moveTo(0.14, -0.78);
    c.arc(0, -0.78, 0.14, 0, TAU);
  });
  for (const s of [-1, 1]) pen.facet(steel, [s * 0.5, 0.02], [s * 0.66, 0.3], [s * 0.36, 0.26]);
}

function gull(pen: Pen, body: string, wing: string, beak: string) {
  const { look } = pen;
  pen.blob(wing, [[-0.1, -0.06], [-0.3, -0.5], [-0.7, -0.74], [-0.58, -0.36], [-0.34, 0.02]]);
  pen.blob(body, [[-0.62, 0.06], [-0.2, -0.12], [0.2, -0.2], [0.44, -0.24], [0.5, -0.08], [0.3, 0.12], [-0.1, 0.18]]);
  pen.poly(beak, [[0.48, -0.2], [0.72, -0.1], [0.47, -0.08]]);
  pen.disc(look.ink, 0.38, -0.16, 0.036);
  pen.blob(wing, [[0.04, -0.06], [0.1, -0.5], [-0.1, -0.86], [-0.24, -0.5], [-0.26, 0]]);
}

// scheme-mode: semantic — bg tints the evening sky, foregrounds for the sea, boats and coats
export const harbourWaveDogs: PatternGenerator = {
  name: 'harbour-wave-dogs',
  displayName: 'Harbour Wave Dogs',
  description:
    'The waves in this harbour are dogs, and they want to play. One brings a boat back, one shakes itself and the pier is wet, a gull throws the anchor again, and only when the captain says sit is the sea calm.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const waveSize = getParam(options, paramDefs, 'waveSize');
    const tones = Math.round(getParam(options, paramDefs, 'coatTones'));
    const boats = getParam(options, paramDefs, 'boats');

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { line, white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 88);
    const [slideX, slideY, firstSea, firstTrick, firstBoat] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.013);
    const [across, down] = [1.72, 1.1];
    const [offX, offY] = [slideX * across, slideY * down];

    const foam = lerpColor(white, t.tone(200, 0.8, 0.9), single ? 0.4 : 0.12);
    const seas = single ? [by(0.3), by(0.52), by(0.2), by(0.42), by(0.62)] : [t.tone(212, 0.36, 0), t.tone(190, 0.5, 0), t.tone(228, 0.3, 0), t.tone(168, 0.42, 0), t.tone(204, 0.6, 0)];
    const waterOf = (i: number): Water => {
      const sea = seas[wrap(wrap(i, tones) + Math.floor(firstSea * 5), 5)];
      return { sea, deepSea: deep(look, sea, 0.26), shine: light(look, sea, 0.36), foam, nose: distinct(sea, [ink, line], 60) };
    };
    const base = single ? by(night ? 0.12 : 0.76) : night ? near(look, 215, 0.2) : near(look, 200, 0.72);
    const crafts: readonly Craft[] = [
      { hull: t.red, band: cream, sail: white, mark: t.red },
      { hull: t.gold, band: t.brown, sail: t.red, mark: white },
      { hull: white, band: t.red, sail: t.gold, mark: t.blue },
      { hull: t.orange, band: white, sail: cream, mark: t.green },
      { hull: t.violet, band: t.gold, sail: white, mark: t.violet },
    ];
    const cloths = single ? [by(0.95), by(0.08), by(0.6)] : [t.gold, t.red, white, t.orange, t.violet];
    const tricks: readonly Trick[] = ['fetch', 'play', 'shake', 'howl', 'fetch', 'lick'];

    pen.flat(base, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const scallop = 0.215;
    const count = Math.ceil(halfX / (scallop * 2)) + 2;
    const pierEvery = 4;
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + 1.2; row++) {
      const level = row * down + offY + down * 0.5;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const pier = wrap(row, pierEvery) === 0;
      const first = Math.floor((-halfX - shift) / across) - 1;
      const last = Math.ceil((halfX - shift) / across) + 1;
      const here = waterOf(row * 2);
      const band = lerpColor(here.sea, base, 0.35);

      for (let col = first; col <= last; col++) {
        const own = rolls(cellAt(row, col), 9);
        const place = col * 2 + row * 3;
        const x = shift + col * across;
        const water = waterOf(place);
        const craft = crafts[wrap(place + Math.floor(firstBoat * 5), 5)];
        const kind = wrap(place + Math.floor(firstBoat * 4), 4);
        const trick = tricks[wrap(col + row * 2 + Math.floor(firstTrick * 6), 6)];
        const captain = pier && wrap(col, 2) === 0;
        const flip = captain ? false : own[0] < 0.42;
        const s = 0.86 * waveSize;

        if (pier) {
          // ── The pier behind the waves ─────────
          const wood = t.tone(26, 0.46, 0.5);
          const [px, py] = [x + across * 0.5, level - 0.42];
          for (const dx of [-0.3, 0.3]) pen.box(deep(look, wood, 0.24), px + dx - 0.045, py, 0.09, 0.72, 0.01);
          pen.box(wood, px - 0.42, py - 0.07, 0.84, 0.1, 0.01);
          for (let i = 1; i < 6; i++) pen.line(deep(look, wood, 0.4), 0.012, [px - 0.42 + i * 0.14, py - 0.06], [px - 0.42 + i * 0.14, py + 0.02]);
          const post = distinct(base, [lerpColor(ink, t.green, 0.2), cream], 80);
          pen.limb(post, [[px + 0.36, py - 0.06], [px + 0.36, py - 0.62]], [0.02, 0.014]);
          pen.ball(lerpColor(white, t.gold, 0.45), px + 0.36, py - 0.68, 0.07);
          pen.poly(post, [[px + 0.27, py - 0.73], [px + 0.45, py - 0.73], [px + 0.36, py - 0.81]]);
          if (captain) {
            // Sit, says the captain, and it is calm
            folk(pen, folkAt(row, col), base, px - 0.12, py - 0.06, 0.66, 'point', {
              mirror: true, colors: cloths,
              wear: { hat: 'cap', hatColor: white, top: lerpColor(ink, t.blue, 0.5), trim: t.gold, cloth: 0, low: white, legs: 'trousers', style: 6, sleeve: 0.95 },
            });
          } else {
            // The pier is wet, and so are its visitors
            folk(pen, folkAt(row, col), base, px - 0.18, py - 0.06, 0.6, 'cheer', { colors: cloths });
            folk(pen, folkAt(row, col, 1), base, px + 0.14, py - 0.06, 0.46, 'think', { colors: cloths, wear: { child: true } });
            for (let i = 0; i < 7; i++) pen.disc(foam, px - 0.4 + i * 0.13, py - 0.3 - ((i * 5) % 7) * 0.08, 0.016, 0.026, 0.4);
          }
        } else if (own[1] <= boats) {
          // ── A boat that hopes to stay where it is ─────────
          pen.at(x + across * 0.52, level + 0.02, 0.6, (p) => boat(p, kind, craft), (own[2] - 0.5) * 0.36, own[3] < 0.5, 0.024);
        } else pen.at(x + across * 0.5, level - 0.1, 0.12, (p) => {
          p.poly(t.red, [[-0.6, 0.6], [-0.3, -0.7], [0.3, -0.7], [0.6, 0.6]]);
          p.poly(white, [[-0.48, 0.1], [-0.38, -0.32], [0.38, -0.32], [0.48, 0.1]]);
          p.ball(t.gold, 0, -0.9, 0.24);
        }, own[2] * 0.4 - 0.2, false, 0.1);

        const act: Trick = captain ? 'sit' : trick === 'shake' && !pier && own[4] < 0.4 ? 'play' : trick;
        pen.at(x, level + 0.1, s, (p) => {
          waveDog(p, water, act, act === 'shake' ? 0.9 : own[5] * 0.5, (q) => {
            if (act === 'fetch') q.at(0.5, 0.34, 0.78, (r) => boat(r, wrap(kind + 1, 4), crafts[wrap(place + 2 + Math.floor(firstBoat * 5), 5)]), 0.12, false, 0.03);
          });
          if (act === 'shake') for (let i = 0; i < 11; i++) {
            const [dx, dy] = polar(0.62 + (i % 3) * 0.13, Math.PI * (1.02 + i * 0.09), 0.2, -0.72);
            p.limb(foam, [[dx, dy], polar(0.72 + (i % 3) * 0.13, Math.PI * (1.02 + i * 0.09), 0.2, -0.72)], [0.016, 0.03]);
          }
        }, 0, flip);

        if (own[6] < 0.42 && !captain) {
          // The gull throws the anchor, and somebody will bring it back
          const [gx, gy] = [x + across * (0.42 + own[7] * 0.2), level - 0.86];
          const steel = distinct(base, [lerpColor(ink, white, 0.22), white], 90);
          pen.at(gx, gy, 0.32, (p) => gull(p, white, lerpColor(white, line, 0.22), t.gold), -0.1, own[8] < 0.5, 0.04);
          if (!pier) {
            const ax = gx + (own[8] < 0.5 ? -0.26 : 0.26);
            pen.at(ax, gy + 0.2, 0.13, (p) => anchor(p, steel), own[8] < 0.5 ? 0.6 : -0.6);
            for (const k of [0, 1]) pen.arc(steel, 0.012, ax, gy + 0.18, 0.18 + k * 0.05, own[8] < 0.5 ? 0.2 : Math.PI * 0.6, own[8] < 0.5 ? Math.PI * 0.4 : Math.PI * 0.8);
          }
        }
      }

      // ── The water in front: scallops with a rim of foam ─────────
      const start = shift - Math.round(shift / (scallop * 2)) * scallop * 2;
      for (const layer of [0, 1]) for (let k = -count; k <= count; k++) {
        const [x, y] = [start + (k + layer * 0.5) * scallop * 2, level + 0.32 + layer * 0.13];
        const tone = layer ? lerpColor(band, base, 0.5) : band;
        const rim = lerpColor(foam, tone, layer ? 0.45 : 0);
        pen.disc(rim, x, y, scallop * 1.04);
        pen.disc(tone, x, y + 0.012, scallop * 0.93);
        pen.arc(lerpColor(tone, foam, 0.28), 0.022, x, y + 0.02, scallop * 0.56, Math.PI * 1.08, Math.PI * 1.92);
        pen.flat(tone, x - scallop, y + 0.02, scallop * 2, 0.3);
      }
    }
    ctx.restore();
  },
};
