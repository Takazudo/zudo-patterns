import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rickshawSize', label: 'Rickshaw Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paintDesigns', label: 'Paint Designs', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'loads', label: 'Loads', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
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
  /** The head of an animal instead of a human one, radius one */
  mask?: { size: number; draw: (pen: Pen) => void };
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile', gaze = 0) {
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
  const [cx, gap] = front ? [gaze * 0.24, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 + gaze * 0.14 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? gaze * 0.24 : 0.54, 0.4];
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
  const size = extra.mask?.size ?? (wear.child ? 0.128 : 0.106);
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.mask) extra.mask.draw(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Paints ─────────

/** Named tones. A palette with one colour gets steps between dark and light instead. */
interface Paints {
  red: string;
  orange: string;
  coral: string;
  gold: string;
  lime: string;
  green: string;
  teal: string;
  blue: string;
  plum: string;
  pink: string;
  brown: string;
  wood: string;
  cream: string;
  white: string;
  grey: string;
  line: string;
  /** Strong tones for clothes and paint, next to each other always different */
  gay: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, level));
  const white = single ? pale : lerpColor(pale, '#ffffff', 0.45);
  const [red, gold, blue, green, plum, coral, teal] = [tone(4, 0.5, 0.42), tone(44, 0.72, 0.82), tone(212, 0.4, 0.3), tone(140, 0.46, 0.55), tone(300, 0.42, 0.36), tone(18, 0.66, 0.7), tone(180, 0.56, 0.62)];
  return {
    red,
    orange: tone(22, 0.62, 0.66),
    coral,
    gold,
    lime: tone(80, 0.7, 0.78),
    green,
    teal,
    blue,
    plum,
    pink: tone(350, 0.72, 0.74),
    brown: tone(22, 0.34, 0.3),
    wood: tone(32, 0.56, 0.58),
    cream: single ? lerpColor(ink, pale, 0.92) : lerpColor(near(look, 42, 0.88), pale, 0.5),
    white,
    grey: lerpColor(ink, pale, 0.52),
    line: single ? ink : lerpColor(ink, near(look, 20, 0.2), 0.3),
    gay: [red, gold, blue, coral, green, white, plum, teal],
  };
}
type Box = readonly [number, number, number, number];

/** Fills a box with a bold design; `size` is one repeat. Use it inside a clip. */
function clothFill(pen: Pen, design: number, [x0, y0, x1, y1]: Box, size: number, base: string, mark: string, second: string) {
  const { ctx } = pen;
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [c0, c1, r0, r1] = [Math.floor(x0 / size), Math.ceil(x1 / size), Math.floor(y0 / size), Math.ceil(y1 / size)];
  const paint = (color: string, trace: (x: number, y: number, odd: boolean) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) trace(c * size, r * size, wrap(r + c, 2) === 1);
    ctx.fill();
  };
  const spot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const rhomb = (x: number, y: number, w: number, h: number) => {
    ctx.moveTo(x, y - h);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x - w, y);
    ctx.closePath();
  };
  const bands = (color: string, from: number, high: number, trace: (y: number) => void) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = high * size;
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    ctx.beginPath();
    for (let r = r0 - 1; r <= r1; r++) trace((r + from) * size);
    ctx.stroke();
  };
  const s = size;
  if (design === 0) {
    paint(mark, (x) => ctx.rect(x, y0, s * 0.5, y1 - y0));
    paint(second, (x) => ctx.rect(x + s * 0.68, y0, s * 0.12, y1 - y0));
  } else if (design === 1) paint(mark, (x, y, odd) => odd && ctx.rect(x, y, s, s));
  else if (design === 2) paint(mark, (x, y) => spot(x + (wrap(Math.round(y / s), 2) ? s * 0.5 : 0), y, s * 0.3));
  else if (design === 3) {
    for (const [color, from] of [[mark, 0.2], [second, 0.7]] as const) bands(color, from, 0.24, (y) => {
      for (let c = c0 * 2; c <= c1 * 2 + 1; c++) ctx[c === c0 * 2 ? 'moveTo' : 'lineTo']((c * s) / 2, y + (wrap(c, 2) ? s * 0.4 : 0));
    });
  } else if (design === 4) {
    paint(mark, (x, y, odd) => odd && rhomb(x, y, s, s));
    paint(second, (x, y, odd) => odd && rhomb(x, y, s * 0.4, s * 0.4));
  } else if (design === 5) {
    paint(mark, (x, y, odd) => {
      if (odd) for (let i = 0; i < 5; i++) spot(...polar(s * 0.34, i * 1.257, x, y), s * 0.27);
    });
    paint(second, (x, y, odd) => spot(x, y, odd ? s * 0.22 : s * 0.12));
  } else if (design === 6) {
    paint(mark, (_x, y) => ctx.rect(x0, y, x1 - x0, s * 0.45));
    paint(second, (_x, y) => ctx.rect(x0, y + s * 0.64, x1 - x0, s * 0.14));
  } else if (design === 7) {
    for (const [color, r] of [[mark, 0.5], [base, 0.36], [second, 0.2]] as const) paint(color, (x, y) => {
      const left = x + (wrap(Math.round(y / s), 2) ? s * 0.5 : 0);
      ctx.moveTo(left + s * r, y);
      ctx.arc(left, y, s * r, 0, Math.PI);
    });
  } else if (design === 8) {
    paint(withAlpha(mark, 0.6), (x) => ctx.rect(x, y0, s * 0.45, y1 - y0));
    paint(withAlpha(mark, 0.6), (_x, y) => ctx.rect(x0, y, x1 - x0, s * 0.45));
    paint(second, (x) => ctx.rect(x + s * 0.68, y0, s * 0.1, y1 - y0));
    paint(second, (_x, y) => ctx.rect(x0, y + s * 0.68, x1 - x0, s * 0.1));
  } else if (design === 9) {
    paint(mark, (x, y) => {
      ctx.moveTo(x, y + s * 0.92);
      ctx.lineTo(x + s * 0.5, y + s * 0.1);
      ctx.lineTo(x + s, y + s * 0.92);
      ctx.closePath();
    });
    paint(second, (x, y) => spot(x + s * 0.5, y + s * 0.68, s * 0.13));
  } else if (design === 10) {
    for (const [color, from, high] of [[mark, 0.25, 0.3], [second, 0.72, 0.12]] as const) bands(color, from, high, (y) => {
      ctx.moveTo(c0 * s, y);
      for (let c = c0; c <= c1; c++) ctx.bezierCurveTo((c + 0.3) * s, y - s * 0.36, (c + 0.7) * s, y + s * 0.36, (c + 1) * s, y);
    });
  } else if (design === 11) {
    for (const [color, r] of [[mark, 0.62], [base, 0.44], [second, 0.26]] as const) paint(color, (x, y, odd) => odd && spot(x, y, s * r));
  } else if (design === 12) {
    paint(mark, (x, y, odd) => {
      if (!odd) return;
      for (const side of [-1, 1]) {
        ctx.moveTo(x, y + s * 0.5);
        ctx.quadraticCurveTo(x + side * s * 0.7, y + s * 0.3, x + side * s * 0.6, y - s * 0.5);
        ctx.quadraticCurveTo(x + side * s * 0.05, y - s * 0.3, x, y + s * 0.5);
      }
    });
    paint(second, (x, y, odd) => spot(x, y - (odd ? s * 0.45 : 0), s * 0.14));
  } else {
    paint(mark, (x, y, odd) => {
      if (!odd) return;
      ctx.moveTo(x, y + s * 0.55);
      ctx.bezierCurveTo(x - s, y - s * 0.1, x - s * 0.4, y - s * 0.7, x, y - s * 0.22);
      ctx.bezierCurveTo(x + s * 0.4, y - s * 0.7, x + s, y - s * 0.1, x, y + s * 0.55);
    });
    paint(second, (x, y, odd) => !odd && spot(x, y, s * 0.13));
  }
}

// ── Animals ─────────

type Beast = 'dog' | 'fox' | 'hare' | 'bear' | 'mouse' | 'owl' | 'squirrel' | 'deer' | 'bird' | 'frog' | 'sheep' | 'goat' | 'pig' | 'cat' | 'otter';
type Feel = 'awake' | 'happy' | 'sleep' | 'open' | 'sad' | 'cross';

interface Fur {
  kind: Beast;
  fur: string;
  /** Muzzle, belly and cheeks */
  soft: string;
  /** Ears, marks, horns */
  dark: string;
}

/** The head of an animal from the front, radius one */
function beastHead(pen: Pen, { kind, fur, soft, dark }: Fur, feel: Feel, { pink, gold, line }: Paints) {
  const { look } = pen;
  const both = (draw: (s: number) => void) => [-1, 1].forEach(draw);
  if (kind === 'hare') both((s) => pen.at(s * 0.36, -0.7, 1, (p) => {
    p.ball(fur, 0, -0.7, 0.26, 0.85);
    p.disc(pink, 0, -0.64, 0.12, 0.6);
  }, s * 0.16));
  else if (kind === 'bear' || kind === 'otter') both((s) => {
    const r = kind === 'bear' ? 0.34 : 0.22;
    pen.ball(fur, s * 0.74, -0.68, r);
    pen.disc(dark, s * 0.74, -0.66, r * 0.55);
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.84, -0.72, 0.56);
    pen.disc(pink, s * 0.84, -0.7, 0.36);
  });
  else if (kind === 'fox' || kind === 'cat') both((s) => {
    pen.poly(fur, [[s * 0.18, -0.72], [s * 0.84, -1.44], [s * 1, -0.2]]);
    pen.facet(kind === 'fox' ? dark : pink, [s * 0.46, -0.84], [s * 0.78, -1.2], [s * 0.84, -0.6]);
  });
  else if (kind === 'squirrel') both((s) => {
    pen.blob(fur, [[s * 0.3, -0.7], [s * 0.62, -1.62], [s * 0.88, -0.5]]);
    pen.limb(dark, [[s * 0.6, -1.3], [s * 0.7, -1.68]], [0.09, 0.02], 0);
  });
  else if (kind === 'deer' || kind === 'goat' || kind === 'sheep') both((s) => {
    pen.at(s * 0.8, -0.34, 1, (p) => {
      p.ball(kind === 'sheep' ? dark : fur, s * 0.4, 0, 0.46, 0.2);
      p.disc(pink, s * 0.42, 0.02, 0.28, 0.09);
    }, s * (kind === 'deer' ? -0.35 : 0.25));
    if (kind === 'goat') pen.limb(dark, [[s * 0.3, -0.8], [s * 0.5, -1.4], [s * 0.86, -1.6]], [0.17, 0.12, 0.03]);
  });
  else if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.3], [s * 0.96, -0.3]]));
  else if (kind === 'pig') both((s) => pen.poly(dark, [[s * 0.3, -0.8], [s * 0.96, -1.1], [s * 0.86, -0.4]]));
  else if (kind === 'frog') both((s) => pen.ball(fur, s * 0.52, -0.7, 0.36));
  else if (kind === 'bird') for (const [x, y] of [[-0.24, -1.4], [0.04, -1.5], [0.3, -1.36]]) pen.limb(dark, [[0, -0.8], [x, y]], [0.12, 0.05]);

  const narrow = kind === 'deer' || kind === 'goat';
  const skull: Dot[] = narrow
    ? [[0, -0.94], [0.66, -0.74], [0.76, -0.1], [0.56, 0.6], [0.44, 1.08], [0, 1.24], [-0.44, 1.08], [-0.56, 0.6], [-0.76, -0.1], [-0.66, -0.74]]
    : kind === 'fox' || kind === 'mouse'
      ? [[0, -0.86], [0.66, -0.74], [1.02, -0.14], [0.74, 0.46], [0.2, 0.96], [-0.2, 0.96], [-0.74, 0.46], [-1.02, -0.14], [-0.66, -0.74]]
      : kind === 'frog'
        ? [[0, -0.6], [0.8, -0.56], [1.16, 0.1], [0.8, 0.72], [0, 0.88], [-0.8, 0.72], [-1.16, 0.1], [-0.8, -0.56]]
        : [[0, -0.94], [0.66, -0.78], [1, -0.16], [0.94, 0.42], [0.58, 0.84], [0, 0.96], [-0.58, 0.84], [-0.94, 0.42], [-1, -0.16], [-0.66, -0.78]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  const face = kind === 'sheep' ? dark : fur;
  pen.form(face, trace);
  pen.clip(trace, () => {
    if (kind === 'fox') both((s) => pen.blob(soft, [[0, 0.3], [s * 0.5, 0.06], [s * 1.2, 0.2], [s * 0.6, 1.2], [0, 1.2]], 0));
    else if (kind === 'owl') both((s) => pen.disc(soft, s * 0.42, -0.06, 0.52, 0.56));
    else if (kind === 'bird') pen.disc(soft, 0, 0.8, 0.8, 0.6);
    else if (kind === 'frog') pen.disc(soft, 0, 0.9, 0.9, 0.44);
    else if (kind === 'dog') {
      pen.disc(dark, 0.5, -0.24, 0.44, 0.48);
      pen.disc(soft, 0, 0.5, 0.5, 0.5);
      pen.facet(soft, [-0.12, -1], [0.12, -1], [0.24, 0.4], [-0.24, 0.4]);
    } else if (kind === 'squirrel') both((s) => pen.disc(soft, s * 0.34, 0.46, 0.46, 0.38));
    else if (narrow) pen.disc(soft, 0, 0.96, 0.5, 0.42);
    else if (kind !== 'sheep' && kind !== 'pig') pen.disc(soft, 0, 0.44, 0.5, 0.42);
  });
  if (kind === 'sheep') for (const [x, y, r] of [[-0.6, -0.66, 0.34], [-0.22, -0.9, 0.38], [0.24, -0.9, 0.38], [0.62, -0.66, 0.34], [0, -0.62, 0.3]]) pen.ball(fur, x, y, r);
  if (kind === 'dog') both((s) => pen.limb(dark, [[s * 0.66, -0.74], [s * 1.12, -0.42], [s * 1.16, 0.3]], [0.18, 0.28, 0.2]));

  // Eyes
  const mark = distinct(face, [look.ink, look.pale], 90);
  const [ex, ey] = kind === 'frog' ? [0.52, -0.74] : narrow ? [0.4, -0.12] : [0.42, -0.1];
  both((s) => {
    const x = s * ex;
    if (kind === 'owl' && feel !== 'sleep' && feel !== 'happy') {
      pen.ball(gold, x, ey, 0.3, 0.3, 0, 0.06);
      pen.disc(look.ink, x, ey, 0.16);
      pen.disc(look.pale, x - 0.06, ey - 0.07, 0.06);
    } else if (feel === 'happy' || feel === 'sleep') pen.arc(kind === 'owl' ? distinct(soft, [look.ink, look.pale]) : mark, 0.12, x, ey + (feel === 'happy' ? 0.08 : -0.08), 0.19, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(mark, x, ey, 0.14, 0.18);
      pen.disc(face, x - 0.05, ey - 0.07, 0.05);
    }
    if (feel === 'sad' || feel === 'cross') pen.line(mark, 0.1, [s * (ex - 0.22), ey - (feel === 'sad' ? 0.42 : 0.24)], [s * (ex + 0.2), ey - (feel === 'sad' ? 0.26 : 0.42)]);
    if (kind !== 'owl' && kind !== 'sheep' && !narrow) pen.disc(lerpColor(face, pink, 0.6), s * 0.72, 0.28, 0.16, 0.11);
  });
  // Nose and mouth
  if (kind === 'owl' || kind === 'bird') {
    pen.poly(gold, [[-0.2, 0.08], [0, -0.04], [0.2, 0.08], [0, 0.48]]);
    if (feel === 'open') pen.poly(gold, [[-0.14, 0.5], [0.14, 0.5], [0, 0.72]]);
    return;
  }
  const low = narrow ? 0.86 : kind === 'fox' || kind === 'mouse' ? 0.62 : kind === 'frog' ? 0.1 : 0.3;
  const under = kind === 'sheep' || kind === 'pig' ? face : soft;
  const lip = distinct(under, [line, look.ink, look.pale], 90);
  if (kind === 'pig') {
    pen.ball(pink, 0, 0.3, 0.38, 0.28);
    both((s) => pen.disc(lip, s * 0.13, 0.3, 0.06, 0.09));
  } else if (kind !== 'frog') pen.disc(kind === 'hare' ? pink : lip, 0, low, kind === 'dog' || kind === 'bear' || kind === 'deer' ? 0.23 : 0.16, 0.13);
  const my = kind === 'frog' ? 0.3 : low + (kind === 'pig' ? 0.38 : 0.14);
  if (feel === 'open') {
    pen.disc(look.ink, 0, my + 0.16, 0.2, 0.2);
    pen.disc(pink, 0, my + 0.26, 0.12, 0.09);
  } else if (feel === 'sad' || feel === 'cross') pen.arc(lip, 0.08, 0, my + 0.28, 0.2, Math.PI * 1.15, Math.PI * 1.85);
  else if (kind === 'frog') pen.arc(mark, 0.09, 0, -0.16, 0.72, 0.18 * Math.PI, 0.82 * Math.PI);
  else pen.curve(lip, 0.08, [[-0.26, my + 0.08], [-0.13, my + 0.16], [0, my], [0.13, my + 0.16], [0.26, my + 0.08]]);
  if (kind === 'hare' || kind === 'squirrel' || kind === 'mouse') pen.box(look.pale, -0.1, my + 0.14, 0.2, 0.18, 0.04, 0.04);
  if (kind === 'goat') pen.limb(soft, [[0, 1.16], [0.04, 1.66]], [0.2, 0.03]);
  if (kind === 'cat' || kind === 'mouse' || kind === 'otter') both((s) => {
    for (const k of [-1, 1]) pen.line(lip, 0.035, [s * 0.46, 0.5 + k * 0.07], [s * 1.12, 0.46 + k * 0.17]);
  });
}

/** Fur colours for an animal, taken from the palette */
function furOfKind(look: Look, paints: Paints, kind: Beast, roll: number): Fur {
  const { orange, grey, brown, cream, white, green, blue, wood, pink, line, gold, red, teal } = paints;
  const k = Math.floor(roll * 3);
  const choose = (...list: string[]) => list[k % list.length];
  if (kind === 'fox') return { kind, fur: orange, soft: white, dark: line };
  if (kind === 'frog') return { kind, fur: choose(green, teal), soft: lerpColor(green, white, 0.6), dark: line };
  if (kind === 'sheep') return { kind, fur: white, soft: cream, dark: lerpColor(look.ink, look.pale, 0.24) };
  if (kind === 'pig') return { kind, fur: pink, soft: pink, dark: lerpColor(pink, line, 0.2) };
  if (kind === 'bird') return { kind, fur: choose(blue, red, gold), soft: cream, dark: choose(teal, orange, brown) };
  if (kind === 'owl') return { kind, fur: choose(brown, grey, wood), soft: cream, dark: line };
  if (kind === 'mouse') return { kind, fur: choose(lerpColor(grey, white, 0.2), wood), soft: white, dark: grey };
  if (kind === 'squirrel') return { kind, fur: choose(orange, lerpColor(orange, brown, 0.55), lerpColor(orange, red, 0.4)), soft: cream, dark: brown };
  if (kind === 'dog') return { kind, fur: choose(cream, wood, white), soft: white, dark: choose(brown, brown, line) };
  if (kind === 'hare') return { kind, fur: choose(cream, wood, lerpColor(grey, white, 0.4)), soft: white, dark: brown };
  if (kind === 'goat') return { kind, fur: choose(white, wood, cream), soft: cream, dark: brown };
  return { kind, fur: choose(wood, brown, lerpColor(brown, wood, 0.5)), soft: cream, dark: brown };
}

/** An animal that walks and sits like a person, in clothes */
function dressed(fur: Fur, wear: Wear, feel: Feel, paints: Paints, size = 0.14): readonly [Wear, Extras] {
  return [{ ...wear, skin: fur.kind === 'sheep' ? fur.dark : fur.fur, hair: fur.fur }, { mask: { size, draw: (pen) => beastHead(pen, fur, feel, paints) } }];
}

type Tone3 = readonly [string, string, string];
type Trace = (c: Ctx) => void;

function blossom(pen: Pen, color: string, heart: string, x: number, y: number, r: number, petals = 6) {
  pen.form(color, (c) => {
    for (let i = 0; i < petals; i++) {
      const [px, py] = polar(r * 0.62, (i * TAU) / petals, x, y);
      c.moveTo(px + r * 0.42, py);
      c.arc(px, py, r * 0.42, 0, TAU);
    }
  }, 0);
  pen.disc(heart, x, y, r * 0.36);
}

function garland(pen: Pen, colors: readonly string[], from: Dot, to: Dot, sag: number, bead: number) {
  const n = Math.max(4, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / bead / 1.3));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pen.ball(colors[i % colors.length], mix(from[0], to[0], t), mix(from[1], to[1], t) + sag * 4 * t * (1 - t), bead, bead, 0, 0.008);
  }
}

/** Painted panels, one wide and half as high, around the middle */
function panel(pen: Pen, design: number, [base, mark, second]: Tone3, { white, red, gold }: Paints) {
  const { look } = pen;
  const leaf = (x: number, y: number, a: number, size: number, color: string) => pen.at(x, y, size, (p) => p.blob(color, [[0, 0], [0.4, -0.3], [1, 0], [0.4, 0.3]], 0), a);
  if (design === 0) {
    for (const s of [-1, 1]) {
      blossom(pen, mark, second, s * 0.33, 0, 0.17);
      leaf(s * 0.12, 0.05, s > 0 ? 0.6 : 2.5, 0.14, second);
    }
    blossom(pen, white, red, 0, -0.02, 0.12);
  } else if (design === 1) for (const s of [-1, 1]) {
    // Eyes that watch the road
    pen.blob(white, [[s * 0.26 - 0.2, 0], [s * 0.26, -0.15], [s * 0.26 + 0.2, 0], [s * 0.26, 0.13]], 0.014);
    pen.disc(mark, s * 0.26 + 0.03, 0, 0.11);
    pen.disc(look.ink, s * 0.26 + 0.05, 0, 0.055);
    pen.disc(white, s * 0.26 + 0.08, -0.03, 0.022);
  } else if (design === 2) {
    // A peacock
    for (let i = 0; i < 7; i++) {
      const [x, y] = polar(0.3, -Math.PI * 0.98 + i * 0.26, 0.06, 0.12);
      pen.line(mark, 0.03, [0.06, 0.12], [x, y]);
      pen.disc(mark, x, y, 0.066);
      pen.disc(second, x, y, 0.036);
    }
    pen.blob(white, [[-0.06, 0.18], [0.1, 0.02], [0.18, -0.16], [0.27, -0.14], [0.22, 0.06], [0.1, 0.2]], 0.012);
    pen.poly(gold, [[0.26, -0.15], [0.36, -0.11], [0.26, -0.09]], 0);
    pen.disc(look.ink, 0.23, -0.12, 0.016);
  } else if (design === 3) {
    for (let i = 0; i < 12; i++) pen.facet(i % 2 ? mark : second, [0, 0.2], polar(0.7, Math.PI + (i * Math.PI) / 12, 0, 0.2), polar(0.7, Math.PI + ((i + 1) * Math.PI) / 12, 0, 0.2));
    pen.disc(gold, 0, 0.2, 0.19);
  } else if (design === 4) {
    // Lotus
    for (const s of [-1, 0, 1]) for (const a of [-1, -0.5, 0, 0.5, 1]) leaf(s * 0.34, 0.14, a - Math.PI / 2, 0.24, a === 0 ? white : Math.abs(a) < 0.8 ? mark : second);
  } else if (design === 5) for (const x of [-0.34, 0, 0.34]) {
    pen.poly(mark, [[x - 0.17, 0], [x, -0.19], [x + 0.17, 0], [x, 0.19]], 0);
    pen.poly(second, [[x - 0.09, 0], [x, -0.1], [x + 0.09, 0], [x, 0.1]], 0);
  } else if (design === 6) for (const [k, x] of [-0.28, 0.12].entries()) {
    // Two fish
    const color = k ? second : mark;
    pen.blob(color, [[x - 0.13, 0], [x + 0.03, -0.12], [x + 0.2, 0], [x + 0.03, 0.12]], 0);
    pen.facet(color, [x - 0.1, 0], [x - 0.24, -0.11], [x - 0.24, 0.11]);
    pen.disc(base, x + 0.11, -0.02, 0.022);
    for (const v of [-0.04, 0.04]) pen.line(base, 0.014, [x - 0.04, v], [x + 0.04, v]);
  } else if (design === 7) for (const [k, x] of [-0.36, -0.12, 0.12, 0.36].entries()) pen.form(k % 2 ? second : mark, (c) => {
    c.moveTo(x, 0.14);
    c.bezierCurveTo(x - 0.24, -0.02, x - 0.09, -0.2, x, -0.07);
    c.bezierCurveTo(x + 0.09, -0.2, x + 0.24, -0.02, x, 0.14);
  }, 0);
  else if (design === 8) {
    // A tiger that smiles
    pen.ball(gold, 0, 0, 0.19, 0.17, 0, 0.012);
    for (const s of [-1, 1]) {
      pen.disc(gold, s * 0.16, -0.14, 0.06);
      pen.disc(look.ink, s * 0.07, -0.02, 0.022);
      for (const v of [-0.05, 0.03]) pen.line(look.ink, 0.02, [s * 0.18, v], [s * 0.11, v + 0.01]);
      pen.arc(look.ink, 0.014, s * 0.03, 0.05, 0.03, 0, Math.PI);
      leaf(s * 0.26, 0.1, s > 0 ? -0.5 : Math.PI + 0.5, 0.24, mark);
      leaf(s * 0.26, 0.1, s > 0 ? 0.1 : Math.PI - 0.1, 0.22, second);
    }
  } else {
    pen.curve(mark, 0.05, [[-0.5, 0.1], [-0.3, -0.12], [-0.1, 0.1], [0.1, -0.12], [0.3, 0.1], [0.5, -0.12]]);
    for (const [x, y] of [[-0.3, 0.09], [-0.1, -0.1], [0.1, 0.09], [0.3, -0.1]]) blossom(pen, second, white, x, y, 0.08, 5);
  }
}

type Load = 'bed' | 'pots' | 'hens' | 'plant' | 'rolls' | 'cases' | 'fruit';
const LOADS: readonly Load[] = ['bed', 'pots', 'hens', 'plant', 'rolls', 'cases', 'fruit'];

/** Things tied on the roof, about one wide, standing on y = 0 */
function onRoof(pen: Pen, load: Load, look: Look, rand: Rand, [base, mark, second]: Tone3, paints: Paints, behind: string) {
  const { white, red, gold, green, wood, cream, line, orange } = paints;
  if (load === 'bed') {
    for (const x of [-0.6, 0.6]) pen.box(wood, x - 0.035, -0.42 + (x > 0 ? 0.12 : 0), 0.07, 0.42 - (x > 0 ? 0.12 : 0), 0.02);
    pen.box(wood, -0.6, -0.12, 1.2, 0.07);
    pen.box(white, -0.56, -0.2, 1.12, 0.09, 0.04);
    pen.ball(white, -0.4, -0.25, 0.16, 0.08);
    const sleeper = wearOf(look, rand, behind);
    pen.at(-0.37, -0.32, 0.125, (h) => drawHead(h, { ...sleeper, hat: 'none' }, 0, 'sleep'), -1.1, false, 0.12);
    const quilt: Trace = (c) => traceSmooth(c, [[-0.26, -0.16], [-0.24, -0.33], [0, -0.4], [0.35, -0.36], [0.5, -0.42], [0.57, -0.3], [0.57, -0.14], [0.1, -0.13]]);
    pen.form(base, quilt);
    pen.clip(quilt, () => clothFill(pen, 1, [-0.3, -0.45, 0.6, -0.1], 0.1, base, mark, second));
  } else if (load === 'pots') {
    rand();
    for (const [x, y, r] of [[-0.36, 0, 0.17], [0, 0, 0.19], [0.36, 0, 0.17], [-0.18, -0.3, 0.15], [0.19, -0.3, 0.15], [0, -0.55, 0.12]]) {
      const metal = x === 0 ? orange : gold;
      pen.ball(metal, x, y - r * 0.9, r, r * 0.88);
      pen.box(metal, x - r * 0.5, y - r * 2, r, r * 0.36, 0.01);
      pen.line(mark, 0.022, [x - r * 0.8, y - r * 0.9], [x + r * 0.8, y - r * 0.9]);
    }
  } else if (load === 'hens') {
    rand();
    for (const x of [-0.3, 0.3]) {
      for (const [dx, c] of [[-0.1, white], [0.12, red]] as const) {
        pen.ball(c, x + dx, -0.15, 0.12, 0.1);
        pen.disc(c, x + dx + 0.06, -0.27, 0.065);
        pen.poly(gold, [[x + dx + 0.11, -0.28], [x + dx + 0.18, -0.25], [x + dx + 0.11, -0.23]], 0);
        pen.disc(look.ink, x + dx + 0.075, -0.285, 0.014);
        pen.disc(distinct(c, [red, gold], 50), x + dx + 0.05, -0.345, 0.028);
      }
      pen.stroke(wood, 0.022, (c) => {
        for (let k = 0; k <= 5; k++) {
          c.moveTo(x - 0.27 + k * 0.108, 0);
          c.lineTo(x - 0.27 + k * 0.108, -0.38);
        }
        c.rect(x - 0.28, -0.39, 0.56, 0.38);
      });
    }
  } else if (load === 'plant') {
    rand();
    for (const [x, tall] of [[-0.32, 0.5], [0.3, 0.66]]) {
      for (let k = 0; k < 6; k++) {
        const a = -Math.PI * 0.9 + k * 0.5;
        pen.limb(green, [[x, -0.2], polar(tall * 0.55, a, x, -0.24), polar(tall, a + 0.12, x, -0.22)], [0.03, 0.055, 0.01]);
      }
      pen.poly(red, [[x - 0.15, -0.24], [x + 0.15, -0.24], [x + 0.11, 0], [x - 0.11, 0]]);
    }
  } else if (load === 'rolls') {
    rand();
    for (const [k, [x, y]] of ([[-0.3, 0], [0, 0], [0.3, 0], [-0.15, -0.25], [0.15, -0.25]] as const).entries()) {
      const color = [base, mark, second, white, red][k];
      pen.ball(color, x, y - 0.14, 0.15);
      pen.stroke(distinct(color, [line, white], 70), 0.02, (c) => {
        for (let j = 0; j < 14; j++) c.lineTo(...polar(0.01 + j * 0.0085, j * 0.8, x, y - 0.14));
      });
    }
  } else if (load === 'cases') {
    rand();
    for (const [k, [x, y, w, h]] of ([[-0.5, 0, 0.56, 0.28], [0.08, 0, 0.42, 0.34], [-0.4, -0.28, 0.42, 0.24], [0.04, -0.34, 0.34, 0.2]] as const).entries()) {
      const color = [base, wood, red, mark][k];
      pen.box(color, x, y - h, w, h, 0.04);
      for (const t of [0.24, 0.72]) pen.flat(distinct(color, [second, cream, line], 60), x + w * t, y - h, 0.035, h);
    }
    pen.line(line, 0.018, [-0.55, 0], [-0.2, -0.56], [0.25, -0.57], [0.56, 0]);
  } else {
    rand();
    for (let k = 0; k < 12; k++) {
      const level = k < 5 ? 0 : k < 9 ? 1 : 2;
      const n = [5, 4, 3][level];
      const i = k - [0, 5, 9][level];
      const [x, y] = [(i - (n - 1) / 2) * 0.21, -0.2 - level * 0.16];
      pen.ball([orange, gold, green][(k + level) % 3], x, y, 0.115);
    }
    pen.box(wood, -0.6, -0.17, 1.2, 0.17, 0.02);
    for (const x of [-0.3, 0, 0.3]) pen.line(deep(look, wood, 0.4), 0.016, [x, -0.16], [x, -0.01]);
  }
}

const wheelOf = (pen: Pen, x: number, r: number, gold: string, red: string) => {
  pen.ball(pen.look.ink, x, -r, r);
  pen.ball(gold, x, -r, r * 0.62);
  for (let i = 0; i < 6; i++) pen.disc(red, ...polar(r * 0.4, i * 1.047, x, -r), r * 0.11);
  pen.disc(red, x, -r, r * 0.16);
};

const WIDE = 1.72;
const DOWN = 1.96;

// scheme-mode: semantic — bg tints the hot road, all foreground colours are paint, cloth and flowers
export const autoRickshawParade: PatternGenerator = {
  name: 'auto-rickshaw-parade',
  displayName: 'Auto Rickshaw Parade',
  description:
    'The three wheelers are dressed as if for a wedding. One has eyelashes, one carries a bed and the sleeper, a goat pays exactly, and two drivers have been discussing a dent since the morning.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rickshawSize = getParam(options, paramDefs, 'rickshawSize');
    const paintDesigns = Math.round(getParam(options, paramDefs, 'paintDesigns'));
    const loads = getParam(options, paramDefs, 'loads');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, gold, orange, green, white, line, pink, plum, blue, teal } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.228, 74) * rickshawSize;
    const [slideX, slideY, first, firstPaint] = rolls(forkRand(rand), 4);
    const spotAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [x0, long] = [-halfX - 0.1, halfX * 2 + 0.2];
    const [offX, offY] = [(slideX - 0.5) * WIDE * 6, (slideY - 0.5) * DOWN];
    const walls = [0, 1, 2].map((k) => (single ? lerpColor(bg, night ? pale : ink, 0.1 + k * 0.08) : lerpColor(near(look, [24, 6, 42][k], (night ? 0.26 : 0.68) + (k === 2 ? 0.08 : 0)), bg, night ? 0.4 : 0.12)));
    const bodies = [teal, red, blue, green, plum, gold, white, orange];

    for (let row = Math.floor((-halfY - offY) / DOWN); row * DOWN + offY - DOWN - 0.4 < halfY; row++) {
      const ground = row * DOWN + offY;
      const shift = offX + row * WIDE * 1.5;
      const wall = walls[wrap(row, 3)];
      const top = ground - DOWN + 0.2;
      const road = lerpColor(wall, ink, 0.3);
      pen.flat(wall, x0, top, long, DOWN);
      // Arches in the wall
      pen.form(lerpColor(wall, white, night ? 0.08 : 0.2), (c) => {
        for (let i = Math.floor((x0 - shift) / 0.86) - 1; i * 0.86 + shift < halfX + 1; i++) {
          const x = (i + 0.5) * 0.86 + shift;
          c.moveTo(x - 0.33, ground - 0.1);
          c.lineTo(x - 0.33, ground - 1.0);
          c.quadraticCurveTo(x - 0.32, ground - 1.28, x, ground - 1.44);
          c.quadraticCurveTo(x + 0.32, ground - 1.28, x + 0.33, ground - 1.0);
          c.lineTo(x + 0.33, ground - 0.1);
          c.closePath();
        }
      }, 0);
      pen.flat(road, x0, ground - 0.14, long, 0.36);
      pen.flat(lerpColor(road, white, 0.24), x0, ground - 0.16, long, 0.04);
      // Marigolds across the street
      const strings = [orange, gold, orange, gold, distinct(wall, [red, pink, line], 40)];
      for (let i = Math.floor((x0 - shift) / WIDE) - 1; i * WIDE + shift < halfX + 1; i++) {
        const x = i * WIDE + shift;
        garland(pen, strings, [x, top + 0.02], [x + WIDE, top + 0.02], 0.09, 0.04);
        for (const [dy, r] of [[0.1, 0.046], [0.18, 0.05], [0.27, 0.06]]) pen.ball(strings[dy > 0.2 ? 4 : 0], x, top + dy, r, r, 0, 0.008);
      }

      const partOf = (i: number) => wrap(i * 2 + row * 4 + Math.floor(first * 36), 9);
      for (let i = Math.floor((x0 - shift) / WIDE) - 1; i * WIDE + shift < halfX + 1.2; i++) {
        const part = partOf(i);
        const own = rolls(spotAt(row, i), 7);
        const x = (i + 0.5) * WIDE + shift;
        const serial = i * 3 + row * 5;
        const paint = Math.floor(firstPaint * 8);
        const base = distinct(wall, [bodies[wrap(serial + paint, 8)], white, line], 60);
        const roof = distinct(wall, [distinct(base, [bodies[wrap(serial + paint + 3, 8)], gold, white, line], 60), line, white], 40);
        const trim = distinct(base, [gold, white, line], 60);
        const tones: Tone3 = [base, distinct(base, [bodies[wrap(serial + paint + 5, 8)], white, line], 80), distinct(base, [gold, pink, white, line], 60)];
        const design = wrap(serial + row * 2 + paint, paintDesigns);
        const rider = (k: number, behind: string): readonly [Wear, Extras] => {
          const wear = { ...wearOf(look, spotAt(row, i, 10 + k), behind), legs: 'trousers' as const };
          const roll = own[k + 1];
          if (roll > 0.28) return [{ ...wear, hat: (['none', 'scarf', 'none', 'turban', 'cap', 'none'] as const)[Math.floor(roll * 97) % 6] }, {}];
          return dressed(furOfKind(look, paints, (['goat', 'dog', 'bird', 'sheep'] as const)[Math.floor(roll * 14)], roll * 3), wear, 'happy', paints, 0.15);
        };
        const glass = lerpColor(wall, white, 0.55);
        const dark = lerpColor(base, ink, 0.66);
        const load = LOADS[wrap(serial + row + 2, LOADS.length)];
        const loaded = own[0] < loads;
        pen.disc(withAlpha(ink, 0.26), x, ground + 0.12, 0.8, 0.055);

        if (part % 3 === 1) {
          // From the front: it has a face
          pen.at(x - 0.1, ground + 0.1, 1.04, (p) => {
            if (loaded) p.at(0, -1.24, 0.62, (q) => onRoof(q, load, look, spotAt(row, i, 1), tones, paints, wall), 0, false, 0.022);
            for (const s of [-1, 1]) p.box(ink, s * 0.4 - 0.07, -0.24, 0.14, 0.24, 0.04);
            const shell: Trace = (c) => traceSmooth(c, [[-0.5, -0.1], [-0.52, -0.6], [-0.44, -1.12], [-0.2, -1.22], [0.2, -1.22], [0.44, -1.12], [0.52, -0.6], [0.5, -0.1], [0, -0.06]]);
            p.form(base, shell);
            p.clip(shell, () => {
              p.flat(roof, -0.6, -1.3, 1.2, 0.3);
              p.flat(trim, -0.6, -1.02, 1.2, 0.05);
            });
            // Driver and a passenger behind the glass
            const pane: Trace = (c) => c.roundRect(-0.4, -0.97, 0.8, 0.42, 0.09);
            p.form(glass, pane);
            p.clip(pane, () => {
              for (const [k, dx] of [0.2, -0.15].entries()) {
                const [wear, extra] = rider(k, glass);
                p.ball(wear.top, dx, -0.53, 0.17, 0.12);
                p.at(dx, -0.72, k ? 0.125 : 0.11, (h) => {
                  if (extra.mask) extra.mask.draw(h);
                  else drawHead(h, wear, 0, k ? 'smile' : 'laugh');
                }, 0, false, 0.12);
              }
            });
            garland(p, [orange, gold], [-0.42, -0.99], [0.42, -0.99], 0.07, 0.034);
            // Lamps are eyes, and this one has lashes
            const lashes = part === 1 || part === 7;
            for (const s of [-1, 1]) {
              p.ball(trim, s * 0.27, -0.36, 0.125);
              p.ball(white, s * 0.27, -0.36, 0.095);
              p.disc(look.ink, s * 0.27 - 0.01, -0.34, 0.05);
              p.disc(white, s * 0.27 + 0.012, -0.365, 0.017);
              if (lashes) {
                p.form(tones[1], (c) => {
                  c.arc(s * 0.27, -0.36, 0.1, Math.PI * 1.05, Math.PI * 1.95);
                  c.closePath();
                }, 0.01);
                for (const a of [-2.5, -2.05, -1.57, -1.1, -0.64]) p.line(look.ink, 0.024, polar(0.12, a, s * 0.27, -0.36), polar(0.2, a, s * 0.27, -0.37));
              }
            }
            p.at(0, -0.36, 0.34, (q) => blossom(q, tones[1], tones[2], 0, 0, 0.32, 8), 0, false, 0.03);
            garland(p, [orange, gold, red], [-0.34, -0.2], [0.34, -0.2], 0.07, 0.036);
            p.box(ink, -0.07, -0.13, 0.14, 0.2, 0.04);
            for (const s of [-1, 1]) for (const [k, dy] of [0, 0.08, 0.17].entries()) p.ball([gold, red, pink][k], s * 0.52, -0.98 + dy, 0.034 + k * 0.008, undefined, 0, 0.008);
          }, (own[6] - 0.5) * 0.05);
        } else {
          pen.at(x, ground + 0.08, 1, (p) => {
            if (loaded) p.at(-0.2, -1.24, 0.74, (q) => onRoof(q, load, look, spotAt(row, i, 1), tones, paints, wall), 0, false, 0.018);
            // Inside
            const cabin: Trace = (c) => {
              for (const [u, v] of [[-0.7, -0.5], [-0.68, -1.16], [0.3, -1.16], [0.54, -0.6], [0.5, -0.4]]) c.lineTo(u, v);
              c.closePath();
            };
            p.form(dark, cabin);
            p.clip(cabin, () => p.flat(lerpColor(dark, white, 0.18), -0.66, -0.86, 0.12, 0.5));
            const [driver, mask] = rider(0, dark);
            p.at(0.13, -0.18, 0.86, (q) => drawPerson(q, driver, { hip: [0, -0.4], neck: [0.02, -0.7], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[0.2, -0.2], [0.24, -0.2]], mood: own[5] < 0.5 ? 'laugh' : 'smile' }, mask));
            for (const [k, dx] of [-0.5, -0.24].entries()) {
              const [wear, extra] = rider(k + 1, dark);
              const wave = own[4 + k] < 0.4;
              p.at(dx, -0.16, 0.84, (q) => drawPerson(q, wear, { hip: [0, -0.4], neck: [0, -0.7], hands: [[-0.12, -0.5], wave ? [0.2, -0.86] : [0.12, -0.5]], feet: [[0, -0.2], [0.05, -0.2]], face: k ? 1 : 0, mood: 'smile' }, extra));
            }
            // Body with its painted panel
            const hull: Trace = (c) => {
              c.moveTo(-0.78, -0.14);
              c.lineTo(-0.76, -0.52);
              c.lineTo(-0.02, -0.52);
              c.quadraticCurveTo(0.04, -0.28, 0.18, -0.24);
              c.lineTo(0.38, -0.26);
              c.lineTo(0.48, -0.6);
              c.quadraticCurveTo(0.74, -0.54, 0.8, -0.24);
              c.lineTo(0.62, -0.16);
              c.closePath();
            };
            p.form(base, hull);
            p.clip(hull, () => p.at(-0.39, -0.33, 0.68, (q) => panel(q, design, tones, paints), 0, false, 0.02));
            p.line(trim, 0.03, [-0.74, -0.5], [-0.04, -0.5]);
            p.line(trim, 0.03, [-0.76, -0.16], [0.6, -0.17]);
            // Windscreen and lamp
            p.line(look.ink, 0.05, [0.34, -1.12], [0.53, -0.58]);
            p.line(trim, 0.028, [0.34, -1.12], [0.53, -0.58]);
            p.ball(white, 0.72, -0.42, 0.075, 0.085);
            p.disc(look.ink, 0.74, -0.41, 0.036);
            if (part % 2 === 0) for (const a of [-1.9, -1.4, -0.9]) p.line(look.ink, 0.022, polar(0.09, a, 0.72, -0.42), polar(0.165, a, 0.72, -0.43));
            // Roof with a fringe of pompoms
            p.form(roof, (c) => {
              c.moveTo(-0.8, -1.08);
              c.quadraticCurveTo(-0.76, -1.24, -0.5, -1.26);
              c.lineTo(0.18, -1.26);
              c.quadraticCurveTo(0.38, -1.24, 0.44, -1.06);
              c.closePath();
            });
            p.line(distinct(roof, [gold, white, line], 60), 0.026, [-0.7, -1.16], [0.36, -1.16]);
            for (let k = 0; k < 10; k++) p.ball([pink, gold, red, white][k % 4], -0.76 + k * 0.128, -1.04, 0.036, undefined, 0, 0.008);
            garland(p, [orange, gold], [0.5, -0.62], [0.8, -0.28], 0.05, 0.034);
            wheelOf(p, -0.44, 0.17, gold, red);
            wheelOf(p, 0.62, 0.15, gold, red);
            if (part === 6) {
              // The dent
              p.blob(lerpColor(base, ink, 0.34), [[-0.72, -0.44], [-0.6, -0.4], [-0.62, -0.28], [-0.72, -0.24], [-0.79, -0.34]]);
              p.line(lerpColor(base, white, 0.4), 0.018, [-0.66, -0.38], [-0.71, -0.29]);
            }
          }, (own[6] - 0.5) * 0.05);
        }
      }
      // People on the street stand in front of all of them
      for (let i = Math.floor((x0 - shift) / WIDE) - 2; i * WIDE + shift < halfX + 1.2; i++) {
        const part = partOf(i);
        const x = (i + 0.5) * WIDE + shift;
        const [roll] = rolls(spotAt(row, i, 2), 1);
        if (part === 6) for (const [s, dx] of [[1, -1.0], [-1, -0.68]] as const) {
          // Two drivers, one dent
          const wear = wearOf(look, spotAt(row, i, 20 + s), wall);
          pen.at(x + dx, ground + 0.16, 0.9, (p) => drawPerson(p, { ...wear, legs: 'trousers', hat: s > 0 ? 'turban' : 'none' }, { hip: [0, -0.44], neck: [s * 0.02, -0.76], hands: s > 0 ? [[0.2, -0.88], [0.24, -0.5]] : [[-0.02, -1.0], [0.26, -0.4]], feet: [[-0.07, 0], [0.07, 0]], face: s, mood: 'open', arms: s > 0 ? [1, 1] : [-1, 1] }), 0, false, 0.017);
        } else if (part === 3 || part === 0) {
          // The goat pays exactly
          const fur = furOfKind(look, paints, 'goat', roll);
          const [wear, extra] = dressed({ ...fur, fur: distinct(wall, [white, line], 60) }, { ...wearOf(look, spotAt(row, i, 21), wall), legs: 'skirt', cloth: 2 }, 'happy', paints, 0.16);
          pen.at(x + 0.98, ground + 0.16, 0.86, (p) => drawPerson(p, wear, { hip: [0, -0.44], neck: [-0.02, -0.74], hands: [[-0.28, -0.7], [0.12, -0.5]], feet: [[-0.06, 0], [0.07, 0]], face: -1 }, { ...extra, held: [(q) => {
            q.ball(gold, -0.05, -0.05, 0.075);
            q.disc(lerpColor(gold, white, 0.5), -0.05, -0.05, 0.04);
          }, (q) => {
            q.box(red, -0.02, 0, 0.14, 0.12, 0.03);
            q.line(line, 0.014, [0, 0], [0.05, -0.06], [0.1, 0]);
          }] }), 0, false, 0.017);
        }
      }
    }
    ctx.restore();
  },
};
