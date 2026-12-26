import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'doubts', label: 'Doubts', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'park', label: 'Park', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Chess pieces stand on y = 0 and are one unit tall ─────────

type Piece = 'pawn' | 'rook' | 'knight' | 'bishop' | 'queen' | 'king';

function chessPiece(pen: Pen, kind: Piece, color: string, line: string, face = false) {
  const { look } = pen;
  const mark = distinct(color, [line, look.pale], 80);
  const foot = () => {
    pen.box(color, -0.3, -0.12, 0.6, 0.12, 0.04, pen.rim);
    pen.box(color, -0.24, -0.2, 0.48, 0.09, 0.04, pen.rim);
  };
  if (kind === 'knight') {
    pen.blob(color, [[-0.2, -0.18], [-0.26, -0.52], [-0.12, -0.84], [0.06, -1.04], [0.1, -0.86], [0.38, -0.66], [0.46, -0.5], [0.36, -0.42], [0.1, -0.54], [0.18, -0.36], [0.22, -0.18]]);
    for (const [x, y] of [[-0.24, -0.62], [-0.27, -0.46], [-0.16, -0.78]]) pen.line(mark, 0.04, [x, y], [x + 0.13, y + 0.04]);
    pen.disc(mark, 0.12, -0.74, 0.04);
    pen.disc(mark, 0.38, -0.54, 0.025);
    foot();
    return;
  }
  const top = { pawn: -0.56, rook: -0.66, bishop: -0.66, queen: -0.74, king: -0.76 }[kind];
  pen.blob(color, [[-0.2, -0.18], [-0.1, -0.36], [-0.1, top], [0.1, top], [0.1, -0.36], [0.2, -0.18]]);
  if (kind === 'pawn') pen.ball(color, 0, -0.62, 0.19);
  else if (kind === 'rook') pen.poly(color, [[-0.22, -0.66], [-0.24, -0.94], [-0.13, -0.94], [-0.13, -0.86], [-0.06, -0.86], [-0.06, -0.94], [0.06, -0.94], [0.06, -0.86], [0.13, -0.86], [0.13, -0.94], [0.24, -0.94], [0.22, -0.66]]);
  else if (kind === 'bishop') {
    pen.blob(color, [[0, -1], [0.18, -0.78], [0.12, -0.62], [-0.12, -0.62], [-0.18, -0.78]]);
    pen.line(mark, 0.045, [0.04, -0.92], [0.13, -0.74]);
  } else if (kind === 'queen') {
    pen.poly(color, [[-0.17, -0.72], [-0.28, -0.98], [-0.13, -0.88], [0, -1.04], [0.13, -0.88], [0.28, -0.98], [0.17, -0.72]]);
    for (const [x, y] of [[-0.28, -1], [0, -1.06], [0.28, -1]]) pen.ball(color, x, y, 0.045);
  } else {
    pen.poly(color, [[-0.18, -0.74], [-0.25, -0.98], [0.25, -0.98], [0.18, -0.74]]);
    pen.ball(color, 0, -1.05, 0.08);
  }
  pen.box(color, -0.17, top - 0.02, 0.34, 0.07, 0.03);
  foot();
  if (face) {
    const y = { pawn: -0.63, rook: -0.76, bishop: -0.76, queen: -0.8, king: -0.86 }[kind];
    for (const s of [-1, 1]) pen.disc(mark, s * 0.065, y, 0.024, 0.032);
    pen.arc(mark, 0.022, 0, y + 0.03, 0.05, 0.3, Math.PI - 0.3);
  }
}

// ── What they are afraid of. A balloon is two units wide and about one and a half high. ─────────

interface Fear {
  look: Look;
  line: string;
  /** Red, blue, yellow, green */
  tones: readonly string[];
  white: string;
  black: string;
}
type Scene = (pen: Pen, fear: Fear) => void;

const sun = (pen: Pen, { tones }: Fear, x: number, y: number, r: number) => {
  for (let i = 0; i < 9; i++) pen.line(tones[2], 0.05, polar(r * 1.3, (i / 9) * TAU, x, y), polar(r * 1.6, (i / 9) * TAU, x, y));
  pen.ball(tones[2], x, y, r);
};

const SCENES: readonly Scene[] = [
  // The queen is on holiday
  (pen, fear) => {
    const { tones, white, look } = fear;
    pen.flat(tones[1], -1.1, 0.08, 2.2, 0.3);
    pen.flat(lerpColor(tones[2], white, 0.35), -1.1, 0.28, 2.2, 0.7);
    sun(pen, fear, 0.62, -0.38, 0.13);
    pen.limb(lerpColor(look.ink, tones[2], 0.4), [[-0.5, 0.4], [-0.44, 0], [-0.5, -0.34]], [0.045, 0.035, 0.03]);
    for (const a of [-2.8, -2.2, -0.9, -0.3, 0.3]) pen.limb(tones[3], [[-0.5, -0.36], polar(0.22, a, -0.5, -0.42), polar(0.4, a + (a < -1.5 ? -0.4 : 0.4), -0.5, -0.36)], [0.02, 0.06, 0.01]);
    pen.poly(tones[0], [[-0.24, 0.46], [0.52, 0.3], [0.6, 0.38], [-0.18, 0.56]]);
    pen.at(0.0, 0.42, 0.72, (p) => chessPiece(p, 'queen', white, fear.line, true), 1.2, false, 0.045);
  },
  // The horse runs away
  (pen, { tones, white, black, line }) => {
    pen.flat(tones[3], -1.1, 0.3, 2.2, 0.6);
    for (let i = 0; i < 5; i++) pen.box(white, -0.78 + i * 0.3, 0.02, 0.09, 0.4, 0.02);
    for (const y of [0.1, 0.24]) pen.box(white, -0.9, y, 1.5, 0.07, 0.02);
    for (const [x, y, w] of [[-0.8, -0.3, 0.3], [-0.76, -0.12, 0.22], [-0.66, -0.46, 0.2]]) pen.line(line, 0.035, [x, y], [x + w, y]);
    pen.at(0.22, 0.12, 0.72, (p) => chessPiece(p, 'knight', black, line), 0.34, false, 0.045);
    for (const [x, y] of [[-0.06, 0.24], [0.08, 0.34]]) pen.curve(line, 0.04, [[x, y], [x + 0.05, y + 0.07], [x + 0.12, y + 0.03]]);
  },
  // The lunch is getting cold
  (pen, { tones, white, line }) => {
    pen.ball(white, 0, 0.36, 0.62, 0.13);
    pen.form(tones[1], (c) => {
      c.moveTo(-0.5, 0);
      c.quadraticCurveTo(-0.42, 0.42, 0, 0.42);
      c.quadraticCurveTo(0.42, 0.42, 0.5, 0);
      c.closePath();
    });
    pen.ball(lerpColor(tones[2], tones[0], 0.4), 0, 0, 0.5, 0.12);
    for (const x of [-0.42, -0.3, -0.16, 0.2, 0.36]) pen.poly(white, [[x - 0.045, 0.06], [x + 0.045, 0.06], [x, 0.3 - Math.abs(x) * 0.2]]);
    // A snowman in the soup
    pen.ball(white, 0, -0.08, 0.17, 0.15);
    pen.ball(white, 0, -0.32, 0.12);
    for (const s of [-1, 1]) pen.disc(line, s * 0.045, -0.34, 0.018);
    pen.poly(tones[0], [[0, -0.31], [0.14, -0.29], [0, -0.27]], 0.015);
    for (const [x, y] of [[-0.6, -0.4], [0.5, -0.42], [-0.36, -0.2], [0.66, -0.12], [-0.72, -0.05], [0.34, -0.24]]) for (let i = 0; i < 3; i++) pen.line(tones[1], 0.028, polar(0.07, (i / 3) * Math.PI, x, y), polar(-0.07, (i / 3) * Math.PI, x, y));
  },
  // The other one grows and grows
  (pen, { tones, white, line }) => {
    pen.form(tones[0], (c) => traceSmooth(c, [[-0.6, 0.8], [-0.62, 0.1], [-0.4, -0.4], [0, -0.52], [0.4, -0.4], [0.62, 0.1], [0.6, 0.8]]));
    pen.poly(tones[2], [[-0.3, -0.42], [-0.38, -0.72], [-0.16, -0.58], [0, -0.76], [0.16, -0.58], [0.38, -0.72], [0.3, -0.42]]);
    for (const s of [-1, 1]) {
      pen.ball(white, s * 0.2, -0.16, 0.12, 0.13);
      pen.disc(line, s * 0.17, -0.12, 0.055);
      pen.line(line, 0.05, [s * 0.34, -0.38], [s * 0.08, -0.28]);
    }
    pen.form(line, (c) => {
      c.moveTo(-0.34, 0.12);
      c.quadraticCurveTo(0, 0.2, 0.34, 0.12);
      c.quadraticCurveTo(0, 0.5, -0.34, 0.12);
    }, 0);
    for (const x of [-0.2, -0.07, 0.07, 0.2]) pen.facet(white, [x - 0.055, 0.15], [x + 0.055, 0.15], [x, 0.25]);
    pen.at(-0.84, 0.5, 0.36, (p) => chessPiece(p, 'pawn', white, line, true), 0, false, 0.06);
  },
  // A cat has the last word
  (pen, { tones, white, black, line, look }) => {
    pen.poly(white, [[-0.76, 0.2], [0.76, 0.2], [0.94, 0.56], [-0.94, 0.56]]);
    for (let j = 0; j < 2; j++) for (let i = 0; i < 6; i++) if ((i + j) % 2) {
      const at = (k: number, l: number): Dot => [(k / 6 - 0.5) * (1.52 + l * 0.18), 0.2 + l * 0.18];
      pen.facet(black, at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
    }
    pen.at(-0.66, 0.42, 0.42, (p) => chessPiece(p, 'king', white, line), -1.4, false, 0.05);
    pen.at(0.7, 0.36, 0.36, (p) => chessPiece(p, 'rook', tones[0], line), 0.5, false, 0.05);
    const coat = lerpColor(tones[2], tones[0], 0.35);
    pen.limb(coat, [[0.3, 0.3], [0.56, 0.2], [0.5, -0.1]], [0.06, 0.055, 0.035]);
    pen.blob(coat, [[0, -0.2], [0.24, 0], [0.34, 0.34], [0, 0.4], [-0.34, 0.34], [-0.24, 0]]);
    for (const s of [-1, 1]) pen.poly(coat, [[s * 0.24, -0.3], [s * 0.24, -0.62], [s * 0.04, -0.46]]);
    pen.ball(coat, 0, -0.28, 0.27, 0.22);
    for (const s of [-1, 1]) {
      pen.arc(line, 0.032, s * 0.11, -0.28, 0.055, Math.PI * 1.1, Math.PI * 1.9);
      for (const k of [0, 1]) pen.line(line, 0.018, [s * 0.17, -0.2 + k * 0.05], [s * 0.36, -0.22 + k * 0.08]);
      pen.ball(look.pale, s * 0.11, 0.35, 0.075, 0.05);
    }
    pen.poly(tones[0], [[-0.035, -0.22], [0.035, -0.22], [0, -0.18]], 0.01);
  },
  // Rain, and the bishop has the only umbrella
  (pen, { tones, white, line, black }) => {
    for (let i = 0; i < 16; i++) {
      const [x, y] = [-0.88 + i * 0.118, -0.44 + wrap(i * 5, 7) * 0.13];
      pen.line(tones[1], 0.03, [x, y], [x - 0.04, y + 0.11]);
    }
    pen.at(-0.1, 0.52, 0.74, (p) => chessPiece(p, 'bishop', black, line, true), 0, false, 0.045);
    pen.at(0.56, 0.54, 0.44, (p) => chessPiece(p, 'pawn', white, line, true), 0.1, false, 0.06);
    pen.line(line, 0.04, [0.1, 0.12], [0.02, -0.44]);
    pen.form(tones[0], (c) => {
      c.moveTo(-0.52, -0.22);
      c.bezierCurveTo(-0.42, -0.72, 0.42, -0.76, 0.54, -0.28);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.41 - i * 0.265, -0.36, 0.275 - i * 0.265, -0.265 + i * 0.012);
      c.closePath();
    });
  },
  // A pawn on a ladder to the stars
  (pen, { tones, white, line }) => {
    pen.flat(lerpColor(tones[1], line, 0.4), -1.1, -0.9, 2.2, 1.9);
    for (const [x, y, r] of [[-0.66, -0.3, 0.09], [0.66, 0.1, 0.07], [-0.5, 0.3, 0.06], [0.2, -0.5, 0.07]]) pen.facet(tones[2], ...Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.45 : r, (i / 10) * TAU - Math.PI / 2, x, y)));
    pen.disc(tones[2], 0.56, -0.36, 0.17);
    for (const dx of [-0.14, 0.14]) pen.line(white, 0.05, [-0.34 + dx, 0.7], [0.2 + dx, -0.44]);
    for (let i = 0; i < 7; i++) pen.line(white, 0.04, [-0.44 + i * 0.075, 0.6 - i * 0.16], [-0.16 + i * 0.075, 0.6 - i * 0.16]);
    pen.at(-0.02, 0.2, 0.46, (p) => chessPiece(p, 'pawn', tones[0], line, true), 0.1, false, 0.05);
  },
  // Everything falls down
  (pen, { tones, white, black, line }) => {
    ([['rook', -0.56, 0.36, -0.7, white], ['king', 0.02, 0.62, 1.5, black], ['queen', 0.6, 0.2, 0.9, tones[0]], ['bishop', -0.2, 0.0, -0.4, tones[2]], ['pawn', 0.26, -0.22, 0.4, white], ['knight', -0.6, -0.2, -1.1, black]] as const).forEach(([kind, x, y, turn, color]) => pen.at(x, y, 0.5, (p) => chessPiece(p, kind, color, line), turn, false, 0.05));
    for (const [x, y] of [[0.72, -0.34], [-0.1, -0.5], [0.08, 0.2]]) pen.curve(line, 0.03, [[x, y], [x + 0.06, y - 0.08], [x + 0.14, y - 0.04]]);
  },
  // Only a snail comes to help
  (pen, { tones, white, line }) => {
    pen.flat(tones[3], -1.1, 0.4, 2.2, 0.5);
    pen.limb(lerpColor(tones[2], white, 0.45), [[-0.56, 0.38], [0.1, 0.38], [0.5, 0.26], [0.58, -0.02]], [0.03, 0.075, 0.08, 0.075]);
    for (const dx of [0, 0.12]) {
      pen.line(line, 0.035, [0.54 + dx, -0.06], [0.56 + dx * 1.6, -0.26]);
      pen.ball(white, 0.56 + dx * 1.6, -0.28, 0.045);
    }
    pen.ball(tones[0], -0.06, 0.02, 0.36, 0.34);
    pen.curve(white, 0.055, [[0.2, 0.16], [-0.02, 0.26], [-0.28, 0.04], [-0.08, -0.18], [0.12, 0], [-0.04, 0.1]]);
    pen.at(-0.1, -0.28, 0.36, (p) => chessPiece(p, 'knight', white, line), 0, false, 0.06);
  },
  // A cake to win, with a slice gone
  (pen, { tones, white, line }) => {
    pen.ball(white, 0, 0.46, 0.64, 0.12);
    for (const [w, y, k] of [[0.5, 0.16, 0], [0.36, -0.12, 2]]) {
      pen.box(tones[k], -w, y, w * 2, 0.28, 0.04);
      for (let i = 0; i < w * 14; i++) pen.disc(white, -w + 0.05 + i * 0.145, y + 0.02, 0.075, 0.06);
    }
    pen.at(0, -0.1, 0.42, (p) => chessPiece(p, 'king', white, line, true), 0, false, 0.055);
    pen.facet(line, [0.2, 0.44], [0.34, 0.16], [0.5, 0.18], [0.46, 0.44]);
  },
  // The bed at home
  (pen, { tones, white, line, look }) => {
    pen.box(lerpColor(tones[0], line, 0.35), -0.8, -0.2, 0.12, 0.76, 0.04);
    pen.box(lerpColor(tones[0], line, 0.35), 0.7, 0.04, 0.12, 0.52, 0.04);
    pen.box(white, -0.68, 0.2, 1.38, 0.2, 0.04);
    pen.ball(white, -0.44, 0.08, 0.22, 0.13);
    pen.at(-0.44, 0.02, 0.15, (h) => drawHead(h, { skin: look.skins[1], hair: look.hairs[1], style: 4, hat: 'none', hatColor: white }, 0, 'sleep'), -0.3, false, 0.13);
    const cover: Dot[] = [[-0.3, 0.36], [-0.26, 0.02], [0.1, -0.1], [0.5, 0], [0.72, 0.1], [0.72, 0.38]];
    pen.form(tones[1], (c) => traceSmooth(c, cover));
    pen.clip((c) => traceSmooth(c, cover), () => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < 9; i++) if ((i + j) % 2) pen.flat(lerpColor(tones[1], white, 0.6), -0.36 + i * 0.13, -0.12 + j * 0.13, 0.13, 0.13);
    });
    pen.disc(tones[2], 0.5, -0.4, 0.15);
  },
  // A maze that leads nowhere
  (pen, { tones, line, white }) => {
    pen.curve(tones[0], 0.1, Array.from({ length: 26 }, (_, i) => polar(0.05 + i * 0.024, i * 0.62, 0, 0.02)));
    pen.at(0.72, 0.4, 0.4, (p) => chessPiece(p, 'pawn', white, line, true), 0, false, 0.055);
    for (const [x, y] of [[-0.7, -0.4], [0.68, -0.42], [-0.72, 0.4]]) {
      pen.arc(line, 0.045, x, y, 0.08, Math.PI, Math.PI * 2.4);
      pen.disc(line, x + 0.02, y + 0.2, 0.03);
    }
  },
  // The bus is leaving
  (pen, { tones, white, line }) => {
    pen.flat(lerpColor(line, white, 0.5), -1.1, 0.4, 2.2, 0.5);
    pen.box(tones[2], -0.62, -0.36, 1.24, 0.72, 0.1);
    for (let i = 0; i < 4; i++) pen.box(lerpColor(tones[1], white, 0.55), -0.54 + i * 0.28, -0.26, 0.22, 0.24, 0.03);
    pen.at(-0.14, -0.02, 0.24, (p) => chessPiece(p, 'king', white, line), 0, false, 0.08);
    pen.at(0.14, -0.02, 0.24, (p) => chessPiece(p, 'queen', tones[0], line), 0, false, 0.08);
    pen.flat(tones[2], -0.6, -0.02, 1.2, 0.16);
    pen.flat(tones[0], -0.6, 0.08, 1.2, 0.08);
    for (const x of [-0.34, 0.36]) {
      pen.ball(line, x, 0.38, 0.13);
      pen.disc(white, x, 0.38, 0.05);
    }
    for (const [x, r] of [[-0.76, 0.07], [-0.9, 0.05]]) pen.ball(white, x, 0.3, r);
  },
  // Crumbs, nothing but crumbs
  (pen, { tones, white, line }) => {
    const crust = lerpColor(tones[2], line, 0.25);
    pen.form(crust, (c) => traceSmooth(c, [[-0.66, 0.1], [-0.4, -0.28], [0.3, -0.36], [0.66, -0.06], [0.5, 0.26], [-0.44, 0.34]]));
    for (const x of [-0.34, -0.06, 0.22]) pen.limb(lerpColor(tones[2], white, 0.6), [[x - 0.05, 0.1], [x + 0.08, -0.2]], [0.035, 0.035], 0.012);
    for (const [x, y] of [[-0.7, 0.46], [-0.3, 0.52], [0.06, 0.46], [0.4, 0.5], [0.72, 0.36], [0.76, -0.36], [-0.74, -0.3]]) pen.ball(crust, x, y, 0.055, 0.045);
    for (const x of [-0.2, 0.06, 0.3]) pen.curve(line, 0.03, [[x, -0.42], [x + 0.05, -0.5], [x, -0.58], [x + 0.05, -0.66]]);
  },
];
/** The last one belongs to the pigeon */
const CRUMBS = SCENES.length - 1;

/** A cloud of round lobes with small bubbles down to the one who thinks */
function balloon(pen: Pen, fear: Fear, x: number, y: number, size: number, to: Dot, fill: string, scene: Scene | null, turn: number) {
  const { line, look } = fear;
  for (const [t, r] of [[0.92, 0.014], [0.7, 0.021], [0.42, 0.029]]) pen.ball(fill, mix(x, to[0], t), mix(y + size * 0.6, to[1], t), r, r * 0.85);
  const count = 11;
  const lobes = (more: number) => (c: Ctx) => {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU + turn;
      const [lx, ly, r] = [Math.cos(a) * 0.8, Math.sin(a) * 0.52, 0.27 + 0.05 * Math.sin(i * 2.6 + turn * 9) + more];
      c.moveTo(lx + r, ly);
      c.arc(lx, ly, r, 0, TAU);
    }
    c.moveTo(0.8, 0);
    c.ellipse(0, 0, 0.8, 0.56, 0, 0, TAU);
  };
  pen.at(x, y, size, (p) => {
    p.form(line, lobes(Math.max(0.05, 1.3 / p.pixel)), 0);
    p.form(fill, lobes(0), 0);
    p.clip(lobes(-0.035), () => {
      if (scene) scene(p, fear);
      else for (const k of [-1, 0, 1]) p.ball(look.brights[wrap(k, look.brights.length)], k * 0.36, 0, 0.11);
    });
  }, 0, false, 0.032);
}

// ── The park ─────────

const SITS: readonly Pose[] = [
  { hip: [-0.06, -0.25], neck: [0.06, -0.55], hands: [[0.3, -0.52], [0.2, -0.6]], feet: [[0.12, -0.01], [0.2, 0]], nod: 0.16 },
  { hip: [-0.06, -0.25], neck: [-0.02, -0.57], hands: [[0.3, -0.53], [0.09, -0.84]], feet: [[-0.04, 0], [0.2, 0]], arms: [1, -1], nod: 0.05, mood: 'open' },
  { hip: [-0.06, -0.25], neck: [0.04, -0.56], hands: [[0.2, -0.4], [0.05, -0.4]], feet: [[0.22, -0.01], [0.1, 0]], nod: 0.1, mood: 'puff' },
  { hip: [-0.06, -0.25], neck: [0.02, -0.57], hands: [[0.26, -0.52], [0.4, -0.62]], feet: [[0.2, 0], [0.06, 0]], nod: 0.1 },
];
/** Has seen the win, and the feet do not reach the ground */
const CHILD: Pose = { hip: [-0.04, -0.42], neck: [0.0, -0.69], hands: [[-0.2, -0.45], [0.18, -0.96]], feet: [[0.14, -0.14], [0.4, -0.36]], mood: 'laugh' };

function pigeon(pen: Pen, fear: Fear) {
  const { tones, line, look } = fear;
  const grey = lerpColor(look.ink, look.pale, 0.55);
  for (const x of [-0.06, 0.08]) pen.line(tones[0], 0.045, [x, -0.2], [x, 0]);
  pen.poly(lerpColor(grey, line, 0.35), [[-0.3, -0.36], [-0.82, -0.3], [-0.76, -0.14], [-0.28, -0.2]]);
  pen.blob(grey, [[0.2, -0.86], [0.42, -0.62], [0.38, -0.3], [0.02, -0.12], [-0.42, -0.26], [-0.3, -0.5], [0.02, -0.66]]);
  pen.blob(lerpColor(grey, look.pale, 0.4), [[-0.02, -0.52], [0.12, -0.34], [-0.2, -0.2], [-0.56, -0.26]]);
  for (const k of [0, 1]) pen.line(line, 0.05, [-0.24 - k * 0.14, -0.4 + k * 0.02], [-0.16 - k * 0.14, -0.23]);
  pen.blob(lerpColor(tones[3], line, 0.2), [[0.12, -0.72], [0.4, -0.7], [0.42, -0.52], [0.1, -0.56]]);
  pen.ball(grey, 0.27, -0.88, 0.17);
  pen.poly(tones[2], [[0.42, -0.93], [0.62, -0.84], [0.42, -0.8]]);
  pen.ball(tones[2], 0.31, -0.91, 0.05);
  pen.disc(line, 0.32, -0.91, 0.028);
}

function dog(pen: Pen, coat: string, ear: string, line: string, collar: string) {
  pen.limb(coat, [[-0.36, -0.14], [-0.6, -0.2], [-0.66, -0.42]], [0.06, 0.05, 0.03]);
  pen.blob(coat, [[0.12, -0.72], [0.24, -0.4], [0.2, 0], [-0.34, 0], [-0.46, -0.2], [-0.24, -0.5]]);
  pen.disc(ear, -0.26, -0.26, 0.13, 0.11);
  for (const x of [0.08, 0.22]) pen.limb(coat, [[x, -0.4], [x + 0.02, -0.05]], [0.065, 0.055]);
  pen.blob(coat, [[-0.04, -0.98], [0.24, -1.04], [0.4, -0.84], [0.68, -0.78], [0.66, -0.6], [0.3, -0.58], [0, -0.66]]);
  pen.limb(collar, [[-0.02, -0.62], [0.26, -0.54]], [0.045, 0.045]);
  pen.blob(ear, [[0.0, -0.96], [0.1, -0.9], [0.06, -0.56], [-0.1, -0.5], [-0.14, -0.74]]);
  pen.disc(line, 0.68, -0.76, 0.065, 0.055);
  pen.disc(line, 0.32, -0.84, 0.035);
}

// scheme-mode: semantic — bg for the lawn's light, foregrounds by hue for park, clothes and thoughts
export const chessPlayerDoubts: PatternGenerator = {
  name: 'chess-player-doubts',
  displayName: 'Chess Player Doubts',
  description:
    'Chess in the park, and everybody thinks: balloons show a queen on holiday, a horse that runs away and soup that gets cold. A child has seen the win and swings both legs, and a pigeon plays too.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const doubts = getParam(options, paramDefs, 'doubts');
    const park = getParam(options, paramDefs, 'park');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.395, 78);
    const [slideX, slideY, firstScene, step, season] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const parkAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.26, 1.3];
    const offX = (slideX - 0.5) * across;
    const offY = 0.56 + (slideY - 0.5) * 0.3;
    const line = lerpColor(ink, near(look, 220, 0.2), 0.2);
    const tones = single ? [0.42, 0.56, 0.8, 0.66].map((by) => lerpColor(ink, pale, by)) : [near(look, 6, 0.46), near(look, 208, 0.42), near(look, 44, 0.76), near(look, 145, 0.46)];
    const fear: Fear = { look, line, tones, white: lerpColor(pale, '#ffffff', single ? 0 : 0.4), black: lerpColor(ink, pale, 0.14) };
    const stride = pick([2, 3, 5, 8], step);
    const lawnHue = season < 0.5 ? 130 : 90;
    const lawn = single ? lerpColor(bg, look.brights[0], 0.35) : lerpColor(bg, near(look, lawnHue, night ? 0.36 : 0.6), 0.62);
    const crownTones = [near(look, lawnHue + 15, 0.4), near(look, season < 0.5 ? 100 : 36, 0.5), near(look, season < 0.5 ? 160 : 14, 0.46)].map((color) => (night ? lerpColor(color, bg, 0.4) : lerpColor(color, lawn, 0.18)));
    const bark = single ? lerpColor(ink, pale, 0.3) : near(look, 22, 0.3);
    const wood = single ? lerpColor(ink, pale, 0.62) : near(look, 30, 0.5);
    const path = lerpColor(lawn, single ? pale : near(look, 40, night ? 0.45 : 0.82), 0.7);

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - down * 1.1 < halfY; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const top = ground + 0.12 - down;
      pen.flat(lerpColor(lawn, bg, 0.4), -halfX - 0.1, top, halfX * 2 + 0.2, down);
      // Trees behind, seen between the balloons
      for (let i = from * 2; i <= to * 2; i++) {
        const own = rolls(parkAt(row, i, 1), 5);
        const x = shift + (i + 0.5 + (own[0] - 0.5) * 0.4) * across * 0.5;
        const crown = crownTones[wrap(i + row, 3)];
        const h = 0.62 + own[1] * 0.24;
        pen.limb(bark, [[x, ground - 0.2], [x + 0.01, ground - h]], [0.04, 0.028]);
        const lobes = (c: Ctx) => {
          for (const [dx, dy, r] of [[-0.16, 0, 0.16], [0.16, 0, 0.16], [-0.09, -0.17, 0.16], [0.1, -0.16, 0.16], [0, -0.28, 0.14]]) {
            c.moveTo(x + dx + r, ground - h + dy);
            c.arc(x + dx, ground - h + dy, r, 0, TAU);
          }
        };
        pen.form(crown, lobes, 0.02, lerpColor(crown, line, 0.5));
        pen.clip(lobes, () => pen.disc(lerpColor(crown, pale, 0.18), x - 0.08, ground - h - 0.18, 0.2, 0.17));
      }
      // A hedge, the lawn and the gravel
      pen.form(lerpColor(crownTones[0], line, 0.16), (c) => {
        const first = Math.floor((-halfX - shift) / 0.13) - 1;
        c.moveTo(-halfX - 0.2, ground - 0.1);
        c.lineTo(shift + first * 0.13, ground - 0.27);
        for (let i = first; i * 0.13 + shift < halfX + 0.1; i++) c.quadraticCurveTo(shift + (i + 0.5) * 0.13, ground - 0.34, shift + (i + 1) * 0.13, ground - 0.27);
        c.lineTo(halfX + 0.3, ground - 0.1);
        c.closePath();
      });
      pen.form(path, (c) => c.rect(-halfX - 0.1, ground - 0.14, halfX * 2 + 0.2, 0.3), 0.011, lerpColor(path, line, 0.5));
      for (let i = Math.floor((-halfX - shift) / 0.12) - 1; i * 0.12 + shift < halfX; i++) {
        const [a, b, c] = rolls(parkAt(row, i, 2), 3);
        const [x, y] = [shift + (i + a) * 0.12, ground - 0.11 + b * 0.22];
        if (c < park * 0.5) pen.form(crownTones[1 + (i & 1)], (p) => p.ellipse(x, y, 0.026, 0.012, a * 6, 0, TAU), 0.007, line);
        else pen.disc(lerpColor(path, line, 0.25), x, y, 0.009, 0.006);
      }

      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 16);
        const x = shift + col * across;
        const index = col + row * 3;
        const special = wrap(index + Math.floor(firstScene * 9), 5);
        pen.at(x, ground, 1, (spot) => {
          spot.disc(lerpColor(path, line, 0.4), 0, 0.02, 0.5, 0.045);
          const guests = ([0, 1] as const).map((side) => {
            const mine = peopleAt(row, col, side);
            const wear = wearOf(look, mine, lawn);
            const [hat, age, pose, height2] = rolls(mine, 4);
            wear.hat = (['none', 'cap', 'none', 'straw', 'scarf', 'none', 'bobble', 'turban'] as const)[Math.floor(hat * 8)];
            if (age < 0.3) wear.hair = distinct(wear.skin, [lerpColor(pale, ink, 0.18), lerpColor(ink, pale, 0.5)], 60);
            return { wear, sit: Math.floor(pose * SITS.length), old: age < 0.4, height2 };
          });
          const child = special === 0;
          const bird = special === 2;
          // Thoughts first, so that heads stay in front of their bubbles
          for (const side of [0, 1] as const) {
            const s = side ? 1 : -1;
            const scene = bird && side === 1 ? CRUMBS : wrap((index * 2 + side) * stride + Math.floor(firstScene * CRUMBS), CRUMBS);
            const size = 0.29 * balloonSize * (0.95 + own[side] * 0.1);
            const fill = own[2 + side] < 0.6 ? fear.white : lerpColor(fear.white, tones[side ? 2 : 1], 0.24);
            balloon(spot, fear, s * 0.31, side ? -0.955 : -0.99, size, [s * 0.42, -0.69], fill, own[4 + side] < doubts ? SCENES[scene] : null, own[6 + side] * 2);
          }
          for (const side of [0, 1] as const) {
            const s = side ? 1 : -1;
            const { wear, sit, old, height2 } = guests[side];
            const small = child && side === 1;
            // A garden chair
            const seat = small ? -0.25 : -0.185;
            const [cx, color] = [s * 0.445, tones[wrap(index + side, 4)]];
            for (const dx of [-0.08, 0.09]) spot.line(line, 0.022, [cx + dx * s, seat], [cx + dx * s * 1.15, 0]);
            spot.line(line, 0.022, [cx + s * 0.1, seat], [cx + s * 0.15, seat - 0.27]);
            for (const k of [0.1, 0.18, 0.26]) spot.line(color, 0.032, [cx + s * (0.1 + k * 0.19) - 0.012, seat - k], [cx + s * (0.1 + k * 0.19) + 0.012, seat - k]);
            spot.box(color, cx - 0.105, seat, 0.21, 0.035, 0.015);
            if (bird && side === 1) {
              spot.at(cx - 0.02, seat, 0.4, (p) => pigeon(p, fear), 0, true, 0.04);
              continue;
            }
            if (small) wear.child = true;
            const pose = small ? CHILD : SITS[sit];
            spot.at(cx + s * 0.02, 0.005, small ? 0.64 : 0.76 + height2 * 0.04, (p) => drawPerson(p, wear, pose, {
              head: old && !small ? (head) => {
                // Glasses with a coloured rim
                for (const gx of [0.28, 0.76]) {
                  head.disc(withAlpha(tones[1], 0.3), gx, 0.02, 0.2);
                  head.arc(distinct(wear.skin, [tones[0], line]), 0.08, gx, 0.02, 0.21, 0, TAU);
                }
              } : undefined,
            }), 0, side === 1, 0.018);
          }

          // The table with its board, seen at a slant
          spot.limb(line, [[0, -0.38], [0, -0.02]], [0.026, 0.03], 0);
          spot.ball(lerpColor(line, pale, 0.2), 0, -0.005, 0.12, 0.028);
          spot.ball(lerpColor(wood, line, 0.4), 0, -0.375, 0.275, 0.098);
          spot.ball(wood, 0, -0.395, 0.275, 0.098);
          const at = (u: number, v: number): Dot => [(u - 0.5) * (0.31 + v * 0.07), -0.458 + v * 0.128];
          spot.poly(fear.white, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)], 0.012);
          const squares = spot.pixel > 90 ? 8 : 6;
          ctx.fillStyle = tones[wrap(index, 2) ? 0 : 3];
          ctx.beginPath();
          for (let j = 0; j < squares; j++) for (let i = (j + 1) % 2; i < squares; i += 2) {
            [at(i / squares, j / squares), at((i + 1) / squares, j / squares), at((i + 1) / squares, (j + 1) / squares), at(i / squares, (j + 1) / squares)].forEach((point, k) => (k ? ctx.lineTo(...point) : ctx.moveTo(...point)));
            ctx.closePath();
          }
          ctx.fill();
          const kinds: readonly Piece[] = ['king', 'pawn', 'rook', 'queen', 'knight', 'bishop', 'pawn'];
          const standing = Array.from({ length: 7 }, (_, i) => ({ u: (wrap(i * 3 + Math.floor(own[8] * 8), 8) + 0.5) / 8, v: (wrap(i * 5 + Math.floor(own[9] * 8), 8) + 0.7) / 8, i })).sort((a, b) => a.v - b.v);
          for (const { u, v, i } of standing) spot.at(...at(u, v), 0.082, (p) => chessPiece(p, kinds[i], i % 2 ? fear.black : fear.white, line), 0, u > 0.5, 0.09);
          // Taken pieces, a cup
          if (own[10] < park) {
            spot.box(tones[0], 0.195, -0.435, 0.036, 0.035, 0.008, 0.008);
            spot.at(-0.215, -0.385, 0.066, (p) => chessPiece(p, 'pawn', fear.black, line), 1.5, false, 0.1);
          }
        }, 0, own[11] < 0.5);

        // Between the tables
        const gap = x + across / 2;
        if (own[12] < park) {
          const coat = pick([wood, lerpColor(ink, pale, 0.2), pale, lerpColor(wood, pale, 0.5)], own[13]);
          if (own[14] < 0.5) pen.at(gap, ground + 0.075, 0.24, (p) => dog(p, coat, lerpColor(coat, coat === pale ? wood : ink, 0.5), distinct(coat, [line, pale]), tones[0]), 0, own[15] < 0.5, 0.05);
          else for (const [dx, dy, turn] of [[-0.08, 0.07, false], [0.08, 0.1, true]] as const) pen.at(gap + dx, ground + dy, 0.15, (p) => pigeon(p, fear), 0, turn, 0.06);
        }
      }
    }
    ctx.restore();
  },
};
