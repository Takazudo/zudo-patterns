import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'duneFlow', label: 'Dune Flow', min: 0.4, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'camelSize', label: 'Camel Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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
const WALK: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.16, -0.5], [-0.12, -0.48]], feet: [[-0.17, -0.02], [0.15, 0]] };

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

// ── Camels, facing right ─────────

interface Camel {
  coat: string;
  cloth: readonly [string, string, string];
  print: number;
  head: 'up' | 'down' | 'watch';
  /** The dune has begun to take the first hump */
  sandy?: readonly [string, string];
}

function camelHead(pen: Pen, { coat, cloth, head }: Camel) {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  pen.poly(deep(look, coat, 0.25), [[-0.75, -0.55], [-0.62, -1.15], [-0.25, -0.75]]);
  pen.blob(coat, [[-0.9, -0.2], [-0.5, -0.85], [0.3, -0.78], [1.1, -0.35], [1.75, -0.2], [1.95, 0.25], [1.6, 0.62], [0.9, 0.55], [0.2, 0.72], [-0.6, 0.62]]);
  pen.disc(light(look, coat, 0.35), 1.5, 0.24, 0.42, 0.32, 0.1);
  if (head === 'watch') pen.disc(dark, 0.36, -0.2, 0.17, 0.2);
  else {
    pen.arc(dark, 0.14, 0.36, -0.24, 0.27, 0.15, Math.PI - 0.15);
    for (const k of [0.18, 0.4, 0.6]) pen.line(dark, 0.07, [k, -0.04], [k + 0.04, 0.08]);
  }
  pen.disc(dark, 1.72, 0.0, 0.08, 0.06);
  pen.curve(dark, 0.09, [[1.8, 0.36], [1.4, 0.44], [1.1, 0.32]]);
  // Halter
  pen.line(cloth[1], 0.13, [0.86, -0.42], [0.8, 0.54]);
  pen.line(cloth[1], 0.13, [0.82, 0.26], [-0.6, 0.3]);
  pen.poly(coat, [[-0.72, -0.4], [-0.86, -1.08], [-0.36, -0.7]]);
  pen.blob(deep(look, coat, 0.35), [[-0.3, -0.72], [0, -1.02], [0.3, -0.78], [0, -0.62]]);
}

const LYING: readonly Dot[] = [[-0.84, 0.06], [-0.86, -0.24], [-0.66, -0.44], [-0.42, -0.72], [-0.14, -0.46], [0.16, -0.74], [0.42, -0.42], [0.62, -0.26], [0.64, 0.06]];

function blanket(pen: Pen, cloth: Camel['cloth'], print: number, x0: number, x1: number, y0: number, y1: number) {
  pen.clip((c) => c.rect(x0, y0, x1 - x0, y1 - y0), () => design(pen, print, x0, y0, x1 - x0, y1 - y0, cloth));
  pen.flat(cloth[1], x0, y1 - 0.045, x1 - x0, 0.045);
  const n = Math.round((x1 - x0) / 0.1);
  for (let i = 0; i <= n; i++) pen.line(cloth[2], 0.025, [mix(x0, x1, i / n), y1], [mix(x0, x1, i / n), y1 + 0.06]);
  for (const x of [x0, x1]) pen.line(deep(pen.look, cloth[0], 0.6), 0.016, [x, y0], [x, y1]);
}

function lyingCamel(pen: Pen, camel: Camel) {
  const { look } = pen;
  const { coat, cloth, print, head, sandy } = camel;
  const shade = deep(look, coat, 0.16);
  pen.limb(coat, [[-0.8, -0.24], [-0.98, -0.12], [-0.96, 0]], [0.04, 0.03, 0.03]);
  pen.ball(shade, -0.97, 0.01, 0.04, 0.06);
  const low = head === 'down';
  const nape: Dot = low ? [1.24, -0.12] : [0.94, -0.8];
  pen.limb(coat, low ? [[0.42, -0.24], [0.74, -0.06], [1.06, -0.06], nape] : [[0.42, -0.24], [0.74, -0.12], [0.9, -0.42], nape], [0.2, 0.13, 0.1, 0.085]);
  pen.blob(coat, LYING);
  pen.clip((c) => traceSmooth(c, LYING), () => {
    pen.disc(coat, 0.5, -0.2, 0.2);
    // The cloth lies between the humps and over one of them
    blanket(pen, cloth, print, sandy ? -0.2 : -0.62, 0.34, -0.8, -0.16);
  });
  pen.form('transparent', (c) => traceSmooth(c, LYING), pen.rim, deep(look, coat, 0.72));
  if (sandy) {
    const mound: Dot[] = [[-0.92, -0.08], [-0.68, -0.4], [-0.42, -0.76], [-0.2, -0.46], [-0.06, -0.06]];
    pen.blob(sandy[0], [...mound, [-0.5, 0.04]]);
    for (const k of [0.75, 0.5, 0.26]) pen.curve(sandy[1], 0.035, mound.map(([x, y]): Dot => [-0.46 + (x + 0.46) * k, y * k - 0.02]));
  }
  // Knees tucked in
  pen.blob(coat, [[0.12, -0.06], [0.36, -0.2], [0.74, -0.06], [0.76, 0.03], [0.4, 0.06], [0.14, 0.05]]);
  pen.blob(coat, [[-0.8, -0.08], [-0.58, -0.24], [-0.2, -0.05], [-0.16, 0.04], [-0.5, 0.06], [-0.78, 0.05]]);
  pen.at(nape[0], nape[1], 0.145, (p) => camelHead(p, camel), low ? 0.12 : 0.08, false, pen.rim / 0.145);
}

/** On the tips of its toes */
function walkingCamel(pen: Pen, camel: Camel, step: number) {
  const { look } = pen;
  const { coat, cloth, print } = camel;
  const shade = deep(look, coat, 0.2);
  const leg = (x: number, phase: number, tone: string) => {
    const dx = Math.sin((step + phase) * TAU) * 0.13;
    pen.limb(tone, [[x, -0.6], [x + dx * 0.5 + 0.02, -0.34], [x + dx, -0.05]], [0.09, 0.05, 0.036]);
    pen.form(tone, (c) => c.ellipse(x + dx + 0.04, -0.03, 0.075, 0.035, -0.3, 0, TAU));
  };
  leg(0.34, 0.5, shade);
  leg(-0.42, 0, shade);
  pen.limb(coat, [[-0.62, -0.72], [-0.74, -0.58], [-0.72, -0.44]], [0.035, 0.03, 0.03]);
  pen.limb(coat, [[0.4, -0.7], [0.7, -0.6], [0.84, -0.9], [0.88, -1.2]], [0.17, 0.12, 0.09, 0.08]);
  const body: Dot[] = [[-0.64, -0.6], [-0.62, -0.8], [-0.44, -0.92], [-0.26, -1.18], [-0.04, -0.94], [0.18, -1.18], [0.38, -0.9], [0.52, -0.7], [0.4, -0.5], [-0.1, -0.44], [-0.5, -0.46]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(coat, 0.42, -0.68, 0.16);
    blanket(pen, cloth, print, -0.44, 0.34, -1.24, -0.6);
  });
  pen.form('transparent', (c) => traceSmooth(c, body), pen.rim, deep(look, coat, 0.72));
  leg(-0.48, 0.5, coat);
  leg(0.4, 0, coat);
  pen.at(0.9, -1.2, 0.14, (p) => camelHead(p, camel), 0.05, false, pen.rim / 0.14);
}

function lizard(pen: Pen, skin: string, mark: string) {
  const { look } = pen;
  for (const x of [-0.16, 0.2]) pen.line(deep(look, skin, 0.3), 0.045, [x, -0.08], [x + 0.1, -0.05], [x + 0.08, 0.01]);
  pen.limb(skin, [[0.36, -0.14], [0.1, -0.12], [-0.22, -0.09], [-0.52, -0.05], [-0.78, -0.14], [-0.72, -0.26]], [0.05, 0.085, 0.07, 0.04, 0.025, 0.012]);
  pen.blob(skin, [[0.3, -0.23], [0.46, -0.24], [0.62, -0.13], [0.44, -0.06], [0.28, -0.07]]);
  for (const x of [-0.2, -0.04, 0.12]) pen.disc(mark, x, -0.12, 0.032);
  pen.disc(distinct(skin, [look.ink, look.pale], 90), 0.45, -0.17, 0.025);
}

/** People sleepwalk with the tent: it only has feet */
function movingTent(pen: Pen, tones: readonly [string, string, string], light: string, skin: string, shoe: string) {
  const { look } = pen;
  for (const [x, lift] of [[-0.46, 0], [-0.28, 0.05], [0.02, 0], [0.2, 0.04], [0.44, 0]]) {
    pen.limb(skin, [[x, -0.2], [x + 0.02, -0.05 - lift]], [0.036, 0.03]);
    pen.ball(shoe, x + 0.05, -0.03 - lift, 0.065, 0.034);
  }
  const shape: Dot[] = [[-0.68, -0.14], [-0.6, -0.44], [0, -0.96], [0.6, -0.44], [0.68, -0.14]];
  pen.poly(tones[0], shape);
  pen.clip((c) => {
    for (const p of shape) c.lineTo(...p);
    c.closePath();
  }, () => {
    for (let i = -3; i <= 3; i += 2) pen.facet(tones[1], [0, -0.96], [i * 0.2 - 0.1, -0.44], [i * 0.2 - 0.1, 0], [i * 0.2 + 0.1, 0], [i * 0.2 + 0.1, -0.44]);
    pen.flat(tones[2], -0.8, -0.47, 1.6, 0.06);
  });
  pen.poly(light, [[-0.02, -0.5], [0.13, -0.14], [-0.16, -0.14]]);
  for (let i = 0; i < 9; i++) pen.disc(tones[2], -0.6 + i * 0.15, -0.13, 0.032);
  pen.line(look.ink, 0.03, [0, -0.94], [0, -1.12]);
  pen.poly(tones[2], [[0, -1.12], [0.2, -1.06], [0, -1]]);
}

// scheme-mode: semantic — bg tints the night, warm tones for the sand, foregrounds for cloths
export const whisperingDuneCamels: PatternGenerator = {
  name: 'whispering-dune-camels',
  displayName: 'Whispering Dune Camels',
  description:
    'The dunes move at night, and the camels lie still so as not to wake them: one hump is sand already, a tent walks to the next oasis on many feet, a lizard rides the ridge, and the moon has footprints.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flow = getParam(options, paramDefs, 'duneFlow');
    const camelSize = getParam(options, paramDefs, 'camelSize');
    const travellers = getParam(options, paramDefs, 'travellers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 40);
    const [slideX, moonX, first, dye, turn, phase] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const starAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.02);
    const { ink, pale, single, night } = look;
    const scale = getOversampleScale(options);
    const [seenX, seenY] = [halfX / scale, halfY / scale];

    const sky = single ? lerpColor(ink, pale, 0.05) : lerpColor(near(look, 235, 0.17), ink, night ? 0.4 : 0.2);
    const sands = single
      ? [0.3, 0.42, 0.55, 0.68, 0.8, 0.62, 0.46].map((k) => lerpColor(ink, pale, k * 0.8))
      : [[18, 0.34], [22, 0.42], [28, 0.5], [34, 0.58], [38, 0.66], [30, 0.54], [22, 0.45]].map(([hue, level]) => lerpColor(near(look, hue, night ? level * 0.86 : level), near(look, 290, 0.3), 0.22));
    const edge = lerpColor(sands[4], pale, 0.4);
    const coats = single ? [0.96, 0.18, 0.88].map((k) => lerpColor(ink, pale, k)) : [lerpColor(near(look, 36, 0.8), pale, 0.45), lerpColor(near(look, 24, 0.24), ink, 0.2), lerpColor(near(look, 30, 0.74), pale, 0.2), pale];

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const gold = single ? pale : lerpColor(near(look, 48, 0.86), pale, 0.4);
    // Stars, and a moon that somebody has walked over
    const horizon = -seenY + 1.32;
    for (let i = Math.floor(-halfX / 0.5) - 1; i * 0.5 < halfX; i++) for (let j = 0; j < 4; j++) {
      const [a, b, c] = rolls(starAt(i, j), 3);
      if (c < 0.36) continue;
      const [x, y] = [(i + a) * 0.5, -seenY + (j + b) * 0.42];
      if (c > 0.9) pen.at(x, y, 0.09, (p) => p.poly(gold, [[0, -1], [0.22, -0.22], [1, 0], [0.22, 0.22], [0, 1], [-0.22, 0.22], [-1, 0], [-0.22, -0.22]], 0));
      else pen.disc(gold, x, y, 0.018 + c * 0.014);
    }
    const [mx, my, mr] = [(moonX - 0.5) * seenX * 1.3, -seenY + 0.62, 0.5];
    pen.disc(lerpColor(sky, gold, 0.16), mx, my, mr * 1.3);
    pen.disc(gold, mx, my, mr);
    const print = lerpColor(gold, single ? ink : near(look, 30, 0.4), 0.5);
    for (let i = 0; i < 6; i++) {
      const at = polar(mr * (0.76 - i * 0.29), 2.5 + turn * 0.5, mx, my);
      pen.at(at[0] + (i % 2 ? 0.05 : -0.05), at[1] + (i % 2 ? 0.045 : -0.045), 0.05, (p) => {
        p.disc(print, 0, 0, 0.62, 0.92);
        p.disc(print, 0, 1.25, 0.4, 0.36);
      }, 2.5 + turn * 0.5 - Math.PI / 2);
    }

    const pitch = 1.34;
    const rows = Math.ceil((halfY - horizon) / pitch) + 1;
    /** Crest of a dune, with long uneven waves */
    const crest = (k: number, x: number) => {
      const u = x + slideX * 40;
      const p = phase * 9 + k * 2.3;
      return horizon + k * pitch + flow * (0.32 * Math.sin(u * 0.62 + p) + 0.15 * Math.sin(u * 1.27 - p * 1.7) + 0.03 * Math.sin(u * 2.3 + p));
    };
    const samples = Math.ceil((halfX * 2) / 0.16) + 2;
    const xs = Array.from({ length: samples + 1 }, (_, i) => -halfX - 0.1 + (i * (halfX * 2 + 0.2)) / samples);
    const across = 2.62;
    for (let k = 0; k <= rows; k++) {
      if (horizon + k * pitch - 1.9 > halfY) break;
      // The bands go over from one crest to the next
      const bands = unit < 60 ? 4 : 6;
      for (let j = 0; j < bands; j++) {
        const t = (j / bands) ** 1.15;
        pen.form(sands[wrap(j + k * 2, sands.length)], (c) => {
          for (const x of xs) c.lineTo(x, mix(crest(k, x), crest(k + 1, x + 0.3), t));
          c.lineTo(halfX + 0.2, horizon + (k + 1) * pitch + 0.5);
          c.lineTo(-halfX - 0.2, horizon + (k + 1) * pitch + 0.5);
          c.closePath();
        }, 0);
        if (j === 0) pen.stroke(edge, 0.035, (c) => {
          for (const x of xs) c.lineTo(x, crest(k, x) + 0.01);
        });
      }
      if (k > rows) break;
      // Everybody on this ridge
      const shift = (slideX - 0.5) * across + wrap(k, 2) * across * 0.5;
      for (let n = Math.floor((-halfX - shift) / across) - 1; n * across + shift < halfX + 1.3; n++) {
        const own = placeAt(k, n);
        const [dx, flip, cloth, coatRoll, mood, guest, step] = rolls(own, 7);
        const x = n * across + shift + (dx - 0.5) * 0.4;
        const y = crest(k, x);
        const tilt = Math.atan((crest(k, x + 0.4) - crest(k, x - 0.4)) / 0.8) * 0.85;
        const story = wrap(n * 3 + k * 4 + Math.floor(first * 9), 9);
        const mirror = flip < 0.5;
        const sand = sands[wrap(k * 2, sands.length)];
        const coat = distinct(sand, [coats[Math.floor(coatRoll * coats.length)], ...coats, pale, ink], 85);
        const colors = trio(look, pool, Math.floor(cloth * 600) + Math.floor(dye * 6));
        const camel: Camel = { coat, cloth: colors, print: Math.floor(mood * 997), head: mood < 0.4 ? 'up' : mood < 0.68 ? 'down' : 'watch' };
        const person = (px: number, pose: Pose, held?: (pen: Pen) => void) => {
          const u = x + px;
          const wear = wearOf(look, own, k === 0 ? sky : sands[wrap(k * 2 - 2, sands.length)], pool);
          pen.at(u, crest(k, u) + 0.02, 0.72, (p) => drawPerson(p, { ...wear, hat: 'turban', legs: 'skirt', sleeve: 0.95 }, pose, { held: [null, held ?? null] }), 0, mirror);
        };
        if (story === 4 && guest < travellers) {
          pen.at(x, y, 1.06, (p) => movingTent(p, colors, gold, look.skins[wrap(n, look.skins.length)], distinct(sand, [ink, pale], 60)), tilt, mirror);
          person(mirror ? -0.98 : 0.98, { ...WALK, hands: [[0.24, -0.74], [0.16, -0.68]], mood: 'puff' }, (h) => {
            // A lamp, turned low
            h.line(ink, 0.02, [0, 0], [0.03, 0.1]);
            h.disc(withAlpha(gold, 0.3), 0.03, 0.19, 0.2);
            h.box(gold, -0.03, 0.12, 0.12, 0.15, 0.03);
          });
          continue;
        }
        if (story === 7) {
          pen.at(x, y + 0.02, camelSize, (p) => walkingCamel(p, camel, step), tilt * 0.6, mirror);
          if (guest < travellers) person(mirror ? -1.12 : 1.12, { ...WALK, hands: [[-0.12, -0.5], [0.12, -0.8]], mood: 'puff' });
          continue;
        }
        pen.at(x, y + 0.03, camelSize, (p) => lyingCamel(p, { ...camel, head: story === 0 ? 'watch' : camel.head, sandy: story === 0 || story === 5 ? [sands[wrap(k * 2, sands.length)], edge] : undefined }), tilt, mirror);
        if (story === 2) {
          const u = x + (mirror ? -1.24 : 1.24) * camelSize;
          const skin = distinct(sand, [near(look, 140, 0.46), pale, ink], 70);
          pen.at(u, crest(k, u) + 0.01, 0.62, (p) => lizard(p, skin, distinct(skin, [gold, ink], 70)), Math.atan((crest(k, u + 0.3) - crest(k, u - 0.3)) / 0.6), mirror);
        } else if (story === 6 && guest < travellers) {
          // Leans on the camel and sleeps too
          person(mirror ? 1.04 : -1.04, { hip: [0, -0.1], neck: [0.12, -0.4], hands: [[0.16, -0.14], [0.2, -0.14]], feet: [[-0.38, -0.02], [-0.42, -0.01]], legs: [-1, -1], mood: 'sleep', nod: 0.3 });
        }
      }
    }
    ctx.restore();
  },
};
