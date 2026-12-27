import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trainSize', label: 'Train Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wagonDesigns', label: 'Wagon Designs', min: 2, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'musicians', label: 'Musicians', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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
const FRONT: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.47], [0.17, -0.47]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
const CHEER: Pose = { ...FRONT, hands: [[-0.25, -1], [0.25, -1]], mood: 'laugh', arms: [-1, 1] };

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

// ── The train. A wagon is WAGON long, the rails lie on y = 0, the roof at ROOF. ─────────

const WAGON = 3.5;
const BODY_TOP = -1.34;
const ROOF = -1.52;

function wheel(pen: Pen, color: string, x: number, r: number, turn: number) {
  pen.ball(lerpColor(pen.look.ink, pen.look.pale, 0.12), x, -r, r);
  pen.disc(color, x, -r, r * 0.72);
  for (let i = 0; i < 3; i++) pen.line(pen.look.ink, 0.03, polar(r * 0.7, turn + (i * Math.PI) / 3, x, -r), polar(-r * 0.7, turn + (i * Math.PI) / 3, x, -r));
  pen.disc(pen.look.pale, x, -r, r * 0.22);
}

const SIDE_DESIGNS = 9;
/** Painted panels below the windows. x runs from -1.6 to 1.6. */
function sidePaint(pen: Pen, kind: number, y: number, h: number, [a, b, c]: readonly [string, string, string]) {
  const x = -1.62;
  const w = 3.24;
  const repeat = (step: number, draw: (px: number, i: number) => void) => {
    const n = Math.round(w / step);
    for (let i = 0; i < n; i++) draw(x + ((i + 0.5) * w) / n, i);
  };
  const m = y + h / 2;
  pen.flat(a, x, y, w, h);
  switch (wrap(kind, SIDE_DESIGNS)) {
    case 0:
      repeat(0.54, (px) => {
        for (let k = 0; k < 8; k++) pen.disc(b, ...polar(h * 0.3, (k * TAU) / 8, px, m), h * 0.13);
        pen.disc(c, px, m, h * 0.17);
      });
      break;
    case 1:
      repeat(0.4, (px, i) => pen.facet(i % 2 ? b : c, [px - 0.2, m], [px, y + h * 0.08], [px + 0.2, m], [px, y + h * 0.92]));
      break;
    case 2:
      repeat(0.36, (px) => {
        pen.facet(b, [px - 0.18, y + h], [px, y], [px + 0.18, y + h]);
        pen.facet(c, [px - 0.09, y + h], [px, y + h * 0.5], [px + 0.09, y + h]);
      });
      break;
    case 3:
      repeat(0.8, (px) => {
        // Peacock feathers
        for (const [r, tone] of [[0.44, b], [0.3, c], [0.17, a]] as const) pen.form(tone, (q) => {
          q.arc(px, y + h, r * h * 2, Math.PI, TAU);
          q.closePath();
        }, 0);
      });
      break;
    case 4:
      for (const [k, tone] of [b, c, b].entries()) pen.curve(tone, h * 0.16, Array.from({ length: 19 }, (_, i): Dot => [x + (i / 18) * w, y + h * (0.24 + k * 0.27) + (i % 2 ? 0.05 : -0.05)]));
      break;
    case 5:
      repeat(0.27, (px, i) => {
        for (const k of [0, 1]) if ((i + k) % 2) pen.flat(b, px - 0.135, y + (k * h) / 2, 0.27, h / 2);
        else pen.disc(c, px, y + (k + 0.5) * (h / 2), h * 0.1);
      });
      break;
    case 6:
      repeat(1.08, (px, i) => {
        // Elephants walk along the wagon
        pen.at(px - 0.02, y + h * 0.95, h * 0.95, (p) => {
          p.form(i % 2 ? c : b, (q) => {
            q.moveTo(-0.62, 0);
            q.lineTo(-0.66, -0.5);
            q.bezierCurveTo(-0.6, -0.95, 0, -0.95, 0.12, -0.74);
            q.bezierCurveTo(0.3, -1.02, 0.7, -0.86, 0.68, -0.5);
            q.lineTo(0.72, -0.1);
            q.lineTo(0.58, -0.1);
            q.lineTo(0.52, -0.42);
            q.lineTo(0.3, -0.36);
            q.lineTo(0.28, 0);
            q.lineTo(0.06, 0);
            q.lineTo(0.04, -0.24);
            q.lineTo(-0.34, -0.24);
            q.lineTo(-0.36, 0);
            q.closePath();
          }, 0);
          p.flat(a, -0.4, -0.84, 0.32, 0.36, 0.06);
          p.disc(a, 0.44, -0.62, 0.05);
        });
      });
      break;
    case 7:
      repeat(0.62, (px, i) => {
        pen.disc(b, px, m, h * 0.42);
        pen.disc(a, px + h * 0.13, m - h * 0.02, h * 0.3);
        pen.disc(c, px + 0.31, i % 2 ? y + h * 0.26 : y + h * 0.74, h * 0.1);
      });
      break;
    default:
      repeat(0.46, (px, i) => {
        pen.blob(i % 2 ? b : c, [[px, y + h * 0.06], [px + 0.16, m - h * 0.06], [px, y + h * 0.94], [px - 0.16, m - h * 0.06]], 0);
        pen.disc(a, px, m, 0.05);
      });
  }
}

interface Coach {
  colors: readonly [string, string, string];
  design: number;
}
function wagon(pen: Pen, { colors, design: kind }: Coach, dark: string, brass: string, inside: (pen: Pen) => void) {
  const { look } = pen;
  const [a, b] = colors;
  const half = WAGON / 2 - 0.1;
  pen.box(dark, -half + 0.1, -0.4, half * 2 - 0.2, 0.18, 0.03);
  for (const s of [-1, 1]) for (const d of [-0.26, 0.26]) wheel(pen, brass, s * 1.02 + d, 0.22, d + s);
  pen.box(a, -half, BODY_TOP, half * 2, 1.06, 0.06);
  // Row of barred windows with a head here and there
  pen.flat(light(look, a, 0.55), -half + 0.03, BODY_TOP + 0.05, half * 2 - 0.06, 0.52);
  pen.clip((c) => {
    for (let i = 0; i < 5; i++) c.roundRect(-1.52 + i * 0.62, BODY_TOP + 0.1, 0.52, 0.42, [0.16, 0.16, 0.02, 0.02]);
  }, () => {
    pen.flat(lerpColor(look.ink, a, 0.16), -half, BODY_TOP, half * 2, 0.7);
    inside(pen);
  });
  for (let i = 0; i < 5; i++) {
    const x = -1.52 + i * 0.62;
    for (const y of [0.24, 0.34, 0.44]) pen.line(light(look, brass, 0.3), 0.025, [x, BODY_TOP + y], [x + 0.52, BODY_TOP + y]);
    pen.form('transparent', (c) => c.roundRect(x, BODY_TOP + 0.1, 0.52, 0.42, [0.16, 0.16, 0.02, 0.02]), 0.045, distinct(a, [b, look.ink], 80));
  }
  sidePaint(pen, kind, BODY_TOP + 0.6, 0.38, colors);
  for (const y of [0.59, 0.985]) pen.line(deep(look, a, 0.55), 0.03, [-half, BODY_TOP + y], [half, BODY_TOP + y]);
  // Roof with a rail round the platform
  pen.form(light(look, a, 0.25), (c) => {
    c.moveTo(-half - 0.07, BODY_TOP + 0.02);
    c.quadraticCurveTo(-half, ROOF, -half + 0.3, ROOF);
    c.lineTo(half - 0.3, ROOF);
    c.quadraticCurveTo(half, ROOF, half + 0.07, BODY_TOP + 0.02);
    c.closePath();
  });
  pen.facet(b, [-half + 0.02, BODY_TOP - 0.02], [half - 0.02, BODY_TOP - 0.02], [half - 0.08, BODY_TOP - 0.08], [-half + 0.08, BODY_TOP - 0.08]);
}

function railing(pen: Pen, brass: string, cloth: readonly [string, string, string]) {
  // In front of the feet, so that nobody can fall off
  const half = WAGON / 2 - 0.24;
  for (let i = 0; i <= 6; i++) {
    const x = mix(-half, half, i / 6);
    pen.line(deep(pen.look, brass, 0.3), 0.045, [x, ROOF + 0.02], [x, ROOF - 0.3]);
  }
  for (let i = 0; i < 6; i++) {
    const [x0, x1] = [mix(-half, half, i / 6), mix(-half, half, (i + 1) / 6)];
    pen.form(cloth[i % 2 ? 1 : 0], (c) => {
      c.moveTo(x0, ROOF - 0.29);
      c.quadraticCurveTo((x0 + x1) / 2, ROOF - 0.06, x1, ROOF - 0.29);
      c.closePath();
    }, 0.02);
  }
  pen.line(deep(pen.look, brass, 0.5), 0.075, [-half, ROOF - 0.3], [half, ROOF - 0.3]);
  pen.line(brass, 0.045, [-half, ROOF - 0.3], [half, ROOF - 0.3]);
}

function engine(pen: Pen, [a, b, c]: readonly [string, string, string], dark: string, brass: string) {
  const { look } = pen;
  pen.box(dark, -1.5, -0.42, 3.1, 0.2, 0.03);
  // Boiler
  pen.box(a, -0.5, -1.18, 1.9, 0.78, [0.1, 0.38, 0.38, 0.1]);
  for (const x of [-0.1, 0.4, 0.9]) pen.box(brass, x, -1.19, 0.09, 0.8, 0.02, 0.018);
  pen.ball(b, 1.4, -0.79, 0.16, 0.38);
  pen.disc(c, 1.41, -0.79, 0.09, 0.22);
  pen.poly(dark, [[1.02, -1.16], [1.24, -1.16], [1.36, -1.62], [0.9, -1.62]]);
  pen.box(brass, 0.86, -1.7, 0.54, 0.1, 0.03);
  pen.form(brass, (q) => {
    q.arc(0.3, -1.16, 0.19, Math.PI, TAU);
    q.closePath();
  });
  // Cab
  pen.box(a, -1.42, -1.6, 1.0, 1.2, 0.05);
  pen.box(lerpColor(look.ink, a, 0.16), -1.2, -1.44, 0.54, 0.44, 0.06);
  sideStar(pen, b, c, -0.93, -0.7);
  pen.box(b, -1.56, -1.72, 1.26, 0.15, 0.06);
  pen.poly(c, [[1.36, -0.42], [1.86, -0.04], [1.36, -0.04]]);
  for (const [x, r] of [[-1.02, 0.34], [-0.24, 0.34], [0.54, 0.24], [1.1, 0.24]]) wheel(pen, b, x, r, x);
  pen.line(brass, 0.07, [-1.02, -0.3], [-0.14, -0.38]);
}
function sideStar(pen: Pen, b: string, c: string, x: number, y: number) {
  for (let i = 0; i < 8; i++) pen.disc(b, ...polar(0.14, (i * TAU) / 8, x, y), 0.06);
  pen.disc(c, x, y, 0.08);
}

// ── Instruments ─────────

function note(pen: Pen, color: string, x: number, y: number, size: number, double: boolean) {
  pen.at(x, y, size, (p) => {
    const heads: readonly Dot[] = double ? [[-0.2, 0.2], [0.28, 0.12]] : [[0, 0.2]];
    for (const [hx, hy] of heads) {
      p.disc(color, hx, hy, 0.14, 0.105, -0.4);
      p.line(color, 0.06, [hx + 0.115, hy - 0.03], [hx + 0.115, hy - 0.52]);
    }
    if (double) p.facet(color, [-0.115, -0.38], [0.425, -0.46], [0.425, -0.3], [-0.115, -0.22]);
    else p.curve(color, 0.07, [[0.115, -0.32], [0.26, -0.2], [0.24, -0.04]]);
  });
}

function tuba(pen: Pen, brass: string) {
  // Stands on y = 0, one and a half high, bell to the right
  const dark = deep(pen.look, brass, 0.4);
  pen.ball(brass, 0, -0.42, 0.42, 0.42);
  pen.ball(dark, 0, -0.42, 0.24, 0.26, 0, 0.02);
  for (const x of [-0.1, 0.02, 0.14]) pen.box(light(pen.look, brass, 0.4), x - 0.04, -0.66, 0.08, 0.4, 0.03, 0.018);
  pen.limb(brass, [[-0.3, -0.5], [-0.24, -0.9], [0.02, -1.12]], [0.1, 0.13, 0.17]);
  pen.poly(brass, [[-0.12, -1.0], [0.16, -1.02], [0.58, -1.42], [-0.3, -1.52]]);
  pen.ball(dark, 0.14, -1.47, 0.46, 0.13, 0.11);
}

type Act = 'drum' | 'sitar' | 'trumpet' | 'flute' | 'dance' | 'violin' | 'cymbal' | 'listen' | 'tuba' | 'cow' | 'pair';
const ACTS: readonly Act[] = ['drum', 'cow', 'tuba', 'sitar', 'trumpet', 'dance', 'violin', 'flute', 'cymbal', 'listen', 'pair'];

// scheme-mode: semantic — bg tints the evening, foregrounds for wagons and clothes, green for the fields
export const trainRoofMusicians: PatternGenerator = {
  name: 'train-roof-musicians',
  displayName: 'Train Roof Musicians',
  description:
    'The slow train is a concert with a view: a drummer sits on the third roof, a tuba has been given a seat, a cow has stopped the song in the middle, and a tea man jumps on in time.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trainSize = getParam(options, paramDefs, 'trainSize');
    const designs = getParam(options, paramDefs, 'wagonDesigns');
    const musicians = getParam(options, paramDefs, 'musicians');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.146, 33);
    const [slideX, slideY, first, dyeing] = rolls(forkRand(rand), 4);
    const coachAt = forkPlaces(rand);
    const roofAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.026);
    const { ink, pale, single, night } = look;

    const by = (k: number) => lerpColor(ink, pale, k);
    const sky = single ? by(night ? 0.07 : 0.94) : night ? lerpColor(near(look, 260, 0.18), bg, 0.4) : lerpColor(near(look, 36, 0.86), pale, 0.3);
    const sun = single ? by(night ? 0.34 : 0.82) : near(look, 24, night ? 0.56 : 0.7);
    const field = single ? by(night ? 0.22 : 0.76) : near(look, 120, night ? 0.32 : 0.6);
    const far = single ? by(night ? 0.14 : 0.86) : lerpColor(near(look, 130, night ? 0.24 : 0.66), sky, 0.45);
    const earth = single ? by(night ? 0.3 : 0.6) : near(look, 26, night ? 0.26 : 0.4);
    const palm = single ? by(night ? 0.42 : 0.5) : near(look, 145, 0.4);
    const brass = single ? by(0.84) : near(look, 46, 0.7);
    const dark = lerpColor(ink, pale, night ? 0.24 : 0.1);
    const tune = single ? distinct(sky, [by(0.2), pale], 90) : distinct(sky, [near(look, 5, 0.46), pale, ink], 90);

    const pitch = 3.35;
    const offY = halfY / getOversampleScale(options) - 0.3 - slideY * 0.25;
    for (let row = Math.floor((-halfY - offY) / pitch) - 1; row * pitch + offY - pitch < halfY; row++) {
      const rail = row * pitch + offY;
      if (rail < -halfY - 0.6) continue;
      const own = landAt(row, 0, 9);
      const [sunAt, start] = rolls(own, 2);
      const z = trainSize;
      pen.flat(sky, -halfX - 0.2, rail - pitch + 0.42, halfX * 2 + 0.4, pitch);
      for (let i = Math.floor(-halfX / 9) - 1; i * 9 < halfX + 9; i++) {
        pen.disc(lerpColor(sky, sun, 0.35), (i + sunAt) * 9, rail - 1.7, 1.12);
        pen.disc(sun, (i + sunAt) * 9, rail - 1.7, 0.84);
      }
      const slope = (color: string, y: number, amount: number, speed: number) => pen.form(color, (c) => {
        c.moveTo(-halfX - 0.2, rail + 0.4);
        for (let i = 0; i <= 36; i++) {
          const x = mix(-halfX - 0.2, halfX + 0.2, i / 36);
          c.lineTo(x, rail + y + Math.sin(x * speed + row * 2.3 + slideX * 7) * amount);
        }
        c.lineTo(halfX + 0.2, rail + 0.4);
        c.closePath();
      }, 0);
      slope(far, -1.36, 0.2, 0.42);
      for (let i = Math.floor(-halfX / 1.15) - 1; i * 1.15 < halfX + 1.5; i++) {
        const [a, b, c] = rolls(landAt(row, i, 2), 3);
        const x = (i + a * 0.6) * 1.15;
        const high = 1.9 + b * 0.75;
        if (c < 0.25) continue;
        const bend = (c - 0.6) * 0.8;
        const top: Dot = [x + bend, rail - high];
        pen.limb(earth, [[x, rail - 0.4], [x + bend * 0.3, rail - high * 0.6], top], [0.06, 0.045, 0.035], 0);
        for (let k = 0; k < 7; k++) {
          const [lx, ly] = polar(0.62, -Math.PI * (0.02 + (k / 6) * 0.96));
          pen.limb(palm, [top, [top[0] + lx * 0.62, top[1] + ly * 0.45 - 0.08], [top[0] + lx, top[1] + ly * 0.2 + 0.2]], [0.03, 0.075, 0.012], 0);
        }
      }
      slope(field, -0.86, 0.1, 0.7);
      for (let i = Math.floor(-halfX / 0.5) - 1; i * 0.5 < halfX + 0.5; i++) pen.disc(lerpColor(field, palm, 0.4), i * 0.5, rail - 0.5 + wrap(i, 2) * 0.1, 0.18, 0.06);
      pen.flat(earth, -halfX - 0.2, rail - 0.02, halfX * 2 + 0.4, 0.45);
      for (let i = Math.floor(-halfX / 0.42) - 1; i * 0.42 < halfX + 0.42; i++) pen.flat(deep(look, earth, 0.4), i * 0.42, rail + 0.05, 0.24, 0.1);
      pen.line(lerpColor(ink, pale, 0.6), 0.06, [-halfX - 0.2, rail + 0.02], [halfX + 0.2, rail + 0.02]);

      // Signals beside the line
      for (let i = Math.floor(-halfX / 6.4) - 1; i * 6.4 < halfX + 6.4; i++) {
        const [a, b] = rolls(landAt(row, i, 5), 2);
        const x = (i + a * 0.4) * 6.4;
        pen.line(ink, 0.06, [x, rail - 0.3], [x, rail - 2.5]);
        pen.box(single ? by(0.9) : near(look, b < 0.5 ? 5 : 140, 0.5), x - 0.02, rail - 2.5, 0.56, 0.2, 0.03);
        pen.flat(pale, x + 0.34, rail - 2.49, 0.1, 0.18);
      }

      // One long train, with an engine every eight wagons
      const length = WAGON * z;
      const shift = (slideX + start) * length * 2;
      const from = Math.floor((-halfX - shift) / length) - 1;
      const mirror = wrap(row + Math.floor(first * 2), 2) === 1;
      for (let k = from; k * length + shift < halfX + length; k++) {
        const x = k * length + shift;
        const spot = wrap((mirror ? k : -k) + Math.floor(first * 9) + row * 3, 9);
        const paint = coachAt(row, k);
        const [r1, r2] = rolls(paint, 2);
        const colors = trio(look, pool, k + row * 2 + Math.floor(dyeing * 40));
        const heads = roofAt(row, k);
        const person = (p: Pen, px: number, pose: Pose, hat: Hat, extra: Extras = {}, flip = false, size = 0.92, py = ROOF, behind = sky) => {
          const wear = wearOf(look, heads, behind, pool);
          p.at(px, py, size, (q) => drawPerson(q, { ...wear, hat }, pose, extra), 0, flip, 0.028);
        };
        if (spot === 0) {
          pen.at(x, rail, z, (p) => {
            engine(p, colors, dark, brass);
            // Smoke leaves as music
            for (const [i, [sx, sy, r]] of [[1.0, -1.98, 0.17], [0.7, -2.22, 0.24], [0.26, -2.4, 0.3]].entries()) p.ball(single ? by(night ? 0.5 : 0.98) : pale, sx, sy, r, r * 0.82, 0, i < 3 ? 0.02 : 0);
          }, 0, mirror);
          continue;
        }
        pen.at(x, rail, z, (p) => {
          p.limb(dark, [[WAGON / 2 - 0.2, -0.36], [WAGON / 2 + 0.2, -0.36]], [0.05, 0.05]);
          const act = ACTS[wrap(k + row * 4 + Math.floor(first * 11), ACTS.length)];
          wagon(p, { colors, design: wrap(k + row * 3, 9 * 5) % designs + Math.floor(dyeing * 9) }, dark, brass, (q) => {
            for (let i = 0; i < 5; i++) {
              const [a, b, c] = rolls(heads, 3);
              if (act === 'tuba' && i === 2) {
                q.at(-0.02, BODY_TOP + 0.66, 0.42, (h) => tuba(h, brass));
                continue;
              }
              if (a > 0.8) continue;
              const wear = wearOf(look, heads, ink, pool);
              q.at(-1.26 + i * 0.62, BODY_TOP + 0.36, 0.135, (h) => {
                h.ball(wear.top, 0, 1.9, 1.5, 1.1, 0, 0.12);
                drawHead(h, { ...wear, hat: pick(['none', 'turban', 'veil', 'none', 'cap'] as const, b) }, c < 0.4 ? 0 : 1, 'smile');
              }, 0, false, 0.16);
            }
          });
          // Behind the rail stands the band
          const flip = r1 < 0.5;
          const s = flip ? -1 : 1;
          const guest = (at: number, pose: Pose, hat: Hat = 'none', turned = false) => {
            const roll = heads();
            const wear = wearOf(look, heads, sky, pool);
            if (roll < musicians) p.at(at, ROOF, 0.9, (q) => drawPerson(q, { ...wear, hat }, pose), 0, turned, 0.028);
          };
          const wood = near(look, 26, 0.46);
          if (act === 'drum') {
            person(p, 0, { ...FRONT, hands: [[-0.34, -0.84], [0.34, -0.64]], arms: [-1, 1], mood: 'laugh' }, 'turban', { held: [(h) => h.line(brass, 0.05, [0, 0], [0.16, 0.24]), (h) => h.line(brass, 0.05, [0, 0], [-0.16, 0.24])] }, false, 1.08, ROOF - 0.26);
            for (const [dx, r, h] of [[-0.46, 0.24, 0.3], [0.46, 0.22, 0.34], [0, 0.28, 0.32]]) {
              const skin = pool[wrap(k + Math.round(dx * 5), pool.length)];
              p.box(skin, dx - r, ROOF - 0.24 - h, r * 2, h + 0.2, 0.06);
              for (let i = 0; i < 4; i++) p.line(pale, 0.03, [dx - r + (i * r) / 2, ROOF - 0.2 - h], [dx - r + ((i + 1) * r) / 2, ROOF - 0.1]);
              p.ball(pale, dx, ROOF - 0.24 - h, r, 0.08);
            }
          } else if (act === 'cow') {
            // The song stops here
            const coat = distinct(sky, [pale, by(0.3)], 40);
            p.at(-0.1, ROOF, 1.02, (q) => {
              const patch = near(look, 24, 0.42);
              q.limb(coat, [[-0.72, -0.72], [-0.92, -0.5], [-0.86, -0.24]], [0.05, 0.035, 0.03]);
              for (const lx of [-0.52, -0.3, 0.36, 0.54]) q.limb(coat, [[lx, -0.4], [lx, -0.04]], [0.09, 0.07]);
              const body: Dot[] = [[-0.74, -0.76], [-0.2, -0.86], [0.42, -0.86], [0.72, -0.64], [0.62, -0.34], [0, -0.24], [-0.6, -0.32], [-0.8, -0.54]];
              q.blob(coat, body);
              q.clip((c) => traceSmooth(c, body), () => {
                q.disc(patch, -0.36, -0.68, 0.24, 0.2);
                q.disc(patch, 0.22, -0.5, 0.2, 0.16);
              });
              q.curve(near(look, 330, 0.6), 0.07, [[0.44, -0.84], [0.56, -0.56], [0.76, -0.56]]);
              for (const t of [0, 0.5, 1]) q.ball(near(look, 46, 0.72), mix(0.46, 0.74, t), mix(-0.76, -0.55, t), 0.06, 0.06, 0, 0.02);
              q.at(0.86, -0.92, 0.27, (h) => {
                for (const d of [-1, 1]) {
                  h.limb(pale, [[d * 0.5, -0.7], [d * 0.86, -1.1], [d * 0.6, -1.5]], [0.16, 0.13, 0.05], 0.09);
                  h.blob(coat, [[d * 0.6, -0.5], [d * 1.4, -0.62], [d * 1.3, -0.16], [d * 0.64, -0.12]], 0.09);
                }
                h.blob(coat, [[-0.66, -0.8], [0.66, -0.8], [0.62, 0.2], [0.5, 0.8], [-0.5, 0.8], [-0.62, 0.2]], 0.09);
                h.blob(light(look, near(look, 5, 0.66), 0.35), [[-0.56, 0.36], [0.56, 0.36], [0.5, 0.9], [-0.5, 0.9]], 0.07);
                for (const d of [-1, 1]) {
                  h.disc(ink, d * 0.34, -0.16, 0.11, 0.14);
                  h.disc(ink, d * 0.2, 0.62, 0.07);
                }
                h.disc(near(look, 5, 0.5), 0, -0.46, 0.13);
              });
            });
            guest(-1.28, { ...STAND, hands: [[0.24, -0.72], [0.28, -0.5]], mood: 'open' }, 'turban');
            guest(1.38, { ...STAND, hands: [[0.24, -0.9], [0.2, -0.5]], mood: 'open' }, 'none', true);
          } else if (act === 'tuba') {
            // Up here is only the player, waiting for his tuba
            p.at(-0.4, ROOF - 0.2, 0.94, (q) => tuba(q, brass));
            person(p, 0.36, { ...STAND, hands: [[-0.34, -0.86], [-0.3, -0.56]], face: -1, mood: 'puff' }, 'turban');
            guest(1.24, { ...CHEER }, 'none');
          } else if (act === 'sitar') {
            person(p, -0.1 * s, { hip: [0, -0.5], neck: [-0.02, -0.82], hands: [[0.44, -0.86], [0.02, -0.6]], feet: [[0.2, -0.26], [0.1, -0.24]], mood: 'shut' }, 'turban', { chest: (c) => {
              c.at(0, 0.24, 1, (q) => {
                q.limb(wood, [[0, 0.04], [0.76, -0.42]], [0.05, 0.035]);
                q.ball(near(look, 34, 0.6), -0.04, 0.06, 0.23, 0.2);
                q.ball(near(look, 34, 0.6), 0.62, -0.28, 0.1);
                q.disc(ink, -0.02, 0.04, 0.06);
                q.line(pale, 0.02, [-0.12, 0.1], [0.74, -0.42]);
              });
            } }, flip, 1.02);
            guest(1.18 * s, { ...FRONT, hands: [[-0.1, -0.7], [0.1, -0.7]], mood: 'laugh' }, 'veil');
            guest(-1.14 * s, { ...FRONT, mood: 'smile' }, 'none');
          } else if (act === 'pair' || act === 'dance') {
            for (const d of [-1, 1]) person(p, d * 0.42, { hip: [0.02, -0.46], neck: [-0.02, -0.78], hands: [[0.34, -0.74], [-0.14, -1.06]], feet: [[-0.1, 0], [0.2, -0.16]], arms: [1, -1], mood: 'laugh' }, d < 0 ? 'none' : 'turban', {}, d > 0, 0.98);
            if (act === 'pair') guest(1.3 * s, { ...CHEER }, 'band');
            else guest(-1.3 * s, { ...FRONT, hands: [[-0.1, -0.7], [0.1, -0.7]], mood: 'laugh' }, 'veil');
          } else {
            const horn: Extras['held'] = act === 'trumpet' ? [null, (h) => {
              h.limb(brass, [[-0.14, 0.02], [0.34, -0.12]], [0.03, 0.035]);
              h.poly(brass, [[0.3, -0.15], [0.62, -0.38], [0.7, -0.02], [0.34, -0.07]]);
            }] : act === 'flute' ? [null, (h) => h.limb(wood, [[-0.18, -0.02], [0.46, 0.06]], [0.035, 0.035])] : act === 'violin' ? [null, (h) => {
              h.blob(near(look, 18, 0.46), [[-0.3, -0.06], [-0.18, -0.13], [-0.04, -0.05], [0.06, -0.09], [0.1, 0.03], [0, 0.09], [-0.12, 0.05], [-0.26, 0.09]]);
              h.limb(ink, [[0.08, 0], [0.3, -0.03]], [0.025, 0.02], 0);
              h.line(pale, 0.03, [-0.28, 0.3], [0.1, -0.34]);
            }] : act === 'cymbal' ? [(h) => h.ball(brass, 0.02, 0, 0.07, 0.24, 0.3), (h) => h.ball(brass, 0.02, 0, 0.07, 0.24, -0.3)] : [null, null];
            const pose: Pose = act === 'cymbal' ? { ...STAND, hands: [[0.38, -0.8], [0.14, -0.76]], mood: 'laugh' } : act === 'listen' ? { ...FRONT, hands: [[-0.1, -0.7], [0.1, -0.7]], mood: 'laugh' } : { ...STAND, hands: [[0.28, -0.8], [0.3, -0.76]], mood: act === 'violin' ? 'shut' : 'puff' };
            person(p, -0.12 * s, pose, 'turban', { held: horn }, flip, 1);
            guest(-1.05 * s, { ...FRONT, hands: [[-0.1, -0.7], [0.1, -0.7]], mood: 'laugh' }, r2 < 0.5 ? 'veil' : 'none');
            guest(1.18 * s, { ...CHEER }, r2 < 0.5 ? 'none' : 'scarf');
          }
          railing(p, brass, [colors[1], colors[0], colors[2]]);
          // Notes
          if (act !== 'cow') for (const [i, [nx, ny]] of ([[-0.72, -1.17], [0.78, -1.14]] as const).entries()) note(p, tune, nx + (r2 - 0.5) * 0.4, ROOF + ny + (i ? r1 : r2) * 0.1, 0.52, i === (flip ? 0 : 1));
          // The tea man is just in time
          if (wrap(k + row, 4) === 0) p.at(WAGON / 2 - 0.12, -0.42, 0.98, (q) => {
            const wear = wearOf(look, heads, field, pool);
            q.line(brass, 0.05, [-0.24, -0.12], [-0.24, -0.86]);
            drawPerson(q, { ...wear, hat: 'none', legs: 'trousers' }, { hip: [0.02, -0.38], neck: [0.06, -0.7], hands: [[-0.22, -0.72], [0.34, -0.66]], feet: [[-0.16, -0.06], [0.28, -0.12]], face: -1, arms: [-1, 1], mood: 'laugh' }, { held: [null, (h) => {
              h.line(ink, 0.03, [0, -0.02], [0, 0.12]);
              h.box(pale, -0.17, 0.12, 0.34, 0.06, 0.02, 0.02);
              h.blob(brass, [[-0.1, 0.12], [-0.08, -0.06], [0.06, -0.06], [0.1, 0.12]], 0.02);
              h.limb(brass, [[0.08, 0.04], [0.2, -0.04]], [0.03, 0.02], 0.02);
            }] });
          });
        }, 0, false);
      }
    }
    ctx.restore();
  },
};
