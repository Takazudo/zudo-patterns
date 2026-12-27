import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.85, max: 1.12, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'inkOffset', label: 'Ink Offset', min: 0.4, max: 1.8, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'waterBands', label: 'Water Bands', min: 2, max: 7, step: 1, defaultValue: 4 },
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

/** The outline of a limb with round ends, to fill and to clip */
function limbShape(points: readonly Dot[], widths: readonly number[], steps = 8): (c: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  return (c) => {
    for (const [i, [x, y, w]] of spots.entries()) c.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
    c.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
    for (let i = last; i >= 0; i--) c.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
    c.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
    c.closePath();
  };
}

// ── Flamingos ─────────

interface Posture {
  neck: readonly Dot[];
  /** Where the beak points, 0 is to the right, a quarter turn is down */
  beak: number;
  /** The beak bends to the other side when the bird looks back */
  back?: boolean;
  legs: readonly (readonly Dot[])[];
  wing: 'fold' | 'up' | 'open';
  lift?: number;
  asleep?: boolean;
}
const STAND: readonly Dot[] = [[0.02, -0.56], [0.05, -0.3], [0.03, -0.01]];
const TUCKED: readonly Dot[] = [[-0.03, -0.56], [0.15, -0.36], [-0.08, -0.32]];
const POSTURES: readonly Posture[] = [
  { neck: [[0.17, -0.68], [0.34, -0.74], [0.27, -0.94], [0.18, -1.08], [0.28, -1.2]], beak: 0.5, legs: [TUCKED, STAND], wing: 'fold' },
  { neck: [[0.17, -0.68], [0.36, -0.72], [0.43, -0.52], [0.36, -0.3], [0.41, -0.17]], beak: 0.95, legs: [[[-0.03, -0.56], [-0.08, -0.3], [-0.14, -0.01]], STAND], wing: 'fold' },
  { neck: [[0.17, -0.68], [0.33, -0.78], [0.26, -1], [0.08, -1.1], [-0.08, -1.02]], beak: 2.5, back: true, legs: [TUCKED, STAND], wing: 'fold' },
  { neck: [[0.16, -0.68], [0.28, -0.84], [0.25, -1.04], [0.29, -1.24]], beak: 0.15, legs: [[[-0.03, -0.56], [-0.18, -0.34], [-0.26, -0.04]], [[0.03, -0.56], [0.14, -0.32], [0.2, -0.01]]], wing: 'fold' },
  { neck: [[0.17, -0.68], [0.32, -0.78], [0.24, -0.93], [0.08, -0.86], [0, -0.78]], beak: 2.7, back: true, legs: [TUCKED, STAND], wing: 'fold', asleep: true },
  { neck: [[0.17, -0.7], [0.31, -0.82], [0.24, -1], [0.3, -1.16]], beak: 0.1, legs: [[[-0.03, -0.56], [-0.18, -0.42], [-0.12, -0.22]], [[0.05, -0.56], [0.2, -0.42], [0.1, -0.24]]], wing: 'up', lift: 0.1 },
  { neck: [[0.17, -0.68], [0.32, -0.66], [0.4, -0.82], [0.52, -0.9]], beak: 0.2, legs: [[[-0.04, -0.56], [-0.2, -0.42], [-0.38, -0.36]], [[0.04, -0.56], [0.2, -0.36], [0.24, -0.02]]], wing: 'open' },
  { neck: [[0.17, -0.68], [0.36, -0.68], [0.38, -0.46], [0.28, -0.34]], beak: 2.3, back: true, legs: [[[-0.05, -0.56], [-0.1, -0.3], [-0.14, -0.01]], [[0.02, -0.56], [0.02, -0.3], [0.02, -0.01]]], wing: 'fold' },
  { neck: [[0.16, -0.68], [0.3, -0.82], [0.22, -1], [0.2, -1.17]], beak: -1.1, legs: [[[-0.03, -0.56], [-0.06, -0.3], [-0.1, -0.01]], [[0.04, -0.56], [0.08, -0.3], [0.07, -0.01]]], wing: 'open' },
];
const BODY: readonly Dot[] = [[-0.33, -0.62], [-0.14, -0.76], [0.08, -0.79], [0.22, -0.7], [0.18, -0.57], [0, -0.5], [-0.2, -0.53]];
const WINGS: Record<Posture['wing'], readonly Dot[]> = {
  fold: [[-0.38, -0.64], [-0.1, -0.73], [0.08, -0.7], [0.09, -0.61], [-0.06, -0.56], [-0.24, -0.57]],
  up: [[-0.02, -0.66], [-0.3, -0.92], [-0.36, -1.16], [-0.18, -1.12], [-0.06, -1.18], [0.04, -1.02], [0.1, -0.72]],
  open: [[0.06, -0.7], [-0.2, -0.88], [-0.5, -0.94], [-0.44, -0.8], [-0.5, -0.7], [-0.32, -0.62], [-0.08, -0.6]],
};

/** All outlines of one bird. They turn the same way, so that together they are one shape. */
function flamingo({ neck, legs, wing }: Posture) {
  const [hx, hy] = neck[neck.length - 1];
  return {
    head: [hx, hy] as Dot,
    body: (c: Ctx) => traceSmooth(c, BODY),
    neck: limbShape(neck, [0.055, ...neck.slice(2).map(() => 0.036), 0.034], 7),
    skull: (c: Ctx) => {
      c.moveTo(hx + 0.068, hy);
      c.arc(hx, hy, 0.068, 0, TAU);
    },
    legs: legs.map((leg) => limbShape(leg, [0.022, 0.017, 0.013], 4)),
    wing: (c: Ctx) => traceSmooth(c, WINGS[wing]),
  };
}

/** Lines only outside of another shape, so that parts grow together */
function lineOutside(pen: Pen, color: string, width: number, shape: (c: Ctx) => void, others: readonly ((c: Ctx) => void)[]) {
  const { ctx } = pen;
  ctx.save();
  for (const other of others) {
    ctx.beginPath();
    ctx.rect(-3, -3, 6, 6);
    other(ctx);
    ctx.clip('evenodd');
  }
  pen.stroke(color, width, shape);
  ctx.restore();
}

function beakLines(pen: Pen, key: string, { beak, back = false }: Posture, [hx, hy]: Dot) {
  pen.at(hx, hy, 1, (p) => {
    p.stroke(key, 0.017, (c) => {
      c.moveTo(0.05, -0.045);
      c.quadraticCurveTo(0.15, -0.035, 0.175, 0.05);
      c.quadraticCurveTo(0.17, 0.09, 0.15, 0.1);
      c.quadraticCurveTo(0.11, 0.04, 0.045, 0.045);
    });
    p.form(key, (c) => {
      c.moveTo(0.152, 0);
      c.quadraticCurveTo(0.19, 0.04, 0.152, 0.106);
      c.quadraticCurveTo(0.13, 0.08, 0.118, 0.052);
      c.closePath();
    }, 0);
  }, beak + (back ? Math.PI : 0), back);
}

// scheme-mode: semantic — bg is the paper, two foregrounds are the inks, the darkest colour prints the lines
export const offsetInkFlamingos: PatternGenerator = {
  name: 'offset-ink-flamingos',
  displayName: 'Offset Ink Flamingos',
  description:
    'The pink was printed a little too far to one side, so the flamingos walk beside their colour. One has caught up with it, one wears the blue of the lake, and when the printer turns the screw they all jump.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const inkOffset = getParam(options, paramDefs, 'inkOffset');
    const bands = Math.round(getParam(options, paramDefs, 'waterBands'));

    const look = lookOf(bg, fgColors);
    const { single, night, ink, pale } = look;
    const t = tonesOf(look);
    const { by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.325, 92);
    const [slideX, slideY, firstPose, firstStory, direction] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.014);
    const [across, down] = [1.06, 1.36];
    const [offX, offY] = [slideX * across, slideY * down];

    const key = night ? pale : ink;
    const paper = bg;
    const pinkInk = single ? by(night ? 0.52 : 0.62) : night ? near(look, 350, 0.54) : near(look, 352, 0.74);
    const lakeInk = single ? by(night ? 0.3 : 0.84) : night ? near(look, 205, 0.34) : near(look, 205, 0.6);
    const over = night ? 'screen' : 'multiply';
    const slip = 0.075 * inkOffset;
    const [slipX, slipY]: Dot = [slip * (direction < 0.5 ? -1 : 1), slip * 0.5];

    interface Bird { x: number; y: number; size: number; mirror: boolean; posture: Posture; caught: boolean; blue: boolean; seed: number }
    interface Row { floor: number; birds: Bird[]; shop: { x: number; y: number; row: number; col: number }[]; seeds: { x: number; own: number[]; row: number; col: number }[] }
    const rows: Row[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + 0.4; row++) {
      const floor = row * down + offY + down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const now: Row = { floor, birds: [], shop: [], seeds: [] };
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + (col - 1) * across < halfX; col++) {
        const own = rolls(cellAt(row, col), 8);
        const place = wrap(col + row * 3 + Math.floor(firstStory * 8), 8);
        const x = shift + col * across;
        now.seeds.push({ x, own, row, col });
        // The printer has one place in eight, and his neighbours jump
        if (place === 0) {
          now.shop.push({ x, y: floor - 0.12, row, col });
          continue;
        }
        const jumps = place === 1 || place === 7;
        const pose = POSTURES[wrap(col * 2 + row * 5 + Math.floor(firstPose * POSTURES.length), POSTURES.length)];
        const front = own[0] < 0.4;
        now.birds.push({
          x: x + (own[1] - 0.5) * 0.08,
          y: floor - (front ? 0.06 : 0.2),
          size: birdSize * (front ? 1 : 0.92),
          mirror: place === 1 ? false : place === 7 ? true : own[2] < 0.5,
          posture: jumps ? POSTURES[5] : pose === POSTURES[5] ? POSTURES[8] : pose,
          caught: place === 4,
          blue: place === 6,
          seed: own[3],
        });
      }
      rows.push(now);
    }
    const layer = (blend: GlobalCompositeOperation, dx: number, dy: number, draw: () => void) => {
      ctx.save();
      ctx.translate(dx, dy);
      ctx.globalCompositeOperation = blend;
      draw();
      ctx.restore();
    };
    const placed = ({ x, y, size, mirror, posture }: Bird, draw: (p: Pen, shapes: ReturnType<typeof flamingo>) => void) => {
      pen.at(x, y - (posture.lift ?? 0) * 0.9, size, (p) => draw(p, flamingo(posture)), 0, mirror);
    };
    const fillBird = (bird: Bird, color: string) => placed(bird, (_, { body, neck, skull, legs, wing }) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const part of [body, neck, skull, ...legs]) part(ctx);
      if (bird.posture.wing !== 'fold') wing(ctx);
      ctx.fill();
    });
    const [x0, wide] = [-halfX - 0.2, halfX * 2 + 0.4];
    const waves = Math.ceil(halfX / 0.2) + 2;
    const swell = (y: number, amp: number, phase: number): Dot[] => Array.from({ length: waves * 2 + 1 }, (_, i) => [(i - waves) * 0.2, y + (wrap(i - waves + phase, 2) ? amp : -amp)]);
    const reedsOf = ({ x, own }: Row['seeds'][number], floor: number) => Array.from({ length: 4 }, (_, i): readonly Dot[] => {
      const foot = x + across * 0.5 + (i - 1.5) * 0.045;
      return [[foot, floor - 0.05], [foot + (i - 1.5) * 0.03, floor - 0.32], [foot + (i - 1.5) * (0.07 + own[5] * 0.03), floor - 0.5 - ((i * 7 + own[4] * 9) % 3) * 0.1]];
    });

    pen.flat(paper, x0, -halfY - 0.2, wide, halfY * 2 + 0.4);
    // ── First plate: the blue of the lake ─────────
    layer(over, -slipX * 0.3, 0, () => {
      for (const { floor, birds, seeds } of rows) {
        // Dots that thin out upwards
        const dot = 0.075;
        const dots = Math.ceil(halfX / dot) + 1;
        if (unit * dot > 5) {
          ctx.fillStyle = lakeInk;
          ctx.beginPath();
          for (let i = 0; i < 5; i++) for (let k = -dots; k <= dots; k++) {
            const [cx, cy, r] = [(k + (i % 2 ? 0.5 : 0)) * dot, floor - 0.5 - i * dot * 0.86, dot * (0.44 - i * 0.075)];
            ctx.moveTo(cx + r, cy);
            ctx.arc(cx, cy, r, 0, TAU);
          }
          ctx.fill();
        }
        pen.form(lakeInk, (c) => {
          const line = swell(floor - 0.44, 0.02, 0);
          traceSmooth(c, line, false);
          c.lineTo(x0 + wide, floor + 0.04);
          c.lineTo(x0, floor + 0.04);
          c.closePath();
        }, 0);
        for (const seed of seeds) {
          for (const reed of reedsOf(seed, floor)) pen.limb(lakeInk, reed, [0.016, 0.02, 0.004], 0);
        }
        for (const bird of birds) if (bird.blue) fillBird(bird, lakeInk);
      }
    });
    // Bands of the second pass, darker water
    layer(over, 0, 0, () => {
      for (const { floor } of rows) for (let i = 0; i < bands; i++) {
        const y = floor - 0.36 + (i * 0.37) / bands;
        pen.curve(lakeInk, 0.15 / bands, swell(y, 0.014, i));
      }
    });
    // ── Second plate: the pink, a little too far over ─────────
    layer(over, slipX, slipY, () => {
      for (const { floor, seeds } of rows) for (const { x, own } of seeds) {
        // A round sun patch on the paper behind some birds
        if (own[6] < 0.3) pen.disc(lerpColor(paper, pinkInk, 0.4), x + across * 0.5, floor - 1.02, 0.16);
      }
      for (const { birds } of rows) for (const bird of birds) if (!bird.caught && !bird.blue) fillBird(bird, pinkInk);
    });
    layer(over, 0, 0, () => {
      for (const { birds } of rows) for (const bird of birds) if (bird.caught) fillBird(bird, pinkInk);
    });

    // ── Last plate: the lines ─────────
    for (const { floor, birds, seeds } of rows) {
      for (const seed of seeds) for (const [i, reed] of reedsOf(seed, floor).entries()) {
        pen.curve(key, 0.012, reed);
        if (i % 2) pen.limb(key, [[reed[2][0], reed[2][1] - 0.02], [reed[2][0] + 0.004, reed[2][1] + 0.1]], [0.019, 0.019], 0);
      }
      for (const bird of birds) {
        if (!bird.posture.lift) for (const [k, leg] of bird.posture.legs.entries()) {
          const [fx, fy] = leg[leg.length - 1];
          if (fy < -0.1) continue;
          const px = bird.x + fx * bird.size * (bird.mirror ? -1 : 1);
          pen.stroke(key, 0.011, (c) => c.ellipse(px, bird.y + 0.005, 0.1 + k * 0.02, 0.022, 0, 0.1, Math.PI * 1.1));
        }
        placed(bird, (p, { body, neck, skull, legs, wing, head }) => {
          for (const leg of legs) lineOutside(p, key, 0.013, leg, [body]);
          lineOutside(p, key, 0.02, body, bird.posture.wing === 'fold' ? [neck] : [neck, wing]);
          lineOutside(p, key, 0.02, neck, [body, skull]);
          lineOutside(p, key, 0.02, skull, [neck]);
          if (bird.posture.wing === 'fold') {
            p.curve(key, 0.016, WINGS.fold.slice(1));
            for (const k of [0, 1, 2]) p.curve(key, 0.014, [[-0.38 + k * 0.02, -0.63 + k * 0.03], [-0.24, -0.645 + k * 0.035], [-0.08, -0.66 + k * 0.035]]);
          } else {
            p.stroke(key, 0.02, wing);
            const tip: Dot = bird.posture.wing === 'up' ? [-0.18, -1.02] : [-0.4, -0.8];
            for (const k of [-1, 0, 1]) p.line(key, 0.013, [mix(0, tip[0], 0.45) + k * 0.04, mix(-0.68, tip[1], 0.45) - k * 0.02], [tip[0] + k * 0.08, tip[1] + k * (bird.posture.wing === 'up' ? 0.01 : 0.09)]);
          }
          beakLines(p, key, bird.posture, head);
          const [ex, ey] = [head[0] + Math.cos(bird.posture.beak) * 0.012, head[1] - 0.014];
          if (bird.posture.asleep) p.arc(key, 0.012, ex, ey, 0.024, 0.1, Math.PI - 0.1);
          else p.disc(key, ex, ey, 0.015, 0.019);
          if (bird.posture.lift) for (const s of [-1, 0, 1]) p.line(key, 0.016, [s * 0.12, 0.02], [s * 0.15, 0.09]);
        });
      }
    }

    // ── The printers with the screw ─────────
    for (const { shop } of rows) for (const { x, y, row, col } of shop) {
      const wood = lerpColor(paper, lakeInk, 0.5);
      const steel = lerpColor(paper, key, night ? 0.3 : 0.12);
      pen.box(wood, x - 0.46, y - 0.12, 0.92, 0.1, 0.01);
      for (const s of [-1, 1]) pen.box(wood, x + s * 0.36 - 0.04, y - 0.03, 0.08, 0.1, 0.01);
      // Thread and nut, and the wheel on top
      const sx = x + 0.17;
      pen.box(steel, sx - 0.08, y - 1.02, 0.16, 0.9, 0.02);
      for (let i = 0; i < 9; i++) pen.line(key, 0.022, [sx - 0.08, y - 0.2 - i * 0.09], [sx + 0.08, y - 0.26 - i * 0.09]);
      pen.poly(pinkInk, [[sx - 0.17, y - 0.42], [sx + 0.17, y - 0.42], [sx + 0.2, y - 0.34], [sx + 0.17, y - 0.26], [sx - 0.17, y - 0.26], [sx - 0.2, y - 0.34]]);
      pen.limb(steel, [[sx - 0.34, y - 0.6], [sx + 0.34, y - 0.6]], [0.026, 0.026]);
      for (const s of [-1, 1]) pen.ball(pinkInk, sx + s * 0.35, y - 0.6, 0.055);
      pen.ball(steel, sx, y - 1.02, 0.11, 0.05);
      folk(pen, folkAt(row, col), paper, x - 0.24, y - 0.12, 0.74, 'cheer', {
        floating: true,
        colors: [lakeInk, pinkInk, key],
        wear: { hat: 'cap', hatColor: lakeInk, legs: 'trousers', top: paper, trim: lakeInk, cloth: 1, low: lakeInk, sleeve: 0.45 },
        pose: { face: 1, hands: [[0.12, -0.64], [0.23, -0.65]], neck: [0.02, -0.78], mood: 'puff', arms: [-1, -1] },
      });
      // Which way it moves
      const side = slipX < 0 ? -1 : 1;
      for (const k of [0, 1]) pen.line(key, 0.022, [sx + side * (0.02 + k * 0.09) - side * 0.04, y - 1.2], [sx + side * (0.06 + k * 0.09) - side * 0.04, y - 1.16], [sx + side * (0.02 + k * 0.09) - side * 0.04, y - 1.12]);
    }
    ctx.restore();
  },
};
