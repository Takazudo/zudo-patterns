import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sockSize', label: 'Sock Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripes', label: 'Stripes', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'snakes', label: 'Snakes', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── A body along a curve ─────────

interface Spine {
  points: readonly Dot[];
  /** Direction at each point */
  heading: readonly number[];
  /** Length up to each point */
  sums: readonly number[];
  length: number;
}

/** Four ways to lie. Every one begins at the head and is about 1.7 wide. */
function lie(kind: number, steps: number): Spine {
  const points: Dot[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = -0.86 + t * 1.72;
    if (kind === 0) points.push([x, 0.29 * Math.sin(t * TAU * 1.5 + Math.PI)]);
    else if (kind === 1) points.push([x - 0.27 * Math.sin(t * TAU * 2), -0.27 * Math.cos(t * TAU * 2)]);
    else if (kind === 2) points.push([x * 0.98, 0.28 * Math.cos(t * TAU * 1.5)]);
    else points.push([x + 0.46 * Math.sin(t * TAU), -0.29 * Math.cos(t * TAU)]);
  }
  const heading = points.map((_, i) => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(steps, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const sums = [0];
  for (let i = 1; i <= steps; i++) sums.push(sums[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  return { points, heading, sums, length: sums[steps] };
}

interface Spot {
  at: Dot;
  turn: number;
}
function along({ points, heading, sums, length }: Spine, s: number): Spot {
  const at = Math.min(length, Math.max(0, s));
  let i = 1;
  while (i < sums.length - 1 && sums[i] < at) i++;
  const t = (at - sums[i - 1]) / (sums[i] - sums[i - 1] || 1);
  let swing = heading[i] - heading[i - 1];
  if (swing > Math.PI) swing -= TAU;
  if (swing < -Math.PI) swing += TAU;
  return { at: between(points[i - 1], points[i], t), turn: heading[i - 1] + swing * t };
}

/** The part of the body between two places, `half` wide on both sides */
function sleeve(pen: Pen, spine: Spine, from: number, to: number, half: number, color: string, side: readonly [number, number] = [-1, 1]) {
  const n = Math.max(2, Math.ceil((to - from) / 0.045));
  const left: Dot[] = [];
  const right: Dot[] = [];
  for (let i = 0; i <= n; i++) {
    const { at: [x, y], turn } = along(spine, mix(from, to, i / n));
    left.push([x - Math.sin(turn) * half * side[0], y + Math.cos(turn) * half * side[0]]);
    right.push([x - Math.sin(turn) * half * side[1], y + Math.cos(turn) * half * side[1]]);
  }
  pen.facet(color, ...left, ...right.reverse());
}

/** Fourteen ways to knit: colour numbers and widths of the stripes, and what is knitted over them */
interface Knit {
  bands: readonly (readonly [number, number])[];
  over?: 'zigzag' | 'dots' | 'diamonds' | 'hearts' | 'checks' | 'waves';
}
const KNITS: readonly Knit[] = [
  { bands: [[0, 1], [1, 1]] },
  { bands: [[0, 2], [1, 0.5], [0, 0.5], [1, 0.5]] },
  { bands: [[0, 1], [1, 1], [2, 1]] },
  { bands: [[0, 3], [1, 0.8]], over: 'dots' },
  { bands: [[0, 2.4], [2, 0.7], [1, 0.7], [2, 0.7]], over: 'zigzag' },
  { bands: [[1, 1.8], [0, 1.8]], over: 'checks' },
  { bands: [[0, 3.2], [2, 0.6]], over: 'diamonds' },
  { bands: [[2, 0.5], [1, 0.5], [2, 0.5], [0, 2]] },
  { bands: [[1, 2.8], [0, 0.6], [2, 0.6]], over: 'hearts' },
  { bands: [[0, 0.5], [1, 0.5]] },
  { bands: [[0, 1.6], [1, 1.2], [2, 0.8], [3, 0.5], [2, 0.8], [1, 1.2]] },
  { bands: [[2, 2.6], [0, 0.8]], over: 'waves' },
  { bands: [[3, 1.4], [0, 0.4], [1, 1.4], [0, 0.4], [2, 1.4], [0, 0.4]] },
  { bands: [[1, 3], [2, 0.6], [0, 0.6], [2, 0.6]], over: 'diamonds' },
];

interface Sock {
  knit: Knit;
  colors: readonly string[];
  skin: string;
  belly: string;
  mark: string;
  line: string;
  half: number;
  hole: boolean;
  /** Width of one stripe */
  pitch: number;
}

/** Draws the body between two lengths, so that a higher part can come after a lower one of a neighbour */
function dress(pen: Pen, spine: Spine, sock: Sock, from: number, to: number) {
  const { knit, colors, skin, belly, mark, line, half, hole, pitch } = sock;
  const cuff = 0.24;
  const toe = spine.length - half * 2.4;
  const tip = spine.length - half;
  const part = (a: number, b: number, color: string, w = half, side?: readonly [number, number]) => {
    const [s, e] = [Math.max(a, from), Math.min(b, to)];
    if (e > s + 1e-4) sleeve(pen, spine, s, e, w, color, side);
  };
  // The outline
  const { ctx } = pen;
  const rim = Math.max(0.013, 1.2 / pen.pixel);
  const end = to >= spine.length - 0.001;
  if (end) {
    const { at, turn } = along(spine, tip);
    if (hole) pen.at(at[0], at[1], half, (p) => p.limb(skin, [[-0.2, 0], [1.2, 0.1], [2.1, -0.4]], [0.6, 0.5, 0.12]), turn, false, 0.16);
    pen.disc(line, at[0], at[1], half + rim, half + rim);
  }
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = line;
  ctx.lineWidth = (half + rim) * 2;
  ctx.beginPath();
  const last = Math.min(to, tip);
  const n = Math.ceil((last - from) / 0.035);
  for (let i = 0; i <= n; i++) ctx.lineTo(...along(spine, mix(from, last, i / n)).at);
  ctx.stroke();

  // Skin at the neck
  part(0, cuff + 0.02, skin, half * 0.92);
  part(0, cuff + 0.02, belly, half * 0.92, [0.35, 1]);
  for (let s = 0.05; s < cuff; s += 0.055) if (s > from && s < to) pen.at(...along(spine, s).at, half, (p) => p.disc(mark, 0, -0.35, 0.2, 0.32), along(spine, s).turn);
  // Stripes
  let [s, i] = [cuff, 0];
  part(cuff, tip, colors[knit.bands[0][0]]);
  while (s < tip) {
    const [tone, wide] = knit.bands[i % knit.bands.length];
    const next = s + wide * pitch;
    if (next > from && s < to) {
      if (tone !== knit.bands[0][0]) part(s, Math.min(next + 0.002, tip), colors[tone]);
      if (knit.over && wide >= 1.8 && s + (wide * pitch) / 2 < toe) {
        const color = distinct(colors[tone], [colors[2], colors[1], colors[0], line], 70);
        const count = knit.over === 'zigzag' || knit.over === 'waves' ? 3 : Math.max(1, Math.round((wide * pitch) / (half * 1.1)));
        for (let k = 0; k < count; k++) {
          const place = s + ((k + 0.5) / count) * wide * pitch;
          if (place < from || place > to) continue;
          const { at, turn } = along(spine, place);
          pen.at(at[0], at[1], half, (p) => {
            if (knit.over === 'dots') for (const y of [-0.5, 0.5]) p.disc(color, (y > 0 ? 0.25 : -0.25), y, 0.24);
            else if (knit.over === 'diamonds') p.facet(color, [-0.52, 0], [0, -0.8], [0.52, 0], [0, 0.8]);
            else if (knit.over === 'checks') for (const y of [-0.66, 0, 0.66]) p.flat(color, (y === 0 ? -0.5 : 0), y - 0.33, 0.5, 0.66);
            else if (knit.over === 'hearts') p.form(color, (c) => {
              c.moveTo(-0.5, 0);
              c.bezierCurveTo(0.1, -0.95, 0.7, -0.5, 0.25, 0);
              c.bezierCurveTo(0.7, 0.5, 0.1, 0.95, -0.5, 0);
            }, 0);
            else {
              const w = ((wide * pitch) / half) * 0.12;
              p.stroke(color, knit.over === 'waves' ? 0.2 : 0.26, (c) => {
                if (knit.over === 'waves') {
                  c.moveTo(0, -0.95);
                  c.bezierCurveTo(w * 2, -0.4, -w * 2, 0.4, 0, 0.95);
                } else for (let z = 0; z <= 6; z++) c.lineTo(z % 2 ? w : -w, -0.96 + z * 0.32);
              });
            }
          }, turn);
        }
      }
    }
    s = next;
    i++;
  }
  // Heel, toe and cuff in one colour
  const plain = distinct(colors[knit.bands[0][0]], [colors[3], colors[2], colors[1], line], 60);
  const heel = cuff + (spine.length - cuff) * 0.42;
  if (heel > from && heel < to) {
    const { at, turn } = along(spine, heel);
    pen.at(at[0], at[1], half, (p) => p.form(plain, (c) => {
      c.moveTo(-1.5, 1);
      c.bezierCurveTo(-1, -0.7, 1, -0.7, 1.5, 1);
      c.quadraticCurveTo(0, 1.02, -1.5, 1);
    }, 0.1, lerpColor(plain, line, 0.5)), turn);
  }
  part(toe, tip, plain);
  if (end) {
    const { at, turn } = along(spine, tip);
    pen.at(at[0], at[1], half, (p) => {
      p.form(plain, (c) => {
        c.arc(0, 0, 1, -Math.PI / 2, Math.PI / 2);
        c.closePath();
      }, 0);
      if (hole) {
        p.disc(line, 0.36, 0, 0.44, 0.52);
        p.limb(skin, [[0.3, 0], [1.1, 0.06], [2, -0.4]], [0.36, 0.34, 0.1], 0);
      }
    }, turn);
  }
  // Shade below
  part(cuff, tip, withAlpha(line, 0.17), half, [0.5, 1]);
  if (cuff < to && cuff + 0.1 > from) {
    const { at, turn } = along(spine, cuff + 0.045);
    pen.at(at[0], at[1], half, (p) => {
      p.box(plain, -0.6, -1.16, 1.2, 2.32, 0.24, 0.17);
      for (const y of [-0.75, -0.38, 0, 0.38, 0.75]) p.line(lerpColor(plain, line, 0.35), 0.09, [-0.44, y], [0.44, y]);
    }, turn);
  }
}

/** Radius one; looks to the left */
function snakeHead(pen: Pen, { skin, belly, mark, line }: Sock, look: Look, mood: number, hat: string | null) {
  const red = look.single ? line : near(look, 0, 0.5);
  pen.line(red, 0.13, [-1.5, 0.3], [-2.05, 0.36], [-2.3, 0.2]);
  pen.line(red, 0.13, [-2.05, 0.36], [-2.28, 0.52]);
  pen.blob(skin, [[1.1, -0.72], [0.1, -1.12], [-0.9, -0.8], [-1.58, -0.12], [-1.5, 0.48], [-0.7, 0.86], [0.3, 0.92], [1.1, 0.72]]);
  pen.blob(belly, [[-1.46, 0.3], [-0.5, 0.42], [0.7, 0.4], [0.5, 0.84], [-0.7, 0.8], [-1.38, 0.52]], 0);
  pen.disc(mark, 0.5, -0.5, 0.26, 0.2);
  pen.disc(mark, 0.85, -0.05, 0.16, 0.2);
  const dark = distinct(skin, [look.ink, look.pale], 90);
  for (const [x, y] of [[-0.82, -0.32], [-0.14, -0.36]]) {
    if (mood === 1) pen.arc(dark, 0.13, x, y, 0.2, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.disc(dark, x, y, 0.17, 0.23);
      pen.disc(look.pale, x - 0.05, y - 0.09, 0.06);
    }
  }
  pen.disc(lerpColor(skin, red, 0.45), 0.12, 0.12, 0.24, 0.16);
  if (mood === 2) pen.disc(dark, -1, 0.34, 0.2, 0.17);
  else pen.curve(dark, 0.11, [[-1.42, 0.14], [-0.95, 0.42], [-0.34, 0.2]]);
  if (hat) {
    pen.limb(hat, [[-0.5, -1.05], [0.2, -1.14], [0.86, -0.86]], [0.26, 0.28, 0.24]);
    pen.form(hat, (c) => {
      c.moveTo(-0.46, -1.1);
      c.bezierCurveTo(-0.3, -2.1, 0.9, -1.9, 0.84, -0.95);
      c.closePath();
    });
    pen.ball(look.pale, 0.24, -1.92, 0.24);
  }
}

const SHOP = {
  measure: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.28, -0.74], [0.28, -0.7]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'open', arms: [1, -1] },
  offer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.22, -0.7], [0.28, -0.62]], feet: [[-0.08, 0], [0.09, 0]] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.24, -1]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

/** A sock on its own, one unit high, the foot points to the right */
function looseSock(pen: Pen, a: string, b: string, c: string) {
  const shape: Dot[] = [[-0.2, -0.5], [0.16, -0.5], [0.16, 0.02], [0.44, 0.2], [0.46, 0.44], [0.1, 0.48], [-0.2, 0.38], [-0.24, 0.12]];
  pen.blob(a, shape);
  pen.clip((x) => traceSmooth(x, shape), () => {
    for (const y of [-0.24, -0.04]) pen.flat(b, -0.4, y, 0.8, 0.1);
    pen.disc(c, -0.2, 0.38, 0.17);
    pen.disc(c, 0.48, 0.34, 0.17, 0.2);
  });
  pen.box(c, -0.24, -0.56, 0.44, 0.16, 0.04);
}

// scheme-mode: semantic — bg for the shop wall, foregrounds for wool and scales
export const stripedSockSnakes: PatternGenerator = {
  name: 'striped-sock-snakes',
  displayName: 'Striped Sock Snakes',
  description:
    'The snakes feel the cold and have bought socks. One sock is enough for each: one has a hole and the tail looks out, two chose the same, a caterpillar asks for many, and the shop girl measures bravely.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sockSize = getParam(options, paramDefs, 'sockSize');
    const stripes = getParam(options, paramDefs, 'stripes');
    const snakes = getParam(options, paramDefs, 'snakes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 92);
    const [slideX, slideY, firstKnit, firstLie, firstWool, firstScene] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.8, 0.47];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 230, 0.2), 0.25);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const wall = night ? lerpColor(bg, single ? pale : near(look, 220, 0.4), 0.12) : lerpColor(bg, single ? ink : near(look, 38, 0.75), single ? 0.14 : 0.4);
    const wools = single ? [by(0.9), by(0.28), by(0.62), by(0.45), by(0.76)] : [near(look, 4, 0.5), near(look, 44, 0.66), near(look, 208, 0.42), near(look, 158, 0.44), near(look, 300, 0.42), near(look, 18, 0.68), white];
    const skins = single ? [by(0.55), by(0.72), by(0.4)] : [near(look, 130, 0.55), near(look, 62, 0.62), near(look, 172, 0.5), near(look, 24, 0.6), near(look, 270, 0.62)];

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // The wallpaper of the shop
    const faint = lerpColor(wall, night ? pale : line, 0.09);
    const tile = 0.3;
    for (let j = Math.floor((-halfY - offY) / tile) - 1; j * tile + offY < halfY + tile; j++) for (let i = Math.floor((-halfX - offX) / tile) - 1; i * tile + offX < halfX + tile; i++) {
      const [x, y] = [(i + wrap(j, 2) / 2) * tile + offX, j * tile + offY];
      pen.disc(faint, x, y, 0.05, 0.03, 0.7);
      pen.disc(faint, x + 0.045, y, 0.05, 0.03, -0.7);
    }

    const steps = 90;
    const spines = [0, 1, 2, 3].map((kind) => lie(kind, steps));
    interface Guest {
      x: number;
      y: number;
      row: number;
      col: number;
      sock: Sock;
      spine: Spine;
      turned: boolean;
      size: number;
      own: number[];
    }
    const guests: Guest[] = [];
    const scenes: { x: number; y: number; row: number; col: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.6 < halfY; row++) {
      const shift = offX + wrap(row * 2, 5) * across * 0.2;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 1.2 < halfX; col++) {
        const own = rolls(cellAt(row, col), 12);
        const [x, y] = [shift + col * across, offY + row * down];
        const place = col * 3 + row * 5;
        // Two neighbours in the row chose the same
        const twin = wrap(row, 4) === 1;
        const knit = KNITS[wrap((twin ? Math.floor(col / 2) * 3 : place) + Math.floor(firstKnit * KNITS.length), KNITS.length)];
        const wool = (twin ? Math.floor(col / 2) * 2 : col * 2) + row * 3 + Math.floor(firstWool * wools.length);
        const at = (k: number) => wools[wrap(wool + k, wools.length)];
        const colors = [at(0), distinct(at(0), [at(1), at(2), at(3), white, line], 90), at(3), at(4)];
        colors[2] = distinct(colors[1], [at(3), at(4), at(5), white, line], 80);
        const skin = distinct(colors[knit.bands[0][0]], [skins[wrap(col + row * 2, skins.length)], ...skins, white], 80);
        const big = wrap(col * 2 + row, 7) === 3;
        if (own[0] < snakes) guests.push({
          x, y, row, col, own,
          spine: spines[wrap(col + row * 3 + Math.floor(firstLie * 4), 4)],
          turned: own[1] < 0.5,
          size: big ? 1.12 : 1,
          sock: {
            knit, colors, skin, line,
            belly: lerpColor(skin, white, 0.6),
            mark: lerpColor(skin, line, 0.3),
            half: (big ? 0.112 : 0.088) * sockSize,
            hole: wrap(place, 5) === 2,
            pitch: 0.17 - stripes * 0.115,
          },
        });
        scenes.push({ x: x + across / 2, y: y + 0.24, row, col });
      }
    }
    // Lower halves first, then the upper halves: each lies over the one above and under the one below
    for (const upper of [false, true]) for (const { x, y, spine, sock, turned, size, own } of guests) pen.at(x, y, size, (p) => {
      let start = 0;
      for (let i = 1; i <= steps + 1; i++) {
        // The head and the toe are drawn in one go with what comes next to them
        const above = (k: number) => spine.points[Math.min(steps - 14, Math.max(10, k))][1] < 0;
        const before = above(i - 1);
        if (i <= steps && above(i) === before) continue;
        if (before === upper) dress(p, spine, sock, start, i > steps ? spine.length : spine.sums[i - 1] + 0.012);
        start = spine.sums[Math.min(steps, i - 1)];
      }
      if (upper) {
        const [hx, hy] = spine.points[0];
        p.at(hx, hy, sock.half * 1.24, (h) => snakeHead(h, sock, look, Math.floor(own[2] * 3), own[3] < 0.3 ? sock.colors[1] : null), Math.max(-0.5, Math.min(0.5, spine.heading[0] * 0.5)), false, 0.12);
      }
    }, 0, turned);

    // ── The shop between them ─────────
    for (const { x, y, row, col } of scenes) {
      const scene = wrap(col * 2 + row * 3 + Math.floor(firstScene * 9), 9);
      const own = rolls(cellAt(row, col, 1), 5);
      const [a, b, c] = [0, 1, 2].map((k) => wools[wrap(col + row * 2 + k, wools.length)]);
      const mine = cellAt(row, col, 2);
      const person = (pose: Pose, extra: Extras, px = 0, size = 0.44) => {
        const wear = wearOf(look, mine, wall);
        // A box to stand on
        pen.box(lerpColor(b, white, 0.3), x + px - 0.13, y, 0.26, 0.12, 0.01);
        pen.flat(white, x + px - 0.13, y + 0.035, 0.26, 0.04);
        pen.at(x + px, y, size, (p) => drawPerson(p, wear, pose, extra), 0, own[0] < 0.5, 0.03);
      };
      if (scene === 0) {
        const tape = single ? white : near(look, 48, 0.72);
        person(SHOP.measure, { held: [null, (p) => {
          p.curve(line, 0.075, [[-0.56, -0.04], [-0.3, 0.14], [0, 0], [0.1, 0.24]]);
          p.curve(tape, 0.05, [[-0.56, -0.04], [-0.3, 0.14], [0, 0], [0.1, 0.24]]);
          for (const [tx, ty] of [[-0.45, 0.05], [-0.3, 0.12], [-0.15, 0.08], [0.08, 0.12]]) p.line(line, 0.012, [tx, ty - 0.02], [tx, ty + 0.02]);
        }] });
      } else if (scene === 3) person(SHOP.offer, { held: [null, (p) => p.at(0.1, 0.02, 0.36, (q) => looseSock(q, a, b, c), 0, false, 0.05)] });
      else if (scene === 6) person(SHOP.wave, {}, 0, 0.36);
      else if (scene === 5) {
        // A caterpillar asks for a sock for every foot
        const body = single ? by(0.7) : near(look, 90, 0.6);
        for (let i = 6; i >= 0; i--) {
          const [cx, cy] = [x - 0.24 + i * 0.085, y - 0.03 - Math.abs(Math.sin(i * 1.05)) * 0.07];
          for (const s of [-0.02, 0.025]) {
            pen.limb(wools[wrap(i + (s > 0 ? 1 : 0), wools.length)], [[cx + s, cy + 0.04], [cx + s, y + 0.1]], [0.016, 0.019], 0.009);
          }
          pen.ball(i % 2 ? body : lerpColor(body, white, 0.35), cx, cy, 0.06, 0.066, 0, 0.011);
        }
        pen.at(x - 0.31, y - 0.09, 0.075, (p) => {
          for (const s of [-1, 1]) {
            p.curve(line, 0.14, [[s * 0.3, -0.8], [s * 0.5, -1.4], [s * 0.9, -1.6]]);
            p.disc(a, s * 0.95, -1.62, 0.2);
          }
          p.ball(body, 0, 0, 1);
          for (const s of [-1, 1]) p.disc(line, s * 0.36, -0.1, 0.13, 0.18);
          p.arc(line, 0.12, 0, 0.1, 0.4, 0.2 * Math.PI, 0.8 * Math.PI);
        }, 0, false, 0.14);
      } else if (scene === 8 || scene === 2) {
        // Boxes with a pair on the lid
        for (const [i, dy, w] of [[0, 0, 0.32], [1, -0.12, 0.28]] as const) {
          pen.box(i ? a : c, x - w / 2, y + dy, w, 0.12, 0.01);
          pen.flat(white, x - w * 0.3, y + dy + 0.03, w * 0.34, 0.055, 0.008);
        }
        for (const s of [0, 1]) pen.at(x - 0.05 + s * 0.08, y - 0.22, 0.2, (p) => looseSock(p, b, white, a), -0.1 + s * 0.2, false, 0.06);
      }
    }
    ctx.restore();
  },
};
