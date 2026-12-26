import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'seatSize', label: 'Seat Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'moods', label: 'Moods', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'audience', label: 'Audience', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Faces from the front ─────────

type Feel = 'smile' | 'cry' | 'laugh' | 'awe' | 'fear' | 'bored' | 'sleep' | 'hush' | 'chew' | 'cross' | 'kiss' | 'grin';
type Beast = 'cat' | 'dog' | 'bear' | 'rabbit' | 'owl' | 'fox' | 'mouse' | 'pig';

/** Eyes, brows and mouth. The head has a radius of one. */
function features(pen: Pen, feel: Feel, dark: string, wet: string, white: string, gap: number, mouthAt: number, glance: number, brows: string | null) {
  const shut = feel === 'cry' || feel === 'laugh' || feel === 'sleep' || feel === 'kiss';
  for (const s of [-1, 1]) {
    const x = s * gap + glance * 0.08;
    if (shut) {
      const down = feel === 'sleep' || feel === 'kiss' || feel === 'cry';
      pen.arc(dark, 0.09, x, down ? -0.04 : 0.1, 0.15, down ? 0.15 : Math.PI + 0.15, down ? Math.PI - 0.15 : TAU - 0.15);
    } else {
      const big = feel === 'awe' || feel === 'fear' ? 1.3 : 1;
      pen.disc(dark, x, 0.02, 0.095 * big, 0.13 * big);
      pen.disc(white, x + 0.03, -0.03, 0.03 * big);
      if (feel === 'bored') pen.line(dark, 0.09, [x - 0.17, -0.06], [x + 0.17, -0.06]);
    }
    if (brows) {
      // The inner end first
      const [inner, outer] = feel === 'cry' || feel === 'fear' || feel === 'awe' ? [-0.46, -0.32] : feel === 'cross' || feel === 'hush' ? [-0.18, -0.36] : feel === 'bored' ? [-0.26, -0.26] : [-0.34, -0.3];
      pen.line(brows, 0.09, [s * (gap - 0.15), inner], [s * (gap + 0.16), outer]);
    }
  }
  const y = mouthAt;
  if (feel === 'laugh' || feel === 'grin') {
    const w = feel === 'laugh' ? 0.4 : 0.32;
    pen.form(dark, (c) => {
      c.moveTo(-w, y - 0.06);
      c.quadraticCurveTo(0, y + 0.02, w, y - 0.06);
      c.quadraticCurveTo(w * 0.8, y + (feel === 'laugh' ? 0.5 : 0.3), 0, y + (feel === 'laugh' ? 0.5 : 0.3));
      c.quadraticCurveTo(-w * 0.8, y + (feel === 'laugh' ? 0.5 : 0.3), -w, y - 0.06);
    }, 0);
    pen.facet(white, [-w * 0.8, y], [w * 0.8, y], [w * 0.62, y + 0.1], [-w * 0.62, y + 0.1]);
  } else if (feel === 'awe') pen.disc(dark, 0, y + 0.12, 0.13, 0.19);
  else if (feel === 'fear') pen.curve(dark, 0.09, [[-0.26, y + 0.14], [-0.13, y + 0.04], [0, y + 0.14], [0.13, y + 0.04], [0.26, y + 0.14]]);
  else if (feel === 'cry' || feel === 'cross') pen.arc(dark, 0.09, 0, y + 0.28, 0.22, Math.PI * 1.2, Math.PI * 1.8);
  else if (feel === 'bored' || feel === 'hush' || feel === 'chew') pen.line(dark, 0.09, [-0.14, y + 0.08], [0.14, y + 0.08]);
  else if (feel === 'sleep') pen.disc(dark, 0, y + 0.1, 0.08, 0.07);
  else if (feel === 'kiss') pen.disc(dark, glance * 0.2, y + 0.04, 0.09, 0.07);
  else pen.arc(dark, 0.09, 0, y - 0.12, 0.27, 0.2 * Math.PI, 0.8 * Math.PI);
  if (feel === 'cry') for (const s of [-1, 1]) {
    pen.limb(wet, [[s * gap, 0.16], [s * (gap + 0.12), 0.6], [s * (gap + 0.1), 0.9]], [0.05, 0.09, 0.12], 0.04);
  }
}

interface Face extends Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'> {
  feel: Feel;
  /** 0 none, 1 two colours for the deep picture, 2 round reading glasses, 3 pointed frames */
  glasses: number;
  /** 0 to 1: narrow to wide */
  wide: number;
  nose: number;
  moustache: boolean;
  old: boolean;
  glance: number;
}

function human(pen: Pen, face: Face, white: string, wet: string, reds: readonly [string, string]) {
  const { look } = pen;
  const { skin, hair, style, hat, hatColor, feel, glasses, nose, glance } = face;
  const dark = distinct(skin, [look.ink, look.pale], 55);
  const w = mix(0.84, 1.08, face.wide);
  const low = mix(1.14, 0.98, face.wide);
  // Behind the head
  if (style === 1 || style === 7) pen.blob(hair, [[0, -1.2], [w * 1.14, -0.7], [w * 1.24, 0.5], [w * 1.1, style === 1 ? 1.5 : 0.95], [0, 0.9], [-w * 1.1, style === 1 ? 1.5 : 0.95], [-w * 1.24, 0.5], [-w * 1.14, -0.7]]);
  else if (style === 2 && hat === 'none') pen.ball(hair, 0, -1.3, 0.48, 0.44);
  else if (style === 3 || style === 5) for (const s of [-1, 1]) pen.limb(hair, [[s * w * 0.8, -0.2], [s * w * 1.35, 0.3], [s * w * 1.25, 1.1]], [0.3, 0.3, 0.12]);
  else if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, ...polar(w * 1.02, Math.PI * (0.88 + i * 0.124), 0, -0.14), 0.4);
  for (const s of [-1, 1]) pen.ball(skin, s * w * 0.98, 0.14, 0.18, 0.25);
  pen.form(skin, (c) => {
    c.moveTo(-w, -0.1);
    c.bezierCurveTo(-w * 1.02, -1.25, w * 1.02, -1.25, w, -0.1);
    c.bezierCurveTo(w, low * 0.8, w * 0.5, low, 0, low);
    c.bezierCurveTo(-w * 0.5, low, -w, low * 0.8, -w, -0.1);
  });
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.26);
  for (const s of [-1, 1]) pen.disc(cheek, s * 0.6 * w, 0.38, feel === 'chew' ? 0.27 : 0.19, feel === 'chew' ? 0.23 : 0.13);
  if (style === 6) {
    pen.form(hair, (c) => {
      c.moveTo(-w, 0);
      c.bezierCurveTo(-w * 1.15, 1.7, w * 1.15, 1.7, w, 0);
      c.quadraticCurveTo(w * 0.8, 0.42, 0, 0.32);
      c.quadraticCurveTo(-w * 0.8, 0.42, -w, 0);
    });
    pen.disc(skin, 0, 0.56, 0.36, 0.17);
  } else if (style === 0 && face.old) for (const s of [-1, 1]) pen.blob(hair, [[s * w * 0.9, -0.5], [s * w * 1.25, -0.2], [s * w * 1.12, 0.25], [s * w * 0.92, 0]]);
  else pen.form(hair, (c) => {
    c.moveTo(-w * 1.02, 0.1);
    c.bezierCurveTo(-w * 1.3, -1.52, w * 1.3, -1.52, w * 1.02, 0.1);
    c.quadraticCurveTo(w * 0.88, -0.34, w * 0.5, -0.56);
    if (style === 7) c.lineTo(-w * 0.6, -0.5);
    else c.quadraticCurveTo(-0.1, -0.4, -w * 0.42, -0.62);
    c.quadraticCurveTo(-w * 0.86, -0.34, -w * 1.02, 0.1);
  });
  features(pen, feel, dark, wet, white, 0.36, 0.5, glance, glasses === 1 ? null : lerpColor(hair, dark, 0.3));
  const shade = lerpColor(skin, dark, 0.3);
  if (nose < 0.35) pen.arc(shade, 0.07, glance * 0.06, 0.2, 0.1, 0.1 * Math.PI, 0.9 * Math.PI);
  else if (nose < 0.7) pen.disc(shade, glance * 0.06, 0.24, 0.13, 0.1);
  else pen.curve(shade, 0.07, [[-0.02, -0.02], [0.14, 0.26], [0, 0.32]]);
  if (face.moustache) for (const s of [-1, 1]) pen.blob(hair, [[0, 0.34], [s * 0.3, 0.32], [s * 0.6, 0.5], [s * 0.26, 0.5]]);
  if (face.old) for (const s of [-1, 1]) pen.arc(shade, 0.045, s * 0.62, 0.02, 0.12, s > 0 ? -0.7 : Math.PI - 0.7, s > 0 ? 0.7 : Math.PI + 0.7);
  if (glasses === 1) {
    for (const s of [-1, 1]) pen.line(white, 0.1, [s * 0.6, -0.06], [s * w * 1.02, -0.02]);
    pen.box(white, -0.76, -0.26, 1.52, 0.5, 0.1);
    for (const s of [-1, 1]) {
      pen.flat(reds[s < 0 ? 0 : 1], s * 0.37 - 0.27, -0.17, 0.54, 0.32, 0.06);
      pen.line(lerpColor(reds[s < 0 ? 0 : 1], white, 0.5), 0.05, [s * 0.37 - 0.16, 0.06], [s * 0.37, -0.1]);
    }
    if (feel === 'cry') for (const s of [-1, 1]) pen.limb(wet, [[s * 0.46, 0.26], [s * 0.5, 0.8]], [0.05, 0.11], 0.04);
  } else if (glasses > 1) {
    for (const s of [-1, 1]) {
      const [x, y] = [s * 0.38, 0.01];
      if (glasses === 2) {
        pen.disc(withAlpha(wet, 0.32), x, y, 0.28);
        pen.arc(dark, 0.07, x, y, 0.28, 0, TAU);
      } else pen.stroke(reds[0], 0.1, (c) => {
        c.moveTo(s * 0.1, -0.08);
        c.lineTo(s * 0.78, -0.26);
        c.quadraticCurveTo(s * 0.7, 0.28, s * 0.36, 0.24);
        c.quadraticCurveTo(s * 0.14, 0.22, s * 0.1, -0.08);
        c.closePath();
      });
    }
    pen.line(glasses === 2 ? dark : reds[0], 0.07, [-0.1, -0.04], [0.1, -0.04]);
  }
  if (hat !== 'none' && hat !== 'top') drawHat(pen, hat, hatColor, true);
}

function beast(pen: Pen, kind: Beast, coat: string, feel: Feel, white: string, wet: string, glance: number) {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 80);
  const soft = lerpColor(coat, white, 0.62);
  const rosy = look.single ? lerpColor(coat, dark, 0.35) : near(look, 355, 0.68);
  for (const s of [-1, 1]) {
    if (kind === 'cat' || kind === 'fox') {
      pen.poly(coat, [[s * 0.24, -0.8], [s * 0.86, -1.5], [s * 1, -0.3]]);
      pen.facet(kind === 'fox' ? dark : rosy, [s * 0.5, -0.86], [s * 0.8, -1.22], [s * 0.86, -0.6]);
    } else if (kind === 'bear' || kind === 'mouse') {
      const r = kind === 'mouse' ? 0.58 : 0.36;
      pen.ball(coat, s * 0.82, -0.8, r);
      pen.disc(rosy, s * 0.82, -0.8, r * 0.58);
    } else if (kind === 'rabbit') {
      pen.limb(coat, [[s * 0.36, -0.7], [s * 0.48, -1.5], [s * (s > 0 ? 0.95 : 0.42), -2.1]], [0.24, 0.28, 0.15]);
      pen.limb(rosy, [[s * 0.4, -1], [s * 0.48, -1.5], [s * (s > 0 ? 0.8 : 0.43), -1.85]], [0.09, 0.13, 0.06], 0);
    } else if (kind === 'owl') pen.poly(coat, [[s * 0.3, -0.85], [s * 0.95, -1.32], [s * 0.96, -0.3]]);
    else if (kind === 'pig') pen.poly(lerpColor(coat, dark, 0.14), [[s * 0.3, -0.8], [s * 1.02, -1.16], [s * 0.86, -0.42]]);
  }
  pen.ball(coat, 0, 0, 1.06, 0.98);
  const smile = kind === 'owl' ? 0.62 : 0.52;
  if (kind === 'fox') for (const s of [-1, 1]) pen.blob(soft, [[0, 0.2], [s * 0.6, 0.1], [s * 0.98, 0.24], [s * 0.5, 0.82], [0, 0.94]], 0);
  if (kind === 'owl') for (const s of [-1, 1]) pen.ball(soft, s * 0.42, 0, 0.44, 0.46, 0, 0.05);
  if (kind === 'cat') for (const t of [-0.3, 0, 0.3]) pen.line(lerpColor(coat, dark, 0.45), 0.1, [t, -0.9], [t * 0.8, -0.6]);
  if (kind === 'dog') {
    pen.disc(soft, -0.4, -0.06, 0.38, 0.44);
    for (const s of [-1, 1]) pen.blob(lerpColor(coat, dark, 0.42), [[s * 0.7, -0.8], [s * 1.26, -0.5], [s * 1.38, 0.4], [s * 1.08, 0.66], [s * 0.9, 0]]);
  }
  if (kind !== 'owl' && kind !== 'pig' && kind !== 'fox') pen.disc(soft, 0, 0.46, 0.52, 0.4);
  features(pen, feel, kind === 'owl' || kind === 'dog' ? look.ink : dark, wet, white, 0.42, smile + 0.06, glance, null);
  if (kind === 'owl') pen.poly(look.single ? dark : near(look, 40, 0.6), [[-0.13, 0.14], [0.13, 0.14], [0, 0.46]], 0.04);
  else if (kind === 'pig') {
    pen.ball(lerpColor(coat, rosy, 0.6), 0, 0.34, 0.34, 0.24);
    for (const s of [-1, 1]) pen.disc(dark, s * 0.12, 0.34, 0.05, 0.08);
  } else pen.ball(kind === 'cat' || kind === 'rabbit' || kind === 'mouse' ? rosy : look.ink, 0, 0.27, 0.15, 0.11, 0, 0.04);
  if (kind === 'cat' || kind === 'mouse' || kind === 'rabbit') for (const s of [-1, 1]) for (const t of [-0.05, 0.12]) pen.line(dark, 0.035, [s * 0.5, 0.4 + t * 0.6], [s * 1.18, 0.36 + t * 2]);
}

// ── What goes on in a seat ─────────

type Act = 'watch' | 'cry' | 'laugh' | 'popcorn' | 'left' | 'right' | 'hat' | 'peek' | 'sleep' | 'child' | 'hush' | 'drink' | 'awe' | 'bored' | 'throw' | 'cross';
const ACTS: readonly Act[] = ['popcorn', 'laugh', 'hush', 'awe', 'left', 'right', 'drink', 'cry', 'hat', 'cross', 'child', 'peek', 'throw', 'bored', 'watch', 'sleep', 'popcorn'];
const FEEL: Record<Act, Feel> = {
  watch: 'smile', cry: 'cry', laugh: 'laugh', popcorn: 'chew', left: 'kiss', right: 'kiss', hat: 'grin', peek: 'fear', sleep: 'sleep', child: 'laugh', hush: 'hush', drink: 'smile', awe: 'awe', bored: 'bored', throw: 'grin', cross: 'cross',
};

function kernel(pen: Pen, white: string, shade: string) {
  pen.form(white, (c) => {
    for (const [x, y, r] of [[-0.4, 0.1, 0.55], [0.35, -0.3, 0.55], [0.4, 0.45, 0.45]]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  }, 0.2);
  pen.disc(shade, 0.12, 0.12, 0.22);
}

function popcornTub(pen: Pen, white: string, red: string, corn: string) {
  // Its middle at (0, 0), one unit high
  for (const [x, y] of [[-0.3, -0.42], [0, -0.55], [0.3, -0.44], [-0.14, -0.4], [0.16, -0.38]]) pen.ball(corn, x, y, 0.19);
  const at = (u: number, v: number): Dot => [u * mix(0.46, 0.34, v), mix(-0.36, 0.5, v)];
  pen.poly(white, [at(-1, 0), at(1, 0), at(1, 1), at(-1, 1)]);
  for (const u of [-1, -0.2, 0.6]) pen.facet(red, at(u, 0), at(u + 0.4, 0), at(u + 0.4, 1), at(u, 1));
}

// scheme-mode: semantic — bg tints the dark hall, foregrounds for clothes and seats, warm tones for faces
export const cinemaSeatAudience: PatternGenerator = {
  name: 'cinema-seat-audience',
  displayName: 'Cinema Seat Audience',
  description:
    'We are the screen and the audience looks at us: one cries, one laughs, a couple does not see the film, a very tall hat is in the way, popcorn rains, a child stands on the seat, and a ghost sits in the last row.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seatSize = getParam(options, paramDefs, 'seatSize');
    const moods = getParam(options, paramDefs, 'moods');
    const audience = getParam(options, paramDefs, 'audience');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 88) * seatSize;
    const [slideX, slideY, firstAct, step, firstBeast] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down, wallHigh] = [0.6, 0.62, 0.42];
    const ROWS = 4;
    const block = ROWS * down + wallHigh;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.7) * down];

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
    const red = single ? by(0.4) : near(look, 0, 0.4);
    const hall = single ? by(0.12) : lerpColor(near(look, 350, 0.13), ink, 0.35);
    const seatTone = single ? by(0.36) : lerpColor(near(look, 356, 0.33), ink, 0.08);
    const seatLip = lerpColor(seatTone, single ? pale : near(look, 10, 0.6), 0.36);
    const wet = single ? by(0.85) : near(look, 205, 0.76);
    const glow = single ? pale : lerpColor(near(look, 48, 0.86), white, 0.4);
    const corn = lerpColor(glow, white, 0.4);
    const lenses: readonly [string, string] = single ? [by(0.3), by(0.55)] : [near(look, 2, 0.5), near(look, 200, 0.5)];
    const coats = single ? [by(0.6), by(0.82), by(0.45)] : [near(look, 28, 0.56), near(look, 35, 0.8), near(look, 25, 0.38), lerpColor(ink, pale, 0.62), near(look, 20, 0.68)];
    const BEASTS: readonly Beast[] = ['cat', 'dog', 'owl', 'rabbit', 'bear', 'fox', 'pig', 'mouse'];

    pen.flat(hall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const seat = (p: Pen) => {
      p.form(seatTone, (c) => {
        c.moveTo(-0.275, 0.6);
        c.lineTo(-0.275, 0.06);
        c.bezierCurveTo(-0.275, -0.36, 0.275, -0.36, 0.275, 0.06);
        c.lineTo(0.275, 0.6);
        c.closePath();
      });
      p.stroke(seatLip, 0.022, (c) => {
        c.moveTo(-0.238, 0.6);
        c.lineTo(-0.238, 0.07);
        c.bezierCurveTo(-0.238, -0.3, 0.238, -0.3, 0.238, 0.07);
        c.lineTo(0.238, 0.6);
      });
    };
    const rests = (p: Pen) => {
      for (const s of [-1, 1]) p.box(lerpColor(seatTone, hall, 0.55), s * 0.3 - 0.035, 0.3, 0.07, 0.36, [0.035, 0.035, 0, 0]);
    };

    /** The person, animal or ghost of a place; the pen stands at the middle of the face, one unit is one seat */
    const guest = (p: Pen, row: number, col: number, act: Act, last: boolean, own: readonly number[]) => {
      const mine = peopleAt(row, col);
      const wear = wearOf(look, mine, seatTone);
      const [roll, glassRoll, wide, nose, beard, age, gaze] = rolls(mine, 7);
      const animal = act !== 'left' && act !== 'right' && act !== 'child' && act !== 'peek' && act !== 'hush' && wrap(col * 2 + row * 3 + Math.floor(firstBeast * 5), 5) === 0;
      const kind = BEASTS[wrap(col + row * 3 + Math.floor(firstBeast * 8), 8)];
      const coat = kind === 'pig' ? (single ? by(0.75) : near(look, 355, 0.72)) : kind === 'fox' ? (single ? by(0.5) : near(look, 20, 0.52)) : pick(coats, roll);
      const feel = FEEL[act];
      const skin = animal ? coat : wear.skin;
      const lean = act === 'left' ? 0.09 : act === 'right' ? -0.09 : act === 'sleep' ? 0.05 : act === 'bored' ? -0.04 : 0;
      const tilt = act === 'left' ? 0.3 : act === 'right' ? -0.3 : act === 'sleep' ? 0.42 : act === 'bored' ? -0.24 : act === 'laugh' ? -0.14 : (gaze - 0.5) * 0.16;
      const hand = (x: number, y: number, r = 0.043) => p.ball(skin, x, y, r, r * 0.95);
      const sleeve = (points: readonly Dot[]) => p.limb(lerpColor(wear.top, ink, 0.08), points, points.map((_, i) => 0.055 - i * 0.006));
      if (last && wrap(col, 9) === Math.floor(firstAct * 9)) {
        // The ghost of the last row
        p.form(withAlpha(white, 0.82), (c) => {
          c.moveTo(-0.2, 0.62);
          c.bezierCurveTo(-0.24, 0.2, -0.26, -0.26, 0, -0.27);
          c.bezierCurveTo(0.26, -0.26, 0.24, 0.2, 0.2, 0.62);
          c.closePath();
        }, 0.013, lerpColor(white, hall, 0.4));
        for (const s of [-1, 1]) {
          p.disc(hall, s * 0.065, -0.05, 0.022, 0.034);
          p.disc(withAlpha(red, 0.4), s * 0.12, 0.015, 0.03, 0.018);
        }
        p.disc(hall, 0, 0.05, 0.03, 0.02);
        for (const s of [-1, 1]) p.limb(lerpColor(white, hall, 0.1), [[s * 0.2, 0.18], [s * 0.15, 0.27], [s * 0.07, 0.28]], [0.04, 0.035, 0.03]);
        p.at(0, 0.3, 0.2, (q) => popcornTub(q, white, red, corn), 0, false, 0.05);
        return;
      }
      if (act === 'child' && !animal) {
        // Stands on the seat and is higher than everybody
        wear.child = true;
        wear.hat = own[4] < 0.5 ? 'bobble' : 'none';
        wear.hatColor = lenses[1];
        p.at(0, 0.44, 0.66, (q) => drawPerson(q, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.3, -1.02], [0.3, -1.02]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' }), 0, false, 0.02);
        return;
      }
      // Shoulders
      const broad = wear.child ? 0.17 : mix(0.19, 0.235, wide);
      p.limb(skin, [[lean * 0.6, 0.1], [lean * 0.4, 0.2]], [0.055, 0.06]);
      const torso = (c: Ctx) => {
        c.moveTo(-broad, 0.62);
        c.bezierCurveTo(-broad * 1.06, 0.3, -broad * 0.9, 0.19, -0.06, 0.165);
        c.quadraticCurveTo(0, 0.21, 0.06, 0.165);
        c.bezierCurveTo(broad * 0.9, 0.19, broad * 1.06, 0.3, broad, 0.62);
        c.closePath();
      };
      p.form(wear.top, torso);
      p.clip(torso, () => {
        if (wear.cloth === 1) for (let i = 0; i < 5; i++) p.line(wear.trim, 0.024, [-0.3, 0.23 + i * 0.06], [0.3, 0.23 + i * 0.06]);
        else if (wear.cloth === 2) for (let i = 0; i < 18; i++) p.disc(wear.trim, -0.2 + (i % 6) * 0.08 + (Math.floor(i / 6) % 2) * 0.04, 0.24 + Math.floor(i / 6) * 0.07, 0.014);
        else if (wear.cloth > 2) {
          p.facet(wear.trim, [-0.09, 0.16], [0, 0.34], [0.09, 0.16]);
          p.facet(skin, [-0.045, 0.16], [0, 0.25], [0.045, 0.16]);
        }
      });
      // The head
      const size = wear.child ? 0.14 : 0.155;
      p.at(lean, wear.child ? 0.03 : 0, size, (q) => {
        if (animal) beast(q, kind, coat, feel, white, wet, (gaze - 0.5) * 2);
        else human(q, {
          ...wear,
          feel,
          hat: act === 'hat' ? 'top' : own[5] < 0.24 ? (['cap', 'bobble', 'scarf', 'straw', 'bow', 'turban'] as const)[Math.floor(own[5] * 24.9)] : 'none',
          hatColor: distinct(wear.hair, [lenses[own[4] < 0.5 ? 0 : 1], ...look.brights], 60),
          glasses: act === 'left' || act === 'right' || act === 'cry' || act === 'sleep' ? 0 : glassRoll < 0.42 ? 1 : glassRoll < 0.56 ? 2 : glassRoll < 0.66 ? 3 : 0,
          wide,
          nose,
          moustache: beard < 0.18 && wear.style !== 1 && wear.style !== 5,
          old: age < 0.25,
          glance: act === 'left' ? 1.4 : act === 'right' ? -1.4 : (gaze - 0.5) * 1.4,
        }, white, wet, lenses);
        if (act === 'hat') {
          // Nobody behind it will see the film
          const felt = single ? by(0.2) : lerpColor(ink, near(look, 260, 0.35), 0.5);
          const edge = lerpColor(felt, pale, 0.3);
          q.form(felt, (c) => {
            c.moveTo(-0.74, -0.7);
            c.lineTo(-0.84, -3.5);
            c.quadraticCurveTo(0, -3.85, 0.84, -3.5);
            c.lineTo(0.74, -0.7);
            c.closePath();
          }, 0.08, edge);
          q.poly(lenses[0], [[-0.755, -1.2], [0.755, -1.2], [0.74, -0.74], [-0.74, -0.74]], 0);
          q.line(edge, 0.09, [-0.5, -3.3], [-0.46, -1.5]);
          q.box(felt, -1.3, -0.82, 2.6, 0.24, 0.12, 0.08);
        }
      }, tilt, false, 0.075);
      // Hands and snacks
      if (act === 'popcorn' || act === 'throw') {
        p.at(0.02, 0.33, 0.24, (q) => popcornTub(q, white, red, corn), 0, false, 0.05);
        hand(-0.09, 0.35);
        if (act === 'throw') {
          sleeve([[broad * 0.95, 0.3], [broad + 0.07, 0.18], [broad + 0.04, 0.03]]);
          hand(broad + 0.03, -0.02);
        } else hand(0.12, 0.35);
      } else if (act === 'peek') for (const s of [-1, 1]) {
        sleeve([[s * broad * 0.95, 0.4], [s * 0.2, 0.26], [s * 0.15, 0.14]]);
        // Fingers in front of the eyes, with gaps
        p.ball(skin, s * 0.115, 0.075, 0.05, 0.045);
        for (const k of [0, 1, 2]) p.limb(skin, [[s * (0.14 - k * 0.032), 0.06], [s * (0.125 - k * 0.038), -0.045]], [0.017, 0.014], 0.009);
      } else if (act === 'hush') {
        sleeve([[broad * 0.95, 0.42], [0.14, 0.3], [0.06, 0.2]]);
        hand(0.03, 0.155, 0.038);
        p.limb(skin, [[0.012, 0.14], [0.002, 0.055]], [0.017, 0.015], 0.01);
      } else if (act === 'drink') {
        p.box(lenses[1], -0.055, 0.22, 0.11, 0.2, [0.01, 0.01, 0.03, 0.03]);
        p.box(white, -0.065, 0.2, 0.13, 0.03, 0.012);
        p.line(lenses[0], 0.016, [0.01, 0.2], [0.02, 0.1]);
        for (const s of [-1, 1]) hand(s * 0.062, 0.33);
      } else if (act === 'cry') {
        sleeve([[-broad * 0.95, 0.42], [-0.17, 0.3], [-0.13, 0.2]]);
        p.poly(white, [[-0.17, 0.08], [-0.05, 0.13], [-0.08, 0.27], [-0.2, 0.22]], 0.01);
        hand(-0.15, 0.24, 0.036);
      } else if (act === 'bored') {
        sleeve([[-broad * 0.95, 0.45], [-0.2, 0.3], [-0.16, 0.16]]);
        hand(-0.145, 0.105, 0.05);
      } else if (act === 'laugh') {
        sleeve([[broad * 0.95, 0.36], [broad + 0.07, 0.24], [broad + 0.04, 0.08]]);
        hand(broad + 0.02, 0.03);
      } else if (act === 'awe') for (const s of [-1, 1]) {
        sleeve([[s * broad * 0.95, 0.42], [s * 0.19, 0.3], [s * 0.15, 0.2]]);
        hand(s * 0.135, 0.125, 0.045);
      } else if (act === 'cross') {
        sleeve([[-broad * 0.95, 0.28], [-0.08, 0.37], [0.12, 0.33]]);
        sleeve([[broad * 0.95, 0.28], [0.08, 0.39], [-0.12, 0.35]]);
      } else if (act === 'sleep') p.ball(withAlpha(wet, 0.55), 0.13, 0.1, 0.045, 0.045, 0, 0.008);
      if (act === 'left') p.at(0.3, -0.2, 0.07, (q) => q.form(lenses[0], (c) => {
        c.moveTo(0, 0.9);
        c.bezierCurveTo(-1.7, -0.3, -0.7, -1.4, 0, -0.5);
        c.bezierCurveTo(0.7, -1.4, 1.7, -0.3, 0, 0.9);
      }), 0, false, 0.14);
    };

    const stagger = pick([4, 6, 7, 11], step);
    for (let b = Math.floor((-halfY - offY) / block) - 1; b * block + offY - 0.8 < halfY; b++) {
      const top = b * block + offY;
      // The wall behind the last row, with the windows of the projector
      const wall = lerpColor(hall, seatTone, 0.42);
      pen.flat(wall, -halfX - 0.1, top - 0.3, halfX * 2 + 0.2, wallHigh + 0.4);
      const panel = across / 2;
      for (let i = Math.floor((-halfX - offX) / panel); i * panel + offX < halfX; i++) pen.line(lerpColor(wall, hall, 0.6), 0.012, [i * panel + offX, top - 0.3], [i * panel + offX, top + wallHigh + 0.1]);
      // The front row looks over a padded rail
      pen.box(seatTone, -halfX - 0.2, top - 0.34, halfX * 2 + 0.4, 0.11, 0.05);
      pen.line(seatLip, 0.018, [-halfX - 0.2, top - 0.31], [halfX + 0.2, top - 0.31]);
      const wide = across * 4;
      const lamps: number[] = [];
      for (let i = Math.floor((-halfX - offX) / wide) - 1; i * wide + offX < halfX + wide; i++) lamps.push(i * wide + offX + wrap(b, 2) * wide * 0.5);
      for (const x of lamps) {
        pen.box(lerpColor(hall, ink, 0.4), x - 0.17, top - 0.1, 0.34, 0.24, 0.03, 0.02);
        pen.disc(withAlpha(glow, 0.3), x, top + 0.02, 0.13);
        pen.disc(glow, x, top + 0.02, 0.075);
        pen.disc(white, x, top + 0.02, 0.04);
      }
      for (let r = 0; r < ROWS; r++) {
        const row = b * ROWS + r;
        const y = top + wallHigh + r * down + 0.06;
        if (y < -halfY - 0.9 || y > halfY + 0.95) continue;
        const shift = offX + wrap(r, 2) * across * 0.5;
        const from = Math.floor((-halfX - shift) / across) - 1;
        const to = Math.ceil((halfX - shift) / across) + 1;
        // The front rows get more light of the screen
        if (r > 0) pen.flat(withAlpha(hall, 0.08), -halfX - 0.1, top - 0.2, halfX * 2 + 0.2, y + 0.8 - top);
        for (let col = from; col <= to; col++) pen.at(shift + col * across, y, 1, seat);
        for (let col = from; col <= to; col++) {
          const own = rolls(cellAt(row, col), 6);
          const plan = ACTS[wrap(col + row * stagger + Math.floor(firstAct * ACTS.length), ACTS.length)];
          const act: Act = own[2] < moods || plan === 'left' || plan === 'right' ? plan : 'watch';
          const couple = act === 'left' || act === 'right';
          pen.at(shift + col * across, y, 1, (p) => {
            if (own[0] < audience || couple) guest(p, row, col, act, r === 0, own);
            else {
              // Somebody has left a coat here
              const coat = pick(look.brights, own[1]);
              p.blob(lerpColor(coat, ink, 0.12), [[-0.16, 0.12], [0.02, 0.06], [0.17, 0.14], [0.2, 0.5], [-0.2, 0.5]]);
              p.curve(lerpColor(coat, ink, 0.45), 0.014, [[0.02, 0.1], [-0.02, 0.28], [0.02, 0.5]]);
            }
          });
        }
        for (let col = from; col <= to; col++) pen.at(shift + col * across, y, 1, rests);
      }
      // The beam comes from behind and grows
      const low = top + block - 0.2;
      for (const x of lamps) {
        const light = ctx.createLinearGradient(0, top, 0, low);
        light.addColorStop(0, withAlpha(glow, 0.45));
        light.addColorStop(0.45, withAlpha(glow, 0.11));
        light.addColorStop(1, withAlpha(glow, 0));
        for (const [a, c] of [[-0.95, -0.3], [-0.22, 0.3], [0.38, 0.95]]) pen.facet(light, [x - 0.03, top + 0.02], [x + 0.03, top + 0.02], [x + c, low], [x + a, low]);
      }
    }
    // Popcorn rains
    const drop = 0.44;
    for (let j = Math.floor((-halfY - offY) / drop) - 1; j * drop + offY < halfY + drop; j++) for (let i = Math.floor((-halfX - offX) / drop) - 1; i * drop + offX < halfX + drop; i++) {
      const [chance, dx, dy, turn, size] = rolls(cellAt(j, i, 7), 5);
      if (chance < 0.5) pen.at((i + dx) * drop + offX, (j + dy) * drop + offY, mix(0.02, 0.032, size), (p) => kernel(p, corn, lerpColor(corn, near(look, 40, 0.5), 0.5)), turn * TAU);
    }
    ctx.restore();
  },
};
