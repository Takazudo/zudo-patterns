import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'carpetSize', label: 'Carpet Size', min: 0.85, max: 1.05, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'borderDesigns', label: 'Border Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'goats', label: 'Goats', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.43], [0.1, -0.43]], feet: [[-0.06, 0], [0.06, 0]] };
const WALK: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.16, -0.5], [-0.12, -0.48]], feet: [[-0.17, -0.02], [0.15, 0]] };
const FRONT: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.47], [0.17, -0.47]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
const KNEEL: Pose = { hip: [-0.06, -0.24], neck: [0.06, -0.54], hands: [[0.26, -0.3], [0.3, -0.24]], feet: [[-0.3, 0], [0.1, 0]] };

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

/** A bird on its feet, one unit tall, or flying with open wings about the origin */
function drawBird(pen: Pen, coat: string, wing: string, beak: string, fly = false, flap = 0.5) {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  if (fly) {
    pen.poly(wing, [[-0.5, -0.06], [-1.05, -0.2], [-0.95, 0.02], [-1.05, 0.18], [-0.5, 0.12]]);
    pen.limb(deep(look, wing, 0.2), [[0.08, -0.05], [0.22, -0.5 - flap * 0.4], [-0.1, -0.9 - flap * 0.3]], [0.16, 0.17, 0.02]);
    pen.blob(coat, [[0.66, -0.16], [0.4, -0.28], [0, -0.2], [-0.6, -0.02], [-0.5, 0.14], [0, 0.24], [0.5, 0.14]]);
    pen.limb(wing, [[0.02, -0.02], [-0.16, -0.5 - flap * 0.3], [-0.62, -0.84 - flap * 0.2]], [0.17, 0.18, 0.02]);
    pen.poly(beak, [[0.62, -0.13], [0.94, -0.02], [0.62, 0.04]]);
    pen.disc(dark, 0.44, -0.1, 0.05);
    return;
  }
  for (const x of [-0.06, 0.08]) pen.line(beak, 0.045, [x, -0.2], [x, 0], [x + 0.08, 0]);
  pen.poly(wing, [[-0.24, -0.36], [-0.72, -0.2], [-0.66, -0.08], [-0.16, -0.18]]);
  pen.blob(coat, [[0.16, -1], [0.34, -0.84], [0.3, -0.62], [0.34, -0.36], [0.1, -0.12], [-0.22, -0.2], [-0.34, -0.42], [-0.1, -0.64], [-0.04, -0.88]]);
  pen.blob(wing, [[0.06, -0.58], [0.1, -0.34], [-0.14, -0.22], [-0.46, -0.2], [-0.24, -0.5]]);
  pen.poly(beak, [[0.3, -0.88], [0.56, -0.78], [0.3, -0.72]]);
  pen.disc(dark, 0.18, -0.84, 0.045);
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

// ── A carpet, W wide and H high about the origin. The border is EDGE wide. ─────────

const W = 5.3;
const H = 3.5;
const EDGE = 0.46;

interface Wool {
  ground: string;
  border: string;
  water: string;
  leaf: string;
  tones: readonly string[];
  white: string;
}

function blossom(pen: Pen, x: number, y: number, r: number, a: string, b: string) {
  for (let k = 0; k < 6; k++) pen.disc(a, ...polar(r * 0.6, (k * TAU) / 6, x, y), r * 0.42);
  pen.disc(b, x, y, r * 0.36);
}

function gazelle(pen: Pen, color: string) {
  // On the hind legs, looking back, flat as woven
  pen.facet(color, [-0.24, 0], [-0.18, -0.32], [-0.26, -0.44], [-0.14, -0.52], [0.1, -0.66], [0.13, -0.84], [0.22, -0.9], [0.34, -0.84], [0.23, -0.79], [0.22, -0.6], [0.36, -0.5], [0.33, -0.44], [0.17, -0.5], [0.3, -0.36], [0.27, -0.31], [0.1, -0.44], [-0.06, -0.3], [-0.12, 0], [-0.17, 0], [-0.17, -0.12], [-0.19, 0]);
  pen.curve(color, 0.035, [[0.17, -0.88], [0.1, -1.0], [0.14, -1.1]]);
}

const BORDERS = 7;
/** One stretch of the border, `long` along x, EDGE high, centred */
function borderPaint(pen: Pen, kind: number, long: number, { border, tones, white, leaf }: Wool) {
  const [a, b, c] = tones;
  const n = Math.round(long / 0.44);
  const step = long / n;
  const h = EDGE * 0.32;
  const each = (draw: (x: number, i: number) => void) => {
    for (let i = 0; i < n; i++) draw((i + 0.5) * step - long / 2, i);
  };
  switch (wrap(kind, BORDERS)) {
    case 0:
      each((x, i) => blossom(pen, x, 0, h, i % 2 ? a : white, i % 2 ? white : b));
      break;
    case 1:
      each((x, i) => {
        pen.facet(i % 2 ? a : white, [x - step / 2, 0], [x, -h], [x + step / 2, 0], [x, h]);
        pen.disc(border, x, 0, h * 0.3);
      });
      break;
    case 2:
      pen.curve(leaf, 0.05, Array.from({ length: n * 2 + 1 }, (_, i): Dot => [(i * step) / 2 - long / 2, i % 2 ? h * 0.7 : -h * 0.7]));
      each((x, i) => pen.disc(i % 2 ? a : c, x, i % 2 ? h * 0.35 : -h * 0.35, h * 0.44));
      break;
    case 3:
      each((x, i) => {
        // Birds, beak to tail
        const s = i % 2 ? 1 : -1;
        pen.facet(i % 2 ? a : white, [x - s * 0.17, -h * 0.2], [x - s * 0.02, -h * 0.5], [x + s * 0.08, -h], [x + s * 0.19, -h * 0.66], [x + s * 0.1, -h * 0.4], [x + s * 0.06, h * 0.5], [x - s * 0.06, h * 0.5]);
        pen.line(i % 2 ? a : white, 0.025, [x, h * 0.4], [x, h]);
      });
      break;
    case 4:
      each((x, i) => {
        pen.facet(i % 2 ? b : a, [x - step / 2, h], [x, -h], [x + step / 2, h]);
        pen.facet(white, [x - step / 4, h], [x, 0], [x + step / 4, h]);
      });
      break;
    case 5:
      each((x, i) => {
        pen.form(i % 2 ? a : c, (q) => {
          q.arc(x, h, step * 0.46, Math.PI, TAU);
          q.closePath();
        }, 0);
        pen.disc(white, x, h * 0.35, h * 0.32);
      });
      break;
    default:
      each((x, i) => {
        // Fish swim round the garden
        pen.blob(i % 2 ? white : a, [[x - 0.15, 0], [x, -h * 0.75], [x + 0.13, 0], [x, h * 0.75]], 0);
        pen.facet(i % 2 ? white : a, [x + 0.1, 0], [x + 0.2, -h * 0.6], [x + 0.2, h * 0.6]);
      });
  }
}

type Bite = { x: number; y: number; r: number; side: 1 | -1 };

function carpet(pen: Pen, wool: Wool, border: number, own: Rand, bites: readonly Bite[], flown: Dot, shade: string) {
  const { look } = pen;
  const { ground, water, leaf, tones, white } = wool;
  const [hw, hh] = [W / 2, H / 2];
  // Fringe at both ends
  for (let i = 0; i <= 26; i++) for (const s of [-1, 1]) {
    const y = -hh + 0.06 + (i / 26) * (H - 0.12);
    if (bites.some((b) => Math.hypot(b.x - s * hw, b.y - y) < b.r)) continue;
    pen.line(white, 0.04, [s * hw, y], [s * (hw + 0.17), y + (i % 2 ? 0.03 : -0.03)]);
  }
  // The outline has lost what was eaten: scallops as from teeth
  const outline = (c: Ctx) => {
    c.rect(-hw, -hh, W, H);
  };
  pen.ctx.save();
  pen.ctx.beginPath();
  pen.ctx.rect(-hw - 1, -hh - 1, W + 2, H + 2);
  for (const b of bites) {
    // Counted the other way round, so it becomes a hole
    pen.ctx.moveTo(b.x + b.r, b.y);
    for (let i = 0; i < 9; i++) {
      const a = -((i + 0.5) * TAU) / 9;
      const [mx, my] = polar(b.r * 0.82, a, b.x, b.y);
      pen.ctx.arc(mx, my, b.r * 0.36, a + 1.3, a - 1.3, true);
    }
    pen.ctx.closePath();
  }
  pen.ctx.clip('evenodd');
  pen.form(wool.border, outline, 0.06, deep(look, wool.border, 0.6));
  for (const s of [-1, 1]) {
    pen.at(0, s * (hh - EDGE / 2), 1, (p) => borderPaint(p, border, W - EDGE * 2, wool), s < 0 ? 0 : Math.PI);
    pen.at(s * (hw - EDGE / 2), 0, 1, (p) => borderPaint(p, border, H - EDGE * 2, wool), (s * Math.PI) / 2);
    for (const q of [-1, 1]) {
      pen.box(tones[0], s * (hw - EDGE / 2) - EDGE / 2 + 0.05, q * (hh - EDGE / 2) - EDGE / 2 + 0.05, EDGE - 0.1, EDGE - 0.1, 0.02, 0);
      blossom(pen, s * (hw - EDGE / 2), q * (hh - EDGE / 2), 0.17, white, tones[1]);
    }
  }
  const [gw, gh] = [hw - EDGE, hh - EDGE];
  pen.flat(white, -gw - 0.04, -gh - 0.04, gw * 2 + 0.08, gh * 2 + 0.08);
  pen.flat(ground, -gw + 0.03, -gh + 0.03, gw * 2 - 0.06, gh * 2 - 0.06);
  // Four gardens, each with a tree and flowers in rows
  const [cw, ch] = [gw / 2 + 0.09, gh / 2 + 0.09];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) pen.at(sx * cw, sy * ch, 1, (p) => {
    const roll = own();
    const [tw, th] = [gw / 2 - 0.2, gh / 2 - 0.2];
    p.box(sx * sy > 0 ? deep(look, ground, 0.24) : light(look, ground, 0.14), -tw, -th, tw * 2, th * 2, 0.05, 0);
    const kind = Math.floor(roll * 3);
    // Trees of three kinds
    p.line(tones[2], 0.07, [0, th - 0.06], [0, -0.04]);
    if (kind === 0) {
      p.disc(leaf, 0, -0.12, 0.3, 0.32);
      for (const [x, y] of [[-0.13, -0.24], [0.12, -0.2], [0, -0.02], [-0.16, -0.04], [0.17, -0.02]]) p.disc(tones[0], x, y, 0.055);
    } else if (kind === 1) {
      p.blob(leaf, [[0, -th + 0.02], [0.17, -0.1], [0.12, 0.2], [-0.12, 0.2], [-0.17, -0.1]], 0);
      for (const y of [-0.22, -0.06, 0.1]) p.line(light(look, leaf, 0.4), 0.03, [-0.08, y + 0.05], [0, y], [0.08, y + 0.05]);
    } else for (let k = 0; k < 5; k++) {
      const [x, y] = polar(0.3, -Math.PI * (0.08 + k * 0.21), 0, 0);
      p.line(leaf, 0.045, [0, 0.12], [x, y]);
      blossom(p, x, y, 0.12, white, tones[1]);
    }
    for (const s of [-1, 1]) {
      blossom(p, s * (tw - 0.2), th - 0.2, 0.14, tones[1], white);
      p.line(leaf, 0.03, [s * (tw - 0.2), th - 0.08], [s * (tw - 0.2), th]);
    }
    if (kind !== 2) for (const s of [-1, 1]) p.at(s * (tw - 0.26), -0.12, 0.42, (q) => gazelle(q, s > 0 ? tones[0] : white), 0, s > 0);
    else for (const s of [-1, 1]) p.facet(tones[0], [s * (tw - 0.3), -0.12], [s * (tw - 0.12), -0.26], [s * (tw - 0.14), -0.08], [s * (tw - 0.2), 0.02]);
  });
  // Canals in a cross, with fish, and a pool in the middle
  const canal = 0.32;
  for (const across of [true, false]) pen.at(0, 0, 1, (p) => {
    const far = across ? gw : gh;
    p.flat(white, -far, -canal / 2 - 0.035, far * 2, canal + 0.07);
    p.flat(water, -far, -canal / 2, far * 2, canal);
    for (let i = Math.floor(-far / 0.3) + 1; i * 0.3 < far; i++) p.curve(light(look, water, 0.45), 0.03, [[i * 0.3 - 0.13, 0.05], [i * 0.3 - 0.05, -0.04], [i * 0.3 + 0.05, 0.05], [i * 0.3 + 0.13, -0.04]]);
  }, across ? 0 : Math.PI / 2);
  pen.form(white, (c) => {
    for (let i = 0; i < 8; i++) c.lineTo(...polar(0.52, (i * TAU) / 8 + TAU / 16));
    c.closePath();
  }, 0);
  pen.form(water, (c) => {
    for (let i = 0; i < 8; i++) c.lineTo(...polar(0.45, (i * TAU) / 8 + TAU / 16));
    c.closePath();
  }, 0);
  for (let i = 0; i < 8; i++) pen.disc(i % 2 ? tones[0] : white, ...polar(0.21, (i * TAU) / 8), 0.085);
  pen.disc(tones[1], 0, 0, 0.1);
  // The place that a woven bird has left
  pen.at(flown[0], flown[1], 0.5, (p) => p.facet(shade, [-0.5, 0], [-0.1, -0.2], [-0.2, -0.62], [0.16, -0.24], [0.44, -0.2], [0.62, -0.06], [0.42, 0.04], [0.1, 0.18], [-0.3, 0.14]));
  pen.ctx.restore();
}

/** Threads that hang from a mouth, from the goat's lips to the carpet */
function threads(pen: Pen, from: Dot, to: Dot, colors: readonly string[]) {
  for (const [i, color] of colors.entries()) {
    const d = (i - (colors.length - 1) / 2) * 0.08;
    pen.curve(color, 0.072, [from, [mix(from[0], to[0], 0.35) + d, Math.max(from[1], to[1]) + 0.12 + d], [mix(from[0], to[0], 0.7), mix(from[1], to[1], 0.7) + 0.08 + d], [to[0] + d, to[1] + d * 1.5]]);
  }
}

// scheme-mode: semantic — bg tints the floor, rich deep tones for the wool, a clear blue for the canals
export const carpetGardenGoats: PatternGenerator = {
  name: 'carpet-garden-goats',
  displayName: 'Carpet Garden Goats',
  description:
    'The goat has eaten a corner of the carpet, and it was a garden: the painted stream now ends in his beard, a woven bird has flown off, the owner orders new grass, and two gazelles hold the border.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const carpetSize = getParam(options, paramDefs, 'carpetSize');
    const designs = getParam(options, paramDefs, 'borderDesigns');
    const goats = getParam(options, paramDefs, 'goats');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.128, 29);
    const [slideX, slideY, first, dyeing] = rolls(forkRand(rand), 4);
    const rugAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.027);
    const { ink, pale, single, night } = look;

    const by = (k: number) => lerpColor(ink, pale, k);
    const floor = single ? by(night ? 0.1 : 0.88) : night ? lerpColor(near(look, 30, 0.2), bg, 0.4) : lerpColor(near(look, 38, 0.82), pale, 0.25);
    const seam = lerpColor(floor, ink, night ? 0.3 : 0.1);
    const white = single ? by(0.95) : lerpColor(pale, near(look, 44, 0.85), 0.15);
    const water = single ? by(night ? 0.62 : 0.66) : near(look, 205, 0.56);
    const grounds = single ? [0.24, 0.34, 0.16, 0.42].map(by) : [near(look, 225, 0.25), near(look, 150, 0.3), near(look, 355, 0.33), near(look, 290, 0.29)];
    const leaves = single ? [0.52, 0.6].map(by) : [near(look, 140, 0.52), near(look, 95, 0.6)];

    const [across, down] = [6.35, 4.75];
    const offY = slideY * down;
    pen.flat(floor, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    // Boards
    for (let j = Math.floor(-halfY / 0.8) - 1; j * 0.8 < halfY + 0.8; j++) {
      pen.line(seam, 0.03, [-halfX - 0.2, j * 0.8], [halfX + 0.2, j * 0.8]);
      for (let i = Math.floor(-halfX / 3.4) - 1; i * 3.4 < halfX + 3.4; i++) pen.line(seam, 0.03, [(i + wrap(j, 3) / 3) * 3.4, j * 0.8], [(i + wrap(j, 3) / 3) * 3.4, (j + 1) * 0.8]);
    }

    const late: { y: number; draw: () => void }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 3.2 < halfY; row++) {
      const shift = slideX * across + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift - 3.6 < halfX; col++) {
        const [x, y] = [col * across + shift, row * down + offY];
        if (x < -halfX - 3.8 || y < -halfY - 3.2) continue;
        const own = rugAt(row, col);
        const [r1, r2, r3, r4] = rolls(own, 4);
        const n = wrap(col + row * 3 + Math.floor(first * 12), 12);
        const g = wrap(col + row * 2 + Math.floor(dyeing * 4), 4);
        const ground = grounds[g];
        const border = grounds[wrap(g + 1 + (n % 2), 4)];
        const far = (base: string, list: readonly string[]) => distinct(base, [...list, pale], 90);
        const warm = single ? [by(0.86), by(0.7), by(0.55)] : [near(look, 6, 0.54), near(look, 45, 0.7), near(look, 28, 0.58)];
        const wool: Wool = { ground, border, water, leaf: leaves[n % 2], white, tones: [far(border, [warm[n % 2], warm[(n + 1) % 2]]), far(ground, [warm[(n + 1) % 2], warm[2]]), warm[2]] };
        // The big bite at a corner or where the canal leaves, the small one elsewhere
        const s = r1 < 0.5 ? -1 : 1;
        const z = carpetSize;
        const stream = n % 3 === 0;
        const bites: Bite[] = [
          stream ? { x: s * W * 0.5, y: 0, r: 0.72, side: s } : { x: s * W * 0.5, y: H * 0.5, r: 0.98, side: s },
          { x: -s * (0.6 + r2 * 1.1), y: -H * 0.52, r: 0.42, side: -s as 1 | -1 },
        ];
        const flown: Dot = [-s * 1.35, 0.92];
        pen.at(x, y, z, (p) => carpet(p, wool, wrap(n * 3 + col, BORDERS * 5) % designs, own, bites, flown, lerpColor(ground, white, 0.72)));
        const at = (dx: number, dy: number): Dot => [x + dx * z, y + dy * z];

        const goat = (gx: number, gy: number, size: number, mirror: boolean, gait: Gait, bite: Dot | undefined, colors: readonly string[], always = false) => {
          const roll = folkAt(row, col, Math.round(gx * 10) + 100);
          const [a, b] = rolls(roll, 2);
          if (a > goats && !always) return;
          const [px, py] = at(gx, gy);
          const coat = distinct(ground, [b < 0.45 ? pale : b < 0.75 ? near(look, 30, 0.6) : by(0.36), pale], 80);
          late.push({ y: py, draw: () => {
            pen.disc(withAlpha(ink, 0.22), px, py, 0.46 * size, 0.07);
            const nose = gait.nose ?? 0.6;
            const mouth: Dot = [px + (mirror ? -1 : 1) * size * (nose < 0 ? 0.68 : 0.64), py - size * (nose < 0 ? 0.16 : 0.78)];
            if (bite) threads(pen, mouth, at(...bite), colors);
            pen.at(px, py, size, (p) => drawGoat(p, { coat, mark: distinct(coat, [near(look, 26, 0.36), ink, pale], 70), horn: single ? by(0.7) : near(look, 40, 0.66), spots: b > 0.3 }, gait), 0, mirror, 0.028);
          } });
        };
        const person = (gx: number, gy: number, pose: Pose, hat: Hat, mirror: boolean, extra: Extras = {}) => {
          const wear = wearOf(look, folkAt(row, col, Math.round(gx * 10) + 300), floor, pool);
          const [px, py] = at(gx, gy);
          late.push({ y: py, draw: () => {
            pen.disc(withAlpha(ink, 0.22), px, py, 0.26, 0.05);
            pen.at(px, py, 1.12, (p) => drawPerson(p, { ...wear, hat }, pose, extra), 0, mirror, 0.028);
          } });
        };
        // The culprit, chewing
        if (stream) goat(s * 3.3, 0.66, 1.16, s > 0, { nose: 0.2, mood: 'happy' }, [s * 1.9, 0.0], [water, light(look, water, 0.4), water, light(look, water, 0.4)], true);
        else goat(s * 2.86, 2.14, 1.16, s > 0, { nose: 0.15, mood: 'shut' }, [s * 1.85, 1.2], [wool.border, wool.tones[0], ground], true);
        // Another at the upper edge or on the grass itself
        goat(-s * 0.35, -1.32, 0.92, s < 0, { step: r3, nose: -0.75 }, undefined, []);
        goat(-s * 2.0, 0.98 + r4 * 0.3, 0.98, s < 0 !== r4 < 0.5, { step: r2, nose: r4 < 0.5 ? -0.8 : 0.6, mood: 'open' }, undefined, []);
        // The bird from the carpet, still flat
        const [bx, by2] = at(flown[0] + s * 0.55, flown[1] - 0.95);
        late.push({ y: by2 + 1.4, draw: () => pen.at(bx, by2, 0.62, (p) => drawBird(p, white, wool.tones[0], wool.tones[1], true, r3), -0.35, s > 0) });
        // The owner orders new grass, somebody mends, somebody laughs
        const role = n % 4;
        const green = leaves[0];
        if (role === 0) person(s * 0.95, 2.2, { ...STAND, hands: [[0.24, -0.76], [-0.12, -0.45]], mood: 'open' }, 'turban', s < 0, { held: [(h) => {
          h.box(ink, -0.02, -0.15, 0.09, 0.22, 0.02);
        }, null] });
        else if (role === 1) person(s * 1.0, 2.2, { ...KNEEL, mood: 'smile' }, 'scarf', s < 0, { held: [null, (h) => {
          h.line(pale, 0.035, [0, 0], [0.2, 0.18]);
          h.curve(wool.tones[0], 0.035, [[0.02, 0.0], [-0.2, 0.24], [0.1, 0.28]]);
        }] });
        else if (role === 2) person(s * 0.95, 2.22, { ...WALK, hands: [[0.3, -0.62], [0.26, -0.56]], mood: 'puff' }, 'straw', s < 0, { held: [null, (h) => {
          // A roll of fresh grass
          h.ball(green, 0.02, -0.02, 0.24, 0.24);
          h.curve(deep(look, green, 0.5), 0.035, Array.from({ length: 12 }, (_, i): Dot => polar(0.19 * (1 - i / 13), i * 0.9, 0.02, -0.02)));
        }] });
        else person(s * 1.0, 2.2, { ...FRONT, hands: [[-0.24, -1.0], [0.24, -1.0]], arms: [-1, 1], mood: 'open' }, 'none', false);
        if (n % 2) person(-s * 1.35, 2.22, { ...STAND, hands: [[0.26, -0.7], [-0.1, -0.44]], mood: 'laugh' }, 'veil', s > 0);
        else goat(-s * 1.2, 2.2, 0.9, r2 < 0.5, { step: r1, nose: 0.8, mood: 'happy' }, undefined, []);
      }
    }
    for (const { draw } of late.sort((a, b) => a.y - b.y)) draw();
    ctx.restore();
  },
};
