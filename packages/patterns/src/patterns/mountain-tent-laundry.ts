import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peakSize', label: 'Peak Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothDesigns', label: 'Cloth Designs', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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
const PUSH: Pose = { hip: [-0.1, -0.42], neck: [0.06, -0.71], hands: [[0.22, -0.6], [0.3, -0.42]], feet: [[-0.3, 0], [0.05, 0]] };
/** On a seat at the height of 0.26 */
const SIT: Pose = { hip: [0, -0.28], neck: [-0.02, -0.6], hands: [[0.18, -0.38], [0.2, -0.34]], feet: [[0.22, 0], [0.27, 0]] };
const REACH: Pose = { ...STAND, hands: [[0.16, -1.03], [0.22, -0.98]], nod: -0.25 };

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
const single = (look: Look) => look.single;

// ── A cloth over the line. The hem hangs on y = 0, the peak is at -high. ─────────

interface Peak {
  x: number;
  high: number;
  half: number;
  kind: 'sheet' | 'plain' | 'shirt' | 'hanky';
  print: number;
  cloth: readonly [string, string, string];
  /** Where the fold between light and dark meets the hem */
  fold: number;
}

function hem(from: number, to: number, waves: number, by: number): Dot[] {
  return Array.from({ length: waves * 4 + 1 }, (_, i): Dot => [mix(from, to, i / (waves * 4)), Math.sin((i / 4) * TAU) * by]);
}

function drawPeak(pen: Pen, { high, half, kind, print, cloth, fold }: Peak, frost: string) {
  const { look } = pen;
  const top: Dot = [0, -high];
  const flutter = Math.min(0.055, half * 0.045);
  const foot = fold * half;
  // The edges sag a little, as cloth does
  const bend = (side: 1 | -1, t: number): Dot => [side * half * t * (1 - 0.13 * Math.sin(t * Math.PI)), -high * (1 - t)];
  const edge = (side: 1 | -1) => [0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((t) => bend(side, t));
  const left: Dot[] = [top, ...edge(-1), ...hem(-half, foot, 3, flutter)];
  const right: Dot[] = [top, ...edge(1), ...hem(half, foot, 2, flutter)];
  const trace = (points: readonly Dot[]) => (c: Ctx) => {
    for (const p of points) c.lineTo(...p);
    c.closePath();
  };
  for (const [side, points] of [[1, right], [-1, left]] as const) {
    pen.poly(cloth[0], points);
    pen.clip(trace(points), () => {
      // The design runs down each side at its own angle
      const { ctx } = pen;
      ctx.save();
      ctx.transform(1, side * 0.3, 0, 1, side * half * 0.4, -high * 0.5);
      if (kind === 'hanky') {
        pen.flat(cloth[0], -half * 2, -high, half * 4, high * 2);
        for (let i = -3; i < 4; i++) for (let j = -3; j < 4; j++) pen.disc(cloth[1], i * 0.24 + wrap(j, 2) * 0.12, j * 0.2, 0.05);
      } else if (kind === 'sheet') {
        pen.flat(cloth[0], -half * 2, -high, half * 4, high * 2);
        for (let i = -5; i < 6; i++) pen.flat(cloth[1], i * 0.34 - 0.05, -high * 1.2, 0.1, high * 2.4);
      } else design(pen, print, -half * 0.95, -high * 0.8, half * 1.9, high * 1.6, cloth);
      ctx.restore();
      if (side > 0) pen.facet(withAlpha(look.ink, look.night ? 0.36 : 0.27), ...points);
      // Folds start at the peg
      for (const t of side < 0 ? [0.3, 0.66] : [0.45]) {
        const x = mix(side * half, foot, t);
        pen.facet(withAlpha(look.ink, 0.13), [x * 0.16, -high * 0.84], [x + 0.09, 0.1], [x - 0.07, 0.1]);
      }
      const border = points.slice(7).map(([x, y]): Dot => [x, y - 0.09]);
      pen.curve(kind === 'hanky' || kind === 'sheet' ? cloth[1] : cloth[2], flutter * 1.6, border);
      if (kind === 'sheet') {
        // Snow, with teeth
        const reach = 0.4;
        const teeth: Dot[] = side < 0
          ? [[-0.02, -high * 1.1], [-half * 0.7, -high * 1.1], [-half * 0.6, -high * (1 - reach * 1.1)], [-half * 0.33, -high * (1 - reach * 1.35)], [-half * 0.22, -high * (1 - reach * 0.84)], [-half * 0.08, -high * (1 - reach * 1.5)], [foot * reach, -high * (1 - reach)]]
          : [[0, -high * 1.1], [half * 0.7, -high * 1.1], [half * 0.6, -high * (1 - reach * 1.1)], [half * 0.3, -high * (1 - reach * 1.4)], [half * 0.2, -high * (1 - reach * 0.9)], [foot * reach, -high * (1 - reach)]];
        pen.facet(side < 0 ? frost : lerpColor(frost, near(look, 215, 0.5), 0.36), ...teeth);
      }
    });
  }
  if (kind === 'shirt') {
    // Collar at the summit, buttons down the ridge, sleeves over both slopes
    const [tone, trim] = [light(look, cloth[0], 0.25), cloth[1]];
    for (const s of [-1, 1] as const) {
      const [a, b] = [bend(s, 0.2), bend(s, 0.72)];
      pen.limb(s < 0 ? tone : deep(look, tone, 0.22), [[a[0] * 0.9, a[1]], [mix(a[0], b[0], 0.55) + s * 0.12, mix(a[1], b[1], 0.5)], [b[0] + s * 0.14, b[1]]], [0.16, 0.19, 0.17]);
      pen.limb(trim, [[b[0] - s * 0.02, b[1] + 0.09], [b[0] + s * 0.3, b[1] + 0.01]], [0.055, 0.055]);
      pen.poly(s < 0 ? look.pale : deep(look, look.pale, 0.14), [[0, -high - 0.05], [s * 0.3, -high + 0.3], [s * 0.17, -high + 0.54], [foot * 0.16, -high + 0.3]]);
    }
    for (let i = 0; i < 4; i++) {
      const t = 0.36 + i * 0.16;
      pen.ball(look.pale, foot * t, -high * (1 - t), 0.065);
    }
  }
}

function peg(pen: Pen, color: string, x: number, y: number, turn = 0, size = 1) {
  pen.at(x, y, size, (p) => {
    p.box(color, -0.07, -0.16, 0.06, 0.32, 0.02, 0.018);
    p.box(light(p.look, color, 0.3), 0.01, -0.16, 0.06, 0.32, 0.02, 0.018);
    p.line(p.look.ink, 0.03, [-0.08, -0.02], [0.08, -0.02]);
  }, turn);
}

function eagle(pen: Pen, coat: string, wood: string, flap: number) {
  const { look } = pen;
  const gold = near(look, 44, 0.66);
  const white = distinct(coat, [look.pale, look.ink], 80);
  const wing = (tone: string, shift: number) => {
    const up = 0.34 + flap * 0.26;
    pen.poly(tone, [[0.16 + shift, -0.04], [0.02 + shift, -up], [-0.36 + shift, -up - 0.42], [-0.42 + shift, -up - 0.22], [-0.6 + shift, -up - 0.24], [-0.56 + shift, -up - 0.06], [-0.72 + shift, -up + 0.02], [-0.5 + shift, -up + 0.16], [-0.28 + shift, 0.02]]);
  };
  wing(deep(look, coat, 0.3), 0.34);
  pen.poly(white, [[-0.4, -0.06], [-0.86, -0.1], [-0.8, 0.04], [-0.86, 0.18], [-0.4, 0.12]]);
  pen.blob(coat, [[0.4, -0.18], [0.1, -0.2], [-0.46, -0.06], [-0.46, 0.1], [0, 0.22], [0.38, 0.12]]);
  for (const x of [-0.12, 0.08]) {
    pen.line(gold, 0.05, [x, 0.16], [x + 0.03, 0.3]);
    peg(pen, wood, x + 0.04, 0.42, x * 2, 1.1);
  }
  pen.blob(white, [[0.3, -0.2], [0.52, -0.32], [0.7, -0.2], [0.66, 0], [0.42, 0.1], [0.26, 0.02]]);
  pen.blob(gold, [[0.66, -0.2], [0.86, -0.13], [0.84, 0.04], [0.74, -0.02], [0.64, -0.02]]);
  pen.disc(look.ink, 0.56, -0.16, 0.04);
  pen.line(look.ink, 0.03, [0.48, -0.24], [0.62, -0.21]);
  wing(coat, 0);
}

function tub(pen: Pen, wood: string, foam: string, sock: string) {
  const { look } = pen;
  pen.blob(sock, [[0.1, -0.4], [0.34, -0.46], [0.42, -0.2], [0.2, -0.2]]);
  for (const [x, y, r] of [[-0.24, -0.36, 0.11], [-0.06, -0.41, 0.14], [0.13, -0.36, 0.11]]) pen.ball(foam, x, y, r, r, 0, 0.016);
  pen.poly(wood, [[-0.42, -0.34], [0.42, -0.34], [0.34, 0], [-0.34, 0]]);
  for (const x of [-0.18, 0.02, 0.2]) pen.line(deep(look, wood, 0.35), 0.02, [x * 1.1, -0.32], [x * 0.9, -0.02]);
  pen.line(deep(look, wood, 0.55), 0.05, [-0.39, -0.22], [0.39, -0.22]);
}

function basket(pen: Pen, straw: string, cloths: readonly string[]) {
  pen.blob(cloths[0], [[-0.3, -0.24], [-0.2, -0.46], [0.04, -0.48], [0.1, -0.22]]);
  pen.blob(cloths[1], [[-0.02, -0.24], [0.08, -0.42], [0.28, -0.4], [0.32, -0.22]]);
  pen.poly(straw, [[-0.38, -0.27], [0.38, -0.27], [0.29, 0], [-0.29, 0]]);
  for (const y of [-0.18, -0.09]) pen.line(deep(pen.look, straw, 0.35), 0.022, [-0.33, y], [0.33, y]);
}

// scheme-mode: semantic — bg tints the mountain air, foregrounds for the cloths, green for the meadow
export const mountainTentLaundry: PatternGenerator = {
  name: 'mountain-tent-laundry',
  displayName: 'Mountain Tent Laundry',
  description:
    'High up the washing dries in the shape of mountains: snow has fallen on a sheet, somebody has climbed a shirt, the eagle brings the pegs, and the smallest peak of all is a handkerchief with a flag on it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const peakSize = getParam(options, paramDefs, 'peakSize');
    const designs = getParam(options, paramDefs, 'clothDesigns');
    const climbers = getParam(options, paramDefs, 'climbers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.15, 34);
    const [slideX, slideY, first, dyeing, printing] = rolls(forkRand(rand), 5);
    const peakAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const rockAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.026);
    const { ink, pale, single, night } = look;

    const by = (k: number) => lerpColor(ink, pale, k);
    const sky = single ? by(night ? 0.07 : 0.93) : night ? lerpColor(near(look, 235, 0.17), bg, 0.4) : lerpColor(near(look, 205, 0.82), pale, 0.3);
    const rocks = single ? [by(night ? 0.15 : 0.82), by(night ? 0.22 : 0.74)] : [lerpColor(sky, near(look, 230, 0.5), night ? 0.3 : 0.26), lerpColor(sky, near(look, 230, 0.48), night ? 0.46 : 0.42)];
    const meadow = single ? by(night ? 0.3 : 0.62) : lerpColor(near(look, 110, night ? 0.32 : 0.58), bg, 0.1);
    const frost = single ? by(0.97) : lerpColor(pale, near(look, 215, 0.9), 0.12);
    const wood = near(look, 30, 0.52);
    const rope = distinct(sky, [near(look, 20, 0.3), pale], 90);

    const [pitch, across] = [3.2, 2.3];
    const offY = halfY / getOversampleScale(options) - 0.4 - slideY * 0.3;
    for (let row = Math.floor((-halfY - offY) / pitch) - 1; row * pitch + offY - pitch < halfY; row++) {
      const ground = row * pitch + offY;
      if (ground < -halfY - 0.9) continue;
      const shift = (slideX - 0.5) * across * 5 + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      pen.flat(sky, -halfX - 0.2, ground - pitch + 0.42, halfX * 2 + 0.4, pitch);
      // The real ones stand behind and keep quiet
      for (const [layer, tone] of rocks.entries()) {
        const gap = layer ? 1.7 : 2.5;
        for (let i = Math.floor(-halfX / gap) - 2; i * gap < halfX + gap * 1.5; i++) {
          const [a, b, c] = rolls(rockAt(row, i, layer), 3);
          const [x, h, w] = [(i + a * 0.5) * gap, (layer ? 1.25 : 2.0) + b * 0.45, (layer ? 1.3 : 1.7) + c * 0.3];
          const base = ground - 0.1;
          pen.facet(tone, [x - w, base], [x - w * 0.3, base - h * 0.78], [x, base - h], [x + w * 0.4, base - h * 0.62], [x + w, base]);
          pen.facet(lerpColor(tone, ink, 0.1), [x, base - h], [x + w * 0.4, base - h * 0.62], [x + w, base], [x + w * 0.2, base], [x + w * 0.1, base - h * 0.5]);
          if (!layer) pen.facet(lerpColor(tone, pale, night ? 0.3 : 0.7), [x, base - h], [x + w * 0.24, base - h * 0.77], [x + w * 0.08, base - h * 0.7], [x - w * 0.04, base - h * 0.8], [x - w * 0.2, base - h * 0.68], [x - w * 0.26, base - h * 0.81]);
        }
      }
      pen.form(meadow, (c) => {
        c.moveTo(-halfX - 0.2, ground + 0.75);
        for (let i = 0; i <= 40; i++) {
          const x = mix(-halfX - 0.2, halfX + 0.2, i / 40);
          c.lineTo(x, ground - 0.26 + Math.sin(x * 0.8 + row * 2 + slideX * 9) * 0.07);
        }
        c.lineTo(halfX + 0.2, ground + 0.75);
        c.closePath();
      }, 0);
      for (let i = Math.floor(-halfX / 0.42) - 1; i * 0.42 < halfX + 0.42; i++) {
        const [a, b, c] = rolls(rockAt(row, i, 7), 3);
        const [x, y] = [(i + a) * 0.42, ground + 0.12 + b * 0.26];
        for (const d of [-0.04, 0.02]) pen.line(deep(look, meadow, 0.3), 0.022, [x + d, y], [x + d * 2, y - 0.1]);
        if (c > 0.6) pen.disc(c > 0.8 ? pale : near(look, 48, 0.76), x + 0.03, y - 0.13, 0.04);
      }

      const peaks: Peak[] = [];
      for (let k = from; k <= to; k++) {
        const [a, b, c] = rolls(peakAt(row, k), 3);
        const n = wrap(k + row * 2 + Math.floor(first * 5), 5);
        const kind = (['sheet', 'plain', 'shirt', 'plain', 'plain'] as const)[n];
        const tint = k * 3 + row * 2 + Math.floor(dyeing * 60);
        const white = single ? [by(0.62), by(0.76), pale] as const : [near(look, 215, night ? 0.52 : 0.62), near(look, 215, night ? 0.66 : 0.76), pale] as const;
        peaks.push({
          x: (k + (a - 0.5) * 0.14) * across + shift,
          high: (kind === 'sheet' ? 2.34 : kind === 'shirt' ? 2.16 : 1.7 + b * 0.42) * peakSize,
          half: (kind === 'sheet' ? 1.42 : 1.26 + c * 0.1) * peakSize,
          kind,
          print: wrap(k * 5 + row * 7, 12 * 7) % designs + Math.floor(printing * 12),
          cloth: kind === 'sheet' ? white : trio(look, pool, tint),
          fold: 0.2 + b * 0.16,
        });
      }
      // The line runs over every summit
      const above = ground - 0.02;
      for (let i = 0; i < peaks.length - 1; i++) {
        const [a, b] = [peaks[i], peaks[i + 1]];
        const [p, q]: Dot[] = [[a.x, above - a.high], [b.x, above - b.high]];
        pen.curve(rope, 0.04, [p, [mix(p[0], q[0], 0.5), mix(p[1], q[1], 0.5) + 0.2], q]);
      }
      const seen = peaks.filter(({ x, half }) => Math.abs(x) < halfX + half + 0.7);
      for (const peak of [...seen].sort((a, b) => b.high - a.high || a.x - b.x)) pen.at(peak.x, above, 1, (p) => {
        drawPeak(p, peak, frost);
        for (const d of [-0.07, 0.08]) peg(p, wood, d, -peak.high - 0.02, d * 2);
      });

      for (const [i, peak] of peaks.entries()) {
        if (Math.abs(peak.x) > halfX + 2.6) continue;
        const own = folkAt(row, from + i);
        const [r1, r2, r3, r4, r5] = rolls(own, 5);
        const k = from + i;
        const { x, high, half } = peak;
        const top = above - high;
        const person = (px: number, py: number, size: number, pose: Pose, mirror: boolean, hat: Hat, extra: Extras = {}, turn = 0, child = false) => {
          const wear = wearOf(look, own, peak.cloth[0], pool);
          pen.at(px, py, size, (p) => drawPerson(p, { ...wear, hat, child, legs: hat === 'helmet' ? 'trousers' : wear.legs }, pose, extra), turn, mirror, 0.028);
        };
        // On the edge of the cloth, pulling along a rope to the summit
        const slope = (side: 1 | -1, t: number, size: number) => {
          const [sx, sy] = [x + side * half * t * (1 - 0.13 * Math.sin(t * Math.PI)), top + high * t];
          const grip: Dot = [sx - side * size * 0.12, sy - size * 0.78];
          pen.line(rope, 0.034, [x, top + 0.04], grip, [sx + side * 0.12, sy + 0.42]);
          person(sx, sy, size, { hip: [-0.1, -0.4], neck: [-0.06, -0.72], hands: [[0.2, -0.84], [0.1, -0.7]], feet: [[-0.07, 0.08], [0.17, -0.22]], nod: -0.3, mood: r4 < 0.4 ? 'puff' : 'open' }, side > 0, 'helmet');
        };
        const flag = (color: string): Extras => ({ held: [null, (h) => {
          h.line(ink, 0.04, [0, 0.26], [0, -0.62]);
          h.poly(color, [[0, -0.6], [0.44, -0.46], [0, -0.3]]);
        }] });
        const cheer = (px: number, py: number, size: number, side: boolean) => person(px, py, size, { ...STAND, hands: [[-0.24, -0.94], [0.24, -0.72]], arms: [-1, 1], face: 0, mood: 'laugh' }, side, 'helmet', flag(distinct(sky, [pool[Math.floor(r5 * pool.length)], near(look, 5, 0.5), ink], 100)));
        if (peak.kind === 'shirt') cheer(x, top - 0.14, 0.62, r2 < 0.5);
        else if (peak.kind === 'sheet') {
          // Sledging on the snow of the sheet
          const at: Dot = [x - half * 0.27, top + high * 0.3];
          if (r1 < climbers) pen.at(...at, 0.62, (p) => {
            p.limb(near(look, 8, 0.48), [[-0.36, 0.04], [0.2, 0.04], [0.38, -0.1]], [0.045, 0.045, 0.04]);
            const wear = wearOf(look, own, frost, pool);
            drawPerson(p, { ...wear, hat: 'bobble' }, { ...SIT, hip: [-0.12, -0.12], neck: [-0.18, -0.44], hands: [[-0.36, -0.86], [0.1, -0.84]], arms: [-1, 1], feet: [[0.24, -0.04], [0.3, -0.02]], mood: 'laugh' });
          }, -0.98, true, 0.028);
        }
        if (r2 < climbers && peak.kind !== 'sheet') slope(-1, 0.56 + r4 * 0.1, 0.58);
        if (r3 < climbers) slope(1, (peak.kind === 'sheet' ? 0.5 : 0.62) + r5 * 0.1, 0.58);

        // In the gap in front: the handkerchief, a goat at the hem, or the wash
        const gx = x + across * 0.5;
        const floor = ground + 0.2;
        const scene = wrap(k + row * 2 + Math.floor(first * 5), 5);
        if (scene === 0 || scene === 3) {
          const small: Peak = { x: gx, high: 0.62, half: 0.46, kind: 'hanky', print: 0, cloth: [pale, near(look, 5, 0.5), pale], fold: 0.25 };
          for (const s of [-1, 1]) pen.line(deep(look, wood, 0.2), 0.05, [gx + s * 0.62, floor + 0.04], [gx + s * 0.62, floor - 0.7]);
          pen.curve(rope, 0.03, [[gx - 0.62, floor - 0.68], [gx, floor - 0.62], [gx + 0.62, floor - 0.68]]);
          pen.at(gx, floor, 1, (p) => drawPeak(p, small, frost));
          cheer(gx, floor - 0.6, 0.42, r1 < 0.5);
        } else if (scene === 1) {
          const coat = distinct(meadow, [r1 < 0.5 ? pale : by(0.2), pale, ink], 100);
          pen.at(gx - 0.1, floor, 0.86, (p) => drawGoat(p, { coat, mark: distinct(coat, [near(look, 28, 0.42), ink, pale], 80), horn: near(look, 38, 0.62), spots: r2 < 0.5 }, { nose: 0.1, mood: 'happy' }, (held) => held.at(0, 0, 1, (h) => {
            const sock = distinct(coat, [pool[Math.floor(r3 * pool.length)], near(look, 5, 0.5)], 80);
            h.blob(sock, [[-0.07, -0.05], [0.09, -0.05], [0.1, 0.18], [0.26, 0.26], [0.24, 0.37], [0.02, 0.36], [-0.07, 0.2]]);
            h.line(pale, 0.05, [-0.05, 0.06], [0.08, 0.06]);
          }, 0, false, 0.026)), 0, r4 < 0.5);
        } else if (scene === 2) {
          person(gx - 0.44, floor, 0.78, { ...PUSH, hip: [-0.06, -0.44], hands: [[0.36, -0.42], [0.48, -0.4]] }, false, 'scarf');
          pen.at(gx + 0.12, floor + 0.05, 0.92, (p) => tub(p, wood, pale, pool[Math.floor(r1 * pool.length)]));
        } else {
          pen.at(gx + 0.52, floor + 0.04, 0.84, (p) => basket(p, near(look, 40, 0.6), [pool[Math.floor(r1 * pool.length)], pool[Math.floor(r3 * pool.length)]]));
          const cloth = trio(look, pool, k + 2);
          person(gx - 0.12, floor, 0.8, { ...REACH, hands: [[-0.2, -0.98], [0.26, -0.98]], arms: [-1, 1], face: 0, mood: 'smile' }, false, r2 < 0.5 ? 'straw' : 'scarf', { held: [null, (h) => {
            h.poly(cloth[0], [[-0.46, -0.02], [0.02, -0.02], [0.05, -0.38], [-0.49, -0.38]]);
            h.flat(cloth[1], -0.47, -0.26, 0.5, 0.1);
          }] });
        }
        if (wrap(k + row, 3) === 0) {
          const [ex, ey] = [x + across * 0.52, top + (r2 - 0.5) * 0.12 - 0.05];
          pen.at(ex, Math.min(ey, ground - 1.75), 0.72, (p) => eagle(p, distinct(sky, [near(look, 28, 0.34), pale, ink], 110), wood, r5), -0.1, r1 < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
