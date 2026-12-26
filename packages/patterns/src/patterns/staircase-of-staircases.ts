import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stairSize', label: 'Stair Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stepDepth', label: 'Step Depth', min: 2, max: 3, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}
type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: Coat, mood: Doze, pink: string) {
  for (const s of [-1, 1]) {
    const ear = kind === 'mask' || (kind === 'patches' && s < 0) || kind === 'cap' ? mark : kind === 'patches' ? second : base;
    pen.poly(ear, [[s * 0.18, -0.72], [s * 0.82, -1.42], [s * 1, -0.2]]);
    pen.facet(pink, [s * 0.44, -0.78], [s * 0.76, -1.12], [s * 0.82, -0.52]);
  }
  const skull: Dot[] = [[0, -0.88], [0.62, -0.76], [1.02, -0.2], [1.04, 0.24], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0.24], [-1.02, -0.2], [-0.62, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.6, 0.64, 0.4);
      pen.disc(second, 0.8, -0.58, 0.48, 0.5);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.6], [0, -0.68], [0.3, -0.6], [-0.84, 0.2], [0.84, 0.2]]) pen.disc(mark, x, y, 0.11, 0.09);
    if (kind === 'mask') pen.disc(mark, 0, 0.16, 0.7, 0.62);
    if (kind === 'cap') pen.blob(mark, [[-1.2, -0.1], [-0.4, -0.3], [0, -0.6], [0.4, -0.3], [1.2, -0.1], [0.8, -1.2], [-0.8, -1.2]], 0);
    if (kind === 'bib') pen.facet(belly, [0, -0.56], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.28) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.45, -0.04];
    const under = kind === 'mask' || (kind === 'patches' && s < 0) ? mark : base;
    if (mood === 'awake') {
      pen.ball(eye, x, y, 0.24, 0.25, 0, 0.08);
      pen.disc(look.ink, x, y + 0.01, 0.11, 0.21);
      pen.disc(look.pale, x - 0.06, y - 0.09, 0.055);
    } else pen.arc(distinct(under, [look.ink, look.pale], 95), 0.11, x, y + (mood === 'happy' ? 0.1 : -0.08), 0.21, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.disc(pink, 0, 0.22, 0.14, 0.1);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.5, 0.38 + k * 0.07], [s * 1.08, 0.36 + k * 0.17]);
}

/** Marks inside a body outline */
function furOf(pen: Pen, { mark, second, belly, kind }: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  const w = x1 - x0;
  pen.clip(trace, () => {
    if (kind === 'tabby') for (let i = 0; i < 5; i++) pen.limb(mark, [at(0.14 + i * 0.18, -0.1), at(0.16 + i * 0.18, 0.45)], [w * 0.035, w * 0.006], 0);
    if (kind === 'patches') {
      pen.disc(mark, ...at(0.25, 0.2), w * 0.2, w * 0.18);
      pen.disc(second, ...at(0.8, 0.5), w * 0.2, w * 0.24);
    }
    if (kind === 'spots') for (let i = 0; i < 12; i++) pen.disc(mark, ...at(0.1 + (i % 4) * 0.26 + (Math.floor(i / 4) % 2) * 0.12, 0.1 + Math.floor(i / 4) * 0.3), w * 0.05, w * 0.04);
    if (kind === 'bib') pen.disc(belly, ...at(0.5, 0.6), w * 0.22, w * 0.3);
    if (kind === 'cap') pen.disc(mark, ...at(0.7, 0.1), w * 0.34, w * 0.2);
  });
}

type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';
/** Rests on y = 0; a sitting cat is one unit high */
function cat(pen: Pen, look: Look, coat: Coat, rest: Rest, mood: Doze, pink: string) {
  const { base, mark, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? coat.belly : base;
  const crease = lerpColor(base, look.ink, 0.45);
  if (rest === 'sit') {
    pen.limb(end, [[0.2, -0.07], [0.44, -0.06], [0.54, -0.24], [0.46, -0.42]], [0.06, 0.06, 0.055, 0.045]);
    const body: Dot[] = [[-0.15, -0.6], [0.15, -0.6], [0.28, -0.26], [0.28, -0.02], [0, 0.02], [-0.28, -0.02], [-0.28, -0.26]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.28, -0.6, 0.28, 0]);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.09, -0.02, 0.08, 0.05);
    pen.line(crease, 0.02, [0, -0.26], [0, -0.06]);
    pen.at(0, -0.72, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'loaf') {
    const body: Dot[] = [[-0.34, -0.36], [0.1, -0.42], [0.46, -0.3], [0.5, -0.06], [0.1, 0.02], [-0.36, 0.01], [-0.48, -0.14]];
    pen.limb(end, [[0.44, -0.08], [0.3, 0.02], [0, 0.03]], [0.06, 0.06, 0.05]);
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.42, 0.5, 0]);
    pen.at(-0.26, -0.36, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'curl') {
    const body: Dot[] = [[-0.4, -0.2], [-0.1, -0.38], [0.28, -0.36], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.38, 0.46, 0]);
    pen.at(-0.22, -0.15, 0.22, (p) => catHead(p, look, coat, 'sleep', pink), -0.35, false, 0.11);
    pen.limb(end, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02], [-0.2, 0.02]], [0.06, 0.065, 0.06, 0.04]);
  } else if (rest === 'peek') {
    pen.at(0, -0.12, 0.27, (p) => catHead(p, look, coat, mood, pink), 0.12, false, 0.09);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.32, 0.08, 0.075, 0.095);
  } else {
    pen.limb(end, [[0.42, -0.46], [0.6, -0.6], [0.56, -0.86], [0.68, -0.96]], [0.055, 0.05, 0.045, 0.035]);
    for (const [x, dx] of [[-0.26, -0.08], [0.3, 0.1]] as const) pen.limb(lerpColor(base, look.ink, 0.16), [[x, -0.28], [x + dx, -0.02]], [0.07, 0.05]);
    const body: Dot[] = [[-0.36, -0.5], [0.1, -0.48], [0.42, -0.52], [0.48, -0.3], [0.3, -0.2], [-0.2, -0.2], [-0.42, -0.3]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.36, -0.52, 0.48, -0.2]);
    for (const [x, dx] of [[-0.32, 0.06], [0.36, -0.06]] as const) {
      pen.limb(base, [[x, -0.3], [x + dx, -0.03]], [0.08, 0.05]);
      pen.ball(paw, x + dx - 0.02, -0.03, 0.065, 0.04);
    }
    pen.at(-0.44, -0.62, 0.24, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  }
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

/** A mouse on its hind legs, one unit tall without the ears, looking to the right */
function mouse(pen: Pen, fur: string, coat: string, reach: Dot = [0.42, -0.5], mood: 'open' | 'shut' = 'open') {
  const { look } = pen;
  const pinkish = look.single ? light(look, fur, 0.4) : near(look, 355, 0.7);
  const [belly, eye] = [light(look, fur, 0.45), distinct(fur, [look.ink, look.pale], 80)];
  pen.curve(deep(look, pinkish, 0.1), 0.05, [[-0.2, -0.1], [-0.5, 0], [-0.7, -0.2], [-0.62, -0.42]]);
  pen.limb(deep(look, fur, 0.2), [[0.05, -0.48], [reach[0] * 0.7, reach[1] + 0.1], [reach[0], reach[1] + 0.03]], [0.06, 0.05, 0.04]);
  for (const x of [-0.12, 0.14]) pen.ball(pinkish, x + 0.05, -0.02, 0.13, 0.045);
  const body: Dot[] = [[-0.02, -0.66], [0.2, -0.42], [0.24, -0.14], [0, -0.02], [-0.26, -0.12], [-0.22, -0.42]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(belly, 0.16, -0.2, 0.16, 0.26);
    pen.facet(coat, [-0.4, -0.7], [0.4, -0.7], [0.4, -0.3], [-0.4, -0.24]);
  });
  pen.ball(deep(look, fur, 0.16), 0.13, -1.06, 0.17);
  pen.blob(fur, [[-0.24, -0.82], [-0.02, -1.04], [0.24, -0.92], [0.48, -0.72], [0.2, -0.6], [-0.14, -0.62]]);
  pen.ball(fur, -0.16, -1.06, 0.2);
  pen.disc(pinkish, -0.15, -1.05, 0.13);
  pen.disc(pinkish, 0.47, -0.73, 0.055);
  if (mood === 'open') pen.disc(eye, 0.2, -0.84, 0.045, 0.055);
  else pen.arc(eye, 0.035, 0.2, -0.82, 0.05, Math.PI, TAU);
  pen.limb(fur, [[0, -0.46], [reach[0] * 0.6, reach[1] + 0.14], reach], [0.065, 0.055, 0.045]);
}

// ── Stairs ─────────

/** Seen from above at a slant: x runs down to the right, y down to the left, z upwards */
const iso = (x: number, y: number, z: number): Dot => [(x - y) * 0.866, (x + y) * 0.5 - z];

interface Stone {
  top: string;
  front: string;
  side: string;
  edge: string;
}
const STEPS = 4;

/**
 * A flight against a wall at `x`, from the height `z` down by `high`, `wide` along the wall.
 * With a `depth` above one, each of its steps carries a flight of its own.
 */
function flight(pen: Pen, stones: readonly Stone[], x: number, y: number, z: number, wide: number, high: number, run: number, depth: number, turn: number) {
  const stone = stones[wrap(turn, stones.length)];
  const [r, h] = [run / STEPS, high / STEPS];
  const [low, left] = [z - high, y + wide];
  if (pen.pixel * h < 2.6) return;
  for (let i = 1; i < STEPS; i++) {
    const [front, up] = [x + i * r, z - i * h];
    pen.poly(stone.side, [iso(front - r - (i > 1 ? r * 0.1 : 0), left, up), iso(front, left, up), iso(front, left, low), iso(front - r - (i > 1 ? r * 0.1 : 0), left, low)], 0);
    pen.poly(stone.top, [iso(front - r, y, up), iso(front, y, up), iso(front, left, up), iso(front - r, left, up)], 0);
    pen.poly(stone.front, [iso(front, y, up), iso(front, left, up), iso(front, left, up - h), iso(front, y, up - h)], 0);
    pen.line(stone.edge, 0.007, iso(front, y, up), iso(front, left, up), iso(front - r, left, up));
  }
  if (depth > 1) for (let i = 1; i < STEPS; i++) {
    const width = wide * 0.4;
    flight(pen, stones, x + i * r, y + wide * (wrap(turn + i, 2) ? 0.07 : 0.53), z - i * h, width, h, r * 0.86, depth - 1, turn + 1);
  }
}

/** The mouse's smaller neighbour: a flea with a hat, one unit high */
function flea(pen: Pen, color: string, hat: string) {
  const { look } = pen;
  const eye = distinct(color, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.limb(color, [[s * 0.16, -0.36], [s * 0.42, -0.5], [s * 0.3, -0.02]], [0.06, 0.05, 0.04]);
    pen.limb(color, [[s * 0.2, -0.5], [s * 0.46, -0.72]], [0.045, 0.035]);
  }
  pen.ball(color, 0, -0.5, 0.3, 0.36);
  for (const s of [-1, 1]) pen.disc(eye, s * 0.1, -0.58, 0.05, 0.07);
  pen.arc(eye, 0.04, 0, -0.46, 0.09, 0.1 * Math.PI, 0.9 * Math.PI);
  pen.box(hat, -0.17, -1.12, 0.34, 0.28, 0.04);
  pen.box(hat, -0.3, -0.87, 0.6, 0.08, 0.04);
}

// scheme-mode: semantic — bg tints the stone, foregrounds for treads, doors and clothes
export const staircaseOfStaircases: PatternGenerator = {
  name: 'staircase-of-staircases',
  displayName: 'Staircase of Staircases',
  description:
    'Every step of the stairs is a flight of smaller stairs, so the postman starts early. The cat takes the large ones, a flea is at home behind the smallest door, and somebody sits half way up and has soup.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stairSize = getParam(options, paramDefs, 'stairSize');
    const depth = Math.round(getParam(options, paramDefs, 'stepDepth'));
    const climbers = getParam(options, paramDefs, 'climbers');

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { line, white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36 * stairSize, 92 * stairSize);
    const [slideX, slideY, firstStone, firstStory, firstCoat] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.011);
    const [deepness, high, wide] = [1, 0.6, 2.15];

    const stoneOf = (color: string): Stone => ({
      top: lerpColor(color, white, night ? 0.3 : 0.52),
      front: lerpColor(color, line, 0.04),
      side: lerpColor(color, line, 0.36),
      edge: lerpColor(color, white, night ? 0.55 : 0.8),
    });
    const ground = (color: string) => (night ? lerpColor(bg, color, 0.62) : lerpColor(color, bg, 0.12));
    const terraces = (single ? [by(0.5), by(0.68), by(0.36)] : [t.tone(212, 0.46, 0), t.tone(14, 0.58, 0), t.tone(44, 0.68, 0), t.tone(160, 0.46, 0)]).map((color) => stoneOf(ground(color)));
    const cloths = single ? [by(0.95), by(0.08), by(0.6)] : [t.red, white, t.blue, t.gold, t.green, t.violet, t.orange];
    const doors = single ? [by(0.16), by(0.86)] : [t.red, t.green, t.violet, t.blue, t.gold];
    const pink = single ? by(0.62) : near(look, 355, 0.68);
    const shade = withAlpha(ink, 0.2);
    const glow = lerpColor(white, t.gold, 0.4);
    const coats: readonly Coat[] = [
      { base: t.tone(26, 0.6, 0.66), mark: t.tone(22, 0.4, 0.4), second: white, belly: cream, eye: white, kind: 'tabby' },
      { base: lerpColor(ink, t.brown, 0.25), mark: ink, second: white, belly: white, eye: glow, kind: 'bib' },
      { base: white, mark: lerpColor(ink, t.brown, 0.3), second: t.orange, belly: white, eye: glow, kind: 'patches' },
      { base: t.grey, mark: lerpColor(t.grey, line, 0.4), second: white, belly: white, eye: glow, kind: 'tabby' },
    ];

    const slideK = slideX * 4;
    const slideM = slideY * wide;
    const seen = ([x, y]: Dot, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;
    // The terraces lie across the picture; k grows towards the viewer
    const reach = Math.ceil((halfX / 0.866 + halfY * 2) / 1.6) + 3;
    const span = halfX / 0.866 + halfY * 2 + 6;
    for (let k = -reach; k <= reach; k++) {
      const x0 = (k + slideK - Math.floor(slideK)) * deepness;
      const z0 = -x0 * high;
      // Where this terrace crosses the middle of the picture
      const middle = x0 * (1 + 2 * high) * -1;
      const near0 = iso(x0, middle, z0);
      const stones = terraces.map((_, i) => terraces[wrap(k + i + Math.floor(firstStone * terraces.length), terraces.length)]);
      const [stone] = stones;
      const ends = [middle - span, middle + span];
      if (Math.abs(near0[1]) > halfY + span) continue;
      pen.facet(stone.top, iso(x0, ends[0], z0), iso(x0 + deepness, ends[0], z0), iso(x0 + deepness, ends[1], z0), iso(x0, ends[1], z0));
      pen.facet(stone.front, iso(x0 + deepness, ends[0], z0), iso(x0 + deepness, ends[1], z0), iso(x0 + deepness, ends[1], z0 - high), iso(x0 + deepness, ends[0], z0 - high));
      pen.line(stone.edge, 0.02, iso(x0 + deepness, ends[0], z0), iso(x0 + deepness, ends[1], z0));
      pen.line(stone.side, 0.012, iso(x0, ends[0], z0), iso(x0, ends[1], z0));

      const firstM = Math.floor((ends[0] - slideM) / wide);
      const lastM = Math.ceil((ends[1] - slideM) / wide);
      for (let m = firstM; m <= lastM; m++) {
        const y0 = m * wide + slideM + wrap(k, 2) * wide * 0.5;
        const spot = iso(x0 + 0.4, y0 + wide / 2, z0);
        if (!seen(spot, 1.7)) continue;
        const own = rolls(cellAt(k, m), 10);
        const place = k * 2 + m;
        const story = wrap(place + Math.floor(firstStory * 5), 5);
        const person = (n: number, [px, py]: Dot, size: number, stance: Stance, more: FolkOptions = {}) => {
          if (own[n] > climbers) return;
          pen.disc(shade, px + size * 0.08, py, size * 0.22, size * 0.06);
          folk(pen, folkAt(k, m, n), stone.top, px, py + size * 0.02, size, stance, { colors: cloths, floating: true, ...more });
        };

        // ── A door in the wall of the step above, and its lamp ─────────
        const doorY = y0 + 0.36;
        const [wx, wy] = iso(x0, doorY, z0);
        const door = distinct(terraces[wrap(k - 1 + Math.floor(firstStone * terraces.length), terraces.length)].front, [doors[wrap(place, doors.length)], ...doors], 80);
        ctx.save();
        ctx.transform(0.866, -0.5, 0, 1, wx, wy);
        pen.form(cream, (c) => {
          c.moveTo(-0.16, 0);
          c.lineTo(-0.16, -0.32);
          c.arc(0, -0.32, 0.16, Math.PI, TAU);
          c.lineTo(0.16, 0);
          c.closePath();
        });
        pen.form(door, (c) => {
          c.moveTo(-0.12, 0);
          c.lineTo(-0.12, -0.32);
          c.arc(0, -0.32, 0.12, Math.PI, TAU);
          c.lineTo(0.12, 0);
          c.closePath();
        }, 0.006);
        pen.disc(glow, 0, -0.31, 0.055);
        pen.disc(glow, 0.075, -0.17, 0.014);
        // A window beside it
        pen.box(cream, 0.27, -0.42, 0.24, 0.24, 0.02);
        pen.flat(own[9] < 0.6 ? glow : lerpColor(ink, t.blue, 0.4), 0.295, -0.395, 0.19, 0.19);
        pen.line(cream, 0.02, [0.39, -0.4], [0.39, -0.2]);
        // The flea lives between the big stairs and the wall
        pen.form(door, (c) => {
          c.moveTo(-0.33, 0);
          c.lineTo(-0.33, -0.08);
          c.arc(-0.28, -0.08, 0.05, Math.PI, TAU);
          c.lineTo(-0.23, 0);
          c.closePath();
        }, 0.012, cream);
        ctx.restore();
        if (own[6] <= climbers) pen.at(...iso(x0 + 0.1, doorY + 0.36, z0), 0.17, (p) => flea(p, distinct(stone.top, [t.brown, ink, white], 90), t.red), 0, false, 0.05);

        // ── The large flight ─────────
        const flightY = y0 + 0.98;
        const [runs, across] = [0.8, 0.86];
        const [sx, sy] = iso(x0, flightY + across, z0);
        pen.facet(shade, [sx, sy], iso(x0, flightY + across + 0.14, z0), iso(x0 + runs * 0.86, flightY + across + 0.14, z0), iso(x0 + runs * 0.75, flightY + across, z0));
        flight(pen, stones.slice(1), x0, flightY, z0 + high, across, high, runs, depth - 1, place);
        /** On step i, counted from the top, at a share of the width */
        const on = (i: number, share: number): Dot => iso(x0 + (i - 0.5) * (runs / STEPS), flightY + across * share, z0 + high - (i * high) / STEPS);

        // ── Those who climb ─────────
        const small = depth > 2 ? 1 : 0;
        const visitor = (px: Dot, mirror: boolean, n: number) => {
          if (own[n] > climbers) return;
          const fur = distinct(stone.top, [t.grey, white, t.brown], 60);
          pen.at(...px, 0.16, (p) => mouse(p, fur, distinct(fur, [t.red, t.gold, white], 80)), 0, mirror, 0.05);
        };
        if (small) visitor(on(1, 0.72), false, 7);
        if (story === 0 || story === 3) {
          // The postman, who starts early
          person(1, on(2, 0.24), 0.52, 'walk', {
            mirror: true,
            wear: { hat: 'cap', hatColor: t.blue, top: distinct(stones[1].top, [t.blue, t.red], 70), legs: 'trousers', cloth: 0, sleeve: 0.95 },
            pose: { hands: [[0.2, -0.62], [0.24, -0.66]] },
            extra: {
              chest: (p) => {
                p.line(t.brown, 0.022, [-0.07, 0.03], [0.09, 0.27]);
                p.box(t.brown, -0.02, 0.24, 0.2, 0.15, 0.03);
                p.poly(white, [[0.02, 0.25], [0.02, 0.17], [0.13, 0.17], [0.13, 0.25]]);
              },
              held: [null, (h) => {
                h.box(white, -0.01, -0.1, 0.15, 0.1, 0.008);
                h.line(t.red, 0.012, [0, -0.09], [0.065, -0.05], [0.13, -0.09]);
              }],
            },
          });
          person(2, on(4, 0.62), 0.46, 'walk', { mirror: true, wear: { child: story === 3 } });
        } else if (story === 1) {
          // Half way, with soup
          const bowl = distinct(stones[1].top, [t.red, t.blue], 80);
          person(1, on(2, 0.34), 0.56, 'sit', {
            pose: { feet: [[0.26, 0.24], [0.33, 0.24]], hands: [[0.16, -0.24], [0.2, -0.26]], mood: 'shut' },
            wear: { legs: 'trousers' },
            extra: { held: [null, (h) => {
              h.form(bowl, (c) => {
                c.arc(0.02, -0.04, 0.1, 0, Math.PI);
                c.closePath();
              });
              h.disc(t.gold, 0.02, -0.045, 0.085, 0.02);
              for (const q of [-0.03, 0.05]) h.curve(white, 0.014, [[q, -0.1], [q + 0.025, -0.15], [q, -0.2], [q + 0.02, -0.25]]);
            }] },
          });
        } else if (story === 2) {
          person(1, on(1, 0.3), 0.5, 'cheer');
          person(2, on(3, 0.66), 0.42, 'run', { mirror: true, wear: { child: true } });
        } else person(1, on(3, 0.3), 0.5, 'carry', { mirror: true, extra: { held: [(h) => {
          h.box(t.brown, -0.08, -0.24, 0.26, 0.24, 0.02);
          h.line(t.gold, 0.03, [-0.08, -0.12], [0.18, -0.12]);
        }, null] } });

        // ── On the landing ─────────
        const yard = (a: number, b: number): Dot => iso(x0 + a, y0 + b, z0);
        if (story === 2 || story === 0 || story === 4) {
          // The cat takes the large ones
          const [cx, cy] = yard(0.66, story === 4 ? 0.2 : 0.42);
          if (own[3] <= climbers) {
            pen.disc(shade, cx + 0.06, cy, 0.34, 0.09);
            pen.at(cx, cy, 0.78, (p) => cat(p, look, coats[wrap(place + Math.floor(firstCoat * 4), 4)], story === 0 ? 'sit' : 'walk', own[8] < 0.5 ? 'happy' : 'awake', pink), 0, own[8] < 0.5, 0.016);
          }
        } else {
          person(4, yard(0.6, 0.66), 0.56, story === 1 ? 'wave' : 'point', { mirror: own[8] < 0.5 });
          person(5, yard(0.8, 0.1), 0.42, 'run', { mirror: own[8] >= 0.5, wear: { child: true } });
        }
        if (small && story !== 4) visitor(yard(0.86, story === 0 ? 0.0 : 0.94), own[8] < 0.5, 7);
        // A street lamp at the edge
        const [lx, ly] = yard(0.88, 1.98);
        const post = distinct(stone.top, [lerpColor(ink, t.green, 0.2), ink, cream], 100);
        pen.limb(post, [[lx, ly], [lx, ly - 0.6]], [0.02, 0.013]);
        pen.box(post, lx - 0.045, ly - 0.05, 0.09, 0.055, 0.01);
        pen.poly(glow, [[lx - 0.045, ly - 0.6], [lx + 0.045, ly - 0.6], [lx + 0.065, ly - 0.76], [lx - 0.065, ly - 0.76]]);
        pen.poly(post, [[lx - 0.09, ly - 0.76], [lx + 0.09, ly - 0.76], [lx, ly - 0.84]]);
      }
    }
    ctx.restore();
  },
};
