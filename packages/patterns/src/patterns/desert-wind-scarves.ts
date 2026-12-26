import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'scarfSize', label: 'Scarf Size', type: 'slider', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { key: 'wind', label: 'Wind', type: 'slider', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { key: 'caravan', label: 'Caravan', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

/** Left, top, right, bottom */
type Area = readonly [number, number, number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  // At most seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.66 : granularity), Math.min(full * 0.7, smallest));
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

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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

/** Points along a smooth line, with a half width at each of them */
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
  form(color: string, trace: Trace, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = pixel * rim < 1.6 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => (r ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h)), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 8 : pixel > 50 ? 5 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'helmet' | 'turban' | 'veil' | 'bow' | 'cone' | 'scout' | 'flower' | 'hood';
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
  /** Left out when something hides the legs */
  feet?: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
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
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, wear, 1, mood), 0, true);
    return;
  }
  const { skin, hair, style, hat, hatColor } = wear;
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'helmet' || hat === 'turban' || hat === 'hood';
  const small = pen.pixel < 5;
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front && !small) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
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
    else pen.disc(feature, x, 0, 0.1, 0.135);
    if (!small && (front || side < 0)) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, 0.19, 0.13);
  }
  if (!small && (style !== 6 || mood !== 'smile')) {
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
  if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  }
  if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  }
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood } = pose;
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
  const leg = (i: 0 | 1, [ankleX, ankleY]: Dot) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle: Dot = [ankleX, ankleY];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.02, -0.036);
      c.lineTo(0.03, -0.036);
      c.lineTo(0.034, 0.08);
      c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
      c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
      c.closePath();
    }), shin + (front ? toe * 0.5 : 0), toe < 0 ? false : true);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  if (feet) for (const i of [0, 1] as const) leg(i, feet[i]);
  if (wear.legs === 'skirt' && feet) {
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
  const size = wear.child ? 0.132 : 0.11;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Ornament. Each fills an area and leaves the clipping to the caller. ─────────

/** Ground, main mark, second mark */
type Inks = readonly [string, string, string];
type Print = (pen: Pen, inks: Inks, area: Area, step: number) => void;

/** Visits a grid that starts at the middle of the area, with every second row moved by half a step when `brick` is set. */
function eachCell([x0, y0, x1, y1]: Area, dx: number, dy: number, brick: boolean, visit: (x: number, y: number, i: number, j: number) => void) {
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const [cols, rows] = [Math.ceil((x1 - x0) / 2 / dx) + 1, Math.ceil((y1 - y0) / 2 / dy) + 1];
  for (let j = -rows; j <= rows; j++) for (let i = -cols; i <= cols; i++) visit(cx + (i + (brick && j & 1 ? 0.5 : 0)) * dx, cy + j * dy, i, j);
}

/** One band between two zigzag lines */
function zigzagRow(ctx: Ctx, x0: number, x1: number, y: number, step: number, rise: number, thick: number) {
  const from = Math.floor(x0 / step) - 1;
  const to = Math.ceil(x1 / step) + 1;
  for (let i = from; i <= to; i++) ctx.lineTo(i * step, y + (i & 1 ? rise : 0));
  for (let i = to; i >= from; i--) ctx.lineTo(i * step, y + thick + (i & 1 ? rise : 0));
  ctx.closePath();
}

const printChevrons: Print = (pen, [ground, mark, second], [x0, y0, x1, y1], s) => {
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  let k = 0;
  for (let y = Math.floor(y0 / s - 1) * s; y < y1; y += s * 0.75) pen.form(k++ % 2 ? second : mark, (c) => {
    c.moveTo((Math.floor(x0 / s / 0.6) - 1) * s * 0.6, y);
    zigzagRow(c, x0, x1, y, s * 0.6, s * 0.55, s * 0.34);
  }, 0);
};

const printDiamonds: Print = (pen, [ground, mark, second], area, s) => {
  pen.flat(ground, area[0], area[1], area[2] - area[0], area[3] - area[1]);
  eachCell(area, s, s * 0.7, true, (x, y) => {
    pen.facet(mark, [x, y - s * 0.62], [x + s * 0.42, y], [x, y + s * 0.62], [x - s * 0.42, y]);
    pen.facet(ground, [x, y - s * 0.4], [x + s * 0.27, y], [x, y + s * 0.4], [x - s * 0.27, y]);
    pen.facet(second, [x, y - s * 0.22], [x + s * 0.14, y], [x, y + s * 0.22], [x - s * 0.14, y]);
  });
};

/** Rows of triangles between lines */
const printTeeth: Print = (pen, [ground, mark, second], area, s) => {
  const [x0, y0, x1, y1] = area;
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  eachCell(area, s, s * 1.25, false, (x, y, i, j) => {
    pen.facet(mark, [x - s * 0.5, y + s * 0.45], [x, y - s * 0.4], [x + s * 0.5, y + s * 0.45]);
    pen.facet(second, [x - s * 0.2, y + s * 0.36], [x, y - s * 0.02], [x + s * 0.2, y + s * 0.36]);
    if (i === 0) pen.flat(j & 1 ? second : mark, x0, y + s * 0.55, x1 - x0, s * 0.18);
  });
};

/** Eight points in a ring of dots */
const printStars: Print = (pen, [ground, mark, second], area, s) => {
  pen.flat(ground, area[0], area[1], area[2] - area[0], area[3] - area[1]);
  eachCell(area, s, s, true, (x, y) => {
    for (let k = 0; k < 4; k++) pen.disc(mark, x, y, s * 0.38, s * 0.075, (k * Math.PI) / 4);
    pen.disc(second, x, y, s * 0.13);
    pen.disc(second, x + s / 2, y, s * 0.07);
  });
};

/** Crenellated steps */
const printSteps: Print = (pen, [ground, mark, second], area, s) => {
  const [x0, y0, x1, y1] = area;
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  eachCell(area, s, s * 0.9, false, (x, y, i, j) => {
    const tone = j & 1 ? second : mark;
    for (const [k, w] of [0.9, 0.56, 0.22].entries()) pen.flat(tone, x - (s * w) / 2, y + s * (0.12 - k * 0.18), s * w, s * 0.2);
  });
};

// ── Scarves ─────────

/** A place on a scarf: `u` runs along it from the neck, `v` across it from -0.5 to 0.5. */
type Weave = (u: number, v: number) => Dot;

interface Cloth {
  /** Ground, main mark, second mark, border */
  front: readonly [string, string, string, string];
  back: readonly [string, string, string, string];
  motif: number;
}

/** One repeat of an ornament. `at` maps a square from -0.5 to 0.5 into the cloth; `k` counts the repeats. */
type Motif = (pen: Pen, at: (a: number, b: number) => Dot, mark: string, second: string, k: number) => void;

const ring = (at: (a: number, b: number) => Dot, r: number, a = 0, b = 0, n = 10) => Array.from({ length: n }, (_, i) => at(a + Math.cos((i * TAU) / n) * r, b + Math.sin((i * TAU) / n) * r));

const MOTIFS: readonly Motif[] = [
  // Arrows
  (pen, at, mark, second) => {
    pen.facet(mark, at(-0.5, -0.5), at(-0.2, -0.5), at(0.2, 0), at(-0.2, 0.5), at(-0.5, 0.5), at(-0.1, 0));
    pen.facet(second, at(0, -0.5), at(0.16, -0.5), at(0.5, -0.02), at(0.5, 0.02), at(0.16, 0.5), at(0, 0.5), at(0.36, 0));
  },
  // Diamonds in diamonds
  (pen, at, mark, second, k) => {
    pen.facet(mark, at(-0.48, 0), at(0, -0.5), at(0.48, 0), at(0, 0.5));
    pen.facet(second, at(-0.28, 0), at(0, -0.3), at(0.28, 0), at(0, 0.3));
    pen.facet(k & 1 ? mark : second, at(-0.12, 0), at(0, -0.13), at(0.12, 0), at(0, 0.13));
    for (const b of [-0.4, 0.4]) pen.facet(second, ...ring(at, 0.07, 0.5, b, 6));
  },
  // Rings
  (pen, at, mark, second, k) => {
    pen.facet(k & 1 ? mark : second, ...ring(at, 0.42));
    pen.facet(k & 1 ? second : mark, ...ring(at, 0.25));
    for (const b of [-0.38, 0.38]) pen.facet(mark, ...ring(at, 0.08, 0.5, b, 6));
  },
  // Bars and dots
  (pen, at, mark, second, k) => {
    if (k & 1) for (const b of [-0.32, 0, 0.32]) pen.facet(second, ...ring(at, 0.13, 0, b, 8));
    else for (const a of [-0.38, 0.08]) pen.facet(mark, at(a, -0.5), at(a + 0.3, -0.5), at(a + 0.3, 0.5), at(a, 0.5));
  },
  // Two rows of teeth
  (pen, at, mark, second) => {
    pen.facet(mark, at(-0.5, -0.5), at(0.5, -0.5), at(0, 0.05));
    pen.facet(second, at(-0.5, 0.5), at(0, -0.02), at(0.5, 0.5));
    pen.facet(mark, at(-0.22, 0.5), at(0, 0.26), at(0.22, 0.5));
  },
  // Flowers with eight leaves
  (pen, at, mark, second) => {
    for (let i = 0; i < 4; i++) {
      const [c, s] = [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)];
      pen.facet(i & 1 ? second : mark, at(-c * 0.46, -s * 0.46), at(-s * 0.1, c * 0.1), at(c * 0.46, s * 0.46), at(s * 0.1, -c * 0.1));
    }
    pen.facet(second, ...ring(at, 0.1, 0, 0, 6));
  },
  // Chess
  (pen, at, mark, second) => {
    for (const [a, b] of [[-0.5, -0.5], [0, -0.17], [-0.5, 0.17]] as const) pen.facet(mark, at(a, b), at(a + 0.5, b), at(a + 0.5, b + 0.33), at(a, b + 0.33));
    for (const [a, b] of [[0.25, -0.33], [-0.25, 0], [0.25, 0.34]] as const) pen.facet(second, ...ring(at, 0.09, a, b, 6));
  },
  // Steps
  (pen, at, mark, second, k) => {
    const s = k & 1 ? -1 : 1;
    for (const [i, w] of [0.48, 0.3, 0.13].entries()) pen.facet(i === 1 ? second : mark, at(-w, s * 0.5), at(-w, s * (0.2 - i * 0.28)), at(w, s * (0.2 - i * 0.28)), at(w, s * 0.5));
  },
  // Leaves on a stem
  (pen, at, mark, second) => {
    pen.facet(second, at(-0.5, -0.03), at(0.5, -0.03), at(0.5, 0.03), at(-0.5, 0.03));
    for (const s of [-1, 1]) for (const a of [-0.35, 0.15]) pen.facet(s > 0 ? mark : second, at(a, s * 0.04), at(a + 0.02, s * 0.26), at(a + 0.3, s * 0.46), at(a + 0.26, s * 0.2));
  },
  // Eyes
  (pen, at, mark, second) => {
    pen.facet(mark, at(-0.5, 0), at(-0.22, -0.3), at(0.22, -0.3), at(0.5, 0), at(0.22, 0.3), at(-0.22, 0.3));
    pen.facet(second, ...ring(at, 0.19));
    for (const s of [-1, 1]) pen.facet(second, at(0.36, s * 0.5), at(0.5, s * 0.24), at(0.64, s * 0.5));
  },
  // A thick zigzag
  (pen, at, mark, second) => {
    pen.facet(mark, at(-0.5, -0.36), at(0, 0.24), at(0.5, -0.36), at(0.5, -0.08), at(0, 0.5), at(-0.5, -0.08));
    pen.facet(second, ...ring(at, 0.12, 0, -0.24, 6));
  },
  // Long stripes
  (pen, at, mark, second, k) => {
    for (const [i, b] of [-0.42, -0.08, 0.26].entries()) pen.facet(i === 1 ? second : mark, at(-0.52, b), at(0.52, b), at(0.52, b + 0.17), at(-0.52, b + 0.17));
    if (k % 3 === 0) pen.facet(mark, at(-0.12, -0.5), at(0.12, -0.5), at(0.12, 0.5), at(-0.12, 0.5));
  },
];

interface Flow {
  length: number;
  /** Full width */
  wide: number;
  /** Where the cloth turns over */
  turns: readonly number[];
  /** The middle of the cloth at `u` */
  path: (u: number) => Dot;
}

const smooth = (t: number) => clamp(t) ** 2 * (3 - 2 * clamp(t));

function weaveOf({ wide, turns, path }: Flow): Weave {
  return (u, v) => {
    const [x, y] = path(u);
    const [ax, ay] = path(u - 0.012);
    const [bx, by] = path(u + 0.012);
    const far = Math.hypot(bx - ax, by - ay) || 1;
    let turned = 0;
    for (const t of turns) turned += smooth((u - t) / 0.42 + 0.5);
    const flat = Math.cos(turned * Math.PI);
    const h = wide * (0.22 + 0.78 * smooth(u / 0.5)) * (flat < 0 ? -1 : 1) * Math.max(0.1, Math.abs(flat));
    // The cloth hangs a little, so its cross line leans to the upright
    const [nx, ny] = [((by - ay) / far) * 0.75, -((bx - ax) / far)];
    return [x + nx * h * v, y + ny * h * v];
  };
}

function drawScarf(pen: Pen, flow: Flow, cloth: Cloth, shade: string) {
  const { length, wide, turns } = flow;
  const at = weaveOf(flow);
  const edges = [0, ...turns, length];
  const step = pen.pixel > 160 ? 0.045 : 0.075;
  const strip = (u0: number, u1: number, v0: number, v1: number): Trace => (c) => {
    const n = Math.max(1, Math.ceil((u1 - u0) / step));
    for (let i = 0; i <= n; i++) c.lineTo(...at(mix(u0, u1, i / n), v0));
    for (let i = n; i >= 0; i--) c.lineTo(...at(mix(u0, u1, i / n), v1));
    c.closePath();
  };
  // The far end first, so that each fold lies on the next one
  for (let s = edges.length - 2; s >= 0; s--) {
    const [u0, u1] = [edges[s], edges[s + 1]];
    const [ground, mark, second, border] = s & 1 ? cloth.back : cloth.front;
    if (s === edges.length - 2) {
      // Fringe
      const count = 9;
      for (let k = 0; k < count; k++) {
        const v = (k + 0.5) / count - 0.5;
        const [a, b] = [at(length - 0.01, v), at(length + 0.075 + (k % 2) * 0.02, v * 1.08)];
        pen.line(deep(pen.look, border, 0.6), 0.02, a, b);
        pen.line(k & 1 ? border : mark, 0.011, a, b);
      }
    }
    pen.form(ground, strip(u0, u1, -0.5, 0.5));
    // Whole repeats between the folds
    const [v0, v1] = [u0 + (s ? 0.05 : 0.1), u1 - 0.035];
    const count = Math.max(1, Math.round((v1 - v0) / (wide * 0.56)));
    const cell = (v1 - v0) / count;
    for (let k = 0; k < count; k++) {
      const middle = v0 + (k + 0.5) * cell;
      MOTIFS[s & 1 ? wrapIndex(cloth.motif + 4, MOTIFS.length) : cloth.motif](pen, (a, b) => at(middle + a * cell, b * 0.68), mark, second, k);
    }
    for (const side of [-1, 1]) pen.form(border, strip(u0, u1, side * 0.5, side * 0.4), 0);
    // Hard shade where the cloth falls away from the light
    let from = -1;
    for (let u = u0; u <= u1 + step; u += step) {
      const falls = u < u1 && flow.path(u + 0.02)[1] - flow.path(u - 0.02)[1] > 0.006;
      if (falls && from < 0) from = u;
      if (!falls && from >= 0) {
        if (u - from > 0.12) {
          const [a, b] = [from, Math.min(u, u1)];
          pen.facet(shade, ...[0, 0.5, 1].map((t) => at(mix(a, b, t), 0.5)), ...[1, 0.5, 0].map((t) => at(mix(a + (b - a) * 0.3, b, t), -0.5)));
        }
        from = -1;
      }
    }
  }
}

// ── The caravan. Camels are one unit tall, look to the right and stand on y = 0. ─────────

interface Desert {
  look: Look;
  coat: string;
  coat2: string;
  red: string;
  gold: string;
  green: string;
  wood: string;
  rock: string;
}

interface CamelLook {
  coat: string;
  blanket: Inks;
  print: Print;
  /** Eyes closed, chin up */
  proud?: boolean;
  /** Lies down */
  rest?: boolean;
  walk: number;
}

function drawCamel(pen: Pen, desert: Desert, { coat, blanket, print, proud, rest, walk }: CamelLook, load?: (pen: Pen) => void) {
  const { look } = desert;
  const far = deep(look, coat, 0.2);
  const hoof = deep(look, coat, 0.5);
  const leg = (color: string, x: number, bend: number) => {
    if (rest) {
      pen.limb(color, [[x, -0.42], [x + 0.17, -0.34], [x - 0.02, -0.28]], [0.07, 0.045, 0.035]);
      return;
    }
    pen.limb(color, [[x, -0.5], [x + bend * 0.5 + 0.02, -0.28], [x + bend, -0.03]], [0.075, 0.038, 0.028]);
    pen.ball(hoof, x + bend + 0.02, -0.02, 0.045, 0.022);
  };
  leg(far, -0.2, 0.1 * walk);
  leg(far, 0.16, -0.1 * walk);
  pen.curve(deep(look, coat, 0.6), 0.03, [[-0.41, -0.62], [-0.5, -0.5], [-0.49, -0.36]]);
  pen.ball(hoof, -0.49, -0.33, 0.028, 0.045);
  const up = proud ? 0.05 : 0;
  // Neck before the body, so that the chest closes over it
  pen.limb(coat, [[0.26, -0.58], [0.45, -0.52], [0.56, -0.7], [0.58, -0.94 - up]], [0.13, 0.09, 0.06, 0.05]);
  const body: Trace = (c) => traceSmooth(c, [[-0.43, -0.58], [-0.36, -0.72], [-0.2, -0.78], [-0.06, -0.97], [0.05, -0.97], [0.17, -0.78], [0.32, -0.7], [0.36, -0.54], [0.18, -0.42], [-0.12, -0.41], [-0.36, -0.44]]);
  pen.form(coat, body);
  for (const x of [0.36, 0.42, 0.48]) pen.line(far, 0.014, [x, -0.47], [x + 0.02, -0.41]);
  leg(coat, -0.32, -0.09 * walk);
  leg(coat, 0.26, 0.1 * walk);
  // Head
  pen.at(0.6, -1 - up, 1, (p) => {
    p.limb(coat, [[-0.02, 0], [0.12, 0.005], [0.22, 0.05]], [0.06, 0.055, 0.042]);
    p.limb(coat, [[-0.03, -0.04], [-0.08, -0.11]], [0.022, 0.012]);
    p.limb(coat, [[-0.02, -0.05], [-0.01, -0.12]], [0.022, 0.012]);
    p.curve(look.ink, 0.013, [[0.24, 0.07], [0.17, 0.075], [0.12, 0.055]]);
    p.disc(look.ink, 0.245, 0.035, 0.009, 0.012);
    if (proud || rest) {
      p.arc(look.ink, 0.014, 0.075, -0.015, 0.022, 0.1, Math.PI - 0.1);
      for (const k of [-1, 0, 1]) p.line(look.ink, 0.009, [0.075 + k * 0.014, 0.007], [0.075 + k * 0.024, 0.028]);
    } else {
      p.disc(look.pale, 0.075, -0.012, 0.022, 0.024);
      p.disc(look.ink, 0.082, -0.01, 0.013, 0.016);
      p.arc(look.ink, 0.013, 0.075, -0.014, 0.026, Math.PI, TAU);
    }
    // Halter with tassels
    p.line(desert.red, 0.018, [0.14, -0.045], [0.13, 0.06]);
    p.line(desert.red, 0.018, [0.02, -0.055], [0.0, 0.06], [0.13, 0.05]);
    p.ball(desert.gold, 0.0, 0.08, 0.018, 0.026, 0, 0.01);
  }, proud ? -0.22 : 0);
  // Blanket
  const rug: Trace = (c) => {
    c.moveTo(-0.27, -0.76);
    c.bezierCurveTo(-0.12, -0.84, -0.1, -1.01, 0, -1);
    c.bezierCurveTo(0.1, -1, 0.1, -0.84, 0.23, -0.74);
    c.lineTo(0.25, -0.5);
    c.quadraticCurveTo(0, -0.46, -0.28, -0.5);
    c.closePath();
  };
  for (let k = 0; k <= 8; k++) pen.line(k & 1 ? desert.gold : desert.red, 0.02, [-0.26 + k * 0.062, -0.5], [-0.26 + k * 0.062, -0.44]);
  pen.form(blanket[0], rug);
  pen.clip(rug, () => {
    print(pen, blanket, [-0.3, -1.05, 0.3, -0.44], 0.14);
    pen.stroke(desert.gold, 0.04, (c) => {
      c.moveTo(-0.28, -0.5);
      c.quadraticCurveTo(0, -0.46, 0.25, -0.5);
    });
  });
  load?.(pen);
}

const LEAN: Pose = { hip: [0, -0.45], neck: [0.12, -0.75], hands: [[0.3, -0.58], [0.05, -0.5]], feet: [[-0.2, 0], [0.12, 0]] };
const WALK: Pose = { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.2, -0.55], [-0.13, -0.52]], feet: [[0.17, -0.01], [-0.18, -0.02]] };
const RIDE: Pose = { hip: [0, -0.06], neck: [0.04, -0.38], hands: [[0.2, -0.2], [0.16, -0.14]], feet: [[0.16, 0.24], [0.12, 0.26]] };
const SIT: Pose = { hip: [0, -0.07], neck: [0.03, -0.39], hands: [[0.22, -0.3], [0.2, -0.14]], feet: [[0.24, -0.01], [0.06, 0]], legs: [-1, -1] };
const BOW: Pose = { hip: [-0.04, -0.42], neck: [0.2, -0.6], hands: [[0.36, -0.4], [0.3, -0.36]], feet: [[-0.1, 0], [0.08, 0]], nod: 0.5, mood: 'shut' };

type Who = Partial<Wear> & { size?: number; mirror?: boolean; extra?: Extras };

interface Stage {
  pen: Pen;
  desert: Desert;
  own: readonly number[];
  who: (x: number, y: number, pose: Pose, more?: Who) => void;
  camel: (x: number, more?: Partial<CamelLook> & { size?: number; mirror?: boolean }, load?: (pen: Pen) => void) => void;
}

/** People are 0.4 units tall, camels 0.66. */
const TALL = 0.4;
const CAMEL = 0.68;

const neckOf = (x: number, y: number, pose: Pose, size = 1): Dot => [x + pose.neck[0] * TALL * size, y + (pose.neck[1] + 0.03) * TALL * size];

/** A turn of the scarf round a neck */
const wrap = (pen: Pen, color: string, [x, y]: Dot, r: number) => {
  pen.limb(color, [[x - r, y - r * 0.1], [x, y + r * 0.3], [x + r, y - r * 0.1]], [r * 0.42, r * 0.5, r * 0.42], 0.01);
};

interface Cut {
  at: Dot;
  /** About the length and the width in ordinary scarves */
  long?: number;
  wide?: number;
  /** Fixes the other end */
  to?: Dot;
  rise?: number;
}

interface Act {
  /** Cloth that blows to the left from a neck; the last one is drawn on top */
  cloths: readonly Cut[];
  draw: (stage: Stage, cloths: readonly { flow: Flow; tone: string }[]) => void;
}

const SEAT: Dot = [-0.02, -CAMEL * 0.98];
const KNOT: Dot = [-0.62, -0.62];
const WALKERS = [[0.62, 0.02, 1.05], [0.22, 0.02, 1], [-0.16, -0.05, 0.94]] as const;

const ACTS: readonly Act[] = [
  {
    // The queen
    cloths: [
      { at: [0.38, -0.56], long: 1.15, wide: 1.2 },
    ],
    draw: ({ pen, desert, who, camel }, cloths) => {
      const robe = cloths[0].tone;
      camel(0, { proud: true, walk: 0.2 }, (p) => {
        p.form(robe, (c) => {
          c.moveTo(0.63, -1.15);
          c.bezierCurveTo(0.48, -1.17, 0.45, -1, 0.44, -0.86);
          c.quadraticCurveTo(0.4, -0.7, 0.3, -0.6);
          c.quadraticCurveTo(0.36, -0.4, 0.52, -0.44);
          c.bezierCurveTo(0.68, -0.6, 0.62, -0.86, 0.66, -1);
          c.quadraticCurveTo(0.61, -1.06, 0.63, -1.15);
        });
        for (const k of [0, 1, 2]) p.curve(deep(desert.look, robe, 0.3), 0.012, [[0.47 + k * 0.05, -0.95], [0.46 + k * 0.05, -0.74], [0.4 + k * 0.06, -0.52]]);
        p.poly(desert.gold, [[0.52, -1.13], [0.48, -1.24], [0.55, -1.19], [0.585, -1.29], [0.62, -1.2], [0.69, -1.25], [0.665, -1.14]]);
        p.disc(desert.red, 0.59, -1.165, 0.017);
      });
      who(0.78, 0.02, BOW, { mirror: true });
      pen.ball(desert.red, 0.62, -0.16, 0.022, 0.022, 0, 0.01);
    },
  },
  {
    // Rider and leader
    cloths: [
      { at: [...neckOf(SEAT[0], SEAT[1], RIDE)], long: 1.05 },
      { at: neckOf(0.8, 0.02, LEAN), long: 0.5, wide: 0.6 },
    ],
    draw: ({ pen, desert, own, who, camel }, cloths) => {
      const mine = cloths[0].tone;
      camel(0, { walk: 1 });
      who(...SEAT, RIDE, { hat: 'turban', hatColor: mine });
      wrap(pen, mine, neckOf(...SEAT, RIDE), 0.045);
      who(0.8, 0.02, LEAN, { hat: own[0] < 0.5 ? 'veil' : 'turban' });
      wrap(pen, cloths[1].tone, neckOf(0.8, 0.02, LEAN), 0.04);
      pen.curve(desert.wood, 0.012, [[0.55, -0.64], [0.7, -0.46], [0.86, -0.21]]);
    },
  },
  {
    // The child that flies
    cloths: [
      { at: [0.38, -0.52], long: 1.12, wide: 0.86, rise: 0.36 },
    ],
    draw: ({ pen, who, camel }, cloths) => {
      const { length, path } = cloths[0].flow;
      const mine = cloths[0].tone;
      camel(0, { walk: 0.7 });
      wrap(pen, mine, [0.385, -0.52], 0.06);
      const [ex, ey] = path(length);
      who(ex - 0.33, ey + 0.1, { hip: [0, -0.02], neck: [0.32, -0.08], hands: [[0.62, -0.26], [0.66, -0.18]], feet: [[-0.42, 0.1], [-0.4, -0.12]], mood: 'laugh', nod: -0.9 }, { child: true, legs: 'shorts', size: 1.12, hat: 'none' });
      who(0.72, 0.02, { ...WALK, hands: [[0.12, -0.52], [-0.2, -0.98]], face: -1, mood: 'open' }, { hat: 'veil' });
    },
  },
  {
    // Two scarves that tie themselves together
    cloths: [
      { at: neckOf(0.42, 0.02, LEAN), to: [KNOT[0] + 0.05, KNOT[1]] },
      { at: neckOf(-0.02, 0.02, WALK), to: [KNOT[0] + 0.05, KNOT[1] + 0.05], wide: 0.86 },
      { at: KNOT, long: 0.55, wide: 0.8, rise: 0.3 },
    ],
    draw: ({ pen, desert, who }, cloths) => {
      const one = cloths[0].tone;
      const two = cloths[1].tone;
      for (const [s, tone] of [[-1, one], [1, two]] as const) pen.form(tone, (c) => {
        c.moveTo(...KNOT);
        c.bezierCurveTo(KNOT[0] + s * 0.06, KNOT[1] - 0.3, KNOT[0] + s * 0.36, KNOT[1] - 0.24, KNOT[0] + s * 0.24, KNOT[1] - 0.08);
        c.quadraticCurveTo(KNOT[0] + s * 0.14, KNOT[1] + 0.02, ...KNOT);
      });
      pen.ball(desert.red, ...KNOT, 0.055, 0.065);
      who(0.42, 0.02, LEAN, { hat: 'turban' });
      wrap(pen, one, neckOf(0.42, 0.02, LEAN), 0.042);
      who(-0.02, 0.02, { ...WALK, face: -1, mood: 'open' }, { hat: 'veil', legs: 'skirt' });
      wrap(pen, two, neckOf(-0.02, 0.02, WALK), 0.042);
      // A goat walks along and tastes the end
      pen.at(0.76, 0.02, 0.3, (p) => {
        const coat = desert.look.pale;
        for (const x of [-0.3, -0.18, 0.14, 0.26]) p.limb(coat, [[x, -0.4], [x, 0]], [0.05, 0.035]);
        p.limb(coat, [[-0.28, -0.5], [0, -0.5], [0.26, -0.56]], [0.16, 0.15, 0.15]);
        p.limb(coat, [[0.3, -0.62], [0.42, -0.84], [0.6, -0.76]], [0.1, 0.1, 0.06]);
        p.limb(desert.wood, [[0.4, -0.92], [0.32, -1.14], [0.18, -1.18]], [0.035, 0.03, 0.015]);
        p.disc(desert.look.ink, 0.46, -0.86, 0.025);
        p.facet(coat, [0.5, -0.72], [0.5, -0.52], [0.58, -0.7]);
      });
    },
  },
  {
    // Baskets with children, and a lizard
    cloths: [
      { at: [0.36, -0.5], long: 1.2, wide: 1.1 },
    ],
    draw: ({ pen, desert, who, camel }, cloths) => {
      const mine = cloths[0].tone;
      camel(0, { walk: 0.9 });
      wrap(pen, mine, [0.385, -0.52], 0.06);
      who(0.03, -0.42, { hip: [0, -0.3], neck: [0, -0.6], hands: [[-0.2, -0.86], [0.22, -0.84]], face: 0, mood: 'laugh' }, { child: true, size: 0.95 });
      const basket: Trace = (c) => {
        c.moveTo(-0.15, -0.55);
        c.lineTo(0.17, -0.55);
        c.quadraticCurveTo(0.16, -0.3, 0.01, -0.29);
        c.quadraticCurveTo(-0.14, -0.3, -0.15, -0.55);
      };
      pen.form(desert.gold, basket);
      pen.clip(basket, () => {
        for (let k = 0; k < 4; k++) pen.line(desert.wood, 0.012, [-0.2, -0.5 + k * 0.055], [0.2, -0.5 + k * 0.055]);
      });
      pen.box(desert.wood, -0.17, -0.575, 0.36, 0.035, 0.012);
      // The lizard has a very small one
      const [lx, ly] = [0.74, 0.02];
      pen.blob(desert.rock, [[lx - 0.2, ly + 0.05], [lx - 0.13, ly - 0.1], [lx + 0.04, ly - 0.14], [lx + 0.2, ly - 0.04], [lx + 0.22, ly + 0.05]]);
      pen.at(lx, ly - 0.13, 0.24, (p) => {
        for (const x of [-0.2, 0.2]) p.limb(desert.green, [[x, -0.1], [x + 0.1, 0.02]], [0.05, 0.035]);
        p.limb(desert.green, [[-0.95, -0.02], [-0.6, -0.12], [-0.2, -0.12], [0.2, -0.18], [0.36, -0.26]], [0.012, 0.05, 0.11, 0.11, 0.07]);
        p.limb(desert.green, [[0.36, -0.3], [0.62, -0.32]], [0.12, 0.07]);
        p.disc(desert.look.ink, 0.42, -0.36, 0.03);
        for (const x of [-0.35, -0.15, 0.05]) p.disc(desert.gold, x, -0.14, 0.035);
        p.curve(deep(desert.look, desert.red, 0.6), 0.16, [[0.3, -0.24], [0, -0.42], [-0.3, -0.36], [-0.62, -0.52]]);
        p.curve(desert.red, 0.11, [[0.3, -0.24], [0, -0.42], [-0.3, -0.36], [-0.62, -0.52]]);
        p.limb(desert.red, [[0.24, -0.34], [0.3, -0.16]], [0.07, 0.07]);
      });
    },
  },
  {
    // Tea in the wind
    cloths: [
      { at: [-0.02, -0.5], long: 0.85, wide: 1.05 },
      { at: neckOf(0.86, 0, SIT), long: 0.42, wide: 0.5 },
    ],
    draw: ({ pen, desert, who, camel }, cloths) => {
      const { look } = desert;
      const mine = cloths[0].tone;
      camel(-0.42, { rest: true });
      wrap(pen, mine, [-0.035, -0.33], 0.06);
      pen.poly(desert.red, [[0.08, 0.04], [1.02, 0.04], [0.96, -0.05], [0.16, -0.05]]);
      for (let k = 0; k < 6; k++) pen.facet(k & 1 ? desert.gold : look.pale, [0.2 + k * 0.13, -0.02], [0.255 + k * 0.13, -0.045], [0.31 + k * 0.13, -0.02], [0.255 + k * 0.13, 0.01]);
      const other = cloths[1].tone;
      who(0.28, 0, { ...SIT, hands: [[0.36, -0.36], [0.34, -0.3]], mood: 'open' }, {
        hat: 'turban',
        extra: { held: [null, (p) => {
          p.box(look.pale, -0.02, -0.07, 0.11, 0.09, 0.03, 0.02);
        }] },
      });
      who(0.86, 0, { ...SIT, hands: [[0.3, -0.58], [0.28, -0.54]] }, {
        mirror: true,
        hat: 'veil',
        extra: { held: [null, (p) => {
          p.ball(desert.gold, 0.06, 0, 0.09, 0.08);
          p.limb(desert.gold, [[0.13, 0], [0.22, -0.06]], [0.022, 0.014], 0.015);
          p.disc(desert.wood, 0.05, -0.1, 0.02);
        }] },
      });
      wrap(pen, other, neckOf(0.86, 0, { ...SIT, neck: [-0.03, -0.39] }), 0.04);
      // The tea leaves the pot sideways and misses the cup
      pen.curve(near(look, 26, 0.42), 0.018, [[0.665, -0.245], [0.56, -0.28], [0.44, -0.25], [0.32, -0.29], [0.18, -0.26]]);
      for (const [x, y] of [[0.12, -0.3], [0.06, -0.24]]) pen.disc(near(look, 26, 0.42), x, y, 0.014);
    },
  },
  {
    // Still being knitted
    cloths: [
      { at: [SEAT[0] + 0.12, SEAT[1] - 0.1], long: 1.25, wide: 1.15, rise: 0.12 },
    ],
    draw: ({ pen, desert, who, camel }, cloths) => {
      const mine = cloths[0].tone;
      camel(0, { walk: 0.4 });
      who(...SEAT, { ...RIDE, hands: [[0.26, -0.26], [0.27, -0.2]], nod: 0.2 }, {
        hat: 'none',
        style: 2,
        hair: lerpColor(desert.look.ink, desert.look.pale, 0.78),
        extra: { held: [(p) => p.line(desert.wood, 0.024, [-0.1, 0.05], [0.12, -0.16]), (p) => {
          p.line(desert.wood, 0.024, [-0.1, -0.14], [0.12, 0.07]);
          p.limb(mine, [[-0.02, 0], [-0.16, 0.02]], [0.045, 0.06]);
        }] },
      });
      pen.curve(mine, 0.014, [[0.08, -0.77], [0.3, -0.6], [0.5, -0.2], [0.68, -0.02]]);
      pen.ball(mine, 0.74, -0.035, 0.07);
      for (const k of [0.3, 0.6]) pen.arc(deep(desert.look, mine, 0.4), 0.01, 0.74 - k * 0.05, -0.035 - k * 0.03, 0.05, -1.2, 1);
      who(0.96, 0.02, LEAN, { child: true, hat: 'turban', mirror: true });
    },
  },
  {
    // Three hand in hand, and the smallest leaves the ground
    cloths: WALKERS.map(([x, y, size], i) => ({ at: neckOf(x, y, i === 2 ? WALK : LEAN, i === 2 ? size * 0.82 : size), long: 1.1 - i * 0.12, wide: 0.92 - i * 0.12, rise: 0.12 + i * 0.12 })),
    draw: ({ pen, who, own }, cloths) => {
      for (const [i, [x, y, size]] of WALKERS.entries()) {
        const pose: Pose = i === 2
          ? { hip: [0, -0.46], neck: [0.1, -0.76], hands: [[0.34, -0.86], [0.36, -0.82]], feet: [[-0.3, -0.2], [-0.16, -0.12]], mood: 'laugh' }
          : { ...LEAN, hands: [[0.32, -0.5], [-0.32, -0.52]] };
        who(x, y, pose, { hat: nth(['turban', 'veil', 'none'], i + own[0] * 2), child: i === 2, size });
        wrap(pen, cloths[i].tone, neckOf(x, y, pose, i === 2 ? size * 0.82 : size), 0.04);
      }
    },
  },
  {
    // Two camels, one scarf
    cloths: [
      { at: [-0.02, -0.52], long: 0.9, wide: 1.05 },
    ],
    draw: ({ pen, desert, who, camel }, cloths) => {
      const mine = cloths[0].tone;
      camel(-0.42, { walk: 0.8, size: 0.94 });
      camel(0.44, { walk: 1 }, (p) => {
        // Bales and a kettle
        p.box(desert.gold, -0.24, -0.86, 0.3, 0.26, 0.05);
        p.line(desert.wood, 0.02, [-0.1, -0.86], [-0.1, -0.6]);
        p.box(desert.green, -0.14, -1.1, 0.32, 0.18, 0.06);
        p.line(desert.gold, 0.02, [0, -1.1], [0, -0.92]);
        p.ball(desert.red, 0.14, -0.66, 0.075, 0.07);
      });
      pen.curve(deep(desert.look, mine, 0.6), 0.1, [[-0.06, -0.5], [0.16, -0.36], [0.5, -0.44], [0.82, -0.52]]);
      pen.curve(mine, 0.075, [[-0.06, -0.5], [0.16, -0.36], [0.5, -0.44], [0.82, -0.52]]);
      wrap(pen, mine, [-0.055, -0.49], 0.055);
      wrap(pen, mine, [0.825, -0.52], 0.06);
      who(-0.44, -CAMEL * 0.93, RIDE, { hat: 'veil', mirror: true });
    },
  },
];

export const desertWindScarves: PatternGenerator = {
  name: 'desert-wind-scarves',
  displayName: 'Desert Wind Scarves',
  description:
    'A caravan in a strong wind, with patterned scarves so long that they are the landscape. A camel wears one like a queen, a child holds on and flies, two tie themselves together, tea pours sideways, and a lizard has a very small one.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const scarfSize = getParam(options, paramDefs, 'scarfSize');
    const wind = getParam(options, paramDefs, 'wind');
    const caravan = getParam(options, paramDefs, 'caravan');
    const place = forkPlaces(rand);
    const crowd = forkPlaces(rand);
    const scene = rolls(place(0), 10);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 98);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(scene[0] < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const sandHue = near(look, 38, 0.7);
    const sands = [0, 1, 2].map((k) => toned(look, single ? look.brights[0] : lerpColor(sandHue, pale, night ? 0.2 : 0.42), (night ? 0.36 : 0.84) + [0, 0.05, -0.05][k]));
    const sand = sands[0];
    const colors = look.brights.map((color) => toned(look, single ? color : lerpColor(color, ink, 0.03), night ? 0.56 : 0.44));
    const cream = lerpColor(pale, sandHue, 0.1);
    const desert: Desert = {
      look,
      coat: near(look, 28, night ? 0.6 : 0.56),
      coat2: lerpColor(near(look, 30, night ? 0.7 : 0.7), pale, 0.25),
      red: near(look, 6, 0.46),
      gold: near(look, 45, 0.76),
      green: near(look, 150, 0.44),
      wood: near(look, 24, 0.3),
      rock: lerpColor(near(look, 24, 0.5), sand, 0.4),
    };
    const shade = withAlpha(ink, night ? 0.3 : 0.2);

    const [dx, dy] = [1.92, 0.83];
    const [offX, offY] = [(scene[1] - 0.5) * dx, (scene[2] - 0.5) * dy];
    const stride = pick([1, 2, 4, 5, 7], scene[3]);
    const crest = (x: number, row: number) => offY + row * dy + Math.sin(x * 1.15 + row * 1.9 + scene[4] * TAU) * 0.07 + Math.sin(x * 0.47 + row * 0.8) * 0.06;
    const [rowFrom, rowTo] = [Math.floor((-halfY - offY) / dy) - 1, Math.ceil((halfY - offY + 1.5) / dy)];
    pen.flat(sands[1], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = rowFrom; row <= rowTo; row++) {
      // ── A dune ─────────
      const color = sands[wrapIndex(row, 3)];
      const line = lerpColor(color, desert.wood, night ? 0.4 : 0.3);
      const from = Math.floor((-halfX - 0.2) / 0.2);
      const to = Math.ceil((halfX + 0.2) / 0.2);
      const contour = (c: Ctx, down: number, wave = 0) => {
        for (let i = from; i <= to; i++) c.lineTo(i * 0.2, crest(i * 0.2, row) + down + Math.sin(i * 0.5 + wave + row) * down * 0.12);
      };
      pen.form(color, (c) => {
        c.moveTo(from * 0.2, crest(from * 0.2, row) + dy * 2);
        contour(c, 0);
        c.lineTo(to * 0.2, crest(to * 0.2, row) + dy * 2);
        c.closePath();
      }, 0);
      pen.stroke(line, 0.011, (c) => contour(c, 0));
      for (const [k, down] of [0.09, 0.19, 0.31, 0.45].entries()) pen.stroke(lerpColor(color, line, 0.7 - k * 0.1), 0.008, (c) => contour(c, down, k * 1.7));
      // Sand in the wind
      for (let i = Math.floor(-halfX / 0.4) - 1; i * 0.4 < halfX + 0.4; i++) {
        const dots = rolls(place(3, row, i), 10);
        for (let k = 0; k < 5; k++) {
          const x = (i + dots[k * 2]) * 0.4;
          pen.disc(k % 2 ? line : lerpColor(color, pale, 0.55), x, crest(x, row) + (dots[k * 2 + 1] - 0.12) * dy, 0.008 + (k % 3) * 0.002, 0.007);
        }
      }

      // ── The caravan on it ─────────
      const shift = offX + (row & 1) * dx * 0.5 + wrapIndex(row, 3) * 0.17;
      const colFrom = Math.floor((-halfX - 1.1 - shift) / dx);
      const groups: { x: number; y: number; slope: number; col: number; own: number[]; act: Act; cloths: { flow: Flow; tone: string }[] }[] = [];
      for (let col = colFrom; col * dx + shift < halfX + 3.4; col++) {
        const own = rolls(place(1, row, col), 10);
        const x = shift + (col + (own[0] - 0.5) * 0.12) * dx;
        const y = crest(x, row) + 0.07;
        if (y > halfY + 1.3 || y < -halfY - 0.2) continue;
        const slope = Math.atan2(crest(x + 0.4, row) - crest(x - 0.4, row), 0.8) * 0.5;
        groups.push({ x, y, slope, col, own, cloths: [], act: own[1] > caravan ? ACTS[7] : nth(ACTS, (col + row * 2) * stride + scene[5] * 45) });
      }
      // All the cloth of a dune first, so that it streams past behind the next ones
      for (const { x, y, slope, col, act, cloths } of groups) pen.at(x, y, 1, (p) => {
        for (const [k, { at: [px, py], long = 1, wide = 1, to: end, rise = 0.18 }] of act.cloths.entries()) {
          const roll = rolls(place(2, row, col * 4 + k), 6);
          const length = end ? Math.hypot(end[0] - px, end[1] - py) : long * (1.35 + wind * 1.35) * (0.94 + roll[0] * 0.12);
          const swing = (0.045 + wind * 0.075) * (end ? 0.8 : 1);
          const [rate, phase] = [4.1 + roll[1] * 1.3, roll[2] * 1.4 - 0.4];
          const turns = length < 1 ? [] : length < 2.1 || roll[4] < 0.4 ? [length * (0.42 + roll[3] * 0.2)] : [length * (0.32 + roll[3] * 0.1), length * (0.68 + roll[5] * 0.1)];
          const flow: Flow = {
            length,
            wide: 0.31 * wide * scarfSize,
            turns,
            path: (u) => {
              const calm = smooth(u / 0.5) * (end ? smooth((length - u) / 0.4) : 1);
              const [ex, ey] = end ?? [px - length * 0.97, py - rise * length * (0.26 + wind * 0.34)];
              const t = u / length;
              return [mix(px, ex, t) + Math.sin(u * rate * 0.7 + phase) * 0.03 * calm, mix(py, ey, t) + Math.sin(u * rate + phase) * swing * (1 + u * 0.25) * calm];
            },
          };
          const serial = Math.floor(col * 2 + row * 5 + k * 3 + scene[6] * 30);
          const first = nth(colors, serial);
          const isLight = wrapIndex(serial, 5) === 2;
          const other = (base: string, skip: number) => distinct(base, [nth(colors, serial + skip), nth(colors, serial + skip + 1), cream, ink], 95);
          const ground = isLight ? cream : first;
          const mark = isLight ? distinct(cream, [first, ink], 90) : distinct(first, [cream, ink], 90);
          const back = distinct(ground, [nth(colors, serial + 2), nth(colors, serial + 1), cream], 70);
          cloths.push({ flow, tone: ground });
          drawScarf(p, flow, {
            front: [ground, mark, other(ground, 1), distinct(ground, [desert.gold, other(ground, 3), ink], 70)],
            back: [back, distinct(back, [cream, ink], 90), distinct(back, [desert.gold, ground, ink], 80), distinct(back, [ground, cream, ink], 80)],
            motif: wrapIndex(col * 5 + row * 7 + k * 4 + Math.floor(scene[7] * 12), MOTIFS.length),
          }, shade);
        }
      }, slope);
      for (const { x, y, slope, col, act, own, cloths } of groups) {
        if (Math.abs(x) > halfX + 1.9) continue;
        let [people, beasts] = [0, 0];
        pen.at(x, y, 1, (p) => act.draw({
          pen: p,
          desert,
          own: own.slice(2),
          who: (px, py, pose, more = {}) => {
            const { mirror = false, size = 1, extra, ...wear } = more;
            const stream = crowd(row, col, people++);
            const [age] = rolls(stream, 1);
            const clothes = { ...wearOf(look, stream, sand, colors), child: age < 0.08, sleeve: 0.95, ...wear };
            clothes.hatColor = wear.hatColor ?? distinct(clothes.skin, [nth(colors, people * 2 + own[4] * 6), nth(colors, people + own[5] * 6), cream], 80);
            if (clothes.child) Object.assign(clothes, { hair: distinct(clothes.skin, [...look.hairs.slice(people % 3), ink], 60), style: clothes.style === 6 ? 0 : clothes.style, build: 1 });
            p.at(px, py, TALL * size * (clothes.child ? 0.82 : 1), (q) => drawPerson(q, clothes, pose, extra), 0, mirror, 0.035);
          },
          camel: (px, more = {}, load) => {
            const { size = 1, mirror = false, ...rest } = more;
            const tone = own[6] + beasts++ * 0.4;
            const ground = nth(colors, tone * 9 + 1);
            const camel: CamelLook = {
              coat: frac(tone) < 0.35 ? desert.coat2 : desert.coat,
              blanket: [ground, distinct(ground, [cream, ink], 90), distinct(ground, [desert.gold, desert.red, ink], 80)],
              print: nth([printDiamonds, printTeeth, printChevrons, printStars, printSteps], tone * 11),
              walk: 1,
              ...rest,
            };
            p.disc(withAlpha(ink, 0.16), px - 0.04, 0, 0.36 * size, 0.035);
            p.at(px, camel.rest ? 0.18 : 0, CAMEL * size, (q) => drawCamel(q, desert, camel, load), 0, mirror, 0.018);
          },
        }, cloths), slope);
      }
    }
    ctx.restore();
  },
};
