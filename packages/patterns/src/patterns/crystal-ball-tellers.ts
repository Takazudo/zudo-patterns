import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ballSize', label: 'Ball Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'visionKinds', label: 'Vision Kinds', min: 4, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'tellers', label: 'Tellers', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Palette ─────────

/** Named tones of the palette. With a single foreground colour they are steps between ink and pale. */
interface Paint {
  by: (level: number) => string;
  /** The palette's colour closest to a hue, at a brightness; `mono` is the step for a single colour */
  hue: (hue: number, level: number, mono?: number) => string;
  line: string;
  white: string;
  cream: string;
  bright: string[];
}

function paintOf(look: Look): Paint {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const hue = (h: number, level: number, mono = level) => (single ? by(mono) : near(look, h, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  return {
    by,
    hue,
    line: lerpColor(ink, hue(20, 0.2), 0.3),
    white,
    cream: lerpColor(pale, hue(38, 0.84, 0.94), 0.5),
    bright: single ? [by(0.88), by(0.34), by(0.66), by(0.5), by(0.78), by(0.24)] : [hue(4, 0.52), hue(44, 0.68), hue(208, 0.42), hue(158, 0.46), hue(300, 0.44), hue(20, 0.7)],
  };
}
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];
type Stance = 'stand' | 'wave' | 'cheer' | 'hips' | 'reach' | 'up' | 'walk' | 'think' | 'seat' | 'floor' | 'climb' | 'shrug';

/** Common ways to stand, with the feet on y = 0. Who has a `seat` sits on y = 0 with the legs below. */
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.25, -0.98]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh', arms: [1, 1] },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.24, -0.98], [0.24, -0.98]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh', arms: [-1, 1] },
  hips: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.52], [0.1, -0.52]], feet: [[-0.09, 0], [0.09, 0]], face: 0 },
  reach: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.27, -0.76], [0.29, -0.68]], feet: [[-0.09, 0], [0.09, 0]] },
  up: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.99], [0.26, -0.94]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.2 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.17, -0.55], [-0.12, -0.5]], feet: [[-0.16, -0.02], [0.15, 0]] },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.12, -0.58], [0.1, -0.79]], feet: [[-0.07, 0], [0.07, 0]], nod: 0.1, mood: 'puff' },
  seat: { hip: [0, -0.05], neck: [0, -0.37], hands: [[0.24, -0.24], [0.26, -0.2]], feet: [[0.2, 0.2], [0.24, 0.2]] },
  floor: { hip: [0, -0.07], neck: [-0.03, -0.39], hands: [[0.2, -0.26], [0.24, -0.22]], feet: [[0.34, -0.03], [0.38, -0.03]] },
  climb: { hip: [0, -0.42], neck: [0.03, -0.74], hands: [[0.17, -0.94], [0.19, -0.78]], feet: [[0.14, -0.12], [0.1, 0.02]], nod: -0.15 },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.25, -0.64], [0.25, -0.64]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open' },
};

function coatsOf(look: Look, { by, hue, line, white }: Paint): readonly Coat[] {
  const { ink, pale, single } = look;
  const cream = lerpColor(pale, hue(34, 0.86, 1), 0.3);
  const [ginger, grey, brown] = [hue(26, 0.6, 0.66), single ? by(0.46) : by(0.52), hue(22, 0.36, 0.3)];
  const [lime, sky] = [single ? white : hue(70, 0.72), hue(195, 0.74, 0.75)];
  return [
    { base: ginger, mark: lerpColor(ginger, line, 0.34), second: white, belly: cream, eye: lime, kind: 'tabby' },
    { base: lerpColor(ink, brown, 0.3), mark: ink, second: grey, belly: white, eye: lime, kind: 'bib' },
    { base: white, mark: lerpColor(ink, brown, 0.35), second: ginger, belly: white, eye: sky, kind: 'patches' },
    { base: grey, mark: lerpColor(grey, line, 0.4), second: white, belly: lerpColor(grey, white, 0.55), eye: lime, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, eye: sky, kind: 'mask' },
    { base: lerpColor(grey, white, 0.35), mark: lerpColor(grey, line, 0.45), second: white, belly: white, eye: lime, kind: 'tabby' },
    { base: lerpColor(ginger, cream, 0.5), mark: brown, second: brown, belly: cream, eye: sky, kind: 'spots' },
    { base: white, mark: ginger, second: ginger, belly: white, eye: sky, kind: 'cap' },
  ];
}// ── What the glass shows, in a circle with a radius of one ─────────

type Hue = Paint['hue'];
interface Scene {
  look: Look;
  hue: Hue;
  line: string;
  white: string;
  cream: string;
}

function vision(pen: Pen, kind: number, { look, hue, line, white, cream }: Scene, coat: Coat) {
  const { ink } = look;
  const back = (color: string) => pen.flat(color, -1.1, -1.1, 2.2, 2.2);
  const hill = (color: string, y: number, lift = 0.3) => pen.form(color, (c) => {
    c.moveTo(-1.2, y);
    c.quadraticCurveTo(-0.4, y - lift, 0.2, y);
    c.quadraticCurveTo(0.7, y + 0.1, 1.2, y - lift * 0.6);
    c.lineTo(1.2, 1.2);
    c.lineTo(-1.2, 1.2);
    c.closePath();
  }, 0);
  if (kind === 0) {
    // Rain
    back(hue(212, 0.5, 0.5));
    hill(hue(212, 0.34, 0.3), 0.66, 0.14);
    for (let i = 0; i < 9; i++) pen.limb(hue(198, 0.8, 0.86), [[-0.62 + i * 0.16, 0.1 + (i % 3) * 0.2], [-0.68 + i * 0.16, 0.26 + (i % 3) * 0.2]], [0.02, 0.045], 0);
    for (const [x, y, r] of [[-0.4, -0.22, 0.27], [0, -0.4, 0.36], [0.4, -0.2, 0.28]]) pen.ball(white, x, y, r);
    pen.flat(white, -0.5, -0.3, 1, 0.34, 0.16);
  } else if (kind === 1) {
    // The goldfish that lives here
    back(hue(195, 0.62, 0.7));
    hill(hue(44, 0.76, 0.86), 0.72, 0.1);
    for (const x of [-0.6, 0.62]) pen.limb(hue(150, 0.44, 0.36), [[x, 0.8], [x + 0.1, 0.4], [x - 0.06, 0.05], [x + 0.06, -0.2]], [0.07, 0.08, 0.06, 0.02], 0);
    const fish = hue(20, 0.6, 0.45);
    pen.blob(fish, [[0.3, 0], [0.76, -0.36], [0.68, 0.02], [0.74, 0.4]]);
    pen.blob(fish, [[-0.5, 0.02], [-0.2, -0.3], [0.2, -0.24], [0.44, 0.02], [0.2, 0.28], [-0.2, 0.32]]);
    pen.blob(lerpColor(fish, white, 0.4), [[-0.06, 0.02], [0.2, 0.06], [0.14, 0.24], [-0.04, 0.16]]);
    pen.disc(ink, -0.28, -0.04, 0.06);
    for (const [x, y, r] of [[-0.6, -0.3, 0.07], [-0.5, -0.52, 0.05], [-0.62, -0.1, 0.045]]) pen.arc(white, 0.035, x, y, r, 0, TAU);
  } else if (kind === 2) {
    // Tomorrow there will be soup
    back(hue(30, 0.7, 0.72));
    pen.flat(hue(4, 0.46, 0.4), -1.1, 0.42, 2.2, 1);
    for (const x of [-0.3, 0, 0.3]) pen.curve(white, 0.075, [[x, -0.2], [x + 0.1, -0.38], [x - 0.06, -0.54], [x + 0.06, -0.72]]);
    pen.form(white, (c) => {
      c.moveTo(-0.66, 0);
      c.bezierCurveTo(-0.6, 0.72, 0.6, 0.72, 0.66, 0);
      c.closePath();
    });
    pen.ball(hue(16, 0.6, 0.5), 0, 0, 0.66, 0.15);
    for (const [x, y] of [[-0.3, 0], [0.06, 0.04], [0.34, -0.03]]) pen.disc(hue(100, 0.6, 0.85), x, y, 0.09, 0.04);
    pen.flat(hue(208, 0.42, 0.3), -0.44, 0.24, 0.88, 0.08, 0.04);
  } else if (kind === 3) {
    // A ship on a good wind
    back(hue(200, 0.76, 0.84));
    pen.disc(hue(44, 0.74, 0.96), 0.42, -0.42, 0.22);
    pen.poly(hue(22, 0.36, 0.3), [[-0.6, 0.22], [0.62, 0.22], [0.42, 0.56], [-0.4, 0.56]]);
    pen.poly(hue(4, 0.52, 0.45), [[-0.04, -0.72], [-0.04, 0.12], [-0.6, 0.12]]);
    pen.poly(cream, [[0.04, -0.6], [0.04, 0.12], [0.5, 0.12]]);
    hill(hue(208, 0.42, 0.4), 0.56, 0.16);
  } else if (kind === 4) {
    // A house in snow
    back(hue(225, 0.36, 0.3));
    hill(white, 0.5, 0.24);
    pen.poly(hue(30, 0.62, 0.7), [[-0.36, 0], [0.36, 0], [0.36, 0.56], [-0.36, 0.56]]);
    pen.poly(white, [[-0.54, 0.06], [0, -0.48], [0.54, 0.06]]);
    pen.flat(hue(48, 0.84, 0.95), -0.24, 0.14, 0.18, 0.18);
    pen.flat(hue(4, 0.46, 0.3), 0.06, 0.2, 0.2, 0.36);
    for (let i = 0; i < 9; i++) pen.disc(white, ((i * 0.37) % 1.5) - 0.74, ((i * 0.53) % 1.2) - 0.8, 0.05);
  } else if (kind === 5) {
    // Two mountains and a road
    back(hue(24, 0.74, 0.86));
    pen.poly(hue(260, 0.42, 0.4), [[-1, 0.5], [-0.34, -0.5], [0.3, 0.5]]);
    pen.poly(hue(230, 0.36, 0.28), [[-0.2, 0.5], [0.42, -0.66], [1.05, 0.5]]);
    pen.facet(white, [0.42, -0.66], [0.6, -0.33], [0.46, -0.4], [0.36, -0.28], [0.24, -0.33]);
    pen.facet(white, [-0.34, -0.5], [-0.2, -0.27], [-0.34, -0.33], [-0.49, -0.27]);
    hill(hue(140, 0.46, 0.55), 0.5, 0.1);
    pen.facet(cream, [-0.1, 0.5], [0.04, 0.5], [0.34, 1.1], [-0.4, 1.1]);
  } else if (kind === 6) {
    // A great love
    back(hue(345, 0.76, 0.84));
    const heart = (x: number, y: number, r: number, tone: string) => pen.form(tone, (c) => {
      c.moveTo(x, y + r);
      c.bezierCurveTo(x - r * 1.7, y - r * 0.2, x - r * 0.8, y - r * 1.4, x, y - r * 0.45);
      c.bezierCurveTo(x + r * 0.8, y - r * 1.4, x + r * 1.7, y - r * 0.2, x, y + r);
    });
    heart(0, 0.06, 0.6, hue(4, 0.5, 0.4));
    for (const [x, y] of [[-0.62, -0.44], [0.62, -0.5], [0.6, 0.5], [-0.58, 0.54]]) heart(x, y, 0.13, white);
  } else if (kind === 7) {
    // A cat, of course
    back(hue(158, 0.44, 0.5));
    for (let i = 0; i < 5; i++) pen.flat(hue(158, 0.52, 0.6), -1 + i * 0.44, -1.1, 0.2, 2.2);
    pen.at(0, 0.2, 0.58, (p) => catHead(p, look, coat, 'awake', hue(355, 0.68, 0.62)), 0, false, 0.07);
  } else if (kind === 8) {
    // A journey by balloon
    back(hue(205, 0.6, 0.65));
    for (const [x, y] of [[-0.6, 0.34], [0.6, 0], [-0.5, -0.5]]) pen.flat(white, x - 0.26, y, 0.52, 0.14, 0.07);
    pen.ball(hue(44, 0.72, 0.9), 0, -0.22, 0.46, 0.5);
    pen.clip((c) => c.ellipse(0, -0.22, 0.46, 0.5, 0, 0, TAU), () => {
      for (const x of [-0.34, 0, 0.34]) pen.disc(hue(4, 0.5, 0.35), x, -0.22, 0.09, 0.54);
    });
    for (const s of [-1, 1]) pen.line(line, 0.03, [s * 0.24, 0.2], [s * 0.1, 0.44]);
    pen.box(hue(26, 0.46, 0.4), -0.13, 0.44, 0.26, 0.2, 0.04);
  } else if (kind === 9) {
    // Fame: a cup
    back(hue(300, 0.4, 0.35));
    for (let i = 0; i < 10; i++) pen.facet(hue(300, 0.48, 0.44), [0, 0], polar(1.2, i * 0.628), polar(1.2, i * 0.628 + 0.31));
    const gold = hue(44, 0.72, 0.92);
    for (const s of [-1, 1]) pen.arc(gold, 0.08, s * 0.36, -0.22, 0.17, 0, TAU);
    pen.form(gold, (c) => {
      c.moveTo(-0.36, -0.5);
      c.lineTo(0.36, -0.5);
      c.quadraticCurveTo(0.34, 0.12, 0.07, 0.18);
      c.lineTo(0.08, 0.36);
      c.lineTo(0.28, 0.54);
      c.lineTo(-0.28, 0.54);
      c.lineTo(-0.08, 0.36);
      c.lineTo(-0.07, 0.18);
      c.quadraticCurveTo(-0.34, 0.12, -0.36, -0.5);
    });
  } else if (kind === 10) {
    // An island with one palm
    back(hue(190, 0.68, 0.78));
    pen.disc(hue(14, 0.66, 0.9), -0.44, -0.4, 0.2);
    pen.flat(hue(200, 0.46, 0.45), -1.1, 0.4, 2.2, 1);
    pen.ball(hue(42, 0.78, 0.9), 0, 0.46, 0.62, 0.17);
    pen.limb(hue(24, 0.42, 0.35), [[-0.06, 0.42], [0.02, 0], [0.16, -0.3]], [0.07, 0.055, 0.045]);
    for (const a of [-2.9, -2.2, -1.3, -0.5, 0.2]) pen.limb(hue(140, 0.42, 0.25), [[0.16, -0.3], [0.16 + Math.cos(a) * 0.3, -0.42 + Math.sin(a) * 0.2], [0.16 + Math.cos(a) * 0.52, -0.2 + Math.sin(a) * 0.16]], [0.05, 0.09, 0.02]);
  } else {
    // The moon, awake
    back(hue(245, 0.24, 0.16));
    for (const [x, y] of [[-0.6, -0.4], [0.62, -0.3], [-0.5, 0.5], [0.5, 0.58], [-0.72, 0.06]]) pen.disc(white, x, y, 0.045);
    pen.ball(hue(46, 0.78, 0.94), 0, 0, 0.5);
    for (const s of [-1, 1]) pen.arc(ink, 0.05, s * 0.18, -0.02, 0.09, Math.PI * 1.1, Math.PI * 1.9);
    pen.arc(ink, 0.05, 0, 0.1, 0.18, 0.15 * Math.PI, 0.85 * Math.PI);
  }
}

/** A hand with four fingers and a thumb that lies on the glass; the wrist is at (0, 0), the fingers point up */
function hand(pen: Pen, skin: string) {
  for (const [x, y, lean] of [[-0.09, -0.27, -0.16], [-0.03, -0.31, -0.04], [0.035, -0.3, 0.06], [0.09, -0.25, 0.18]]) pen.limb(skin, [[x * 0.75, -0.1], [x + lean * 0.2, y]], [0.036, 0.03]);
  pen.limb(skin, [[0.05, -0.05], [0.16, -0.1], [0.19, -0.17]], [0.045, 0.036, 0.03]);
  pen.blob(skin, [[-0.075, 0.02], [-0.11, -0.1], [-0.07, -0.17], [0.07, -0.17], [0.11, -0.09], [0.07, 0.02]], 0);
}

// scheme-mode: semantic — bg tints the tent, foregrounds for visions, cushions and cloth
export const crystalBallTellers: PatternGenerator = {
  name: 'crystal-ball-tellers',
  displayName: 'Crystal Ball Tellers',
  description:
    'Every fortune teller looks into the ball of the next one: rain is coming and one is already wet, a goldfish lives in the cheapest ball, a cat pushes the future slowly to the edge, and tomorrow there will be soup.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ballSize = getParam(options, paramDefs, 'ballSize');
    const visionKinds = Math.round(getParam(options, paramDefs, 'visionKinds'));
    const tellers = getParam(options, paramDefs, 'tellers');

    const look = lookOf(bg, fgColors);
    const { ink, single } = look;
    const paint = paintOf(look);
    const { by, hue, line, white, cream } = paint;
    const coats = coatsOf(look, paint);
    const scene: Scene = { look, hue, line, white, cream };
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 84);
    const [slideX, slideY, firstVision, firstStory, firstCloth] = rolls(forkRand(rand), 5);
    const seatAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.06, 1.42];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.5 + 0.5];

    const dark = (h: number, level: number, mono: number) => lerpColor(hue(h, level, mono), ink, 0.1);
    const walls = [dark(262, 0.22, 0.14), dark(345, 0.24, 0.18), dark(200, 0.24, 0.1)];
    const cloths = single ? [by(0.36), by(0.26), by(0.46)] : [hue(4, 0.38), hue(170, 0.34), hue(285, 0.36), hue(215, 0.36)];
    const gold = hue(44, 0.72, 0.9);
    const glow = lerpColor(hue(46, 0.84, 0.96), white, 0.3);
    const star = (p: Pen, x: number, y: number, r: number, tone: string) => p.facet(tone, ...Array.from({ length: 8 }, (_, k) => polar(k % 2 ? r * 0.38 : r, k * (Math.PI / 4), x, y)));

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY + 0.2; row++) {
      // y is the front edge of the table
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wall = from(walls, row + Math.floor(firstCloth * 3));
      const cols = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      // ── The tent: curtains, stars and lamps ─────────
      pen.flat(wall, -halfX - 0.1, y - down, halfX * 2 + 0.2, down + 0.02);
      for (let i = Math.floor((-halfX - shift) / 0.53) - 1; i * 0.53 + shift < halfX; i++) {
        const x = i * 0.53 + shift;
        pen.facet(lerpColor(wall, hue(300, 0.4, 0.4), 0.2), [x, y - down], [x + 0.2, y - down], [x + 0.3, y], [x - 0.04, y]);
      }
      for (let col = cols[0]; col <= cols[1]; col++) {
        const x = col * across + shift;
        const mid = x + across / 2;
        pen.disc(lerpColor(wall, glow, 0.16), mid, y - 0.86, 0.32);
        pen.line(gold, 0.012, [mid, y - down], [mid, y - 0.98]);
        pen.poly(from(paint.bright, col + row), [[mid - 0.07, y - 0.97], [mid + 0.07, y - 0.97], [mid + 0.1, y - 0.86], [mid + 0.06, y - 0.77], [mid - 0.06, y - 0.77], [mid - 0.1, y - 0.86]]);
        pen.disc(glow, mid, y - 0.87, 0.05, 0.065);
        for (const [dx, dy, r] of [[-0.24, -0.72, 0.035], [0.22, -0.98, 0.04], [0.17, -0.66, 0.025]]) star(pen, mid + dx, y + dy, r, gold);
      }
    }

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY + 0.2; row++) {
      // y is the front edge of the table
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wall = from(walls, row + Math.floor(firstCloth * 3));
      const cols = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      // ── Tellers behind the table ─────────
      const people: { x: number; story: number; key: number; own: number[]; wear: Wear; here: boolean; side: number }[] = [];
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(seatAt(row, col), 7);
        const story = wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
        const base = wearOf(look, seatAt(row, col, 1), wall, [hue(4, 0.5, 0.7), hue(44, 0.68, 0.9), hue(170, 0.48, 0.6), hue(300, 0.5, 0.5), hue(24, 0.62, 0.8), cream]);
        const wear: Wear = { ...base, hat: from(['turban', 'scarf', 'veil', 'top', 'scarf', 'bow', 'turban'] as const, col * 2 + row * 3), sleeve: 0.95, build: 1 + own[0] * 0.3, legs: 'trousers' };
        people.push({ x: col * across + shift, story, key: col * 3 + row * 5 + 90, own, wear, here: own[1] < tellers, side: own[2] < 0.5 ? -1 : 1 });
      }
      for (const { x, story, wear, here, side, own } of people) {
        if (!here) continue;
        pen.clip((c) => c.rect(x - 1, y - 2, 2, 2), () => pen.at(x, y + 0.42, 1.5, (p) => {
          drawPerson(p, wear, { ...STANCES.stand, hands: [[-0.235, -0.53], [0.235, -0.53]], arms: [1, -1], face: side as 1 | -1, nod: side * 0.12, mood: story === 0 ? 'open' : own[3] < 0.3 ? 'laugh' : own[3] < 0.6 ? 'open' : 'smile' }, {
            chest: (q) => {
              for (let i = 0; i < 5; i++) q.ball(gold, ...polar(0.075, 0.5 + i * 0.53, 0, 0.03), 0.014, 0.014, 0, 0.006);
            },
          });
        }, 0, false, 0.012));
        if (story === 0) {
          // Already wet
          const top = y - 1.02;
          pen.line(line, 0.024, [x + side * -0.3, y - 0.3], [x + side * -0.2, top]);
          pen.form(hue(208, 0.46, 0.6), (c) => {
            c.moveTo(x - 0.42, top + 0.02);
            c.quadraticCurveTo(x, top - 0.42, x + 0.42, top + 0.02);
            c.quadraticCurveTo(x + 0.28, top - 0.07, x + 0.14, top + 0.02);
            c.quadraticCurveTo(x, top - 0.07, x - 0.14, top + 0.02);
            c.quadraticCurveTo(x - 0.28, top - 0.07, x - 0.42, top + 0.02);
          });
          for (let i = 0; i < 8; i++) pen.limb(hue(198, 0.76, 0.86), [[x - 0.46 + i * 0.13, y - 0.86 + ((i * 3) % 4) * 0.11], [x - 0.47 + i * 0.13, y - 0.8 + ((i * 3) % 4) * 0.11]], [0.004, 0.017], 0);
        }
      }

      // ── The table and its star cloth ─────────
      const cloth = from(cloths, row + Math.floor(firstCloth * 4));
      const edge = y + 0.08;
      pen.flat(lerpColor(cloth, white, 0.12), -halfX - 0.1, y - 0.14, halfX * 2 + 0.2, 0.24);
      pen.form(cloth, (c) => {
        c.moveTo(-halfX - 0.4, edge);
        c.lineTo(halfX + 0.4, edge);
        c.lineTo(halfX + 0.4, y + 0.24);
        const steps = Math.ceil((halfX * 2 + 1) / 0.265);
        const start = Math.ceil((halfX - shift) / 0.265) * 0.265 + shift + 0.265;
        c.lineTo(start, y + 0.24);
        for (let i = 0; i < steps + 1; i++) c.quadraticCurveTo(start - (i + 0.5) * 0.265, y + 0.42, start - (i + 1) * 0.265, y + 0.24);
        c.closePath();
      });
      for (let i = Math.floor((-halfX - shift) / 0.265) - 1; i * 0.265 + shift < halfX + 0.3; i++) {
        const x = (i + 0.5) * 0.265 + shift;
        if (wrap(i, 2)) star(pen, x, y + 0.21, 0.065, gold);
        else pen.disc(cream, x, y + 0.21, 0.028);
        pen.ball(gold, x, y + 0.35, 0.026);
      }

      // ── Cushions, balls and hands ─────────
      for (const { x, story, key, own, wear, here, side } of people) {
        const r = (story === 1 ? 0.27 : 0.31) * ballSize;
        const slide = story === 2 ? side * 0.16 : 0;
        const kind = story === 0 ? 0 : story === 1 ? 1 : 2 + Math.floor((wrap(key * 3 + Math.floor(firstVision * 10), 10) * (visionKinds - 2)) / 10);
        const bx = x + slide;
        const by2 = y - 0.03 - r * 0.86;
        const pad = distinct(cloth, [from(paint.bright, key), gold, cream], 95);
        if (story === 1) {
          // The cheapest stands on a jar lid
          pen.box(by(0.6), bx - 0.17, y - 0.07, 0.34, 0.09, 0.02);
        } else {
          pen.blob(pad, [[bx - 0.36, y - 0.1], [bx, y - 0.07], [bx + 0.36, y - 0.1], [bx + 0.32, y], [bx + 0.36, y + 0.07], [bx, y + 0.05], [bx - 0.36, y + 0.07], [bx - 0.32, y]]);
          for (let i = 0; i < 5; i++) pen.disc(distinct(pad, [gold, cream, ink], 90), bx - 0.22 + i * 0.11, y - 0.005, 0.02);
          for (const s of [-1, 1]) pen.limb(gold, [[bx + s * 0.35, y + 0.06], [bx + s * 0.4, y + 0.14]], [0.014, 0.034]);
        }
        pen.at(bx, by2, r, (p) => {
          p.ball(white, 0, 0, 1);
          p.clip((c) => c.arc(0, 0, 0.965, 0, TAU), () => {
            vision(p, kind, scene, from(coats, key));
            p.form(withAlpha(ink, 0.2), (c) => {
              c.arc(0, 0, 1.02, -0.5, Math.PI * 0.8);
              c.quadraticCurveTo(0.6, 0.6, Math.cos(-0.5), Math.sin(-0.5));
            }, 0);
          });
          p.arc(line, 0.05, 0, 0, 1, 0, TAU);
          p.facet(withAlpha(white, 0.82), [-0.78, -0.2], [-0.62, -0.5], [-0.42, -0.68], [-0.32, -0.56], [-0.5, -0.4], [-0.64, -0.14]);
          p.disc(withAlpha(white, 0.82), -0.2, -0.78, 0.075);
        }, 0, false, 0.05);
        if (here && story !== 2) for (const s of [-1, 1]) {
          const lift = story === 3 ? -0.12 : 0.02;
          const wrist: Dot = [bx + s * (r + 0.09), by2 + 0.12 + lift * (own[4] < 0.5 ? s : 1)];
          pen.limb(wear.top, [[x + s * 0.35, y - 0.375], [bx + s * (r + 0.17), y - 0.2], between([bx + s * (r + 0.17), y - 0.2], wrist, 0.8)], [0.062, 0.066, 0.07]);
          pen.at(...wrist, 0.86, (p) => hand(p, wear.skin), s * -0.28, s > 0);
        }
        if (story === 2) {
          // The cat and the edge
          pen.at(x - side * 0.34, y + 0.05, 0.56, (p) => {
            cat(p, look, from(coats, key + 1), 'sit', 'happy', hue(355, 0.68, 0.62));
            const fur = from(coats, key + 1);
            p.limb(fur.base, [[0.1, -0.4], [0.24, -0.4], [0.38, -0.42]], [0.07, 0.06, 0.055]);
            p.ball(fur.kind === 'mask' ? fur.mark : fur.base, 0.4, -0.42, 0.065);
          }, 0, side < 0, 0.022);
          for (const k of [0, 1]) pen.arc(cream, 0.014, bx, by2, r + 0.05 + k * 0.05, side > 0 ? -0.35 : Math.PI - 0.35, side > 0 ? 0.35 : Math.PI + 0.35);
        }
        // Cards and a cup between two seats
        const mx = x + across / 2;
        if (own[5] < 0.5) for (const [i, a] of [-0.3, 0, 0.3].entries()) pen.at(mx + a * 0.22, y + 0.03, 1, (p) => {
          p.box(cream, -0.045, -0.15, 0.09, 0.14, 0.012, 0.01);
          star(p, 0, -0.08, 0.03, from([hue(4, 0.5, 0.3), hue(208, 0.4, 0.4), hue(158, 0.4, 0.5)], i));
        }, a);
        else {
          pen.box(from(paint.bright, key + 2), mx - 0.055, y - 0.08, 0.11, 0.1, [0.01, 0.01, 0.04, 0.04]);
          pen.arc(line, 0.014, mx + 0.07, y - 0.035, 0.024, -1.5, 1.5);
          pen.curve(white, 0.014, [[mx, y - 0.11], [mx + 0.02, y - 0.15], [mx - 0.01, y - 0.19]]);
        }
      }
    }
    ctx.restore();
  },
};
