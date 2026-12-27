import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dyeTones', label: 'Dye Tones', min: 2, max: 7, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'marchers', label: 'Marchers', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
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
const WALK: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.16, -0.5], [-0.12, -0.48]], feet: [[-0.17, -0.02], [0.15, 0]] };
const FRONT: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.47], [0.17, -0.47]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
const CHEER: Pose = { ...FRONT, hands: [[-0.25, -1], [0.25, -1]], mood: 'laugh', arms: [-1, 1] };

// ── Animals, seen from the side, facing right, feet on y = 0 ─────────

interface Breed {
  coat: string;
  mark: string;
  /** Length of the legs and of the body, thickness of the body */
  leg: number;
  long: number;
  fat: number;
  /** Length of the nose: 0.5 a pug, 1.5 a greyhound */
  snout: number;
  ear: 'flop' | 'prick' | 'long' | 'curl';
  tail: 'up' | 'curl' | 'whip' | 'stub' | 'plume';
  print: 'none' | 'spots' | 'saddle' | 'socks' | 'curls' | 'patch';
}
/** Ten kinds of dogs. Colours are set by the caller. */
const BREEDS: readonly Omit<Breed, 'coat' | 'mark'>[] = [
  { leg: 0.14, long: 1.05, fat: 0.26, snout: 1.15, ear: 'long', tail: 'whip', print: 'socks' },
  { leg: 0.46, long: 0.72, fat: 0.27, snout: 1.4, ear: 'flop', tail: 'whip', print: 'saddle' },
  { leg: 0.42, long: 0.72, fat: 0.3, snout: 1, ear: 'flop', tail: 'whip', print: 'spots' },
  { leg: 0.36, long: 0.6, fat: 0.36, snout: 1, ear: 'curl', tail: 'stub', print: 'curls' },
  { leg: 0.2, long: 0.56, fat: 0.36, snout: 0.35, ear: 'flop', tail: 'curl', print: 'none' },
  { leg: 0.34, long: 0.72, fat: 0.38, snout: 0.85, ear: 'prick', tail: 'plume', print: 'socks' },
  { leg: 0.17, long: 0.64, fat: 0.32, snout: 1, ear: 'prick', tail: 'up', print: 'none' },
  { leg: 0.4, long: 0.86, fat: 0.44, snout: 0.8, ear: 'flop', tail: 'up', print: 'patch' },
  { leg: 0.26, long: 0.62, fat: 0.3, snout: 0.8, ear: 'long', tail: 'up', print: 'patch' },
  { leg: 0.3, long: 0.62, fat: 0.3, snout: 0.9, ear: 'prick', tail: 'curl', print: 'saddle' },
];

interface Gait {
  /** Phase of the walk, in turns. Leave it out to stand. */
  step?: number;
  /** The head: -1 at the ground, 0 forward, 1 raised */
  nose?: number;
  mood?: 'open' | 'shut' | 'happy';
  /** Back legs folded */
  sit?: boolean;
}

function dogHead(pen: Pen, { coat, mark, snout, ear, print }: Breed, mood: Gait['mood']) {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  const flap = distinct(coat, [mark, deep(look, coat, 0.45)], 40);
  if (ear === 'prick') pen.poly(deep(look, coat, 0.25), [[-0.6, -0.5], [-0.1, -1.75], [0.35, -0.7]]);
  // The nose and the skull are one form
  pen.blob(coat, [[-0.2, -1], [0.55, -0.72], [0.95 + snout * 0.3, -0.2], [0.95 + snout, -0.06], [1.08 + snout, 0.26], [0.9 + snout * 0.8, 0.56], [0.5, 0.78], [-0.3, 0.98], [-0.98, 0.4], [-0.94, -0.5]]);
  if (print === 'patch' || print === 'saddle') pen.disc(mark, 0.24, -0.24, 0.42, 0.44, 0.3);
  if (print === 'spots') for (const [x, y] of [[-0.5, 0.2], [0.75, 0.34], [-0.2, -0.65]]) pen.disc(mark, x, y, 0.15);
  pen.ball(look.ink, 1.02 + snout, 0.0, 0.24, 0.2);
  const eye = print === 'patch' || print === 'saddle' ? distinct(mark, [look.ink, look.pale], 90) : dark;
  if (mood === 'shut') pen.arc(eye, 0.13, 0.34, -0.26, 0.17, 0.2, Math.PI - 0.2);
  else if (mood === 'happy') pen.arc(eye, 0.13, 0.34, -0.16, 0.17, Math.PI + 0.2, TAU - 0.2);
  else pen.disc(eye, 0.34, -0.24, 0.13, 0.16);
  pen.curve(dark, 0.1, [[0.98 + snout * 0.85, 0.36], [0.8 + snout * 0.4, 0.46], [0.5, 0.36]]);
  if (mood === 'happy') pen.ball(near(look, 355, 0.6), 0.75 + snout * 0.4, 0.64, 0.17, 0.26);
  if (ear === 'flop') pen.blob(flap, [[-0.5, -0.8], [-0.08, -0.6], [-0.2, 0.2], [-0.5, 0.56], [-0.86, 0.24], [-0.86, -0.4]]);
  else if (ear === 'long') pen.blob(flap, [[-0.5, -0.7], [-0.06, -0.5], [-0.06, 0.7], [-0.36, 1.24], [-0.8, 0.9], [-0.84, -0.2]]);
  else if (ear === 'curl') {
    for (const [x, y, r] of [[-0.5, 0.5, 0.42], [-0.6, -0.05, 0.44], [-0.1, -1, 0.5], [-0.55, -0.75, 0.42]]) pen.ball(light(look, coat, 0.16), x, y, r);
  } else pen.poly(coat, [[-0.8, -0.4], [-0.52, -1.75], [0.02, -0.82]]);
}

function drawDog(pen: Pen, breed: Breed, { step, nose = 0.4, mood = 'open', sit = false }: Gait = {}, collar?: string) {
  const { look } = pen;
  const { coat, mark, leg, long, fat, tail, print } = breed;
  const shade = deep(look, coat, 0.18);
  const [rump, chest] = [-long / 2, long / 2];
  const high = -(leg + fat * 0.5);
  const lift = sit ? -fat * 0.45 : 0;
  const swing = (phase: number) => (step === undefined ? 0 : Math.sin((step + phase) * TAU) * leg * 0.42);
  const drawLeg = (x: number, phase: number, far: boolean, back: boolean) => {
    const dx = swing(phase);
    const raised = step === undefined ? 0 : Math.max(0, Math.cos((step + phase) * TAU)) * leg * 0.14;
    const foot: Dot = [x + dx + (back ? -0.02 : 0.02), -0.035 - raised];
    const tone = far ? shade : coat;
    const thick = fat * 0.17;
    pen.limb(tone, [[x, high + fat * 0.2], [x + dx * 0.3 + (back ? -0.05 : 0.01), -leg * 0.52], foot], [thick * (back ? 1.9 : 1.35), thick, thick * 0.78]);
    // The thigh belongs to the body, so its rim goes away
    if (!far) pen.disc(coat, x - (back ? -0.01 : 0.02), high + fat * 0.14, thick * (back ? 1.9 : 1.35) + pen.rim * 0.3);
    pen.ball(print === 'socks' ? distinct(coat, [mark, look.pale], 50) : tone, foot[0] + 0.025, -0.03 - raised, 0.066, 0.036);
  };
  // Tail
  const [tx, ty] = [rump + 0.03, high - fat * 0.24 - lift * 0.4];
  const wag = step === undefined ? 0 : Math.sin(step * TAU) * 0.05;
  if (tail === 'up') pen.limb(coat, [[tx, ty], [tx - 0.12, ty - 0.14], [tx - 0.12 + wag, ty - 0.32]], [0.05, 0.04, 0.02]);
  else if (tail === 'curl') pen.limb(coat, [[tx, ty], [tx - 0.12, ty - 0.1], [tx - 0.06, ty - 0.24], [tx + 0.06, ty - 0.18], [tx + 0.02, ty - 0.09]], [0.05, 0.05, 0.045, 0.04, 0.025]);
  else if (tail === 'whip') pen.limb(coat, [[tx, ty], [tx - 0.18, ty - 0.02], [tx - 0.36, ty - 0.16 + wag]], [0.045, 0.03, 0.014]);
  else if (tail === 'plume') pen.blob(light(look, coat, 0.2), [[tx + 0.04, ty + 0.05], [tx - 0.16, ty - 0.04], [tx - 0.22, ty - 0.26], [tx - 0.06, ty - 0.4], [tx + 0.06, ty - 0.26], [tx + 0.02, ty - 0.12]]);
  else pen.ball(coat, tx - 0.04, ty - 0.06, 0.09);
  drawLeg(chest - fat * 0.3, 0.5, true, false);
  if (!sit) drawLeg(rump + fat * 0.42, 0, true, true);
  const body: Dot[] = sit
    ? [[rump + 0.02, -0.14], [rump + 0.02, high * 0.75], [rump + long * 0.42, high - fat * 0.42], [chest - 0.05, high - fat * 0.72], [chest + 0.05, high - fat * 0.1], [chest - 0.05, high + fat * 0.42], [rump + long * 0.6, -0.12], [rump + long * 0.3, -0.03]]
    : [[rump, high + fat * 0.02], [rump + 0.08, high - fat * 0.44], [0, high - fat * 0.4], [chest - 0.1, high - fat * 0.54], [chest + 0.04, high - fat * 0.12], [chest - 0.05, high + fat * 0.45], [0, high + fat * 0.42], [rump + 0.12, high + fat * 0.3]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    if (print === 'spots') for (const [u, v, r] of [[-0.36, -0.2, 0.05], [-0.18, 0.12, 0.06], [-0.04, -0.24, 0.055], [0.14, 0.04, 0.045], [0.3, -0.22, 0.06], [0.36, 0.2, 0.05], [-0.42, 0.2, 0.05], [0.04, 0.34, 0.04]]) pen.disc(mark, u * long, high + v * fat, r, r * 0.9);
    if (print === 'saddle') pen.blob(mark, [[rump - 0.02, high - fat * 0.6], [chest - 0.12, high - fat * 0.7], [chest - 0.16, high - fat * 0.02], [0, high + fat * 0.06], [rump + 0.04, high + fat * 0.02]], 0);
    if (print === 'patch') pen.disc(mark, -long * 0.12, high - fat * 0.2, long * 0.24, fat * 0.42, 0.2);
    if (print === 'socks') pen.disc(distinct(coat, [mark, look.pale], 50), chest - 0.02, high + fat * 0.3, 0.12, fat * 0.42);
  });
  if (print === 'curls') for (let i = 0; i < 7; i++) pen.ball(i % 2 ? coat : light(look, coat, 0.16), rump + (i / 6) * long * 0.94, high - fat * 0.3 + (i % 2) * fat * 0.12, fat * 0.36);
  if (sit) {
    pen.ball(coat, rump + 0.17, -0.16, 0.17, 0.15);
    pen.ball(coat, rump + 0.3, -0.035, 0.12, 0.04);
  } else drawLeg(rump + fat * 0.34, 0.5, false, true);
  drawLeg(chest - fat * 0.22, 0, false, false);
  // Neck and head
  const size = 0.12 + fat * 0.17;
  const from: Dot = [chest - 0.05, high - fat * 0.2 + (sit ? -fat * 0.3 : 0)];
  const to: Dot = nose < 0 ? [chest + 0.16 + size * 0.2, mix(high - fat * 0.5, Math.max(-size * 1.05, high - fat * 0.1), -nose)] : [chest + 0.1, high - fat * 0.62 - nose * (0.1 + leg * 0.3) + (sit ? -fat * 0.3 : 0)];
  pen.limb(coat, [from, to], [fat * 0.34, size * 0.72]);
  pen.disc(coat, from[0] - fat * 0.1, from[1] + fat * 0.06, fat * 0.33);
  if (collar) pen.line(collar, 0.055, [mix(from[0], to[0], 0.55) - 0.09, mix(from[1], to[1], 0.55) - 0.02], [mix(from[0], to[0], 0.55) + 0.1, mix(from[1], to[1], 0.55) + 0.05]);
  pen.at(to[0], to[1], size, (head) => dogHead(head, breed, mood), nose < 0 ? -nose * 0.5 : 0.08 - nose * 0.12, false, pen.rim / size);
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

// ── Dye. Every ring runs into the next one in three flat steps. ─────────

interface Vat {
  tones: readonly string[];
  /** Width of a ring, in units */
  ring: number;
}
/** Rings about (x, y) that fill a radius of `far`. Kinds: round, burst, folded, square. The caller clips. */
function dye(pen: Pen, { tones, ring }: Vat, x: number, y: number, far: number, kind: number, from: number, wide = ring) {
  const { ctx } = pen;
  const count = Math.min(14, Math.ceil(far / wide) + 1);
  const lobes = [0, 9, 5, 4][wrap(kind, 4)];
  const swing = [0.05, 0.34, 0.2, 0.17][wrap(kind, 4)];
  const n = lobes ? lobes * 4 : 22;
  const shape = (r: number, k: number) => {
    ctx.beginPath();
    traceSmooth(ctx, Array.from({ length: n }, (_, i) => {
      const a = (i / n) * TAU;
      const w = lobes ? Math.cos(a * lobes) * swing : Math.sin(a * 3 + k) * swing + Math.sin(a * 5 - k * 2) * swing * 0.6;
      return polar(Math.max(0.004, r * (1 + w)), a, x, y);
    }));
    ctx.fill();
  };
  const tone = (i: number) => tones[wrap(from + i, tones.length)];
  const steps = wide * pen.pixel > 7 ? 3 : 1;
  for (let i = 0; i < count; i++) {
    const r = (count - i) * wide;
    for (let s = 1; s <= steps; s++) {
      ctx.fillStyle = i === 0 || s === steps ? tone(i) : lerpColor(tone(i - 1), tone(i), s / steps);
      shape(r - (s - 1) * wide * 0.13, i);
    }
  }
}

function dyed(pen: Pen, vat: Vat, trace: (ctx: Ctx) => void, x: number, y: number, far: number, kind: number, from: number, wide?: number) {
  pen.form(vat.tones[0], trace);
  pen.clip(trace, () => dye(pen, vat, x, y, far, kind, from, wide));
}

/** A long shirt over whatever was there before */
const smock = (vat: Vat, kind: number, from: number) => (pen: Pen) =>
  dyed(pen, vat, (c) => {
    c.moveTo(-0.055, 0.0);
    c.quadraticCurveTo(-0.11, 0.05, -0.115, 0.14);
    c.quadraticCurveTo(-0.11, 0.3, -0.17, 0.5);
    c.quadraticCurveTo(0, 0.56, 0.17, 0.5);
    c.quadraticCurveTo(0.11, 0.3, 0.115, 0.14);
    c.quadraticCurveTo(0.11, 0.05, 0.055, 0.0);
    c.closePath();
  }, 0, 0.24, 0.36, kind, from, vat.ring * 0.62);

interface Parade {
  look: Look;
  pool: readonly string[];
  vat: Vat;
  street: string;
  brass: string;
  rand: Rand;
}

function dress(parade: Parade): { wear: Wear; kind: number; from: number } {
  const { look, pool, vat, street, rand } = parade;
  const wear = wearOf(look, rand, street, pool);
  const [a, b, c] = rolls(rand, 3);
  const from = Math.floor(b * vat.tones.length);
  const sleeve = vat.tones[wrap(from + 1, vat.tones.length)];
  return { wear: { ...wear, top: distinct(wear.skin, [sleeve, look.pale, look.ink], 60), sleeve: c < 0.5 ? 0.45 : 0.95, cloth: 0, legs: 'trousers', hat: pick(['none', 'cap', 'band', 'straw', 'none', 'scarf'] as const, c) }, kind: Math.floor(a * 3), from };
}

const drip = (pen: Pen, color: string, x: number, y: number, r: number) =>
  pen.form(color, (c) => {
    c.moveTo(x, y - r * 1.9);
    c.bezierCurveTo(x + r * 0.3, y - r, x + r, y - r * 0.5, x + r, y);
    c.arc(x, y, r, 0, Math.PI);
    c.bezierCurveTo(x - r, y - r * 0.5, x - r * 0.3, y - r, x, y - r * 1.9);
  }, 0);

/** Groups that march to the right. `wide` is the room they need. */
const GROUPS: readonly { wide: number; draw: (pen: Pen, parade: Parade) => void }[] = [
  {
    // A banner between two poles
    wide: 1.9,
    draw(pen, parade) {
      const { look, vat, rand } = parade;
      const [a, b] = [dress(parade), dress(parade)];
      const [kind, from] = [rand(), rand()];
      const pole = near(look, 30, 0.42);
      for (const x of [-0.72, 0.78]) pen.line(pole, 0.032, [x, -0.42], [x, -1.4]);
      dyed(pen, vat, (c) => {
        c.moveTo(-0.72, -1.36);
        c.quadraticCurveTo(0, -1.27, 0.78, -1.36);
        c.lineTo(0.78, -0.72);
        c.quadraticCurveTo(0.5, -0.6, 0.26, -0.68);
        c.quadraticCurveTo(0, -0.78, -0.24, -0.67);
        c.quadraticCurveTo(-0.5, -0.58, -0.72, -0.7);
        c.closePath();
      }, 0.03, -1.02, 0.95, Math.floor(kind * 4), Math.floor(from * 7));
      for (const [x, who, pose] of [[-0.82, a, WALK], [0.68, b, WALK]] as const) pen.at(x, 0, 1, (p) => drawPerson(p, who.wear, { ...pose, hands: [[0.08, -0.72], [0.11, -0.5]], mood: x < 0 ? 'smile' : 'laugh' }, { chest: smock(vat, who.kind, who.from) }));
    },
  },
  {
    // The trumpeter is blue to the knee
    wide: 0.95,
    draw(pen, parade) {
      const { look, vat, brass } = parade;
      const { wear, from } = dress(parade);
      const blue = near(look, 215, 0.42);
      pen.at(-0.14, 0, 1.04, (p) => drawPerson(p, { ...wear, low: blue, shoe: deep(look, blue, 0.4), hat: 'none' }, { ...WALK, hands: [[0.24, -0.82], [0.2, -0.8]], mood: 'puff', nod: -0.1 }, { chest: smock(vat, 1, from), held: [null, (h) => {
        h.stroke(deep(look, brass, 0.7), 0.05, (c) => c.roundRect(0.0, -0.05, 0.22, 0.11, 0.05));
        h.stroke(brass, 0.032, (c) => c.roundRect(0.0, -0.05, 0.22, 0.11, 0.05));
        h.poly(brass, [[-0.06, -0.065], [0.24, -0.065], [0.42, -0.16], [0.42, 0.07], [0.24, -0.03], [-0.06, -0.035]]);
        h.ball(deep(look, brass, 0.4), 0.42, -0.045, 0.03, 0.115);
      }] }));
    },
  },
  {
    // The big drum
    wide: 1.15,
    draw(pen, parade) {
      const { look, vat, rand } = parade;
      const { wear, kind, from } = dress(parade);
      const roll = rand();
      const rim = distinct(vat.tones[0], [near(look, 8, 0.44), look.ink], 60);
      pen.at(-0.3, 0, 1, (p) => drawPerson(p, wear, { ...WALK, hands: [[0.42, -0.78], [0.1, -0.86]], mood: 'laugh' }, { chest: smock(vat, kind, from) }));
      pen.ball(deep(look, rim, 0.3), 0.29, -0.52, 0.36, 0.4);
      pen.ball(rim, 0.24, -0.52, 0.37, 0.4);
      dyed(pen, vat, (c) => c.ellipse(0.24, -0.52, 0.31, 0.34, 0, 0, TAU), 0.24, -0.52, 0.42, roll < 0.5 ? 0 : 1, from + 2, vat.ring * 0.8);
      for (const [x, y, u, v] of [[0.02, -0.98, 0.14, -0.78], [-0.24, -0.9, -0.06, -0.72]]) {
        pen.line(look.ink, 0.028, [u, v], [x, y]);
        pen.ball(look.pale, u, v, 0.055);
      }
    },
  },
  {
    // The white dog was in the middle
    wide: 1.2,
    draw(pen, parade) {
      const { look, vat, rand } = parade;
      const breed = BREEDS[pick([1, 5, 7, 6], rand())];
      const from = Math.floor(rand() * 7);
      const white = lerpColor(look.pale, look.ink, look.single && !look.night ? 0.5 : 0);
      const high = -(breed.leg + breed.fat * 0.5);
      pen.at(0, 0, 0.84, (p) => {
        drawDog(p, { ...breed, print: 'none', coat: white, mark: vat.tones[wrap(from, vat.tones.length)] }, { step: rand(), nose: 0.7, mood: 'happy' }, vat.tones[wrap(from + 2, vat.tones.length)]);
        for (const [x, y, r] of [[-breed.long * 0.12, high - breed.fat * 0.06, breed.fat * 0.42], [breed.long * 0.33, high - breed.fat * 0.1, breed.fat * 0.22]]) p.clip((c) => c.ellipse(x, y, r * 1.15, r, 0, 0, TAU), () => dye(p, vat, x, y, r * 1.2, 0, from, r * 0.36));
      });
    },
  },
  {
    // Never was so much washed at once. She weeps with joy.
    wide: 1.15,
    draw(pen, parade) {
      const { look, vat, pool, rand } = parade;
      const { wear, kind, from } = dress(parade);
      const straw = near(look, 38, 0.6);
      pen.at(-0.28, 0, 1.02, (p) => drawPerson(p, { ...wear, hat: 'scarf', hatColor: pool[1], style: 0, legs: 'skirt' }, { ...CHEER, feet: [[-0.09, 0], [0.09, 0]] }, { chest: smock(vat, kind, from), head: (h) => {
        for (const s of [-1, 1]) for (const k of [0, 1]) drip(h, near(look, 205, 0.62), s * (0.62 + k * 0.4), 0.42 + k * 0.5, 0.15);
      } }));
      pen.poly(straw, [[0.08, -0.36], [0.7, -0.36], [0.6, 0], [0.18, 0]]);
      for (const y of [-0.26, -0.14]) pen.line(deep(look, straw, 0.35), 0.022, [0.12, y], [0.66, y]);
      dyed(pen, vat, (c) => traceSmooth(c, [[0.04, -0.34], [0.12, -0.52], [0.36, -0.58], [0.62, -0.5], [0.76, -0.34], [0.66, -0.12], [0.5, -0.32]]), 0.38, -0.42, 0.45, 0, Math.floor(rand() * 7), vat.ring * 0.7);
    },
  },
  {
    // A flag as tall as a house, and a small one jumps into every puddle
    wide: 1.5,
    draw(pen, parade) {
      const { look, vat, rand } = parade;
      const [a, b] = [dress(parade), dress(parade)];
      const pole = near(look, 30, 0.42);
      const from = Math.floor(rand() * 7);
      pen.line(pole, 0.032, [-0.3, -0.36], [-0.18, -1.46]);
      dyed(pen, vat, (c) => {
        c.moveTo(-0.18, -1.45);
        c.bezierCurveTo(0.1, -1.56, 0.3, -1.3, 0.66, -1.42);
        c.quadraticCurveTo(0.6, -1.1, 0.68, -0.84);
        c.bezierCurveTo(0.34, -0.72, 0.14, -0.98, -0.23, -0.86);
        c.closePath();
      }, 0.22, -1.14, 0.62, 2, from);
      pen.at(-0.42, 0, 1, (p) => drawPerson(p, a.wear, { ...WALK, hands: [[0.15, -0.7], [0.12, -0.46]] }, { chest: smock(vat, a.kind, a.from) }));
      pen.at(0.36, -0.1, 0.68, (p) => drawPerson(p, { ...b.wear, child: true, style: b.wear.style === 6 ? 4 : b.wear.style }, { ...CHEER, feet: [[-0.15, -0.06], [0.15, -0.06]] }, { chest: smock(vat, b.kind, b.from) }));
    },
  },
  {
    // The cat stayed dry under the tuba
    wide: 1.05,
    draw(pen, parade) {
      const { look, vat, brass } = parade;
      const { wear, kind, from } = dress(parade);
      pen.at(-0.16, 0, 1.04, (p) => drawPerson(p, { ...wear, hat: 'none' }, { ...WALK, hands: [[0.2, -0.52], [0.16, -0.66]], mood: 'puff' }, { chest: smock(vat, kind, from) }));
      pen.stroke(deep(look, brass, 0.7), 0.15, (c) => c.ellipse(0.16, -0.62, 0.17, 0.22, 0, 0, TAU));
      pen.stroke(brass, 0.11, (c) => c.ellipse(0.16, -0.62, 0.17, 0.22, 0, 0, TAU));
      pen.poly(brass, [[0.26, -0.6], [0.35, -0.6], [0.38, -0.96], [0.56, -1.14], [0.12, -1.14], [0.28, -0.96]]);
      dyed(pen, vat, (c) => c.ellipse(0.34, -1.14, 0.23, 0.075, 0, 0, TAU), 0.34, -1.14, 0.25, 0, from, 0.07);
      const coat = distinct(parade.street, [look.ink, look.pale], 90);
      pen.at(0.38, 0, 0.42, (p) => drawCat(p, coat, distinct(coat, [near(look, 30, 0.6), look.pale], 60), false));
    },
  },
];

/** It wrings itself out like a cloth */
function cloud(pen: Pen, white: string, shade: string, drops: readonly string[], roll: number) {
  const { look } = pen;
  const twist: Dot[] = [[-0.2, 0.1], [-0.09, 0.3], [-0.15, 0.48], [0.15, 0.48], [0.09, 0.3], [0.2, 0.1]];
  pen.blob(white, twist);
  for (const y of [0.18, 0.27, 0.36]) pen.line(shade, 0.032, [-0.1, y + 0.05], [0.1, y - 0.03]);
  drops.forEach((color, i) => drip(pen, color, (i - 1) * 0.13, 0.66 + ((i * 7 + Math.floor(roll * 5)) % 3) * 0.1, 0.05));
  pen.blob(white, [[-0.6, 0.12], [-0.7, -0.06], [-0.5, -0.2], [-0.36, -0.36], [-0.08, -0.34], [0.12, -0.46], [0.38, -0.34], [0.46, -0.18], [0.68, -0.08], [0.6, 0.12], [0.3, 0.18], [-0.3, 0.18]]);
  for (const s of [-1, 1]) {
    pen.limb(white, [[s * 0.5, 0.08], [s * 0.44, 0.32], [s * 0.14, 0.32]], [0.055, 0.045, 0.05]);
    pen.arc(look.ink, 0.028, s * 0.14, -0.1, 0.055, 0.1, Math.PI - 0.1);
    pen.disc(lerpColor(white, near(look, 355, 0.6), 0.5), s * 0.27, -0.02, 0.06, 0.04);
  }
  pen.line(look.ink, 0.028, [-0.05, 0.03], [0.0, 0.01], [0.05, 0.03]);
}

// scheme-mode: semantic — bg tints the street, foregrounds are the dyes
export const tieDyeRainParade: PatternGenerator = {
  name: 'tie-dye-rain-parade',
  displayName: 'Tie-Dye Rain Parade',
  description:
    'It has rained dye, and now the whole parade is in rings: a trumpeter is blue to the knee, a white dog stood in the middle, the laundry woman weeps with joy, the cat stayed dry, and a cloud wrings itself out.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const count = getParam(options, paramDefs, 'dyeTones');
    const marchers = getParam(options, paramDefs, 'marchers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.236, 54);
    const [slideX, slideY, first, mixing] = rolls(forkRand(rand), 4);
    const groupAt = forkPlaces(rand);
    const dropAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.02);
    const { ink, pale, single, night } = look;

    const dyes = single ? [1, 0.2, 0.72, 0.4, 0.88, 0.05, 0.56].map((k) => lerpColor(ink, pale, k)) : [pale, ...pool.map((_, i) => {
          const color = look.brights[wrap(i + Math.floor(mixing * look.brights.length), look.brights.length)];
          return i < look.brights.length ? color : toned(look, color, 0.78);
        })];
    const vat: Vat = { tones: dyes.slice(0, count), ring: 0.115 * getParam(options, paramDefs, 'ringSize') };
    const streets = single
      ? night ? [0.12, 0.18, 0.24].map((k) => lerpColor(ink, pale, k)) : [0.9, 0.84, 0.78].map((k) => lerpColor(ink, pale, k))
      : night ? [lerpColor(near(look, 230, 0.2), bg, 0.5), lerpColor(near(look, 230, 0.27), bg, 0.4), lerpColor(near(look, 230, 0.34), bg, 0.3)] : [lerpColor(near(look, 40, 0.92), pale, 0.6), lerpColor(near(look, 200, 0.84), pale, 0.55), lerpColor(near(look, 200, 0.78), pale, 0.35)];
    const white = lerpColor(pale, streets[1], night ? 0.05 : 0);

    const pitch = 1.94;
    const offY = halfY / getOversampleScale(options) - 0.26 - slideY * 0.3;
    pen.flat(streets[0], -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let row = Math.floor((-halfY - offY) / pitch) - 1; row * pitch + offY - pitch < halfY; row++) {
      const y = row * pitch + offY;
      if (y < -halfY - 0.6) continue;
      const wavy = (x: number, k: number) => Math.sin(x * 0.8 + row * 2 + k + slideX * 6) * 0.035;
      const band = (from: number, to: number, tone: string, k: number) => pen.form(tone, (c) => {
        for (let i = 0; i <= 30; i++) c.lineTo(mix(-halfX - 0.1, halfX + 0.1, i / 30), y + from + wavy(mix(-halfX, halfX, i / 30), k));
        for (let i = 30; i >= 0; i--) c.lineTo(mix(-halfX - 0.1, halfX + 0.1, i / 30), y + to + wavy(mix(-halfX, halfX, i / 30), k + 1));
        c.closePath();
      }, 0);
      band(-0.24, 0.32, streets[1], 0);
      band(0.12, 0.28, streets[2], 2);
      // Large drops of dye
      const cell = 0.42;
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) for (let j = 0; j < 4; j++) {
        const [a, b, c, d] = rolls(dropAt(row, i, j), 4);
        if (a < 0.2) continue;
        const color = vat.tones[Math.floor(d * vat.tones.length)];
        drip(pen, distinct(streets[0], [color, ...dyes.slice(1), ink], 60), (i + 0.5 + (b - 0.5) * 0.5 + (j % 2) / 2) * cell, y - 1.62 + (j + c * 0.4) * cell, 0.036 + c * 0.034);
      }
      const mirror = wrap(row, 2) === 1;
      const slot = 1.32;
      const shift = (slideX - 0.5) * slot;
      const people: (() => void)[] = [];
      // Groups stand one behind the other. The first one is chosen by its place, so a larger canvas shows the same.
      const cycle = 8.95;
      const start = Math.floor((-halfX - shift) / cycle) - 1;
      for (let n = start; n * cycle + shift < halfX + 1; n++) {
        let x = n * cycle + shift + 0.2;
        for (let g = 0; g < 7; g++) {
          const kind = wrap(g * 3 + row * 2 + Math.floor(first * 7), 7);
          const group = GROUPS[kind];
          const at = x + group.wide / 2;
          x += group.wide;
          const own = groupAt(row, n, g);
          const [here, pool1, pool2, pool3] = rolls(own, 4);
          if (Math.abs(at) > halfX + group.wide) continue;
          // Puddles are in rings too
          if (pool1 < 0.75) {
            const [px, r] = [at + (pool2 - 0.5) * 0.7, 0.26 + pool3 * 0.16];
            ctx.save();
            ctx.translate(px, y + 0.13);
            ctx.scale(1, 0.26);
            pen.clip((c) => c.arc(0, 0, r, 0, TAU), () => dye(pen, vat, 0, 0, r, 0, Math.floor(pool3 * 50), vat.ring * 0.75));
            ctx.restore();
          }
          if (here > marchers) {
            if (kind === 0 || kind === 5) people.push(() => pen.at(at, y - 1.06, 0.8, (p) => cloud(p, white, lerpColor(white, near(look, 215, 0.5), 0.4), dyes.slice(1, 4), pool3)));
            continue;
          }
          people.push(() => pen.at(at, y + 0.02, 1, (p) => GROUPS[kind].draw(p, { look, pool: pool.map((_, i) => pool[wrap(i + g + n, pool.length)]), vat, street: streets[0], brass: single ? lerpColor(ink, pale, 0.62) : near(look, 45, 0.66), rand: own }), 0, mirror));
          // Above the small ones there is room for the cloud
          if (kind === 3) people.push(() => pen.at(at, y - 1.2, 0.72, (p) => cloud(p, white, lerpColor(white, near(look, 215, 0.5), 0.4), dyes.slice(1, 4), pool3)));
        }
      }
      for (const draw of people) draw();
    }
    ctx.restore();
  },
};
