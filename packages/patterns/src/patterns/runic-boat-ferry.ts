import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shipSize', label: 'Ship Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bandDesigns', label: 'Band Designs', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.43], [0.1, -0.43]], feet: [[-0.06, 0], [0.06, 0]] };
const FRONT: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.47], [0.17, -0.47]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
const CHEER: Pose = { ...FRONT, hands: [[-0.25, -1], [0.25, -1]], mood: 'laugh', arms: [-1, 1] };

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

/**
 * Strands that wind about each other along a smooth line. Strands that lie in
 * front are painted twice, so that each one goes over and under the others.
 */
function braid(pen: Pen, path: readonly Dot[], half: number, colors: readonly string[], turns: number, plait = true) {
  const { ctx, look, pixel } = pen;
  const spine = sampleLimb(path, path.map(() => half), pixel * half > 14 ? 14 : 8);
  const last = spine.length - 1;
  const lengths = [0];
  for (let i = 1; i <= last; i++) lengths.push(lengths[i - 1] + Math.hypot(spine[i][0] - spine[i - 1][0], spine[i][1] - spine[i - 1][1]));
  const n = colors.length;
  const wide = half * (n > 3 ? 0.78 : 0.95);
  const rim = Math.max(half * 0.13, 1 / pixel);
  const place = (i: number, j: number) => {
    const [a, b] = [spine[Math.max(0, i - 1)], spine[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const phase = (lengths[i] / lengths[last]) * turns * TAU + (j * TAU) / n;
    const out = Math.sin(phase) * half * 0.62;
    return { x: spine[i][0] - Math.sin(turn) * out, y: spine[i][1] + Math.cos(turn) * out, front: (plait ? Math.sin(phase * 2) : Math.cos(phase)) > 0 };
  };
  ctx.lineJoin = 'round';
  const strands = colors.map((_, j) => spine.map((_, i) => place(i, j)));
  const paint = (points: readonly { x: number; y: number }[], color: string, cap: CanvasLineCap) => {
    const trace = () => {
      ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x, p.y);
    };
    ctx.lineCap = cap;
    trace();
    ctx.strokeStyle = deep(look, color, 0.7);
    ctx.lineWidth = wide + rim * 2;
    ctx.stroke();
    trace();
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.stroke();
    if (pixel * half > 9) {
      trace();
      ctx.strokeStyle = light(look, color, 0.24);
      ctx.lineWidth = wide * 0.2;
      ctx.stroke();
    }
  };
  strands.forEach((points, j) => paint(points, colors[j], 'round'));
  strands.forEach((points, j) => {
    let run: typeof points = [];
    points.forEach((p, i) => {
      if (p.front) run.push(p);
      if ((!p.front || i === last) && run.length > 0) {
        if (run.length > 1) paint(run, colors[j], 'butt');
        run = [];
      }
    });
  });
}
const single = (look: Look) => look.single;

// ── Carved stones. A stone stands on y = 0. ─────────

interface Rock {
  face: string;
  side: string;
  carve: string;
  dye: readonly string[];
  moss: string;
}

/** A band of carving, w wide and h high about the origin. Beasts and knots, never letters. */
function carving(pen: Pen, kind: number, w: number, h: number, { face, dye, carve }: Rock) {
  const { look } = pen;
  const [a, b, c] = dye;
  if (pen.pixel * w < 13) {
    // A few pixels wide: each design keeps its rhythm and drops the rest
    const zigzag = (color: string, s: number) => pen.line(color, 0.09, [-s * w * 0.2, h * 0.4], [s * w * 0.2, h * 0.13], [-s * w * 0.2, -h * 0.13], [s * w * 0.2, -h * 0.4]);
    const form = wrap(kind, 6);
    if (kind > 5 && h < 0.42) pen.disc(kind % 2 ? b : a, 0, 0, w * 0.3);
    else if (form === 3) for (const [k, y] of [-h * 0.33, 0, h * 0.33].entries()) pen.disc([a, b, c][k], 0, y, w * 0.32);
    else if (form === 4) for (const [k, y] of [-h * 0.3, 0, h * 0.3].entries()) pen.flat(k % 2 ? a : b, -w * 0.36, y - 0.05, w * 0.72, 0.1);
    else if (form === 5) for (const y of [-h * 0.24, h * 0.24]) {
      pen.disc(a, 0, y, w * 0.38, h * 0.17);
      pen.disc(b, 0, y, w * 0.18, h * 0.08);
    } else {
      zigzag(a, 1);
      if (form !== 2) zigzag(form ? c : b, -1);
    }
    return;
  }
  if (kind > 5 && h < 0.42) {
    // Low stones carry one plain sign: a spiral or a ring
    if (kind % 2) pen.curve(b, 0.05, Array.from({ length: 13 }, (_, k): Dot => polar(w * 0.36 * (1 - k / 15), k * 0.85)));
    else for (const [r, tone] of [[0.36, a], [0.2, b]] as const) pen.stroke(tone, 0.05, (q) => q.arc(0, 0, w * r, 0, TAU));
    return;
  }
  switch (wrap(kind, 6)) {
    case 0:
      // Two bands wind about each other
      braid(pen, [[0, h / 2], [0, h / 6], [0, -h / 6], [0, -h / 2]], w * 0.4, [a, b], 1 + h * 1.4, false);
      break;
    case 1:
      braid(pen, [[0, h / 2], [0, h / 6], [0, -h / 6], [0, -h / 2]], w * 0.44, [a, b, c], 0.8 + h * 1.1);
      break;
    case 2: {
      // A long beast bites its own neck
      const turns = 2;
      const path = Array.from({ length: turns * 6 + 1 }, (_, i): Dot => [Math.sin((i / 6) * TAU) * w * 0.32, h * 0.46 - (i / (turns * 6)) * h * 0.78]);
      pen.limb(a, path, path.map((_, i) => 0.03 + 0.045 * Math.sin(((i + 1) / path.length) * Math.PI)), 0.03);
      pen.blob(a, [[-w * 0.2, -h * 0.34], [w * 0.05, -h * 0.5], [w * 0.4, -h * 0.4], [w * 0.38, -h * 0.32], [w * 0.05, -h * 0.28]], 0.03);
      pen.disc(face, w * 0.06, -h * 0.4, 0.032);
      break;
    }
    case 3:
      // Three spirals
      for (const [i, y] of [-h * 0.33, 0, h * 0.33].entries()) {
        const r = Math.min(w * 0.42, h * 0.16);
        pen.curve([a, b, c][i], 0.055, Array.from({ length: 15 }, (_, k): Dot => polar(r * (1 - k / 16), k * 0.8 + i, 0, y)));
      }
      break;
    case 4:
      // Steps and dots
      for (let i = 0; i < 5; i++) {
        const y = h * (0.4 - i * 0.2);
        pen.line(i % 2 ? a : b, 0.055, [-w * 0.38, y], [0, y - h * 0.11], [w * 0.38, y]);
        pen.disc(c, 0, y + h * 0.03, 0.03);
      }
      break;
    default: {
      // A knot with four loops
      for (const y of [-h * 0.24, h * 0.24]) {
        const r = Math.min(w * 0.3, h * 0.16);
        for (const [turn, tone] of [[0.785, a], [-0.785, b]] as const) for (const [color, wide] of [[deep(look, tone, 0.7), 0.1], [tone, 0.06]] as const) pen.stroke(color, wide, (q) => q.ellipse(0, y, r * 1.5, r * 0.62, turn, 0, TAU));
        pen.disc(c, 0, y, 0.045);
      }
      pen.disc(carve, 0, 0, 0.04);
    }
  }
}

function stone(pen: Pen, rock: Rock, w: number, h: number, lean: number, kind: number, top: number) {
  const { face, side, moss } = rock;
  pen.at(0, 0, 1, (p) => {
    const half = w / 2;
    p.poly(side, [[half * 0.5, 0.06], [half * 1.35, 0.02], [half * 1.24, -h * 0.86], [half * 0.7, -h * 0.98]]);
    const front: Dot[] = [[-half, 0.06], [-half * 0.98, -h * 0.55], [-half * 0.72, -h * (0.9 + top * 0.05)], [-half * 0.1, -h * 1.02], [half * 0.62, -h * (0.95 - top * 0.06)], [half * 0.94, -h * 0.6], [half, 0.06]];
    const trace = (c: Ctx) => {
      c.moveTo(...front[0]);
      for (let i = 1; i < front.length; i++) c.lineTo(...front[i]);
      c.closePath();
    };
    p.form(face, trace);
    if (kind >= 0) p.at(0, -h * 0.5, 1, (q) => {
      q.box(rock.carve, -half * 0.68, -h * 0.34, half * 1.36, h * 0.68, 0.05, 0.02);
      carving(q, kind, half * 1.3, h * 0.6, rock);
    });
    if (p.pixel > 34) p.clip(trace, () => {
      p.disc(moss, -half * 0.7, -h * 0.98, half * 0.66, h * 0.075);
      p.disc(moss, half * 0.8, 0.02, half * 0.7, h * 0.09);
    });
  }, lean);
}

function sheep(pen: Pen, wool: string, face: string, mood: 'open' | 'shut') {
  for (const x of [-0.22, -0.08, 0.14, 0.26]) pen.line(face, 0.07, [x, -0.3], [x, -0.02]);
  for (const [x, y, r] of [[-0.3, -0.42, 0.18], [-0.14, -0.58, 0.2], [0.1, -0.6, 0.2], [0.28, -0.44, 0.18], [0, -0.36, 0.22], [-0.16, -0.34, 0.18], [0.16, -0.34, 0.18]]) pen.ball(wool, x, y, r);
  pen.disc(wool, 0, -0.46, 0.32, 0.2);
  pen.at(0.44, -0.62, 1, (p) => {
    p.blob(face, [[-0.16, -0.04], [-0.3, 0.04], [-0.14, 0.08]], 0.02);
    p.blob(face, [[-0.1, -0.13], [0.08, -0.14], [0.2, 0.04], [0.16, 0.14], [0, 0.14], [-0.12, 0.06]]);
    p.ball(wool, -0.04, -0.15, 0.11, 0.08);
    const eye = distinct(face, [p.look.pale, p.look.ink], 90);
    if (mood === 'shut') p.arc(eye, 0.025, 0.04, -0.03, 0.04, 0.2, Math.PI - 0.2);
    else p.disc(eye, 0.04, -0.02, 0.028);
  });
}

function anchor(pen: Pen, iron: string) {
  // It hangs upward on its rope
  for (const [tone, w] of [[deep(pen.look, iron, 0.6), 0.17], [iron, 0.1]] as const) {
    pen.line(tone, w, [0, -0.02], [0, -0.78]);
    pen.arc(tone, w, 0, -0.52, 0.34, Math.PI * 1.08, Math.PI * 1.92);
    pen.line(tone, w, [-0.17, -0.22], [0.17, -0.22]);
    pen.arc(tone, w * 0.8, 0, 0.07, 0.08, 0, TAU);
  }
  for (const s of [-1, 1]) pen.poly(iron, [[s * 0.24, -0.58], [s * 0.44, -0.6], [s * 0.36, -0.38]]);
}

// scheme-mode: semantic — bg tints the air, greys for the stones, green for the hills, one strong tone for sails
export const runicBoatFerry: PatternGenerator = {
  name: 'runic-boat-ferry',
  displayName: 'Runic Boat Ferry',
  description:
    'The stone ship sails once a year and nobody is told: a sheep stands at the bow, the anchor is the only thing that floats, a wave has been carved in advance, and the hills go up and down.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shipSize = getParam(options, paramDefs, 'shipSize');
    const designs = getParam(options, paramDefs, 'bandDesigns');
    const passengers = getParam(options, paramDefs, 'passengers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.12, 29);
    const [slideX, slideY, first, dyeing, swell] = rolls(forkRand(rand), 5);
    const shipAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.026);
    const { ink, pale, single, night } = look;

    const by = (k: number) => lerpColor(ink, pale, k);
    const sky = single ? by(night ? 0.06 : 0.96) : night ? lerpColor(near(look, 230, 0.16), bg, 0.45) : lerpColor(pale, near(look, 40, 0.84), 0.4);
    const greens = single ? (night ? [0.16, 0.24, 0.3] : [0.78, 0.7, 0.62]).map(by) : [near(look, 105, night ? 0.36 : 0.62), near(look, 125, night ? 0.3 : 0.52), near(look, 140, night ? 0.25 : 0.43)];
    const grey = (k: number) => (single ? by(k) : lerpColor(by(k), near(look, 215, k), 0.2));
    const sail = single ? by(night ? 0.8 : 0.24) : look.brights.length ? near(look, 8, night ? 0.56 : 0.5) : ink;
    const gold = single ? by(night ? 0.3 : 0.84) : near(look, 44, 0.72);
    const rope = near(look, 32, 0.46);

    const [down, across] = [2.72, 5.5];
    const long = across * 1.62;
    const offY = slideY * down;
    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 3.2 < halfY; row++) {
      const base = row * down + offY;
      const phase = row * 2.4 + swell * TAU;
      const wave = (x: number) => base + 0.4 * Math.sin((x * TAU) / long + phase) + 0.07 * Math.sin((x * TAU * 2.3) / long + phase * 2);
      const slope = (x: number) => Math.atan2(wave(x + 0.5) - wave(x - 0.5), 1);
      const count = Math.max(24, Math.min(160, Math.ceil(halfX * 5)));
      const hills = (color: string, lift: number, bottom: number) => pen.form(color, (c) => {
        for (let i = 0; i <= count; i++) {
          const x = mix(-halfX - 0.2, halfX + 0.2, i / count);
          c.lineTo(x, wave(x) + lift);
        }
        c.lineTo(halfX + 0.2, base + bottom);
        c.lineTo(-halfX - 0.2, base + bottom);
        c.closePath();
      }, 0);
      const tone = greens[wrap(row, 3)];
      // The hill behind the ships
      hills(light(look, tone, night ? 0.12 : 0.3), -0.62, 1);
      hills(tone, -0.3, down + 1);
      // Each crest is combed twice, as on old carvings
      for (const [lift, wide] of [[0.56, 0.05], [0.78, 0.035]] as const) pen.stroke(light(look, tone, 0.26), wide, (c) => {
        for (let i = 0; i <= count; i++) {
          const x = mix(-halfX - 0.2, halfX + 0.2, i / count);
          c.lineTo(x, wave(x) + lift);
        }
      });
      for (let i = Math.floor(-halfX / 0.62) - 1; i * 0.62 < halfX + 0.62; i++) {
        const [a, b, c] = rolls(landAt(row, i), 3);
        const x = (i + a) * 0.62;
        const y = wave(x) + 1.02 + b * 0.5;
        // Grass combed like water
        if (c < 0.62) pen.curve(deep(look, tone, 0.22), 0.04, [[x - 0.26, y + 0.05], [x - 0.08, y - 0.06], [x + 0.12, y + 0.04], [x + 0.3, y - 0.05]]);
        else if (c > 0.8) for (const [dx, dy] of [[0, 0], [0.1, -0.05], [0.05, 0.07]]) pen.disc(c > 0.9 ? gold : pale, x + dx, y + dy, 0.035);
      }

      const shift = slideX * across * 3 + wrap(row, 2) * across * 0.5;
      for (let k = Math.floor((-halfX - shift) / across) - 1; k * across + shift - 3 < halfX; k++) {
        const x = k * across + shift;
        if (x < -halfX - 3.2) continue;
        const own = shipAt(row, k);
        const [a, b, c, d] = rolls(own, 4);
        const kind = wrap(k + row * 2 + Math.floor(first * 5), 5);
        const cool = 0.52 + wrap(k + row, 3) * 0.07;
        const dye = [pale, sail, gold];
        const rock: Rock = { face: grey(cool), side: grey(cool - 0.17), carve: grey(night ? 0.2 : 0.3), dye, moss: greens[2] };
        const back: Rock = { ...rock, face: grey(cool - 0.1), side: grey(cool - 0.24) };
        pen.at(x, wave(x), shipSize, (p) => {
          p.disc(withAlpha(ink, 0.16), 0.1, 0.12, 2.15, 0.3);
          // The far side of the hull
          for (let i = 1; i < 7; i++) {
            const t = (i / 7) * 2 - 1;
            p.at(t * 1.8, -0.24 + 0.1 * t * t, 1, (q) => stone(q, back, 0.42, 0.5 + 0.34 * t * t, t * 0.1, -1, own()));
          }
          // Mast and sail
          p.limb(near(look, 28, 0.36), [[0.02, 0], [0.02, -2.25]], [0.055, 0.04]);
          const cloth: Dot[] = [[-0.72, -2.1], [0.76, -2.1], [0.95, -1.62], [0.8, -1.06], [-0.68, -1.06], [-0.56, -1.6]];
          const pattern = trio(look, pool, k + row + Math.floor(dyeing * 30));
          p.blob(sail, cloth);
          p.clip((q) => traceSmooth(q, cloth), () => {
            const second = wrap(k + row, 2) ? pale : gold;
            if (b < 0.34) for (let i = 0; i < 4; i++) p.flat(second, -0.82 + i * 0.46, -2.3, 0.23, 1.5);
            else if (b < 0.67) {
              for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) p.flat(second, -0.84 + i * 0.32, -2.2 + j * 0.32, 0.32, 0.32);
            } else {
              for (let i = 0; i < 4; i++) p.facet(second, [-0.9, -2.36 + i * 0.44], [0.1, -1.96 + i * 0.44], [1.1, -2.36 + i * 0.44], [1.1, -2.14 + i * 0.44], [0.1, -1.74 + i * 0.44], [-0.9, -2.14 + i * 0.44]);
            }
            p.flat(withAlpha(ink, 0.12), 0.45, -2.3, 0.6, 1.5);
          });
          p.limb(near(look, 28, 0.4), [[-0.8, -2.12], [0.84, -2.12]], [0.045, 0.045]);
          p.line(rope, 0.03, [-0.68, -1.06], [-1.2, -0.5]);
          p.line(rope, 0.03, [0.8, -1.06], [1.3, -0.5]);
          p.poly(pattern[0], [[0.02, -2.44], [0.5, -2.35], [0.02, -2.26]]);

          // Who sails
          const rider = (px: number, pose: Pose, hat: Hat, extra: Extras = {}, turned = false) => {
            const roll = own();
            const wear = wearOf(look, seatAt(row, k, Math.round(px * 10)), light(look, tone, 0.3), pool);
            if (roll < passengers) p.at(px, 0.02, 0.96, (q) => drawPerson(q, { ...wear, hat }, pose, extra), 0, turned, 0.027);
          };
          rider(-1.18, a < 0.5 ? CHEER : { ...STAND, hands: [[0.24, -0.62], [0.26, -0.56]], mood: 'smile' }, 'bobble');
          rider(-0.56, { ...FRONT, mood: c < 0.5 ? 'open' : 'shut' }, 'scarf');
          if (kind === 1) p.at(0.5, 0.02, 0.86, (q) => sheep(q, pale, by(0.2), 'shut'));
          else rider(0.54, { ...STAND, hands: [[0.3, -0.9], [0.26, -0.5]], mood: 'laugh' }, 'none');
          rider(1.1, { ...STAND, hands: [[0.2, -0.93], [-0.1, -0.46]], nod: -0.1, mood: 'open' }, 'cap');

          // The near side, highest at both ends
          for (const i of [0, 8, 1, 7, 2, 6, 3, 5, 4]) {
            const t = (i / 8) * 2 - 1;
            const end = Math.abs(t) > 0.95;
            const high = 0.52 + 1.02 * Math.abs(t) ** 2.6;
            p.at(t * 2.02, 0.2 - 0.26 * t * t, 1, (q) => stone(q, rock, end ? 0.6 : 0.46, high, t * 0.2, end || i === 1 || i === 7 ? wrap(i * 5 + k * 3 + row, 6 * 5) % designs + Math.floor(first * 6) : i % 2 ? 6 : 7, own()));
          }
          // At the bow, on the highest stone
          if (kind === 0 || kind === 3) p.at(2.28, -1.5, 0.74, (q) => sheep(q, pale, by(0.2), 'open'));
          else if (kind === 2) p.at(2.26, -1.54, 0.56, (q) => drawBird(q, distinct(sky, [by(0.16), pale], 90), grey(0.4), gold));
          else if (kind === 4) p.at(-2.26, -1.54, 0.56, (q) => drawBird(q, distinct(sky, [sail, ink], 90), gold, gold), 0, true);
          // The anchor pulls upward
          if (kind === 1 || kind === 3) {
            p.curve(rope, 0.04, [[-2.0, -0.9], [-2.3, -1.25], [-1.86, -1.5], [-1.98, -1.72]]);
            p.at(-1.98, -1.78, 0.72, (q) => anchor(q, by(night ? 0.62 : 0.24)), 0.14);
          }
        }, slope(x) * 0.8);
        // Waves of stone in the gap, carved in advance
        const wx = x + across * 0.5;
        pen.at(wx, wave(wx) + 0.42, 0.92, (p) => {
          const crest: Dot[] = [[-0.52, 0.12], [-0.5, -0.36], [-0.2, -0.82], [0.24, -0.92], [0.5, -0.64], [0.4, -0.42], [0.22, -0.52], [0.06, -0.4], [0.14, -0.06], [0.4, 0.12]];
          p.blob(rock.side, crest.map(([px, py]): Dot => [px + 0.1, py + 0.02]));
          p.blob(rock.face, crest);
          p.curve(rock.carve, 0.06, [[-0.36, 0], [-0.34, -0.34], [-0.1, -0.68], [0.2, -0.76], [0.36, -0.6]]);
          p.curve(sail, 0.05, [[-0.2, 0.02], [-0.18, -0.28], [0.0, -0.54], [0.18, -0.62]]);
          p.disc(rock.moss, -0.3, 0.1, 0.24, 0.07);
          if (d < 0.35) p.at(-0.1, -0.86, 0.5, (q) => drawBird(q, by(0.18), grey(0.4), gold), -0.2);
        }, slope(wx) * 0.6, a < 0.5);
      }
    }
    ctx.restore();
  },
};
