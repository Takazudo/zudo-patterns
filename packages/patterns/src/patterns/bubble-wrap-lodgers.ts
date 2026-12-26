import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bubbleSize', label: 'Bubble Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tenantKinds', label: 'Tenant Kinds', min: 4, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'fingers', label: 'Fingers', min: 1, max: 4, step: 1, defaultValue: 3 },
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
const WALK: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.16, -0.5], [-0.12, -0.48]], feet: [[-0.17, -0.02], [0.15, 0]] };
const FRONT: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.47], [0.17, -0.47]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
/** On a seat at the height of 0.26 */
const SIT: Pose = { hip: [0, -0.28], neck: [-0.02, -0.6], hands: [[0.18, -0.38], [0.2, -0.34]], feet: [[0.22, 0], [0.27, 0]] };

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

/** A cat asleep, or sitting and watching */
function drawCat(pen: Pen, coat: string, mark: string, asleep = true) {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  const head = (x: number, y: number, turn: number) => pen.at(x, y, 0.2, (p) => {
    for (const s of [-1, 1]) p.poly(coat, [[s * 0.2, -0.8], [s * 0.86, -1.34], [s * 0.92, -0.3]]);
    p.ball(coat, 0, 0, 1.06, 0.92);
    for (const u of [-0.24, 0, 0.24]) p.line(mark, 0.12, [u, -0.86], [u * 0.8, -0.5]);
    for (const s of [-1, 1]) {
      if (asleep) p.arc(dark, 0.11, s * 0.42, -0.06, 0.2, 0.2, Math.PI - 0.2);
      else p.disc(dark, s * 0.4, -0.02, 0.12, 0.18);
      p.line(dark, 0.05, [s * 0.6, 0.32], [s * 1.25, 0.26]);
    }
    p.facet(near(look, 355, 0.6), [-0.13, 0.2], [0.13, 0.2], [0, 0.36]);
    p.curve(dark, 0.08, [[-0.24, 0.46], [-0.1, 0.52], [0, 0.4], [0.1, 0.52], [0.24, 0.46]]);
  }, turn, false, pen.rim / 0.2);
  if (asleep) {
    pen.blob(coat, [[-0.5, -0.12], [-0.42, -0.36], [-0.06, -0.46], [0.34, -0.36], [0.5, -0.12], [0.36, 0], [-0.36, 0]]);
    for (const x of [-0.26, -0.1, 0.06]) pen.curve(mark, 0.05, [[x, -0.43], [x - 0.04, -0.3], [x, -0.2]]);
    pen.limb(coat, [[-0.4, -0.08], [-0.2, -0.03], [0.14, -0.05]], [0.07, 0.065, 0.04]);
    head(0.36, -0.2, 0.2);
  } else {
    pen.limb(coat, [[-0.2, -0.08], [-0.46, -0.06], [-0.52, -0.3]], [0.06, 0.05, 0.03]);
    pen.blob(coat, [[0, -0.66], [0.17, -0.5], [0.24, -0.16], [0.16, 0], [-0.2, 0], [-0.3, -0.18], [-0.18, -0.5]]);
    for (const y of [-0.42, -0.3, -0.18]) pen.curve(mark, 0.045, [[-0.25, y + 0.04], [-0.14, y], [-0.05, y + 0.03]]);
    head(0.02, -0.72, 0);
  }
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

// ── Rooms inside a bubble with a radius of one. The floor is at y = 0.62. ─────────

interface Room {
  look: Look;
  pool: readonly string[];
  /** Colour of the wall of this room */
  wall: string;
  wood: string;
  rand: Rand;
}
const FLOOR = 0.62;

function table(pen: Pen, wood: string, x: number, y: number, w: number, h: number) {
  for (const s of [-1, 1]) pen.box(deep(pen.look, wood, 0.2), x + s * w * 0.38 - 0.025, y - h, 0.05, h);
  pen.box(wood, x - w / 2, y - h, w, 0.07, 0.03);
}

const ROOMS: readonly ((pen: Pen, room: Room) => void)[] = [
  // The trampoline
  (pen, { look, pool, wall, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    for (const s of [-1, 1]) pen.line(look.ink, 0.045, [s * 0.4, 0.4], [s * 0.46, FLOOR]);
    pen.ball(pool[1], 0, 0.4, 0.56, 0.12);
    pen.disc(deep(look, pool[1], 0.5), 0, 0.4, 0.44, 0.075);
    for (const [x, w] of [[-0.5, 0.2], [0.5, 0.2]]) pen.arc(look.ink, 0.03, x, 0.12, w, x < 0 ? 2.4 : -0.5, x < 0 ? 3.7 : 0.8);
    pen.at(0, 0.14, 0.86, (p) => drawPerson(p, { ...wear, legs: 'trousers' }, { hip: [0, -0.4], neck: [0, -0.7], hands: [[-0.32, -0.78], [0.32, -0.8]], feet: [[-0.26, -0.24], [0.26, -0.24]], face: 0, mood: 'laugh', arms: [-1, 1] }));
  },
  // Card players on the ceiling
  (pen, { look, pool, wall, wood, rand }) => {
    const [a, b] = [wearOf(look, rand, wall, pool), wearOf(look, rand, wall, pool)];
    pen.at(0, 0, 1, (up) => {
      for (const s of [-1, 1]) up.box(pool[3], s * 0.48 - 0.12, 0.42, 0.24, 0.26, 0.04);
      up.at(-0.48, 0.7, 0.98, (p) => drawPerson(p, a, { ...SIT, mood: 'smile' }));
      up.at(0.48, 0.7, 0.98, (p) => drawPerson(p, b, { ...SIT, mood: 'laugh' }), 0, true);
      table(up, wood, 0, 0.72, 0.44, 0.34);
      for (const [x, r] of [[-0.2, -0.3], [-0.1, 0.1], [0.14, 0.2]]) up.at(x, 0.32, 1, (p) => {
        p.box(look.pale, -0.055, -0.12, 0.11, 0.16, 0.015);
        p.disc(pool[0], 0, -0.04, 0.026);
      }, r);
    }, Math.PI);
    // Their lamp stands where others have a floor
    pen.line(look.ink, 0.03, [0, FLOOR], [0, 0.36]);
    pen.poly(pool[1], [[-0.17, 0.2], [0.17, 0.2], [0.08, 0.38], [-0.08, 0.38]]);
    pen.ball(near(look, 48, 0.84), 0, 0.15, 0.08);
  },
  // The bath
  (pen, { look, pool, wall, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    pen.at(-0.22, 0.6, 0.92, (p) => {
      p.limb(wear.skin, [[-0.1, -0.52], [-0.3, -0.42]], [0.04, 0.03]);
      p.box(wear.top, -0.1, -0.56, 0.2, 0.3, 0.08);
      p.at(0.0, -0.68, 0.12, (h) => drawHead(h, { ...wear, hat: 'scarf' }, 1, 'shut'), 0, false, 0.13);
    });
    pen.form(look.pale, (c) => {
      c.moveTo(-0.62, 0.18);
      c.bezierCurveTo(-0.6, 0.66, 0.6, 0.66, 0.66, 0.18);
      c.closePath();
    });
    pen.box(look.pale, -0.68, 0.12, 1.4, 0.1, 0.05);
    for (const [x, y, r] of [[-0.42, 0.06, 0.1], [-0.02, 0.05, 0.12], [0.18, 0.02, 0.14], [0.4, 0.06, 0.1], [0.3, -0.16, 0.05], [0.12, -0.26, 0.04]]) pen.ball(light(look, near(look, 200, 0.8), 0.6), x, y, r);
    pen.at(0.42, -0.06, 0.24, (p) => {
      p.blob(near(look, 48, 0.78), [[-0.5, -0.1], [0, -0.1], [0.1, -0.6], [0.45, -0.6], [0.46, -0.1], [0.3, 0.3], [-0.3, 0.3]], 0.08);
      p.poly(near(look, 20, 0.6), [[0.44, -0.42], [0.72, -0.32], [0.44, -0.22]], 0.06);
      p.disc(look.ink, 0.3, -0.42, 0.06);
    });
  },
  // Jungle in pots
  (pen, { look, pool, wall, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    const leaf = near(look, 130, 0.42);
    for (const [x, h] of [[0.52, 0.9], [0.16, 0.5]]) {
      for (const a of [-1.1, -0.6, -0.1, 0.4, 0.9]) pen.at(x, FLOOR - 0.2, h * 0.75, (p) => p.blob(a < 0 ? leaf : light(look, leaf, 0.22), [[0, 0], [0.14, -0.4], [0.06, -0.94], [-0.06, -0.94], [-0.12, -0.4]]), a * 0.8);
      pen.poly(pool[0], [[x - 0.14, FLOOR - 0.24], [x + 0.14, FLOOR - 0.24], [x + 0.1, FLOOR], [x - 0.1, FLOOR]]);
    }
    pen.at(-0.38, FLOOR, 0.94, (p) => drawPerson(p, wear, { ...STAND, hands: [[0.24, -0.62], [0.28, -0.58]] }, { held: [null, (h) => {
      h.line(look.ink, 0.03, [0.12, 0.02], [0.3, 0.1]);
      h.box(pool[3], -0.04, -0.03, 0.17, 0.16, 0.03);
      for (const k of [0, 1, 2]) h.disc(near(look, 205, 0.6), 0.32 + k * 0.03, 0.17 + k * 0.08, 0.018, 0.03);
    }] }));
  },
  // Asleep, feet out
  (pen, { look, pool, wall, wood, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    pen.box(wood, -0.78, 0.0, 0.08, 0.6, 0.03);
    pen.box(wood, 0.68, 0.16, 0.08, 0.44, 0.03);
    pen.box(look.pale, -0.72, 0.3, 1.42, 0.18, 0.05);
    pen.ball(look.pale, -0.5, 0.2, 0.2, 0.12, -0.2);
    pen.at(-0.42, 0.12, 0.13, (h) => drawHead(h, { ...wear, style: 0, hat: 'bobble' }, 0, 'sleep'), -0.7, false, 0.13);
    const quilt: Dot[] = [[-0.26, 0.22], [-0.1, 0.04], [0.24, 0.0], [0.5, 0.12], [0.6, 0.3], [0.58, 0.46], [-0.24, 0.46]];
    pen.blob(pool[2], quilt);
    pen.clip((c) => traceSmooth(c, quilt), () => design(pen, 8, -0.4, -0.1, 1.1, 0.7, trio(look, pool, 2)));
    pen.limb(wear.skin, [[0.56, 0.26], [0.7, 0.24], [0.71, 0.14]], [0.045, 0.04, 0.035]);
    for (const [x, y, s] of [[-0.1, -0.26, 0.1], [0.12, -0.44, 0.14], [0.36, -0.6, 0.18]]) pen.line(look.ink, 0.035, [x, y], [x + s, y], [x, y + s], [x + s, y + s]);
  },
  // The tuba, and nobody complains because nobody hears
  (pen, { look, pool, wall, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    const brass = near(look, 44, 0.64);
    pen.at(-0.16, FLOOR, 0.98, (p) => drawPerson(p, wear, { ...STAND, hands: [[0.16, -0.5], [0.12, -0.62]], mood: 'puff' }));
    pen.stroke(deep(look, brass, 0.7), 0.17, (c) => c.ellipse(0.18, 0.12, 0.2, 0.26, 0, 0, TAU));
    pen.stroke(brass, 0.12, (c) => c.ellipse(0.18, 0.12, 0.2, 0.26, 0, 0, TAU));
    pen.poly(brass, [[0.3, 0.1], [0.4, 0.1], [0.44, -0.24], [0.66, -0.46], [0.14, -0.46], [0.32, -0.24]]);
    pen.ball(deep(look, brass, 0.4), 0.4, -0.46, 0.27, 0.09);
    for (const [x, y] of [[0.1, -0.66], [0.44, -0.74]]) {
      pen.disc(look.ink, x, y, 0.06, 0.05, -0.3);
      pen.line(look.ink, 0.03, [x + 0.05, y], [x + 0.05, y - 0.2], [x + 0.14, y - 0.14]);
    }
  },
  // A portrait of the finger
  (pen, { look, pool, wall, wood, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    for (const [x, b] of [[0.1, 0.02], [0.56, 0.66]]) pen.line(deep(look, wood, 0.3), 0.045, [0.34, -0.5], [b, FLOOR], [x === 0.1 ? 0.02 : b, FLOOR]);
    pen.box(look.pale, 0.06, -0.42, 0.56, 0.62, 0.02);
    pen.form(look.skins[0], (c) => c.roundRect(0.22, -0.24, 0.22, 0.42, [0.11, 0.11, 0, 0]));
    pen.box(light(look, look.skins[0], 0.6), 0.27, -0.2, 0.12, 0.12, 0.05, 0.015);
    pen.at(-0.36, FLOOR, 0.96, (p) => drawPerson(p, { ...wear, hat: 'scarf', hatColor: pool[3] }, { ...STAND, hands: [[0.12, -0.44], [0.3, -0.72]] }, { held: [(h) => {
      h.ball(wood, 0.04, -0.02, 0.12, 0.08);
      for (const [x, k] of [[-0.02, 0], [0.05, 2], [0.1, 4]]) h.disc(pool[k], x, -0.03, 0.025);
    }, (h) => h.line(look.ink, 0.024, [-0.04, 0.04], [0.12, -0.08])] }));
  },
  // Too many plates
  (pen, { look, pool, wall, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    pen.box(pool[4], 0.08, 0.08, 0.56, 0.54, 0.04);
    pen.box(deep(look, pool[4], 0.5), 0.17, 0.28, 0.38, 0.24, 0.03);
    pen.box(lerpColor(look.ink, look.pale, 0.35), 0.16, -0.14, 0.38, 0.22, 0.04);
    for (const [x, y, r] of [[0.24, -0.24, 0.08], [0.4, -0.38, 0.11], [0.26, -0.56, 0.13]]) pen.ball(look.pale, x, y, r);
    pen.at(-0.32, FLOOR, 0.94, (p) => drawPerson(p, { ...wear, hat: 'baker', hatColor: look.pale }, { ...STAND, hands: [[0.2, -0.66], [0.36, -0.82]] }, { held: [null, (h) => h.line(look.ink, 0.035, [-0.02, -0.06], [0.16, 0.08])] }));
  },
  // Goldfish count as tenants
  (pen, { look, pool }) => {
    const water = lerpColor(near(look, 200, 0.68), look.pale, 0.25);
    pen.clip((c) => c.arc(0, 0, 0.95, 0, TAU), () => {
      pen.form(water, (c) => {
        c.moveTo(-1, -0.3);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.75 + i * 0.5, i % 2 ? -0.42 : -0.2, -0.5 + i * 0.5, -0.3);
        c.lineTo(1, 1);
        c.lineTo(-1, 1);
        c.closePath();
      });
      for (const [x, h] of [[-0.5, 0.7], [0.5, 0.5], [0.64, 0.8]]) pen.limb(near(look, 140, 0.42), [[x, 0.9], [x + 0.08, 0.9 - h * 0.5], [x - 0.04, 0.9 - h]], [0.06, 0.05, 0.02]);
    });
    for (const [x, y, s, k, m] of [[-0.12, 0.04, 0.5, 0, 0], [0.26, 0.46, 0.36, 1, 1]] as const) pen.at(x, y, s, (p) => {
      p.poly(pool[k], [[-0.36, 0], [-0.82, -0.34], [-0.72, 0], [-0.82, 0.34]]);
      p.blob(pool[k], [[0.6, 0], [0.1, -0.38], [-0.44, 0], [0.1, 0.38]]);
      p.ball(look.pale, 0.34, -0.08, 0.1);
      p.disc(look.ink, 0.36, -0.08, 0.05);
      p.facet(deep(look, pool[k], 0.3), [0, -0.06], [-0.24, 0.12], [0.06, 0.14]);
    }, 0, m === 1, 0.05);
    // One of them has a chair on top of the water
    pen.at(0.3, -0.24, 0.62, (p) => {
      p.ball(pool[2], 0, 0, 0.44, 0.12);
      p.ball(wrapColor(pool, 4), 0, -0.02, 0.25, 0.06);
      drawBird(p, look.pale, pool[3], near(look, 30, 0.6));
    });
  },
  // The waltz
  (pen, { look, pool, wall, rand }) => {
    const [a, b] = [wearOf(look, rand, wall, pool), wearOf(look, rand, wall, pool)];
    pen.at(-0.24, FLOOR, 0.98, (p) => drawPerson(p, { ...a, legs: 'trousers' }, { ...WALK, hands: [[0.32, -0.74], [0.28, -0.5]], mood: 'shut' }));
    pen.at(0.24, FLOOR, 0.98, (p) => drawPerson(p, { ...b, legs: 'skirt', style: 2 }, { hip: [0, -0.45], neck: [0.04, -0.77], hands: [[-0.18, -0.76], [-0.22, -0.66]], feet: [[0.16, -0.02], [-0.1, 0]], face: -1, mood: 'laugh' }));
  },
  // The owner of the cat stands
  (pen, { look, pool, wall, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    pen.box(pool[3], -0.14, -0.14, 0.78, 0.62, 0.14);
    pen.box(light(look, pool[3], 0.2), -0.24, 0.12, 0.2, 0.42, 0.09);
    pen.box(light(look, pool[3], 0.2), 0.54, 0.12, 0.2, 0.42, 0.09);
    pen.box(light(look, pool[3], 0.3), -0.06, 0.26, 0.62, 0.2, 0.07);
    pen.at(0.24, 0.28, 0.62, (p) => drawCat(p, distinct(pool[3], [look.pale, look.ink], 90), pool[1]));
    pen.at(-0.5, FLOOR, 0.92, (p) => drawPerson(p, wear, { ...STAND, hands: [[0.18, -0.6], [0.2, -0.56]] }, { held: [null, (h) => {
      h.box(look.pale, -0.02, -0.04, 0.16, 0.05, 0.02);
      h.ball(pool[0], 0.06, -0.06, 0.05, 0.035);
    }] }));
  },
  // The lease and the suitcase
  (pen, { look, pool, wall, rand }) => {
    const [a, b] = [wearOf(look, rand, wall, pool), wearOf(look, rand, wall, pool)];
    pen.at(-0.32, FLOOR, 0.96, (p) => drawPerson(p, { ...a, hat: 'top', hatColor: look.ink }, { ...STAND, hands: [[0.2, -0.64], [0.26, -0.6]] }, { held: [null, (h) => {
      h.box(look.pale, -0.02, -0.12, 0.17, 0.25, 0.01);
      for (const k of [0, 1, 2]) h.line(look.ink, 0.014, [0.01, -0.07 + k * 0.05], [0.12 - (k % 2) * 0.03, -0.07 + k * 0.05]);
      h.disc(pool[0], 0.11, 0.09, 0.022);
    }] }));
    pen.at(0.34, FLOOR, 0.92, (p) => drawPerson(p, b, { ...STAND, face: -1, hands: [[-0.14, -0.6], [0.14, -0.42]], mood: 'laugh' }, { held: [null, (h) => {
      h.arc(look.ink, 0.024, 0.02, 0.05, 0.05, Math.PI, TAU);
      h.box(pool[1], -0.1, 0.06, 0.26, 0.2, 0.03);
    }] }));
  },
  // Somebody watches the finger
  (pen, { look, pool, wall, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    const tube = pool[2];
    for (const x of [-0.04, 0.2, 0.44]) pen.line(look.ink, 0.045, [0.2, -0.02], [x, FLOOR]);
    pen.at(0.2, -0.06, 1, (p) => {
      p.box(tube, -0.28, -0.06, 0.5, 0.12, 0.02);
      p.box(light(look, tube, 0.3), 0.16, -0.09, 0.26, 0.18, 0.02);
    }, -0.62);
    pen.at(-0.36, FLOOR, 0.86, (p) => drawPerson(p, wear, { ...STAND, neck: [0.03, -0.76], hands: [[0.3, -0.62], [0.2, -0.86]], mood: 'open', nod: -0.12 }));
  },
  // Knitting, already very long
  (pen, { look, pool, wall, wood, rand }) => {
    const wear = wearOf(look, rand, wall, pool);
    pen.box(wood, -0.46, -0.1, 0.07, 0.72, 0.03);
    table(pen, wood, -0.2, FLOOR, 0.5, 0.26);
    const wool = distinct(wall, [pool[4], pool[1], look.ink], 80);
    pen.limb(wool, [[0.04, 0.24], [0.2, 0.44], [0.5, 0.52], [0.66, 0.36], [0.44, 0.24], [0.3, 0.36]], [0.07, 0.08, 0.08, 0.08, 0.08, 0.07]);
    pen.at(-0.18, FLOOR, 0.92, (p) => drawPerson(p, { ...wear, style: 2, hair: lerpColor(look.ink, look.pale, 0.7) }, { ...SIT, mood: 'smile' }, { held: [null, (h) => {
      h.line(look.ink, 0.022, [-0.1, -0.12], [0.08, 0.06]);
      h.line(look.ink, 0.022, [0.12, -0.12], [-0.06, 0.06]);
    }] }));
    pen.ball(pool[0], 0.3, -0.24, 0.15);
    for (const k of [-0.07, 0, 0.07]) pen.line(light(look, pool[0], 0.5), 0.022, [0.3 + k - 0.05, -0.33], [0.3 + k + 0.05, -0.15]);
  },
];
const wrapColor = (pool: readonly string[], i: number) => pool[wrap(i, pool.length)];

/** Squeezed already. The tenant has time to read now. */
function flatRoom(pen: Pen, film: string, { look, pool, rand }: Room, reading: boolean) {
  const ring = Array.from({ length: 14 }, (_, i) => polar(i % 2 ? 0.96 : 0.84, (i * TAU) / 14));
  pen.blob(deep(look, film, 0.16), ring);
  for (let i = 0; i < 7; i++) pen.curve(deep(look, film, 0.42), 0.035, [polar(0.88, i * 0.9 + 0.2), polar(0.6, i * 0.9 + 0.44), polar(0.4 + (i % 3) * 0.1, i * 0.9 + 0.16)]);
  pen.blob(light(look, film, 0.6), [[-0.62, -0.4], [-0.3, -0.66], [0.1, -0.7], [-0.2, -0.5]], 0);
  const wear = wearOf(look, rand, film, pool);
  if (!reading) {
    pen.at(0, 0.5, 0.94, (p) => drawPerson(p, wear, { ...FRONT, hands: [[-0.28, -0.62], [0.28, -0.62]], arms: [1, -1], mood: 'open' }));
    return;
  }
  // Flat on the stomach, legs in the air
  pen.at(-0.02, 0.3, 1.06, (p) => {
    p.limb(wear.low, [[-0.2, -0.06], [-0.5, -0.03], [-0.52, -0.3]], [0.07, 0.055, 0.045]);
    p.ball(wear.shoe, -0.5, -0.36, 0.05, 0.08, -0.3);
    p.limb(wear.top, [[-0.2, -0.07], [0.14, -0.2]], [0.085, 0.09]);
    p.limb(wear.top, [[0.12, -0.18], [0.12, -0.02], [0.28, -0.03]], [0.045, 0.04, 0.035]);
    p.at(0.22, -0.35, 0.125, (h) => drawHead(h, wear, 1, 'smile'), 0.1, false, 0.13);
    p.poly(look.pale, [[0.34, -0.02], [0.44, -0.22], [0.52, -0.02]]);
    p.poly(wrapColor(pool, 1), [[0.52, -0.02], [0.44, -0.22], [0.62, -0.2], [0.7, -0.02]]);
  });
}

/** A finger from the edge. Its tip is at (0, 0), the hand is far away on the left. */
function drawFinger(pen: Pen, skin: string, nail: string, long: number) {
  const { look } = pen;
  const shape = (c: Ctx) => {
    c.moveTo(-long, -0.62);
    c.lineTo(-1.5, -0.56);
    c.quadraticCurveTo(-1.2, -0.6, -0.9, -0.54);
    c.bezierCurveTo(-0.3, -0.54, 0.06, -0.3, 0.06, 0.02);
    c.bezierCurveTo(0.06, 0.34, -0.3, 0.52, -0.9, 0.52);
    c.quadraticCurveTo(-1.3, 0.58, -1.6, 0.54);
    c.lineTo(-long, 0.62);
    c.closePath();
  };
  pen.form(skin, shape);
  pen.clip(shape, () => pen.form(deep(look, skin, 0.14), (c) => {
    c.moveTo(-long, 0.24);
    c.bezierCurveTo(-1, 0.2, -0.3, 0.34, 0.1, 0.0);
    c.lineTo(0.1, 0.8);
    c.lineTo(-long, 0.8);
    c.closePath();
  }, 0));
  const line = deep(look, skin, 0.4);
  for (const [x, w] of [[-1.4, 0.2], [-1.52, 0.26], [-1.64, 0.18]]) pen.curve(line, 0.028, [[x + 0.03, -0.12 - w], [x - 0.03, -0.12], [x + 0.03, -0.12 + w]]);
  pen.form(nail, (c) => {
    c.moveTo(-0.76, -0.36);
    c.bezierCurveTo(-0.3, -0.44, -0.04, -0.26, -0.03, -0.06);
    c.bezierCurveTo(-0.1, 0.12, -0.46, 0.14, -0.78, 0.08);
    c.bezierCurveTo(-0.88, -0.02, -0.86, -0.28, -0.76, -0.36);
  }, 0.03);
  pen.curve(light(look, nail, 0.6), 0.05, [[-0.66, -0.24], [-0.4, -0.27], [-0.2, -0.2]]);
}

// scheme-mode: semantic — bg tints the film, foregrounds for rooms and clothes
export const bubbleWrapLodgers: PatternGenerator = {
  name: 'bubble-wrap-lodgers',
  displayName: 'Bubble Wrap Lodgers',
  description:
    'Every bubble of the wrap has a tenant and a lease until somebody squeezes: one owns a trampoline, one is flat already and reads, the neighbours play cards on the ceiling, a telescope watches, and a large finger is on its way.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kinds = getParam(options, paramDefs, 'tenantKinds');
    const fingers = getParam(options, paramDefs, 'fingers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.148, 44) * getParam(options, paramDefs, 'bubbleSize');
    const [slideX, slideY, first, turn] = rolls(forkRand(rand), 4);
    const roomAt = forkPlaces(rand);
    const fingerAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.024);
    const { ink, pale, single, night } = look;

    const film = single ? lerpColor(ink, pale, night ? 0.24 : 0.8) : lerpColor(lerpColor(near(look, 205, 0.8), pale, 0.36), bg, night ? 0.1 : 0.2);
    const seam = deep(look, film, 0.2);
    const wood = near(look, 30, 0.46);
    const walls = single ? [0.94, 0.86, 1].map((k) => lerpColor(ink, pale, k)) : [48, 350, 160, 200, 280, 24].map((hue) => lerpColor(near(look, hue, 0.84), pale, 0.42));
    pen.flat(film, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    const lean = (turn - 0.5) * 0.22;
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const [stepX, stepY] = [2.14, 2.14 * 0.866];
    const reachX = halfX * cos + halfY * Math.abs(sin) + 1.2;
    const reachY = halfY * cos + halfX * Math.abs(sin) + 1.2;
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];
    const spots: { x: number; y: number; row: number; col: number }[] = [];
    for (let row = Math.floor((-reachY - offY) / stepY); row * stepY + offY < reachY; row++) for (let col = Math.floor((-reachX - offX) / stepX) - 1; col * stepX + offX < reachX + stepX; col++) {
      const [u, v] = [(col + wrap(row, 2) / 2) * stepX + offX, row * stepY + offY];
      const [x, y] = [u * cos - v * sin, u * sin + v * cos];
      if (Math.abs(x) < halfX + 1.05 && Math.abs(y) < halfY + 1.05) spots.push({ x, y, row, col });
    }

    const scale = getOversampleScale(options);
    const [seenX, seenY] = [halfX / scale, halfY / scale];
    // Every finger has chosen a bubble well inside the picture
    const press: { x: number; y: number; angle: number; key: string; n: number }[] = [];
    const [from, far] = [Math.floor(first * 4), Math.max(1, Math.round((seenX * seenY) / 27))];
    for (let n = 0; n < fingers * far; n++) {
      const [a, b] = rolls(fingerAt(n), 2);
      const side = wrap(from + n, 4);
      const wide = seenX > seenY;
      const lane = ((Math.floor(n / 4) + mix(0.3, 0.7, a)) / Math.ceil((fingers * far) / 4)) * 2 - 1;
      const inset = 1.5 + b * 0.8;
      const goal: Dot = side === 0 ? [mix(-seenX, seenX, lane * 0.5 + 0.5) * (wide ? 1 : 0.4), seenY - inset] : side === 1 ? [seenX - inset, seenY * lane * 0.6] : side === 2 ? [seenX * lane * 0.8, inset - seenY] : [inset - seenX, seenY * lane * 0.6];
      const free = spots.filter((s) => Math.abs(s.x) < seenX && Math.abs(s.y) < seenY && !press.some((p) => Math.hypot(p.x - s.x, p.y - s.y) < 2.6));
      if (free.length === 0) break;
      const spot = free.reduce((best, s) => (Math.hypot(s.x - goal[0], s.y - goal[1]) < Math.hypot(best.x - goal[0], best.y - goal[1]) ? s : best));
      press.push({ x: spot.x, y: spot.y, angle: [-Math.PI / 2, Math.PI, Math.PI / 2, 0][side] + (a - 0.5) * 0.9, key: `${spot.row},${spot.col}`, n });
    }

    for (const { x, y, row, col } of spots) {
      const own = roomAt(row, col);
      const [chance, tone, sway] = rolls(own, 3);
      const wall = walls[wrap(Math.floor(tone * walls.length), walls.length)];
      const room: Room = { look, pool: pool.map((_, i) => pool[wrap(i + col + row, pool.length)]), wall, wood, rand: own };
      const pressed = press.some((p) => p.key === `${row},${col}`);
      pen.disc(seam, x + 0.05, y + 0.07, 1.02);
      const burst = wrap(col * 2 + row * 5 + Math.floor(first * 11), 11);
      pen.at(x, y, 1, (p) => {
        if (burst === 0 && !pressed) return flatRoom(p, film, room, true);
        if (burst === 6 && chance < 0.5 && !pressed) return flatRoom(p, film, room, false);
        p.ball(wall, 0, 0, 1);
        p.clip((c) => c.arc(0, 0, 0.985, 0, TAU), () => {
          p.flat(lerpColor(wall, near(look, 30, 0.5), 0.34), -1, FLOOR, 2, 1);
          p.flat(lerpColor(wall, ink, 0.2), -1, FLOOR, 2, 0.03);
        });
        const nth = wrap(col + row * 4 + Math.floor(first * 14), kinds);
        if (pressed) {
          // There was a notice in the contract
          const wear = wearOf(look, own, wall, room.pool);
          p.at(0, FLOOR, 0.84, (q) => drawPerson(q, wear, { ...FRONT, hip: [0, -0.4], neck: [0, -0.68], hands: [[-0.3, -0.86], [0.3, -0.86]], arms: [-1, 1], mood: 'open' }));
        } else ROOMS[nth](p, room);
        // The film over all
        p.arc(withAlpha(pale, 0.8), 0.1, 0, 0, 0.84, Math.PI * 1.08, Math.PI * 1.36);
        p.disc(withAlpha(pale, 0.85), ...polar(0.84, Math.PI * 1.45), 0.06);
        p.arc(withAlpha(ink, 0.13), 0.12, 0, 0, 0.92, 0.1 * Math.PI, 0.62 * Math.PI);
      }, (sway - 0.5) * 0.24);
    }
    for (const { x, y, angle, n } of press) {
      const [, , s, t] = rolls(fingerAt(n), 4);
      const skin = pick(look.skins, s);
      const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
      pen.at(x + dx * -0.28, y + dy * -0.28, 1.12, (p) => {
        drawFinger(p, skin, distinct(skin, [t < 0.5 ? light(look, skin, 0.5) : pick(pool, t * 2 - 1), pale, ink], 50), Math.hypot(halfX, halfY) * 2);
      }, angle);
      for (const k of [-0.6, -0.2, 0.2, 0.6]) pen.line(ink, 0.05, polar(0.4, angle + k, x, y), polar(0.62, angle + k, x, y));
    }
    ctx.restore();
  },
};
