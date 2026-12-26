import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'floatSize', label: 'Float Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'current', label: 'Current', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'bathers', label: 'Bathers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter. `light` is from 0 to 100. */
function vivid(look: Look, hue: number, light: number): string {
  if (look.single) return toned(look, look.brights[0], light / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, 52), light));
}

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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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

// ── Floats from above, half a unit in radius, with somebody in them ─────────

interface Swim {
  pen: Pen;
  look: Look;
  line: string;
  water: string;
  tones: readonly string[];
  /** A palette colour by hue and brightness */
  color: (hue: number, level: number) => string;
  own: Rand;
}

type Suit = 'trunks' | 'suit' | 'shirt';

/** Bathing clothes: bare feet, and a colour that is not the skin's */
function bather({ look, water, tones, own }: Swim, suit: Suit, change: Partial<Wear> = {}): Wear {
  const wear = wearOf(look, own, water, tones);
  return {
    ...wear,
    shoe: wear.skin,
    top: suit === 'trunks' ? wear.skin : wear.top,
    cloth: suit === 'trunks' ? 0 : wear.cloth,
    legs: suit === 'suit' ? 'bare' : 'shorts',
    sleeve: suit === 'shirt' ? 0.45 : 0,
    ...change,
  };
}

/** On the back in a ring: the head on the upper edge, the feet over the lower one */
const FLOAT: Pose = { hip: [0, 0.02], neck: [0, -0.3], hands: [[-0.36, -0.08], [0.36, -0.08]], feet: [[-0.1, 0.46], [0.1, 0.47]], face: 0, arms: [1, -1], legs: [1, -1] };

const sit = (swim: Swim, wear: Wear, pose: Partial<Pose> = {}, extra: Extras = {}, size = 1.06) => swim.pen.at(0, 0, size, (p) => drawPerson(p, wear, { ...FLOAT, ...pose }, extra));

const annulus = (r: number, hole: number) => (c: Ctx) => {
  c.arc(0, 0, r, 0, TAU);
  c.moveTo(hole, 0);
  c.arc(0, 0, hole, 0, TAU, true);
};

/** Air inside: light on the upper left, shade on the lower right */
function shine(pen: Pen, r = 0.5, hole = 0.24) {
  const mid = (r + hole) / 2;
  pen.arc(withAlpha(pen.look.ink, 0.16), (r - hole) * 0.3, 0, 0, r - (r - hole) * 0.2, 0.1, 1.6);
  pen.arc(withAlpha(pen.look.pale, 0.65), (r - hole) * 0.17, 0, 0, mid + (r - hole) * 0.12, Math.PI + 0.35, Math.PI + 1.05);
  pen.arc(withAlpha(pen.look.pale, 0.65), (r - hole) * 0.17, 0, 0, mid + (r - hole) * 0.12, Math.PI + 1.25, Math.PI + 1.32);
}

function ring(pen: Pen, color: string, second: string | null = null, wedges = 8) {
  pen.form(color, annulus(0.5, 0.24));
  if (second) for (let i = 0; i < wedges; i++) {
    const [a, b] = [(i / wedges) * TAU, ((i + 0.5) / wedges) * TAU];
    pen.form(second, (c) => {
      c.arc(0, 0, 0.485, a, b);
      c.arc(0, 0, 0.255, b, a, true);
      c.closePath();
    }, 0);
  }
  shine(pen);
}

function mattress(pen: Pen, color: string, second: string, w: number, h: number) {
  pen.box(color, -w / 2, -h / 2, w, h, 0.1);
  const count = 5;
  for (let i = 0; i < count; i += 2) pen.flat(second, -w / 2 + ((i + 0.0) / count) * w + 0.014, -h / 2 + 0.24, w / count - 0.028, h - 0.27, 0.05);
  pen.box(second, -w / 2 + 0.03, -h / 2 + 0.03, w - 0.06, 0.18, 0.08);
  for (let i = 1; i < count; i++) pen.line(withAlpha(pen.look.ink, 0.25), 0.012, [-w / 2 + (i / count) * w, -h / 2 + 0.24], [-w / 2 + (i / count) * w, h / 2 - 0.04]);
}

function glasses(line: string) {
  return (p: Pen) => {
    for (const s of [-1, 1]) p.ball(line, s * 0.38, 0.02, 0.3, 0.24, 0, 0);
    p.line(line, 0.12, [-0.2, -0.04], [0.2, -0.04]);
  };
}

type Float = (swim: Swim) => void;

const FLOATS: readonly Float[] = [
  (s) => { // Flamingo
    const { pen, color, line, look } = s;
    const pink = color(350, 0.66);
    for (const k of [-1, 0, 1]) pen.limb(light(look, pink, 0.25), [[-0.44, 0.1 + k * 0.07], [-0.66, 0.08 + k * 0.13]], [0.06, 0.02]);
    ring(pen, pink);
    sit(s, bather(s, 'suit', { style: 1 }), { mood: 'shut' });
    for (const k of [-1, 1]) pen.blob(light(look, pink, 0.3), [[k * 0.36, -0.02], [k * 0.52, 0.02], [k * 0.5, 0.26], [k * 0.36, 0.34], [k * 0.33, 0.16]]);
    pen.limb(pink, [[0.4, 0.2], [0.64, 0.06], [0.6, -0.24], [0.68, -0.44]], [0.09, 0.075, 0.06, 0.055]);
    pen.limb(line, [[0.8, -0.4], [0.86, -0.3]], [0.035, 0.014], 0);
    pen.limb(look.pale, [[0.72, -0.46], [0.81, -0.41]], [0.05, 0.035]);
    pen.ball(pink, 0.69, -0.47, 0.085, 0.075);
    pen.disc(line, 0.7, -0.49, 0.018);
  },
  (s) => { // Doughnut
    const { pen, color, tones } = s;
    pen.form(color(32, 0.62), annulus(0.52, 0.2));
    const icing = pick([color(330, 0.7), color(26, 0.36), color(48, 0.86)], s.own());
    pen.form(icing, (c) => {
      for (let i = 0; i <= 40; i++) c.lineTo(...polar(0.45 + Math.sin((i / 40) * TAU * 7) * 0.022 + Math.sin((i / 40) * TAU * 3 + 1) * 0.014, (i / 40) * TAU));
      c.closePath();
      c.moveTo(0.27, 0);
      c.arc(0, 0, 0.27, 0, TAU, true);
    }, 0.012);
    for (let i = 0; i < 26; i++) {
      const [x, y] = polar(0.31 + ((i * 0.618) % 1) * 0.1, i * 0.83);
      pen.at(x, y, 1, (p) => p.line(i % 3 ? tones[i % tones.length] : p.look.pale, 0.022, [-0.018, 0], [0.018, 0]), i * 1.7);
    }
    shine(pen, 0.52, 0.24);
    sit(s, bather(s, 'trunks', { style: 6, build: 1.3 }), { mood: 'laugh', hands: [[-0.1, -0.1], [0.38, -0.1]] });
  },
  (s) => { // Slice of melon
    const { pen, color, look, line } = s;
    const slice = (r: number) => (c: Ctx) => {
      c.moveTo(-r, -0.28);
      c.lineTo(r, -0.28);
      c.arc(0, -0.28, r, 0, Math.PI);
      c.closePath();
    };
    pen.form(color(140, 0.4), slice(0.72));
    pen.form(lerpColor(color(110, 0.8), look.pale, 0.5), slice(0.64), 0);
    pen.form(color(4, 0.54), slice(0.59), 0);
    for (let i = 0; i < 9; i++) {
      const [x, y] = polar(0.42 + (i % 2) * 0.08, 0.22 + i * 0.335, 0, -0.28);
      pen.disc(line, x, y, 0.016, 0.028, Math.atan2(y + 0.28, x) + Math.PI / 2);
    }
    sit(s, bather(s, 'suit', { style: 2 }), { neck: [0, -0.24], hip: [0, 0.08], hands: [[-0.1, -0.4], [0.1, -0.4]], arms: [-1, 1], feet: [[-0.06, 0.5], [0.1, 0.52]], mood: 'sleep' });
  },
  (s) => { // The dog has a whole mattress
    const { pen, color, look, line, tones } = s;
    mattress(pen, tones[0], look.pale, 0.72, 1.14);
    const coat = pick([color(34, 0.66), look.pale, color(30, 0.52)], s.own());
    const spots = lerpColor(coat, line, 0.35);
    pen.limb(coat, [[0.1, 0.34], [0.24, 0.42], [0.22, 0.54]], [0.045, 0.035, 0.025]);
    for (const k of [-1, 1]) {
      pen.limb(coat, [[k * 0.12, 0.26], [k * 0.27, 0.28], [k * 0.26, 0.42]], [0.07, 0.055, 0.045]);
      pen.limb(coat, [[k * 0.12, -0.1], [k * 0.3, -0.16], [k * 0.32, -0.3]], [0.06, 0.05, 0.045]);
    }
    pen.blob(coat, [[0, -0.22], [0.18, -0.08], [0.18, 0.2], [0.1, 0.36], [-0.1, 0.36], [-0.18, 0.2], [-0.18, -0.08]]);
    pen.disc(light(look, coat, 0.5), 0, 0.1, 0.1, 0.2);
    for (const k of [-1, 1]) pen.limb(spots, [[k * 0.12, -0.42], [k * 0.25, -0.34], [k * 0.27, -0.15]], [0.05, 0.075, 0.05]);
    pen.ball(coat, 0, -0.34, 0.17, 0.16);
    pen.blob(spots, [[0.02, -0.49], [0.13, -0.46], [0.15, -0.34], [0.04, -0.32]], 0);
    pen.ball(light(look, coat, 0.6), 0, -0.27, 0.085, 0.07);
    pen.line(tones[1], 0.035, [-0.11, -0.17], [0, -0.155], [0.11, -0.17]);
    pen.blob(color(4, 0.6), [[-0.025, -0.23], [0.025, -0.23], [0.02, -0.17], [-0.02, -0.17]], 0.01);
    pen.ball(line, 0, -0.305, 0.035, 0.026);
    pen.at(0, -0.37, 0.18, glasses(line));
    pen.arc(line, 0.014, 0, -0.27, 0.035, 0.3, Math.PI - 0.3);
  },
  (s) => { // Reads under a hat
    const { pen, tones, look, line } = s;
    ring(pen, look.pale, tones[1]);
    sit(s, bather(s, 'trunks', { style: 6, hat: 'straw', hatColor: s.color(46, 0.76) }), { hands: [[-0.12, -0.1], [0.12, -0.1]], arms: [1, -1] });
    pen.at(0, -0.11, 1, (p) => {
      p.poly(tones[2], [[-0.2, -0.13], [0.2, -0.13], [0.2, 0.09], [-0.2, 0.09]]);
      for (const k of [-1, 1]) {
        p.blob(look.pale, [[0, -0.12], [k * 0.1, -0.15], [k * 0.19, -0.12], [k * 0.19, 0.07], [k * 0.1, 0.05], [0, 0.08]], 0.012);
        for (let i = 0; i < 4; i++) p.line(withAlpha(line, 0.4), 0.01, [k * 0.04, -0.08 + i * 0.036], [k * 0.16, -0.095 + i * 0.036]);
      }
    });
  },
  (s) => { // Two who do not want to lose each other
    const { pen, tones, look, color } = s;
    pen.curve(color(40, 0.7), 0.035, [[-0.2, 0.36], [-0.05, 0.5], [0.08, 0.36], [0.22, 0.46]]);
    for (const k of [-1, 1]) pen.at(k * 0.41, k * 0.03, 0.78, (p) => {
      ring(p, k < 0 ? tones[2] : tones[0], light(look, k < 0 ? tones[2] : tones[0], 0.5), 6);
      const wear = bather(s, k < 0 ? 'suit' : 'trunks', k < 0 ? { style: 5 } : { style: 0 });
      sit({ ...s, pen: p }, wear, { hands: k < 0 ? [[-0.36, -0.06], [0.44, -0.04]] : [[-0.44, -0.08], [0.36, -0.06]], mood: k < 0 ? 'laugh' : 'smile', nod: k * -0.2 });
    }, k * 0.08);
    pen.blob(color(4, 0.5), [[0, -0.36], [0.05, -0.42], [0.1, -0.36], [0, -0.24], [-0.1, -0.36], [-0.05, -0.42]]);
  },
  (s) => { // Swan
    const { pen, look, color, line } = s;
    const white = look.pale;
    ring(pen, white);
    for (const k of [-1, 1]) for (const j of [0, 1, 2]) pen.limb(lerpColor(white, s.water, 0.12 * j), [[k * 0.42, -0.04 + j * 0.13], [k * (0.7 - j * 0.07), 0.06 + j * 0.15]], [0.1, 0.03]);
    sit(s, bather(s, 'suit', { style: 0, build: 1.35 }), { mood: 'smile', hands: [[-0.1, -0.42], [0.1, -0.42]], arms: [-1, 1] });
    pen.limb(white, [[-0.12, 0.42], [-0.34, 0.6], [-0.56, 0.48], [-0.6, 0.26]], [0.085, 0.07, 0.06, 0.055]);
    pen.limb(color(28, 0.6), [[-0.61, 0.17], [-0.62, 0.06]], [0.045, 0.014]);
    pen.ball(white, -0.6, 0.22, 0.075, 0.08);
    pen.disc(line, -0.635, 0.19, 0.016);
    pen.disc(line, -0.565, 0.19, 0.016);
  },
  (s) => { // Pineapple with a child
    const { pen, color, look, line } = s;
    const leaf = color(140, 0.42);
    for (const [x, turn] of [[-0.14, -0.7], [0.14, 0.7], [-0.07, -0.32], [0.07, 0.32], [0, 0]]) pen.at(x, -0.46, 1, (p) => p.blob(leaf, [[-0.05, 0.02], [-0.045, -0.16], [0, -0.32], [0.045, -0.16], [0.05, 0.02]]), turn);
    const body = (c: Ctx) => c.ellipse(0, 0.06, 0.41, 0.56, 0, 0, TAU);
    const gold = color(46, 0.76);
    pen.form(gold, body);
    pen.clip(body, () => {
      for (let i = -6; i < 7; i++) for (const k of [-1, 1]) pen.line(lerpColor(gold, line, 0.32), 0.014, [i * 0.15 - k * 0.6, -0.6], [i * 0.15 + k * 0.6, 0.7]);
    });
    pen.disc(withAlpha(look.pale, 0.35), -0.2, -0.16, 0.06, 0.2, 0.3);
    sit(s, bather(s, 'shirt', { child: true, style: 4 }), { neck: [0, -0.22], hip: [0, 0.06], mood: 'laugh', hands: [[-0.36, -0.36], [0.36, -0.36]], arms: [-1, 1] }, {}, 0.86);
  },
  (s) => { // Pizza
    const { pen, color, look } = s;
    const wedge: readonly Dot[] = [[-0.52, -0.4], [0, -0.48], [0.52, -0.4], [0.28, 0.1], [0, 0.66], [-0.28, 0.1]];
    pen.poly(color(46, 0.8), wedge);
    for (const [x, y, r] of [[-0.3, -0.22, 0.085], [0.32, -0.16, 0.08], [0.17, 0.2, 0.07], [-0.15, 0.24, 0.07], [0.02, 0.48, 0.045]]) {
      pen.ball(color(8, 0.48), x, y, r, r, 0, 0.012);
      pen.disc(color(8, 0.6), x - r * 0.25, y - r * 0.25, r * 0.3);
    }
    for (const [x, y] of [[-0.05, 0.1], [0.36, -0.3], [-0.38, -0.32]]) pen.disc(color(140, 0.44), x, y, 0.045, 0.022, x * 4);
    pen.limb(color(30, 0.58), [[-0.54, -0.4], [0, -0.51], [0.54, -0.4]], [0.085, 0.1, 0.085]);
    pen.arc(withAlpha(look.pale, 0.5), 0.03, 0, 1.4, 1.93, -1.75, -1.55);
    sit(s, bather(s, 'trunks', { style: 0, hat: 'cap' }), { mood: 'puff', hands: [[-0.1, -0.3], [0.3, -0.2]], neck: [0, -0.26], hip: [0, 0.06] });
  },
  (s) => { // The lifeguard sleeps
    const { pen, look, color, line, tones } = s;
    pen.at(0, 0, 1, (p) => {
      p.blob(color(6, 0.5), [[0, -0.68], [0.24, -0.5], [0.3, 0], [0.24, 0.5], [0, 0.62], [-0.24, 0.5], [-0.3, 0], [-0.24, -0.5]]);
      p.curve(look.pale, 0.05, [[0, -0.6], [0.19, -0.44], [0.24, 0], [0.19, 0.44], [0, 0.54], [-0.19, 0.44], [-0.24, 0], [-0.19, -0.44]], true);
    });
    sit(s, bather(s, 'shirt', { top: look.pale, low: color(6, 0.44), trim: color(6, 0.44), cloth: 3, style: 7, hat: 'cap', hatColor: color(6, 0.5) }), { mood: 'sleep', hands: [[-0.42, 0.1], [0.07, -0.08]], arms: [1, -1] }, { head: (h) => h.at(0, 0, 1, (q) => q.disc(look.pale, 0.2, 0.6, 0.12, 0.09)) });
    pen.curve(tones[1], 0.016, [[-0.07, -0.26], [0, -0.14], [0.07, -0.26]]);
    pen.ball(color(46, 0.76), 0.01, -0.12, 0.035, 0.026, 0, 0.012);
    pen.at(0.44, 0.24, 1, (p) => {
      p.limb(color(28, 0.66), [[-0.1, 0.0], [0.12, 0]], [0.055, 0.055]);
      for (const x of [-0.08, 0.1]) p.line(look.pale, 0.025, [x, -0.05], [x, 0.05]);
      p.curve(line, 0.012, [[-0.15, 0], [-0.26, 0.06], [-0.3, -0.08]]);
    }, 0.5);
  },
  (s) => { // Avocado, and a child is the stone
    const { pen, color, look } = s;
    const pear = (k: number): Dot[] => [[0, -0.62], [0.22, -0.5], [0.32, -0.16], [0.46, 0.18], [0.34, 0.5], [0, 0.62], [-0.34, 0.5], [-0.46, 0.18], [-0.32, -0.16], [-0.22, -0.5]].map(([x, y]): Dot => [x * k, y * k]);
    pen.blob(color(130, 0.32), pear(1));
    pen.blob(lerpColor(color(100, 0.76), look.pale, 0.35), pear(0.86), 0);
    pen.blob(lerpColor(color(60, 0.84), look.pale, 0.4), pear(0.7), 0);
    pen.ball(color(24, 0.38), 0, 0.16, 0.21, 0.22);
    sit(s, bather(s, 'suit', { child: true, style: 3 }), { neck: [0, -0.16], hip: [0, 0.1], hands: [[-0.16, 0.06], [0.16, 0.06]], arms: [1, -1], mood: 'laugh', feet: [[-0.14, 0.42], [0.14, 0.42]] }, {}, 0.88);
  },
  (s) => { // Turtle
    const { pen, color, look, line } = s;
    const [skin, shell] = [color(130, 0.6), color(140, 0.38)];
    for (const k of [-1, 1]) {
      pen.limb(skin, [[k * 0.34, -0.28], [k * 0.6, -0.42], [k * 0.7, -0.28]], [0.1, 0.09, 0.04]);
      pen.limb(skin, [[k * 0.32, 0.34], [k * 0.52, 0.48]], [0.09, 0.05]);
    }
    pen.limb(skin, [[0, 0.44], [0, 0.72]], [0.1, 0.12]);
    for (const k of [-1, 1]) pen.disc(line, k * 0.055, 0.76, 0.018);
    pen.arc(line, 0.014, 0, 0.77, 0.045, 0.3, Math.PI - 0.3);
    ring(pen, shell);
    for (let i = 0; i < 9; i++) pen.disc(light(look, shell, 0.28), ...polar(0.375, (i / 9) * TAU + 0.3), 0.075, 0.09, (i / 9) * TAU + 0.3);
    sit(s, bather(s, 'suit', { style: 2, hair: lerpColor(look.pale, line, 0.12) }), { mood: 'smile', feet: [[-0.13, 0.36], [0.13, 0.36]] }, { head: (h) => {
      for (const k of [-1, 1]) h.arc(line, 0.08, k * 0.36, 0, 0.26, 0, TAU);
    } });
  },
  (s) => { // Flower
    const { pen, color, look } = s;
    const petal = pick([color(300, 0.56), look.pale, color(20, 0.64)], s.own());
    for (let i = 0; i < 9; i++) pen.at(0, 0, 1, (p) => p.blob(petal, [[-0.05, -0.28], [-0.16, -0.48], [-0.1, -0.64], [0.1, -0.64], [0.16, -0.48], [0.05, -0.28]]), (i / 9) * TAU);
    pen.form(color(46, 0.76), annulus(0.34, 0.2));
    for (let i = 0; i < 14; i++) pen.disc(color(36, 0.6), ...polar(0.29, (i / 14) * TAU), 0.02);
    sit(s, bather(s, 'suit', { style: 4 }), { mood: 'shut', hands: [[-0.4, -0.2], [0.1, -0.1]] });
  },
  (s) => { // Ice lolly
    const { pen, color, look } = s;
    pen.limb(color(36, 0.76), [[0, 0.4], [0, 0.74]], [0.07, 0.07]);
    const bar = (c: Ctx) => c.roundRect(-0.34, -0.66, 0.68, 1.16, [0.32, 0.32, 0.06, 0.06]);
    pen.form(color(20, 0.62), bar);
    pen.clip(bar, () => {
      pen.flat(color(345, 0.62), -0.4, -0.7, 0.8, 0.42);
      pen.flat(color(46, 0.8), -0.4, 0.12, 0.8, 0.5);
      pen.curve(color(20, 0.62), 0.06, [[-0.4, -0.28], [-0.2, -0.25], [0, -0.29], [0.2, -0.25], [0.4, -0.28]]);
      pen.curve(color(20, 0.62), 0.06, [[-0.4, 0.12], [-0.2, 0.15], [0, 0.11], [0.2, 0.15], [0.4, 0.12]]);
      pen.flat(withAlpha(look.pale, 0.45), -0.28, -0.46, 0.05, 0.6, 0.025);
    });
    sit(s, bather(s, 'trunks', { style: 0 }), { mood: 'smile', neck: [0, -0.26], hip: [0, 0.06], hands: [[-0.1, -0.42], [0.36, -0.1]], arms: [-1, -1] }, { head: glasses(s.line) });
  },
];

// ── What else is on the water ─────────

function duck(pen: Pen, look: Look, color: Swim['color'], line: string, young = false) {
  const body = young ? color(48, 0.8) : lerpColor(color(30, 0.5), look.pale, 0.3);
  const head = young ? color(48, 0.8) : color(150, 0.36);
  pen.blob(body, [[-0.5, -0.12], [-0.3, -0.2], [0.05, -0.22], [0.34, -0.14], [0.36, 0.08], [0.1, 0.18], [-0.24, 0.16]]);
  pen.blob(deep(look, body, 0.25), [[-0.36, -0.12], [0, -0.14], [0.12, -0.02], [-0.08, 0.08], [-0.3, 0.02]]);
  pen.limb(head, [[0.24, -0.12], [0.3, -0.34]], [0.11, 0.1]);
  if (!young) pen.line(look.pale, 0.035, [0.15, -0.17], [0.36, -0.17]);
  pen.ball(head, 0.32, -0.42, 0.15, 0.14);
  pen.blob(color(38, 0.7), [[0.42, -0.46], [0.6, -0.42], [0.62, -0.36], [0.42, -0.36]]);
  // One eye half shut: it has an opinion
  pen.disc(look.pale, 0.36, -0.46, 0.05);
  pen.disc(line, 0.375, -0.45, 0.028);
  pen.line(deep(look, head, 0.4), 0.035, [0.29, -0.5], [0.43, -0.48]);
}

const DRIFTERS: readonly Float[] = [
  ({ pen, look, color, line }) => duck(pen, look, color, line),
  ({ pen, look, tones }) => { // Beach ball
    pen.ball(look.pale, 0, 0, 0.26);
    for (let i = 0; i < 3; i++) pen.form(tones[i % tones.length], (c) => {
      c.moveTo(-0.05, -0.06);
      c.arc(0, 0, 0.25, i * 2.09, i * 2.09 + 1.05);
      c.closePath();
    }, 0);
    pen.disc(look.pale, -0.05, -0.06, 0.045);
  },
  ({ pen, look, color, line }) => { // A frog has found the best place
    pen.form(color(140, 0.46), (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 0.36, 0.5, TAU + 0.1);
      c.closePath();
    });
    for (let i = 0; i < 6; i++) pen.line(light(look, color(140, 0.46), 0.3), 0.014, [0, 0], polar(0.3, 1 + i * 0.9));
    const skin = color(110, 0.62);
    for (const k of [-1, 1]) pen.limb(skin, [[k * 0.08, 0.06], [k * 0.2, 0.02], [k * 0.16, 0.14]], [0.05, 0.04, 0.03]);
    pen.ball(skin, 0, 0, 0.13, 0.12);
    for (const k of [-1, 1]) {
      pen.ball(skin, k * 0.07, -0.12, 0.05);
      pen.disc(line, k * 0.07, -0.13, 0.022);
    }
    pen.arc(line, 0.014, 0, -0.03, 0.07, 0.3, Math.PI - 0.3);
  },
  ({ pen, look, color, line }) => { // Mother and two
    pen.at(0.16, -0.06, 0.8, (p) => duck(p, look, color, line));
    for (const [x, y] of [[-0.36, 0.08], [-0.62, 0.02]]) pen.at(x, y, 0.4, (p) => duck(p, look, color, line, true), 0, false, 0.05);
  },
  ({ pen, look, color, tones }) => { // Tea comes by itself
    ring(pen, tones[2], look.pale, 6);
    pen.ball(color(30, 0.7), 0, 0, 0.32);
    const pot = tones[0];
    pen.limb(pot, [[-0.02, 0.0], [0.08, -0.1]], [0.035, 0.022]);
    pen.arc(pot, 0.03, -0.2, -0.02, 0.06, 1.3, 5);
    pen.ball(pot, -0.1, -0.02, 0.11, 0.1);
    pen.ball(look.pale, -0.1, -0.12, 0.05, 0.02);
    pen.ball(look.pale, -0.1, -0.15, 0.02);
    pen.poly(color(20, 0.44), [[0.02, 0.12], [0.24, 0.02], [0.24, 0.12], [0.02, 0.2]]);
    pen.poly(look.pale, [[0.02, 0.12], [0.24, 0.02], [0.14, 0.0]]);
    pen.ball(color(4, 0.5), 0.15, 0.0, 0.032);
    pen.box(look.pale, -0.16, 0.14, 0.1, 0.09, [0, 0, 0.04, 0.04]);
  },
];

// ── The banks ─────────

function palm(pen: Pen, leaf: string, trunk: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.16), 0.1, 0.12, 0.44, 0.4);
  for (let i = 0; i < 9; i++) pen.at(0, 0, 1, (p) => {
    const tone = i % 2 ? leaf : light(look, leaf, 0.18);
    p.form(tone, (c) => {
      c.moveTo(0, 0.03);
      for (let k = 1; k <= 6; k++) {
        c.lineTo(k * 0.085 - 0.02, 0.03 + Math.sin((k / 7) * Math.PI) * 0.09);
        c.lineTo(k * 0.085, 0.02 + Math.sin((k / 7) * Math.PI) * 0.03);
      }
      c.lineTo(0.58, 0.02);
      for (let k = 6; k >= 1; k--) {
        c.lineTo(k * 0.085, -0.02 - Math.sin((k / 7) * Math.PI) * 0.03);
        c.lineTo(k * 0.085 - 0.02, -0.03 - Math.sin((k / 7) * Math.PI) * 0.09);
      }
      c.closePath();
    });
    p.line(deep(look, tone, 0.3), 0.014, [0.02, 0], [0.5, 0]);
  }, (i / 9) * TAU + 0.2);
  for (const [x, y] of [[-0.04, -0.03], [0.05, -0.01], [0, 0.05]]) pen.ball(trunk, x, y, 0.05, 0.05, 0, 0.014);
}

function parasol(pen: Pen, color: string, second: string) {
  pen.disc(withAlpha(pen.look.ink, 0.16), 0.09, 0.1, 0.42);
  for (let i = 0; i < 10; i++) pen.form(i % 2 ? color : second, (c) => {
    const [a, b] = [(i / 10) * TAU, ((i + 1) / 10) * TAU];
    c.moveTo(0, 0);
    c.lineTo(...polar(0.42, a));
    c.quadraticCurveTo(...polar(0.4, (a + b) / 2), ...polar(0.42, b));
    c.closePath();
  }, 0.012);
  pen.ball(second, 0, 0, 0.035);
}

// scheme-mode: semantic — bg tints the water, foregrounds give floats, bathing suits and banks
export const lazyRiverFloaters: PatternGenerator = {
  name: 'lazy-river-floaters',
  displayName: 'Lazy River Floaters',
  description:
    'A slow round river full of people in swimming rings: a flamingo ring, a doughnut, a slice of melon, a reader under a hat, a couple tied together, a dog on a mattress, a lifeguard asleep and a duck who thinks all this is silly.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const floatSize = getParam(options, paramDefs, 'floatSize');
    const current = getParam(options, paramDefs, 'current');
    const bathers = getParam(options, paramDefs, 'bathers');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 78);
    const [slideX, slideY, firstFloat, floatStep, bendA, bendB] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 5, 9, 11, 13], floatStep);
    const floatAt = forkPlaces(rand);
    const driftAt = forkPlaces(rand);
    const bankAt = forkPlaces(rand);

    const line = lerpColor(ink, single ? brights[0] : near(look, 210, 0.2), 0.2);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const blue = (level: number) => (single ? toned(look, brights[0], level) : lerpColor(vivid(look, 198, level * 100), bg, 0.06));
    const water = blue(night ? 0.27 : 0.6);
    const tones = single ? [0.2, 0.44, 0.8].map((level) => toned(look, brights[0], level)) : [color(4, 0.52), color(230, 0.4), color(46, 0.74), color(150, 0.46), color(290, 0.46)];
    const sand = single ? toned(look, brights[0], night ? 0.42 : 0.88) : lerpColor(color(42, night ? 0.5 : 0.84), pale, night ? 0.08 : 0.3);
    const grass = single ? toned(look, brights[0], night ? 0.3 : 0.7) : lerpColor(vivid(look, 118, night ? 30 : 60), color(46, night ? 0.4 : 0.76), 0.2);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [down, wide] = [3.02, 2.2];
    const spacing = 1.17;
    const [offX, offY] = [(slideX - 0.5) * spacing, (slideY - 0.5) * 0.9];
    const bend = (x: number) => Math.sin(x * 0.78 + bendA * 9) * (0.12 + current * 0.24) + Math.sin(x * 1.7 + bendB * 9) * 0.05;
    const step = 0.07;
    const count = Math.ceil((halfX * 2 + 0.6) / step);
    const strip = (tone: string, top: (x: number) => number, low: (x: number) => number, rim = 0) => pen.form(tone, (c) => {
      const x = (i: number) => -halfX - 0.3 + i * step;
      for (let i = 0; i <= count; i++) c.lineTo(x(i), top(x(i)));
      for (let i = count; i >= 0; i--) c.lineTo(x(i), low(x(i)));
      c.closePath();
    }, rim, line);

    pen.flat(grass, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const y0 = offY + row * down;
      if (y0 - 2.1 > halfY || y0 + 2.4 < -halfY) continue;
      const flow = (x: number) => y0 + bend(x + row * 1.3);
      const edge = (x: number, k: number) => Math.sin(x * 2.3 + k * 2 + row) * 0.03 + Math.sin(x * 4.1 + k) * 0.014;
      // Sand, a wet edge and the water in bands of scalloped light
      strip(sand, (x) => flow(x) - wide / 2 - 0.17 + edge(x, 1), (x) => flow(x) + wide / 2 + 0.17 + edge(x, 2), 0.012);
      strip(pale, (x) => flow(x) - wide / 2 - 0.035 + edge(x, 3) * 0.6, (x) => flow(x) + wide / 2 + 0.035 + edge(x, 4) * 0.6);
      strip(water, (x) => flow(x) - wide / 2 + edge(x, 3) * 0.6, (x) => flow(x) + wide / 2 + edge(x, 4) * 0.6);
      const bands = 6;
      const [long, high] = [0.5 + current * 0.4, 0.075 + current * 0.075];
      for (let k = 0; k < bands; k++) {
        const slip = k * 0.37 + row * 0.6 + bendA * 3;
        const scallop = (x: number) => {
          const t = (((x / long + slip) % 1) + 1) % 1;
          return flow(x) - wide / 2 + 0.16 + (k / bands) * (wide - 0.2) - Math.sin(t * Math.PI) ** 0.6 * high;
        };
        const tone = blue((night ? 0.26 : 0.61) + (k % 2) * (night ? 0.12 : 0.15));
        strip(tone, scallop, (x) => Math.min(scallop(x) + wide / bands * 0.72, flow(x) + wide / 2 - 0.02));
        // Light on the crown of each scallop, thick in the middle
        const [first, last] = [Math.floor((-halfX - 0.3) / long + slip), Math.ceil((halfX + 0.3) / long + slip)];
        for (let n = first; n <= last; n++) {
          const at = (t: number): Dot => [(n + t - slip) * long, scallop((n + t - slip) * long) + 0.035];
          pen.limb(withAlpha(pale, night ? 0.45 : 0.8), [at(0.12), at(0.3), at(0.5), at(0.7), at(0.88)], [0.003, 0.012, 0.018, 0.012, 0.003], 0);
        }
      }
      // The bank below this river
      const [from, to] = [Math.floor((-halfX - offX) / spacing) - 1, Math.ceil((halfX - offX) / spacing) + 1];
      for (let col = from; col <= to; col++) {
        const own = rolls(bankAt(row, col), 6);
        const x = offX + (col + own[0] * 0.3) * spacing;
        if (Math.abs(x) > halfX + 0.8) continue;
        const y = flow(x) + down / 2 + (own[1] - 0.5) * 0.12;
        const kind = wrap(col * 2 + row, 5);
        const swim: Swim = { pen, look, line, water: grass, tones, color, own: bankAt(row, col, 1) };
        for (let i = 0; i < 3; i++) {
          const [gx, gy] = [x + (i - 1) * 0.34 + own[2] * 0.1, y - 0.2 + ((i * 0.41 + own[3]) % 1) * 0.36];
          for (const s of [-1, 0, 1]) pen.line(lerpColor(grass, line, 0.3), 0.012, [gx, gy], [gx + s * 0.03, gy - 0.05]);
        }
        if (kind === 0 || kind === 3) pen.at(x, y, 0.84, (p) => palm(p, color(140, night ? 0.36 : 0.42), color(28, 0.42)), own[4] * TAU);
        else if (kind === 2) pen.at(x, y, 0.92, (p) => parasol(p, pick(tones, own[4]), pale), own[4]);
        else pen.at(x, y, 0.62, (p) => {
          const cloth = pick(tones, own[4]);
          p.disc(withAlpha(ink, 0.14), 0.05, 0.06, 0.56, 0.4);
          p.box(cloth, -0.62, -0.3, 1.24, 0.6, 0.03);
          for (const k of [-0.42, -0.24, 0.24, 0.42]) p.flat(pale, k * 1.24 - 0.04, -0.29, 0.08, 0.58);
          if (own[5] < bathers) p.at(0.06, 0, 1, (q) => sit({ ...swim, pen: q, water: cloth }, bather({ ...swim, water: cloth }, 'suit', { style: 3 }), { mood: 'sleep', hands: [[-0.1, -0.42], [0.1, -0.42]], arms: [-1, 1] }, {}, 1.06), -Math.PI / 2 + 0.05);
          p.limb(color(330, 0.6), [[0.72, 0.16], [0.86, 0.12]], [0.05, 0.04]);
          p.limb(color(330, 0.6), [[0.74, 0.32], [0.87, 0.3]], [0.05, 0.04]);
        }, (own[1] - 0.5) * 0.3);
      }
      // Everybody drifts the same way
      for (const layer of [0, 1]) for (let lane = 0; lane < 3; lane++) for (let col = from; col <= to; col++) {
        const own = rolls(floatAt(row, col, lane), 6);
        const x = offX + (col + [0, 0.5, 0.22][lane] + (own[0] - 0.5) * 0.12) * spacing;
        if (Math.abs(x) > halfX + 0.9) continue;
        const slope = (flow(x + 0.1) - flow(x - 0.1)) / 0.2;
        const y = flow(x) + (lane - 1) * 0.69 + (own[1] - 0.5) * 0.1;
        const filled = own[2] < bathers;
        const n = filled ? wrap((col * 3 + lane) * stride + row * 5 + Math.floor(firstFloat * FLOATS.length), FLOATS.length) : wrap(col + lane * 2 + row, DRIFTERS.length);
        const size = (filled ? 0.72 : 0.6) * floatSize;
        if (layer === 0) {
          // Water closes behind each float
          for (const s of [-1, 1]) pen.curve(withAlpha(pale, night ? 0.45 : 0.7), 0.016, [[x - 0.42 * size - 0.1, y + s * 0.2 * size], [x - 0.6 * size - 0.12 - current * 0.12, y + s * 0.12 * size], [x - 0.72 * size - 0.14 - current * 0.2, y + s * 0.15 * size]]);
          continue;
        }
        const turn = slope + (own[3] - 0.5) * (0.4 + current * 0.9);
        pen.at(x, y, size, (p) => {
          const [w, h] = filled ? [0.5, 0.52] : [[0.4, 0.2], [0.26, 0.26], [0.36, 0.36], [0.4, 0.16], [0.48, 0.48]][n];
          p.disc(withAlpha(line, night ? 0.35 : 0.2), 0.06, 0.09, w, h);
          const swim: Swim = { pen: p, look, line, water, tones, color, own: driftAt(row, col, lane) };
          (filled ? FLOATS : DRIFTERS)[n](swim);
        }, turn, false, 0.02);
      }
    }
    ctx.restore();
  },
};
