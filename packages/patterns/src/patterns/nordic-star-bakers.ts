import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Star Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'icingDesigns', label: 'Icing Designs', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'bakers', label: 'Bakers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Ornament ─────────

type Box = readonly [x0: number, y0: number, x1: number, y1: number];

function starPoints(x: number, y: number, r: number, points = 8, inner = 0.45, turn = -Math.PI / 2): Dot[] {
  return Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
}
/** Fills a box with one of the ornaments, in two colours on what is there. The rows grow from the box's middle. */
function ornament(pen: Pen, kind: number, a: string, b: string, box: Box, step: number) {
  pen.clip((c) => c.rect(box[0], box[1], box[2] - box[0], box[3] - box[1]), () => fillOrnament(pen, kind, a, b, box, step));
}
function fillOrnament(pen: Pen, kind: number, a: string, b: string, [x0, y0, x1, y1]: Box, step: number) {
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const cols = Math.ceil((x1 - x0) / 2 / step);
  const rows = Math.ceil((y1 - y0) / 2 / step);
  const s = step;
  if (kind === 0) for (let i = -rows; i <= rows; i++) pen.flat(i % 2 ? b : a, x0, cy + i * s - s * 0.25, x1 - x0, s * 0.5);
  else if (kind === 1) for (let i = -rows; i <= rows; i++) pen.stroke(i % 2 ? b : a, s * 0.3, (c) => {
    for (let k = -cols * 2 - 1; k <= cols * 2 + 1; k++) c.lineTo(cx + k * s * 0.5, cy + i * s + (k % 2 ? -0.26 : 0.26) * s);
  });
  else if (kind === 5) for (let i = -rows; i <= rows; i++) for (let k = -cols; k <= cols; k++) {
    if ((i + k) % 2 === 0) pen.flat(a, cx + (k - 0.5) * s, cy + (i - 0.5) * s, s, s);
  }
  else if (kind === 8) for (let k = -cols; k <= cols; k++) pen.flat(k % 2 ? b : a, cx + k * s - s * 0.25, y0, s * 0.5, y1 - y0);
  else if (kind === 9) for (let i = -rows - 1; i <= rows + 1; i++) for (let k = -cols; k <= cols; k++) {
    const [x, y, d] = [cx + (k - 0.5) * s, cy + i * s, k % 2 ? 0.5 * s : 0];
    const e = k % 2 ? 0 : 0.5 * s;
    pen.facet(i % 2 ? a : b, [x, y + d], [x + s, y + e], [x + s, y + e + s * 0.42], [x, y + d + s * 0.42]);
  }
  else if (kind === 11) for (let i = -rows; i <= rows; i++) pen.curve(i % 2 ? b : a, s * 0.26, Array.from({ length: cols * 2 + 3 }, (_, k): Dot => [cx + (k - cols - 1) * s * 0.7, cy + i * s + (k % 2 ? -0.24 : 0.24) * s]));
  else if (kind === 12) {
    for (let k = -cols; k <= cols; k++) pen.flat(withAlpha(a, 0.6), cx + k * s - s * 0.26, y0, s * 0.52, y1 - y0);
    for (let i = -rows; i <= rows; i++) pen.flat(withAlpha(a, 0.6), x0, cy + i * s - s * 0.26, x1 - x0, s * 0.52);
    for (let k = -cols; k <= cols; k++) pen.flat(b, cx + (k + 0.5) * s - s * 0.05, y0, s * 0.1, y1 - y0);
    for (let i = -rows; i <= rows; i++) pen.flat(b, x0, cy + (i + 0.5) * s - s * 0.05, x1 - x0, s * 0.1);
  } else for (let i = -rows; i <= rows; i++) for (let k = -cols - 1; k <= cols; k++) {
    const [x, y] = [cx + (k + (i % 2 ? 0.5 : 0)) * s, cy + i * s];
    const color = i % 2 ? b : a;
    if (kind === 2) pen.facet(color, ...starPoints(x, y, s * 0.46));
    else if (kind === 3) pen.facet(color, [x, y - s * 0.62], [x + s * 0.4, y], [x, y + s * 0.62], [x - s * 0.4, y]);
    else if (kind === 4) pen.disc(color, x, y, s * 0.27);
    else if (kind === 6) pen.form(color, (c) => {
      c.moveTo(x, y + s * 0.4);
      c.bezierCurveTo(x - s * 0.75, y - s * 0.1, x - s * 0.3, y - s * 0.55, x, y - s * 0.18);
      c.bezierCurveTo(x + s * 0.3, y - s * 0.55, x + s * 0.75, y - s * 0.1, x, y + s * 0.4);
    }, 0);
    else if (kind === 7) for (const t of [0, 1]) pen.facet(color, [x, y - s * (0.48 - t * 0.3)], [x + s * (0.26 + t * 0.1), y + s * (0.05 + t * 0.36)], [x - s * (0.26 + t * 0.1), y + s * (0.05 + t * 0.36)]);
    else if (kind === 10) {
      pen.disc(a, x, y, s * 0.44);
      pen.disc(b, x, y, s * 0.24);
    } else {
      pen.facet(a, [x, y - s * 0.5], [x + s * 0.5, y], [x, y + s * 0.5], [x - s * 0.5, y]);
      pen.facet(b, [x, y - s * 0.24], [x + s * 0.24, y], [x, y + s * 0.24], [x - s * 0.24, y]);
    }
  }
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

// ── Stars ─────────

interface Dough {
  crust: string;
  a: string;
  b: string;
  design: number;
}
const INNER = 0.62;

/** A star with eight broad points and radius one. `licked` leaves one half without icing. */
function bigStar(pen: Pen, { crust, a, b, design }: Dough, licked = false) {
  const { look } = pen;
  const outline = (r: number) => (c: Ctx) => {
    for (const point of starPoints(0, 0, r, 8, INNER, -Math.PI / 2)) c.lineTo(...point);
    c.closePath();
  };
  pen.form(deep(look, crust, 0.34), (c) => {
    for (const [x, y] of starPoints(0.03, 0.07, 1.02, 8, INNER)) c.lineTo(x, y);
    c.closePath();
  });
  pen.form(crust, outline(1));
  if (pen.pixel < 9) {
    pen.form(a, outline(0.6), 0);
    return;
  }
  const icing = () => {
    const around = (n: number, r: number, draw: (p: Pen, i: number) => void, from = 0) => {
      for (let i = 0; i < n; i++) {
        const turn = from + (i * TAU) / n;
        const [x, y] = polar(r, turn - Math.PI / 2);
        pen.at(x, y, 1, (p) => draw(p, i), turn);
      }
    };
    const rim = (color: string, r: number, width: number) => pen.stroke(color, width, outline(r));
    const drop = (p: Pen, color: string, size: number) => p.blob(color, [[0, -size * 1.5], [size * 0.62, 0], [0, size * 0.8], [-size * 0.62, 0]], 0);
    const heart = (p: Pen, color: string, size: number) => p.form(color, (c) => {
      c.moveTo(0, size * 0.9);
      c.bezierCurveTo(-size * 1.6, -size * 0.2, -size * 0.7, -size * 1.2, 0, -size * 0.4);
      c.bezierCurveTo(size * 0.7, -size * 1.2, size * 1.6, -size * 0.2, 0, size * 0.9);
    }, 0);
    if (design === 0) {
      rim(a, 0.8, 0.09);
      around(8, 0.52, (p) => drop(p, b, 0.13));
      pen.disc(a, 0, 0, 0.16);
    } else if (design === 1) {
      for (const i of [0, 1, 2, 3]) pen.facet(i % 2 ? a : b, ...starPoints(0, 0, 0.84 - i * 0.2, 8, INNER));
    } else if (design === 2) {
      around(8, 0.62, (p) => heart(p, a, 0.14));
      around(8, 0.34, (p) => p.disc(b, 0, 0, 0.055), Math.PI / 8);
      pen.facet(b, ...starPoints(0, 0, 0.22, 8, 0.5));
    } else if (design === 3) {
      // Each point is split into a light and a dark half, as in knitting
      for (let i = 0; i < 8; i++) {
        const turn = (i * TAU) / 8 - Math.PI / 2;
        pen.facet(a, [0, 0], polar(0.84, turn), polar(0.84 * INNER, turn + Math.PI / 8));
        pen.facet(b, [0, 0], polar(0.84, turn), polar(0.84 * INNER, turn - Math.PI / 8));
      }
    } else if (design === 4) {
      around(8, 0.4, (p) => {
        p.line(a, 0.07, [0, 0.34], [0, -0.36]);
        for (const y of [-0.16, 0.04]) for (const s of [-1, 1]) p.line(a, 0.055, [0, y], [s * 0.12, y - 0.1]);
      });
      pen.disc(b, 0, 0, 0.13);
    } else if (design === 5) {
      pen.disc(a, 0, 0, 0.56);
      pen.disc(b, 0, 0, 0.44);
      around(8, 0.27, (p) => drop(p, a, 0.13));
      around(8, 0.76, (p) => p.disc(a, 0, 0, 0.055));
    } else if (design === 6) {
      rim(b, 0.82, 0.06);
      rim(a, 0.62, 0.07);
      around(16, 0.3, (p) => p.disc(b, 0, 0, 0.045));
      pen.disc(a, 0, 0, 0.12);
    } else if (design === 7) {
      around(8, 0.5, (p) => p.facet(a, [0, -0.32], [0.15, 0], [0, 0.3], [-0.15, 0]));
      around(8, 0.5, (p) => p.facet(b, [0, -0.16], [0.075, 0], [0, 0.14], [-0.075, 0]));
      pen.disc(b, 0, 0, 0.11);
    } else if (design === 8) {
      pen.form(a, outline(0.84), 0);
      around(8, 0.56, (p) => p.arc(b, 0.055, 0, 0.02, 0.12, Math.PI, TAU));
      pen.stroke(b, 0.06, (c) => c.arc(0, 0, 0.34, 0, TAU));
      around(8, 0.18, (p) => p.disc(b, 0, 0, 0.045));
    } else {
      pen.form(b, outline(0.84), 0);
      around(8, 0.6, (p) => p.facet(a, ...starPoints(0, 0, 0.14, 8, 0.45)));
      around(8, 0.3, (p) => p.facet(a, [0, -0.13], [0.075, 0], [0, 0.13], [-0.075, 0]), Math.PI / 8);
      pen.disc(a, 0, 0, 0.09);
    }
  };
  if (!licked) icing();
  else {
    pen.clip((c) => {
      c.moveTo(-1.2, -1.2);
      c.lineTo(0.1, -1.2);
      c.quadraticCurveTo(-0.2, -0.6, 0.02, -0.2);
      c.quadraticCurveTo(0.2, 0.2, -0.12, 0.5);
      c.lineTo(-0.1, 1.2);
      c.lineTo(-1.2, 1.2);
      c.closePath();
    }, icing);
    for (const [x, y] of [[0.3, -0.34], [0.44, 0.08], [0.3, 0.42]]) pen.arc(light(look, crust, 0.35), 0.05, x, y, 0.12, 0.3, 2.2);
  }
}

// ── Gnomes and the goat ─────────

interface GnomeWear {
  hat: string;
  band: string;
  coat: string;
  beard: string;
  skin: string;
}
/** One unit high with the hat, the hat covers the eyes */
function gnome(pen: Pen, { hat, band, coat, beard, skin }: GnomeWear, hands: readonly [Dot, Dot], tongue = false) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.box(look.ink, s * 0.1 - 0.07, -0.07, 0.14, 0.08, 0.03);
  pen.blob(coat, [[-0.13, -0.46], [0.13, -0.46], [0.23, -0.16], [0.2, -0.04], [-0.2, -0.04], [-0.23, -0.16]]);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    pen.limb(coat, [[s * 0.13, -0.38], [mix(s * 0.16, hands[i][0], 0.6), mix(-0.3, hands[i][1], 0.5) + 0.04], hands[i]], [0.065, 0.06, 0.05]);
    pen.ball(band, hands[i][0], hands[i][1], 0.05);
  }
  pen.blob(beard, [[-0.18, -0.52], [0.18, -0.52], [0.2, -0.36], [0.09, -0.2], [0, -0.13], [-0.09, -0.2], [-0.2, -0.36]]);
  if (tongue) pen.limb(look.single ? skin : near(look, 355, 0.6), [[0.08, -0.4], [0.2, -0.42]], [0.03, 0.026]);
  pen.blob(hat, [[-0.24, -0.46], [-0.16, -0.7], [-0.06, -0.92], [0.09, -1.02], [0.07, -0.84], [0.17, -0.68], [0.24, -0.46], [0, -0.43]]);
  pen.limb(band, [[-0.22, -0.48], [0, -0.45], [0.22, -0.48]], [0.035, 0.035, 0.035]);
  pen.ball(skin, 0, -0.41, 0.062, 0.055);
}

/** A goat with something on its back, one unit long, looking to the right */
function goat(pen: Pen, wool: string, horn: string, cloth: string, mark: string, load: () => void) {
  const { look } = pen;
  const shade = deep(look, wool, 0.22);
  const hoof = deep(look, wool, 0.8);
  const leg = (x: number, foot: number, color: string) => {
    pen.limb(color, [[x, -0.36], [mix(x, foot, 0.5) + 0.02, -0.18], [foot, -0.05]], [0.06, 0.035, 0.028]);
    pen.box(hoof, foot - 0.035, -0.055, 0.075, 0.055, 0.012);
  };
  leg(-0.22, -0.3, shade);
  leg(0.2, 0.28, shade);
  pen.limb(wool, [[-0.36, -0.5], [-0.46, -0.6]], [0.045, 0.02]);
  load();
  const body: Dot[] = [[-0.36, -0.52], [-0.1, -0.57], [0.22, -0.58], [0.34, -0.46], [0.26, -0.28], [-0.1, -0.24], [-0.36, -0.3]];
  pen.limb(wool, [[0.24, -0.48], [0.38, -0.7]], [0.13, 0.085]);
  pen.blob(wool, body);
  pen.blob(cloth, [[-0.2, -0.57], [0.12, -0.58], [0.15, -0.4], [0.12, -0.27], [-0.2, -0.27], [-0.22, -0.42]]);
  for (const y of [-0.46, -0.34]) pen.line(mark, 0.026, [-0.19, y], [0.12, y]);
  leg(-0.3, -0.22, wool);
  leg(0.27, 0.2, wool);
  for (const k of [0, 1]) pen.limb(horn, [[0.36 - k * 0.03, -0.82], [0.29 - k * 0.04, -0.97], [0.14 - k * 0.04, -1]], [0.036, 0.028, 0.008]);
  pen.blob(shade, [[0.32, -0.8], [0.2, -0.84], [0.12, -0.77], [0.24, -0.73]]);
  pen.blob(wool, [[0.31, -0.84], [0.44, -0.86], [0.58, -0.72], [0.62, -0.62], [0.52, -0.58], [0.38, -0.64]]);
  pen.limb(wool, [[0.48, -0.58], [0.48, -0.46]], [0.035, 0.008]);
  const eye = distinct(wool, [look.ink, look.pale], 90);
  pen.disc(eye, 0.44, -0.75, 0.02, 0.027);
  pen.arc(eye, 0.014, 0.55, -0.66, 0.05, 0.6, 2);
}

// scheme-mode: semantic — bg tints the walls, foregrounds for icing, hats and clothes
export const nordicStarBakers: PatternGenerator = {
  name: 'nordic-star-bakers',
  displayName: 'Nordic Star Bakers',
  description:
    'On the longest night they bake stars, and the biggest does not fit through the door. A gnome has licked one bare, a goat carries the butter, the smoke of the oven draws a heart, and one star is hung up at once.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const designs = Math.round(getParam(options, paramDefs, 'icingDesigns'));
    const bakers = getParam(options, paramDefs, 'bakers');

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { line, white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 94);
    const [slideX, slideY, firstDesign, firstDough, firstStory] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.011);
    const [across, down] = [1.5, 1.46];
    const [offX, offY] = [slideX * across, slideY * down];

    const deepBlue = single ? by(0.2) : near(look, 215, 0.2);
    const walls = night
      ? [lerpColor(bg, t.tone(6, 0.36, 0.34), 0.56), lerpColor(bg, deepBlue, 0.7)]
      : [t.tone(6, 0.44, 0.46), single ? by(0.26) : near(look, 212, 0.28)];
    const snow = lerpColor(white, t.tone(205, 0.8, 0.8), 0.1);
    const crusts = [t.tone(28, 0.52, 0.56), t.tone(22, 0.4, 0.44), t.tone(36, 0.68, 0.68)];
    const icings: readonly (readonly [string, string])[] = [[white, t.red], [white, deepBlue], [cream, t.green], [t.red, white], [white, t.gold], [deepBlue, white]];
    const doughOf = (i: number, wall: string): Dough => {
      const crust = distinct(wall, [crusts[wrap(i, 3)], ...crusts, cream], 60);
      const [a, b] = icings[wrap(i + Math.floor(firstDough * 6), 6)];
      const top = distinct(crust, [a, white, line], 80);
      return { crust, a: top, b: distinct(crust, [distinct(top, [b, t.red, line], 80), b, line, white], 45), design: wrap(wrap(i * 3 + 1, designs) + Math.floor(firstDesign * 10), 10) };
    };
    const cloths = single ? [by(0.94), by(0.1), by(0.6)] : [white, t.gold, t.green, t.sky, t.red, deepBlue];
    const glow = lerpColor(white, t.gold, 0.5);
    const beards = [white, lerpColor(white, line, 0.24), t.tone(26, 0.6, 0.7)];

    const [x0, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    for (let row = firstRow; row * down + offY < halfY + 0.2; row++) {
      const floor = row * down + offY + down;
      const top = floor - down;
      const wall = walls[wrap(row, 2)];
      pen.flat(wall, x0, top, wide, down);
      const board = lerpColor(wall, night ? look.pale : line, night ? 0.07 : 0.14);
      const boards = Math.ceil(halfX / 0.2) + 1;
      for (let k = -boards; k <= boards; k++) pen.line(board, 0.012, [k * 0.2, top], [k * 0.2, floor]);
      const boardFloor = lerpColor(t.tone(34, night ? 0.5 : 0.72, 0.8), wall, night ? 0.3 : 0.1);
      pen.flat(boardFloor, x0, floor - 0.2, wide, 0.2);
      pen.line(lerpColor(boardFloor, line, 0.4), 0.016, [x0, floor - 0.2], [x0 + wide, floor - 0.2]);
      const border = distinct(wall, [cream, line], 80);
      ornament(pen, 1, border, border, [x0, floor - 0.31, x0 + wide, floor - 0.23], 0.08);
    }

    for (let row = firstRow; row * down + offY < halfY + 0.2; row++) {
      const floor = row * down + offY + down;
      const top = floor - down;
      const wall = walls[wrap(row, 2)];
      const shift = offX + wrap(row, 2) * across * 0.5;
      const first = Math.floor((-halfX - shift) / across) - 1;
      const last = Math.ceil((halfX - shift) / across) + 1;

      // ── The roof of this floor, heavy with snow ─────────
      const lumps = Math.ceil(halfX / 0.3) + 2;
      const edge: Dot[] = Array.from({ length: lumps * 2 + 1 }, (_, i) => [(i - lumps) * 0.3 + wrap(offX, 0.6), top + (wrap(i - lumps, 2) ? 0.17 : 0.11)]);
      pen.form(snow, (c) => {
        traceSmooth(c, edge, false);
        c.lineTo(x0 + wide + 0.6, top - 0.005);
        c.lineTo(x0 - 0.6, top - 0.005);
        c.closePath();
      });
      for (const [i, [ex, ey]] of edge.entries()) if (wrap(i - lumps, 2)) pen.limb(lerpColor(snow, t.tone(200, 0.6, 0.6), 0.3), [[ex, ey - 0.01], [ex, ey + 0.09]], [0.02, 0.004]);

      for (let col = first; col <= last; col++) {
        const own = rolls(cellAt(row, col), 10);
        const place = col * 2 + row * 5;
        const story = wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
        const x = shift + col * across;
        const ground = floor - 0.07;
        const radius = 0.37 * starSize;
        const gnomeOf = (i: number): GnomeWear => ({
          hat: distinct(wall, [cloths[wrap(place + i + 4, cloths.length)], ...cloths], 90),
          band: distinct(wall, [cloths[wrap(place + i + 2, cloths.length)], ...cloths], 60),
          coat: distinct(wall, [cloths[wrap(place + i + 1, cloths.length)], ...cloths], 70),
          beard: beards[wrap(place + i, 3)],
          skin: look.skins[0],
        });
        const littleOne = (n: number, gx: number, size: number, hands: readonly [Dot, Dot], mirror = false, tongue = false) => {
          if (own[n] > bakers) return;
          pen.disc(withAlpha(ink, 0.2), gx, ground + 0.02, size * 0.3, size * 0.05);
          pen.at(gx, ground + 0.02, size, (p) => gnome(p, gnomeOf(n), hands, tongue), 0, mirror, 0.02);
        };
        const baker = (n: number, bx: number, size: number, stance: Stance, more: FolkOptions = {}) => {
          if (own[n] > bakers) return;
          folk(pen, folkAt(row, col, n), wall, bx, ground, size, stance, {
            colors: cloths,
            ...more,
            wear: { hat: own[n] < 0.5 ? 'baker' : 'bobble', hatColor: own[n] < 0.5 ? white : distinct(wall, [t.red, white], 80), sleeve: 0.95, ...more.wear },
            extra: { chest: (p) => p.poly(white, [[-0.05, 0.08], [0.05, 0.08], [0.085, 0.4], [-0.085, 0.4]]), ...more.extra },
          });
        };
        const star = (sx: number, sy: number, r: number, n: number, turn: number, licked = false) => pen.at(sx, sy, r, (p) => bigStar(p, doughOf(place + n, wall), licked), turn, false, 0.032);

        // ── A window with a candle, or stars on a string ─────────
        const wx = x + across * 0.5;
        if (story !== 0) {
          pen.box(white, wx - 0.17, top + 0.3, 0.34, 0.42, 0.015);
          pen.flat(deepBlue, wx - 0.14, top + 0.33, 0.28, 0.36);
          for (const [sx, sy] of [[-0.08, 0.38], [0.06, 0.42], [0.09, 0.56]]) pen.disc(snow, wx + sx, top + sy, 0.012);
          pen.flat(glow, wx - 0.05, top + 0.56, 0.1, 0.13, [0.05, 0.05, 0, 0]);
          pen.box(white, wx - 0.018, top + 0.6, 0.036, 0.09, 0.005);
          pen.blob(t.gold, [[wx, top + 0.52], [wx + 0.022, top + 0.575], [wx, top + 0.6], [wx - 0.022, top + 0.575]], 0);
          pen.box(white, wx - 0.2, top + 0.69, 0.4, 0.045, 0.01);
        }

        if (story === 0) {
          // ── Too large for the door ─────────
          const dx = x + 0.12;
          const frame = (w: number, h: number) => (c: Ctx) => {
            c.moveTo(dx - w, floor - 0.2);
            c.lineTo(dx - w, floor - h);
            c.arc(dx, floor - h, w, Math.PI, TAU);
            c.lineTo(dx + w, floor - 0.2);
            c.closePath();
          };
          pen.form(white, frame(0.33, 0.72));
          pen.form(deepBlue, frame(0.27, 0.72));
          pen.clip(frame(0.27, 0.72), () => {
            pen.disc(snow, dx - 0.1, floor - 0.14, 0.34, 0.2);
            pen.disc(snow, dx + 0.2, floor - 0.12, 0.3, 0.16);
            for (let i = 0; i < 9; i++) pen.disc(snow, dx - 0.24 + ((i * 7) % 9) * 0.06, floor - 1 + i * 0.075, 0.014);
          });
          star(dx, floor - 0.6, 0.47 * starSize, 0, 0.2);
          baker(1, dx - 0.52, 0.72, 'carry', { pose: { hip: [-0.1, -0.44], neck: [0.05, -0.74], hands: [[0.2, -0.68], [0.22, -0.52]], feet: [[-0.3, -0.04], [0.02, -0.03]], mood: 'puff', legs: [1, -1] } });
          littleOne(2, dx + 0.52, 0.52, [[0.14, -0.62], [0.26, -0.42]], true);
        } else if (story === 1) {
          // ── Licked bare ─────────
          star(x - 0.12, ground - radius * 0.86, radius, 0, 0.12, true);
          littleOne(1, x + 0.3, 0.6, [[0.2, -0.34], [0.26, -0.5]], true, true);
          baker(2, wx + 0.06, 0.74, 'point', { mirror: true });
        } else if (story === 2) {
          // ── Butter ─────────
          pen.disc(withAlpha(ink, 0.2), x + 0.02, ground + 0.01, 0.38, 0.03);
          pen.at(x, ground, 0.92, (p) => goat(p, distinct(wall, [white, cream, line], 90), t.tone(38, 0.6, 0.66), distinct(white, [t.red, t.blue], 80), cream, () => {
            const butter = t.tone(48, 0.82, 0.9);
            p.box(butter, -0.25, -0.83, 0.42, 0.27, 0.03);
            p.box(light(look, butter, 0.4), -0.28, -0.87, 0.48, 0.07, 0.03);
            p.facet(deep(look, butter, 0.24), ...starPoints(-0.04, -0.7, 0.08));
          }), 0, own[3] < 0.5, 0.014);
          littleOne(1, wx - 0.04, 0.54, [[-0.22, -0.4], [0.24, -0.66]], own[3] >= 0.5);
          star(x + 0.52, top + 0.58, radius * 0.5, 1, 0);
          pen.line(distinct(wall, [cream, line], 80), 0.012, [x + 0.52, top + 0.13], [x + 0.52, top + 0.58 - radius * 0.5]);
        } else if (story === 3) {
          // ── The oven, and a heart of smoke ─────────
          const tile = distinct(wall, [cream, t.green, white], 90);
          pen.limb(line, [[x - 0.3, floor - 0.86], [x - 0.3, top + 0.42]], [0.055, 0.055]);
          pen.box(tile, x - 0.62, floor - 0.92, 0.64, 0.8, [0.12, 0.12, 0.01, 0.01]);
          const seam = distinct(tile, [t.blue, line], 70);
          for (const [tx, ty] of [[-0.5, -0.82], [-0.3, -0.82], [-0.1, -0.82], [-0.54, -0.6], [-0.06, -0.6], [-0.54, -0.38], [-0.06, -0.38]]) pen.facet(seam, ...starPoints(x + tx, floor + ty, 0.055));
          pen.form(ink, (c) => {
            c.moveTo(x - 0.47, floor - 0.24);
            c.lineTo(x - 0.47, floor - 0.5);
            c.arc(x - 0.3, floor - 0.5, 0.17, Math.PI, TAU);
            c.lineTo(x - 0.13, floor - 0.24);
            c.closePath();
          });
          for (const [fx, fh, color] of [[-0.38, 0.16, t.red], [-0.23, 0.18, t.red], [-0.3, 0.26, t.gold]] as const) pen.blob(color, [[x + fx, floor - 0.26 - fh], [x + fx + 0.06, floor - 0.32], [x + fx, floor - 0.25], [x + fx - 0.06, floor - 0.32]], 0);
          const smoke = lerpColor(wall, white, 0.72);
          pen.stroke(smoke, 0.075, (c) => {
            const [hx, hy] = [x + 0.02, top + 0.44];
            c.moveTo(x - 0.3, top + 0.4);
            c.quadraticCurveTo(x - 0.24, hy + 0.26, hx, hy + 0.2);
            c.bezierCurveTo(hx - 0.36, hy - 0.02, hx - 0.16, hy - 0.26, hx, hy - 0.09);
            c.bezierCurveTo(hx + 0.16, hy - 0.26, hx + 0.36, hy - 0.02, hx, hy + 0.2);
          });
          baker(1, x + 0.36, 0.76, 'carry', { mirror: true, extra: { held: [null, (h) => {
            h.limb(t.brown, [[-0.14, 0.06], [0.3, -0.04]], [0.015, 0.015]);
            h.ball(t.brown, 0.4, -0.06, 0.15, 0.04, -0.2);
          }] } });
          star(x - 0.04, floor - 0.58, radius * 0.38, 2, 0.2);
        } else if (story === 4) {
          // ── Hung up at once ─────────
          const rope = distinct(wall, [cream, line], 80);
          pen.line(rope, 0.016, [x + 0.12, top + 0.13], [x + 0.12, floor - 1]);
          star(x + 0.12, floor - 0.82, radius, 0, 0);
          for (const s of [-1, 1]) pen.line(t.tone(34, 0.62, 0.7), 0.028, [x - 0.42 + s * 0.075, ground], [x - 0.34 + s * 0.06, floor - 0.98]);
          for (let i = 0; i < 6; i++) pen.line(t.tone(34, 0.62, 0.7), 0.022, [x - 0.48 + i * 0.012, ground - 0.1 - i * 0.14], [x - 0.35 + i * 0.012, ground - 0.1 - i * 0.14]);
          if (own[1] <= bakers) folk(pen, folkAt(row, col, 1), wall, x - 0.4, ground - 0.36, 0.62, 'point', { colors: cloths, floating: true, wear: { hat: 'bobble', hatColor: distinct(wall, [t.red, white], 80), sleeve: 0.95 } });
          littleOne(2, x + 0.4, 0.5, [[-0.26, -0.7], [0.26, -0.7]]);
        } else if (story === 5) {
          // ── The table with the icing ─────────
          const wood = t.tone(30, 0.6, 0.66);
          baker(1, x - 0.26, 0.78, 'carry', { extra: { held: [null, (h) => {
            h.poly(white, [[-0.02, -0.12], [0.1, -0.08], [0.06, 0.08]]);
            h.line(t.red, 0.02, [0, -0.1], [0.08, -0.07]);
          }] } });
          for (const s of [-1, 1]) pen.box(deep(look, wood, 0.2), x + 0.12 + s * 0.4 - 0.03, ground - 0.34, 0.06, 0.36, 0.01);
          pen.box(wood, x - 0.36, ground - 0.38, 0.96, 0.07, 0.02);
          pen.at(x + 0.16, ground - 0.5, 1, (p) => {
            p.ctx.scale(1, 0.46);
            p.at(0, 0, radius * 0.95, (q) => bigStar(q, doughOf(place, wall)), 0.1, false, 0.035);
          });
          littleOne(2, wx + 0.02, 0.54, [[-0.24, -0.6], [0.2, -0.4]]);
        } else {
          // ── Two and a star between them ─────────
          baker(1, x - 0.48, 0.74, 'carry');
          star(x, ground - 0.52, radius * 0.98, 0, own[4] * 0.4 - 0.2);
          littleOne(2, x + 0.48, 0.56, [[0.18, -0.6], [0.24, -0.5]], true);
        }
        // Some small ones cool on the floor
        if (own[5] < 0.6 && story !== 2) pen.at(wx + 0.1 - own[6] * 0.2, ground + 0.015, 1, (p) => {
          p.ctx.scale(1, 0.4);
          p.at(0, 0, 0.12, (q) => bigStar(q, doughOf(place + 3, wall)), 0, false, 0.07);
        });
      }
    }
    ctx.restore();
  },
};
