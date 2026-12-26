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
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'niches', label: 'Niches per Turn', min: 16, max: 36, step: 5, defaultValue: 21 },
  { type: 'slider', key: 'pigeons', label: 'Pigeons', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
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

interface Paint {
  line: string;
  /** Brick outside, brick in shade, plaster around the niches, the dark inside of a niche */
  wall: string;
  shade: string;
  plaster: string;
  hole: string;
  /** Two glazes */
  tiles: readonly [string, string];
  sky: string;
  cloud: string;
  water: string;
  brass: string;
  straw: string;
  leaf: string;
  wood: string;
  egg: string;
}

/** Body, wing, bars, shine on the neck, beak and feet */
interface Coat {
  body: string;
  wing: string;
  bar: string;
  neck: string;
  beak: string;
  eye: string;
}

// ── Pigeons, one unit wide, feet at y = 0, looking to the right ─────────

type Bird = (pen: Pen, coat: Coat, paint: Paint) => void;

interface Bearing {
  head?: Dot;
  /** Fan of the tail and puffed chest */
  proud?: boolean;
  wings?: boolean;
  open?: boolean;
  shut?: boolean;
}

function headOf(pen: Pen, coat: Coat, x: number, y: number, { open = false, shut = false }: Bearing, turn = 0) {
  pen.at(x, y, 1, (p) => {
    if (open) {
      p.poly(coat.beak, [[0.08, -0.05], [0.27, -0.09], [0.11, 0.01]], 0.02);
      p.poly(coat.beak, [[0.08, 0.02], [0.24, 0.08], [0.06, 0.08]], 0.02);
    } else p.poly(coat.beak, [[0.08, -0.05], [0.27, 0.02], [0.09, 0.06]], 0.02);
    p.ball(coat.body, 0, 0, 0.14, 0.13);
    if (shut) p.curve(coat.eye, 0.026, [[0, -0.02], [0.04, 0.01], [0.08, -0.02]]);
    else p.disc(coat.eye, 0.04, -0.03, 0.03);
  }, turn);
}

function stand(pen: Pen, coat: Coat, bearing: Bearing = {}) {
  const { head = [0.32, -0.8], proud = false, wings = false } = bearing;
  for (const x of [-0.02, 0.1]) pen.line(coat.beak, 0.035, [x, -0.14], [x + 0.01, -0.01], [x + 0.09, 0]);
  if (proud) for (let i = 0; i < 5; i++) pen.limb(i % 2 ? coat.wing : coat.body, [[-0.24, -0.34], polar(0.52, Math.PI * (0.98 + i * 0.1), -0.2, -0.3)], [0.05, 0.09], 0.02);
  else pen.poly(coat.wing, [[-0.24, -0.38], [-0.74, -0.2], [-0.7, -0.06], [-0.2, -0.18]]);
  if (wings) pen.blob(coat.wing, [[-0.1, -0.4], [-0.44, -0.8], [-0.56, -1.12], [-0.2, -1.0], [0.1, -0.5]]);
  pen.limb(coat.neck, [[0.17, -0.44], [mix(0.2, head[0], 0.7), mix(-0.5, head[1], 0.7)], head], [proud ? 0.22 : 0.18, proud ? 0.17 : 0.12, 0.1]);
  pen.blob(coat.body, [[-0.42, -0.32], [-0.08, -0.54], [0.2, -0.56], [0.36, -0.38], [0.2, -0.13], [-0.12, -0.1]]);
  if (wings) pen.blob(coat.wing, [[-0.14, -0.36], [-0.3, -0.86], [-0.24, -1.2], [0.06, -0.98], [0.2, -0.42]]);
  else {
    pen.blob(coat.wing, [[-0.54, -0.22], [-0.16, -0.46], [0.12, -0.42], [0.08, -0.22], [-0.2, -0.14]]);
    for (const x of [-0.12, 0.0]) pen.line(coat.bar, 0.045, [x, -0.38], [x - 0.09, -0.2]);
  }
  headOf(pen, coat, head[0], head[1], bearing);
}

/** From the front, on a nest */
function brood(pen: Pen, coat: Coat, paint: Paint, asleep: boolean) {
  for (const x of asleep ? [] : [-0.2, 0.03, 0.24]) pen.ball(paint.egg, x, -0.1, 0.11, 0.12);
  pen.blob(coat.body, [[0, -0.66], [0.27, -0.56], [0.42, -0.3], [0.3, -0.1], [0, asleep ? -0.05 : -0.14], [-0.3, -0.1], [-0.42, -0.3], [-0.27, -0.56]]);
  for (const s of [-1, 1]) pen.blob(coat.wing, [[s * 0.26, -0.52], [s * 0.44, -0.34], [s * 0.4, -0.08], [s * 0.26, -0.2]]);
  const y = asleep ? -0.6 : -0.76;
  if (!asleep) pen.limb(coat.neck, [[0, -0.5], [0, -0.7]], [0.2, 0.13]);
  pen.ball(asleep ? coat.neck : coat.body, 0, y, 0.15, 0.14);
  pen.poly(coat.beak, [[-0.05, y + 0.01], [0.05, y + 0.01], [0, y + 0.13]], 0.02);
  for (const s of [-1, 1]) {
    if (asleep) pen.line(coat.eye, 0.026, [s * 0.05, y - 0.02], [s * 0.11, y - 0.02]);
    else pen.disc(coat.eye, s * 0.08, y - 0.03, 0.028);
  }
  for (let i = 0; i < 6; i++) pen.line(i % 2 ? paint.straw : lerpColor(paint.straw, paint.line, 0.3), 0.045, [-0.42 + i * 0.14, -0.05 + (i % 2) * 0.03], [-0.28 + i * 0.14, -0.0 - (i % 2) * 0.05]);
}

const chick = (pen: Pen, paint: Paint, coat: Coat, x: number, y: number) => pen.at(x, y, 1, (p) => {
  p.ball(paint.straw, 0, 0, 0.1, 0.11);
  p.ball(paint.straw, -0.02, -0.14, 0.085);
  p.poly(coat.beak, [[-0.08, -0.2], [-0.2, -0.27], [-0.1, -0.13]], 0.02);
  p.poly(coat.beak, [[-0.08, -0.15], [-0.21, -0.14], [-0.07, -0.08]], 0.02);
  p.disc(coat.eye, 0.0, -0.17, 0.022);
});

const BIRDS: readonly Bird[] = [
  (pen, coat, paint) => brood(pen, coat, paint, false),
  (pen, coat) => stand(pen, coat),
  (pen, coat, paint) => brood(pen, coat, paint, true),
  (pen, coat, paint) => { // Dinner for two
    pen.at(-0.12, 0, 0.86, (p) => stand(p, coat, { head: [0.38, -0.62] }));
    for (const x of [0.36, 0.54]) chick(pen, paint, coat, x, -0.12);
  },
  (pen, coat, paint) => { // In love
    for (const flip of [false, true]) pen.at(flip ? 0.36 : -0.36, 0, 0.78, (p) => stand(p, flip ? { ...coat, body: coat.wing, wing: coat.body } : coat, { head: [0.27, -0.74], shut: true }), 0, flip);
    pen.at(0, -0.86, 0.17, (p) => p.blob(paint.tiles[1], [[0, 0.5], [-0.5, 0], [-0.3, -0.45], [0, -0.18], [0.3, -0.45], [0.5, 0]]));
  },
  (pen, coat) => { // Dances
    pen.at(0, 0, 0.98, (p) => stand(p, coat, { head: [0.44, -0.6], proud: true }));
    for (const r of [0.0, 0.12]) pen.curve(coat.body, 0.03, [[0.3 + r, -0.98 - r], [0.48 + r, -0.92 - r], [0.56 + r, -0.76 - r]]);
  },
  (pen, coat) => stand(pen, coat, { head: [-0.04, -0.62], shut: true }),
  (pen, coat) => { // A quarrel about the best place
    for (const flip of [false, true]) pen.at(flip ? 0.38 : -0.38, 0, 0.72, (p) => stand(p, flip ? { ...coat, body: coat.wing, wing: coat.body } : coat, { head: [0.34, -0.7], wings: true, open: true }), 0, flip);
    for (const x of [-0.12, 0, 0.12]) pen.line(coat.body, 0.03, [x, -0.74], [x * 1.7, -0.92]);
  },
  (pen, coat) => { // Everybody else sees the tail
    for (const x of [-0.12, 0.12]) pen.line(coat.beak, 0.04, [x, -0.2], [x, 0], [x + 0.07, 0]);
    pen.blob(coat.body, [[0, -0.7], [0.3, -0.56], [0.36, -0.28], [0, -0.14], [-0.36, -0.28], [-0.3, -0.56]]);
    for (const s of [-1, 1]) pen.blob(coat.wing, [[s * 0.08, -0.62], [s * 0.36, -0.5], [s * 0.32, -0.16], [s * 0.1, -0.3]]);
    for (let i = 0; i < 5; i++) pen.limb(i % 2 ? coat.bar : coat.wing, [[0, -0.36], polar(0.34, Math.PI * (0.26 + i * 0.12), 0, -0.3)], [0.05, 0.075], 0.02);
  },
  (pen, coat, paint) => { // A twig that is too long
    stand(pen, coat, { head: [0.24, -0.72] });
    pen.limb(paint.wood, [[-0.4, -0.76], [0.46, -0.68], [1.02, -0.76]], [0.026, 0.03, 0.02], 0.02);
    for (const [x, s] of [[-0.16, -1], [0.78, 1]]) pen.blob(paint.leaf, [[x, -0.73], [x + 0.08, -0.73 + s * 0.12], [x + 0.2, -0.73 + s * 0.12], [x + 0.12, -0.73]], 0.02);
  },
  (pen, coat, paint) => { // Home alone
    for (const [x, y] of [[-0.18, -0.16], [0.14, -0.16]]) chick(pen, paint, coat, x, y);
    pen.blob(lerpColor(paint.straw, paint.line, 0.25), [[-0.46, -0.16], [0, -0.12], [0.46, -0.16], [0.32, 0.02], [-0.32, 0.02]]);
    for (let i = 0; i < 5; i++) pen.line(paint.straw, 0.035, [-0.34 + i * 0.13, -0.1], [-0.2 + i * 0.13, -0.02]);
  },
  (pen, coat) => { // Has seen something
    stand(pen, coat, { head: [0.42, -0.72], open: true });
    for (const [a, b] of [[-0.5, 0.18], [-0.1, 0.2]]) pen.line(coat.body, 0.03, polar(0.28, a, 0.56, -0.74), polar(0.28 + b, a, 0.56, -0.74));
  },
];

/** On the wing, from above, one unit long and with the beak to the top */
function flyer(pen: Pen, coat: Coat, spread: number, twig?: Paint) {
  for (let i = -2; i <= 2; i++) pen.limb(i % 2 ? coat.body : coat.wing, [[0, 0.16], polar(0.42, Math.PI / 2 + i * 0.22, 0, 0.14)], [0.05, 0.075], 0.024);
  for (const s of [-1, 1]) {
    pen.blob(coat.wing, [[s * 0.06, -0.2], [s * 0.34, -0.34 * spread - 0.06], [s * 0.72, -0.2 * spread], [s * 0.98, 0.12], [s * 0.62, 0.12], [s * 0.36, 0.2], [s * 0.08, 0.16]]);
    pen.blob(coat.body, [[s * 0.06, -0.16], [s * 0.3, -0.26 * spread - 0.06], [s * 0.56, -0.16 * spread], [s * 0.34, 0.02], [s * 0.08, 0.06]], 0);
    pen.line(coat.bar, 0.045, [s * 0.14, 0.09], [s * 0.4, 0.09], [s * 0.66, 0.0]);
  }
  pen.blob(coat.body, [[0, -0.36], [0.13, -0.16], [0.11, 0.12], [0, 0.24], [-0.11, 0.12], [-0.13, -0.16]]);
  pen.ball(coat.neck, 0, -0.32, 0.1, 0.12);
  pen.poly(coat.beak, [[-0.04, -0.5], [0.04, -0.5], [0, -0.64]], 0.02);
  pen.ball(coat.body, 0, -0.44, 0.095, 0.1);
  for (const s of [-1, 1]) pen.disc(coat.eye, s * 0.07, -0.47, 0.017, 0.022);
  if (twig) {
    pen.limb(twig.wood, [[-0.26, -0.58], [0.02, -0.62], [0.3, -0.58]], [0.024, 0.028, 0.02], 0.02);
    pen.blob(twig.leaf, [[0.18, -0.6], [0.24, -0.72], [0.38, -0.74], [0.3, -0.62]], 0.02);
  }
}

// ── Niches ─────────

/** What lives in a niche: the pen stands on its sill, `size` is the room it has, `slant` says how far the niche is turned away */
type Tenant = (pen: Pen, index: number, size: number, slant: number) => void;

/** A pointed arch over y = 0, `low` wide at the sill and `high` wide at the shoulder */
function arch(ctx: Ctx, low: number, high: number, h: number) {
  ctx.moveTo(-low / 2, 0);
  ctx.lineTo(-high / 2, -h * 0.5);
  ctx.quadraticCurveTo(-high * 0.46, -h * 0.82, 0, -h);
  ctx.quadraticCurveTo(high * 0.46, -h * 0.82, high / 2, -h * 0.5);
  ctx.lineTo(low / 2, 0);
  ctx.closePath();
}

/** Every fifth niche is glazed, and because a turn has one more, the glaze runs across the rows */
const glaze = (paint: Paint, index: number) => [paint.plaster, paint.tiles[0], paint.plaster, paint.plaster, paint.tiles[1]][wrap(index, 5)];

function niche(pen: Pen, paint: Paint, index: number, low: number, high: number, h: number) {
  const back = glaze(paint, index);
  pen.poly(back, [[-low * 0.52, 0], [-high * 0.52, -h], [high * 0.52, -h], [low * 0.52, 0]], 0);
  const [a, b] = [low * 0.82, high * 0.8];
  if (pen.pixel * high > 9) pen.form(back === paint.plaster ? paint.wall : paint.plaster, (c) => arch(c, a * 1.08, b * 1.14, h * 0.95), 0);
  pen.form(paint.hole, (c) => arch(c, a * 0.86, b * 0.88, h * 0.84), 0);
  if (pen.pixel * high > 16) {
    pen.form(lerpColor(paint.hole, paint.wall, 0.4), (c) => {
      c.moveTo(-a * 0.43, 0);
      c.lineTo(-b * 0.44, -h * 0.42);
      c.quadraticCurveTo(-b * 0.4, -h * 0.68, 0, -h * 0.84);
      c.quadraticCurveTo(-b * 0.26, -h * 0.62, -b * 0.3, -h * 0.4);
      c.lineTo(-a * 0.28, 0);
      c.closePath();
    }, 0);
  }
}

interface Round {
  turn: number;
  hand: 1 | -1;
  /** Niches in one turn */
  n: number;
  /** Seen from below: the walls rise towards the middle */
  below: boolean;
}

const RIM = 0.8;

/** The wall of a tower as one endless spiral of niches that gets smaller towards the middle */
function spiralWall(pen: Pen, paint: Paint, { turn, hand, n, below }: Round, inner: number, tenant: Tenant) {
  const { ctx } = pen;
  const shrink = 1 - 6.8 / n;
  const at = (level: number) => RIM * shrink ** level;
  const angle = (i: number) => turn + (hand * i * TAU) / n;
  const last = Math.ceil((Math.log(inner / RIM) / Math.log(shrink)) * n);
  pen.clip((c) => c.arc(0, 0, RIM, 0, TAU), () => {
    pen.disc(paint.plaster, 0, 0, RIM);
    const half = 2 * Math.sin(Math.PI / n);
    const each = (draw: (i: number, low: number, high: number, h: number) => void) => {
      for (let i = -n; i < last; i++) {
        const [outer, inside] = [at((i + 0.5) / n), at((i + 0.5) / n + 1)];
        const [low, high] = below ? [outer, inside] : [inside, outer];
        ctx.save();
        ctx.translate(...polar(low, angle(i)));
        ctx.rotate(angle(i) + (below ? -Math.PI / 2 : Math.PI / 2));
        draw(i, low * half, high * half, outer - inside);
        ctx.restore();
      }
    };
    each((i, low, high, h) => niche(pen, paint, i, low, high, h));
    // The ledge winds down with the niches
    const ledge = (color: string, width: number) => pen.stroke(color, width, (c) => {
      for (let i = -n; i <= last; i += 0.5) c.lineTo(...polar(at(i / n), angle(i - 0.5)));
    });
    ledge(paint.line, 0.02);
    ledge(paint.wall, 0.011);
    each((i, low, high, h) => tenant(pen, i, Math.min((low + high) / 2, h) * 0.9, 0));
  });
}

/** The brick ring around it, fluted like a flower */
function drum(pen: Pen, paint: Paint, lobes: number, turn: number, tile: string) {
  pen.disc(withAlpha(paint.line, 0.22), 0.04, 0.06, 1.03);
  pen.form(paint.wall, (c) => {
    for (let i = 0; i < lobes; i++) {
      const [a, half] = [turn + (i / lobes) * TAU, Math.PI / lobes];
      const [x, y] = polar(0.945, a);
      c.arc(x, y, 0.945 * Math.sin(half) * 1.04, a - Math.PI * 0.52, a + Math.PI * 0.52);
    }
    c.closePath();
  }, 0.018, paint.line);
  pen.arc(paint.shade, 0.035, 0, 0, 0.945, 0, TAU);
  // Tiles set on their corners
  const count = lobes * 3;
  pen.disc(tile, 0, 0, 0.915);
  pen.form(paint.plaster, (c) => {
    for (let i = 0; i < count; i++) {
      const a = turn + (i / count) * TAU;
      const half = Math.PI / count;
      c.moveTo(...polar(0.9, a));
      c.lineTo(...polar(0.865, a + half));
      c.lineTo(...polar(0.83, a));
      c.lineTo(...polar(0.865, a - half));
      c.closePath();
    }
  }, 0);
  pen.disc(paint.line, 0, 0, RIM + 0.018);
}

function star(ctx: Ctx, points: number, outer: number, inner: number, turn = 0) {
  for (let i = 0; i < points * 2; i++) ctx.lineTo(...polar(i % 2 ? inner : outer, turn + (i / (points * 2)) * TAU));
  ctx.closePath();
}

function smallDome(pen: Pen, color: string, line: string, x: number, y: number, w: number) {
  pen.form(color, (c) => {
    c.moveTo(x - w * 0.5, y);
    c.bezierCurveTo(x - w * 0.58, y - w * 0.4, x - w * 0.2, y - w * 0.52, x, y - w * 0.74);
    c.bezierCurveTo(x + w * 0.2, y - w * 0.52, x + w * 0.58, y - w * 0.4, x + w * 0.5, y);
    c.closePath();
  }, undefined, line);
  for (const s of [-0.26, 0, 0.26]) pen.curve(lerpColor(color, line, 0.3), w * 0.03, [[x + s * w, y], [x + s * w * 1.1, y - w * 0.26], [x + s * w * 0.3, y - w * 0.56]]);
  pen.line(line, w * 0.05, [x, y - w * 0.72], [x, y - w * 0.92]);
}

// ── Three ways to look at a tower ─────────

interface Visit {
  pen: Pen;
  paint: Paint;
  n: number;
  rolls: readonly number[];
  tenant: Tenant;
  coats: readonly Coat[];
  wear: () => Wear;
  /** How many are on the wing, 0 to 1 */
  crowd: number;
}

function wings({ pen, coats, rolls: r, crowd, paint }: Visit, spots: readonly (readonly [number, number, number, number])[]) {
  spots.forEach(([x, y, size, turn], i) => {
    if (i / spots.length > crowd + 0.25) return;
    pen.disc(withAlpha(paint.line, 0.28), x + 0.03, y + 0.05, size * 0.5, size * 0.3, turn);
    pen.at(x, y, size, (p) => flyer(p, pick(coats, (r[2] + i * 0.37) % 1), i % 2 ? 1 : 0.2, i % 3 === 0 ? paint : undefined), turn, false, 0.05);
  });
}

function fromAbove(visit: Visit) {
  const { pen, paint, n, rolls: r, tenant, coats, wear, crowd } = visit;
  const turn = r[0] * TAU;
  drum(pen, paint, 16, turn, paint.tiles[0]);
  spiralWall(pen, paint, { turn, hand: r[1] < 0.5 ? 1 : -1, n, below: false }, 0.27, tenant);
  // Sun on one side of the well
  pen.clip((c) => c.arc(0, 0, RIM, 0, TAU), () => {
    pen.ctx.fillStyle = withAlpha(paint.line, 0.24);
    pen.ctx.beginPath();
    pen.ctx.arc(0, 0, RIM, Math.PI * 0.78, Math.PI * 1.72);
    pen.ctx.arc(0.1, 0.1, RIM * 0.9, Math.PI * 1.72, Math.PI * 0.78, true);
    pen.ctx.fill();
  });
  // Floor with a star, a basin and the keeper under a straw hat
  pen.ball(paint.wall, 0, 0, 0.285, 0.285, 0, 0.014);
  pen.form(paint.plaster, (c) => star(c, 8, 0.27, 0.19, turn), 0);
  pen.form(paint.tiles[1], (c) => star(c, 8, 0.2, 0.14, turn + 0.2), 0);
  pen.ball(paint.plaster, 0.07, -0.05, 0.125, 0.125, 0, 0.012);
  pen.ball(paint.water, 0.07, -0.05, 0.098, 0.098, 0, 0.008);
  pen.arc(paint.cloud, 0.008, 0.07, -0.05, 0.06, 3.6, 5);
  pen.at(0.09, -0.04, 0.12, (p) => flyer(p, coats[1], 0.5), 0.8, false, 0.05);
  const clothes = wear();
  pen.at(-0.11, 0.09, 0.15, (p) => {
    p.disc(withAlpha(paint.line, 0.3), 0.14, 0.2, 0.7, 0.4);
    p.ball(clothes.top, 0, 0, 0.62, 0.36);
    for (const s of [-1, 1]) {
      p.limb(clothes.top, [[s * 0.5, -0.02], [s * 0.56, -0.44], [s * 0.3, -0.7]], [0.17, 0.14, 0.1]);
      p.ball(clothes.skin, s * 0.28, -0.72, 0.1);
    }
    p.ball(paint.wood, 0, -0.86, 0.34, 0.28);
    for (const [x, y] of [[-0.14, -0.9], [0.02, -0.96], [0.14, -0.86], [-0.02, -0.8]]) p.ball(paint.egg, x, y, 0.1, 0.085);
    p.ball(paint.straw, 0, 0.02, 0.44, 0.42);
    p.ball(paint.straw, 0, 0.0, 0.24);
    p.arc(clothes.trim, 0.09, 0, 0, 0.25, 0, TAU);
  }, 0.5, false, 0.07);
  // Small domes stand on the rim, and somebody has to sit on them
  for (let i = 0; i < 8; i++) {
    const a = turn + ((i + 0.5) / 8) * TAU;
    const [x, y] = polar(0.945, a);
    const color = i % 2 ? paint.tiles[1] : paint.plaster;
    pen.disc(withAlpha(paint.line, 0.3), x + 0.02, y + 0.03, 0.1);
    pen.ball(color, x, y, 0.09, 0.09, 0, 0.013);
    for (let k = 0; k < 4; k++) pen.line(lerpColor(color, paint.line, 0.3), 0.007, polar(0.082, a + (k * Math.PI) / 4, x, y), polar(-0.082, a + (k * Math.PI) / 4, x, y));
    pen.disc(paint.line, x, y, 0.018);
  }
  wings(visit, [[-0.5, -0.3, 0.32, 2.2], [0.44, 0.4, 0.36, -0.9], [0.3, -0.62, 0.26, 1.1]].map(([x, y, s, t]) => {
    const [d, a] = [Math.hypot(x, y), Math.atan2(y, x) + r[3] * TAU];
    return [...polar(d, a), s, t + r[4] * 3] as const;
  }));
  if (crowd > 0.3) for (const i of [1, 4, 6]) pen.at(...polar(0.95, turn + ((i + 0.5) / 8) * TAU), 0.2, (p) => flyer(p, coats[i % coats.length], 0), turn + i, false, 0.05);
}

function fromBelow(visit: Visit) {
  const { pen, paint, n, rolls: r, tenant, wear, coats } = visit;
  const turn = r[0] * TAU;
  drum(pen, { ...paint, wall: paint.tiles[0], shade: lerpColor(paint.tiles[0], paint.line, 0.3) }, 24, turn, paint.wall);
  spiralWall(pen, paint, { turn, hand: r[1] < 0.5 ? 1 : -1, n, below: true }, 0.33, tenant);
  // The crown is a star that lets the light fall in
  const corners = 8;
  pen.clip((c) => c.arc(0, 0, RIM, 0, TAU), () => {
    for (let i = 0; i < corners; i += 1) {
      const a = turn + (i / corners) * TAU;
      pen.facet(withAlpha(paint.cloud, 0.26), polar(0.3, a - 0.1), polar(0.3, a + 0.1), polar(0.86, a + 0.1), polar(0.86, a - 0.1));
    }
  });
  pen.ball(paint.wall, 0, 0, 0.36, 0.36, 0, 0.016);
  for (let i = 0; i < 24; i++) pen.line(paint.shade, 0.012, polar(0.35, turn + (i / 24) * TAU), polar(0.27, turn + (i / 24) * TAU));
  const crown = (c: Ctx) => star(c, corners, 0.33, 0.235, turn);
  pen.form(paint.sky, crown, 0.03, paint.plaster);
  pen.clip(crown, () => {
    for (const [x, y, w] of [[-0.12, 0.08, 0.16], [0.16, -0.1, 0.12]]) for (const [dx, k] of [[-0.6, 0.6], [0, 1], [0.6, 0.66]]) pen.disc(paint.cloud, x + dx * w * 0.8, y - k * w * 0.1, w * 0.5 * k, w * 0.34 * k);
    pen.at(0.02, -0.06, 0.2, (p) => flyer(p, coats[2 % coats.length], 1), 0.6 + r[5], false, 0.05);
  });
  // Somebody looks down and counts
  const lean = turn + (Math.floor(r[6] * corners) + 0.5) * (TAU / corners);
  pen.clip((c) => c.arc(0, 0, 0.33, 0, TAU), () => pen.at(...polar(0.34, lean), 0.36, (p) => drawPerson(p, wear(), { hip: [0, 0.4], neck: [0, 0.02], hands: [[-0.3, -0.12], [0.3, -0.06]], feet: [[-0.1, 1], [0.1, 1]], face: 0, mood: 'laugh', arms: [-1, 1] }), lean - Math.PI / 2, false, 0.04));
  wings(visit, [[-0.5, 0.3, 0.36, 0.4], [0.6, 0.1, 0.27, -1.1], [0.1, -0.58, 0.32, 2.4]].map(([x, y, s, t]) => {
    const [d, a] = [Math.hypot(x, y), Math.atan2(y, x) + r[3] * TAU];
    return [...polar(d, a), s, t + r[4] * 3] as const;
  }));
}

function fromTheSide(visit: Visit) {
  const { pen, paint, n, rolls: r, tenant, wear, coats, crowd } = visit;
  const { ctx } = pen;
  const [base, top] = [1.0, -0.6];
  const side = (y: number) => mix(0.8, 0.88, (y - top) / (base - top));
  // Ground with melons
  pen.ball(paint.leaf, 0, base + 0.02, 1.06, 0.13, 0, 0.014);
  // Roof: a lantern in the middle and two turrets
  for (const [x, w, h] of [[-0.6, 0.27, 0.13], [0.6, 0.27, 0.13], [0, 0.42, 0.2]]) {
    pen.box(paint.wall, x - w * 0.46, top - h - 0.06, w * 0.92, h + 0.1, 0, 0.014);
    const doors = w > 0.3 ? 3 : 1;
    for (let i = 0; i < doors; i++) ctx.save(), ctx.translate(x + (i - (doors - 1) / 2) * w * 0.29, top - 0.02), pen.form(w > 0.3 ? paint.cloud : paint.hole, (c) => arch(c, w * 0.2, w * 0.2, h * 0.86), 0), ctx.restore();
    pen.box(paint.plaster, x - w * 0.52, top - h - 0.08, w * 1.04, 0.035, 0, 0.012);
    smallDome(pen, paint.tiles[x === 0 ? 0 : 1], paint.line, x, top - h - 0.08, w * 0.92);
  }
  // The drum with battlements and bands of brick
  pen.form(paint.wall, (c) => {
    c.moveTo(-side(base), base);
    c.lineTo(-side(top) - 0.03, top - 0.02);
    const teeth = 11;
    for (let i = 0; i < teeth; i++) {
      const [a, w] = [-0.83 + (i / teeth) * 1.66, 1.66 / teeth];
      c.lineTo(a, top - 0.07);
      c.lineTo(a + w * 0.5, top - 0.12);
      c.lineTo(a + w, top - 0.07);
    }
    c.lineTo(side(top) + 0.03, top - 0.02);
    c.lineTo(side(base), base);
    c.quadraticCurveTo(0, base + 0.14, -side(base), base);
    c.closePath();
  }, 0.018, paint.line);
  pen.poly(withAlpha(paint.line, 0.2), [[side(base) - 0.02, base + 0.01], [side(top) - 0.02, top], [side(top) - 0.2, top], [side(base) - 0.22, base + 0.05]], 0);
  const band = (y: number, h: number, color: string, mark: string) => {
    pen.poly(color, [[-side(y), y], [side(y), y], [side(y + h), y + h], [-side(y + h), y + h]], 0.01);
    pen.form(mark, (c) => {
      for (let i = 0; i < 18; i++) {
        const x = (i / 17 - 0.5) * 2 * (side(y) - 0.05);
        c.moveTo(x - 0.036, y + h / 2);
        c.lineTo(x, y + h * 0.12);
        c.lineTo(x + 0.036, y + h / 2);
        c.lineTo(x, y + h * 0.88);
        c.closePath();
      }
    }, 0);
  };
  band(top - 0.0, 0.08, paint.tiles[0], paint.plaster);
  band(base - 0.13, 0.075, paint.tiles[0], paint.plaster);
  for (let j = 0; j < 14; j++) for (const s of [-1, 1]) {
    const y = top + 0.13 + j * 0.1;
    pen.line(paint.shade, 0.009, [s * (side(y) - 0.02), y], [s * (side(y) - (j % 2 ? 0.1 : 0.07)), y + 0.006]);
  }
  // Cut open under a tall arch; the wall is as thick as its pale edge
  const [w, foot, head] = [0.69, base - 0.16, top + 0.11];
  const window = (k: number) => (c: Ctx) => {
    const [a, y] = [w - k, foot - k * 0.6];
    c.moveTo(-a, y);
    c.lineTo(-a, head + 0.44);
    c.bezierCurveTo(-a, head + 0.16, -a * 0.36, head + 0.1 + k, 0, head + k);
    c.bezierCurveTo(a * 0.36, head + 0.1 + k, a, head + 0.16, a, head + 0.44);
    c.lineTo(a, y);
    c.closePath();
  };
  pen.form(paint.tiles[1], window(0), 0.016, paint.line);
  pen.form(paint.plaster, window(0.03), 0.01, paint.line);
  pen.form(paint.hole, window(0.075), 0.014, paint.line);
  pen.clip(window(0.075), () => {
    const half = w - 0.05;
    const wide = (half * TAU) / n;
    const tall = wide * 1.12;
    const hand = r[1] < 0.5 ? 1 : -1;
    const bow = 0.1;
    const rows = Math.ceil((foot - head) / tall) + 2;
    pen.flat(paint.plaster, -half, head, half * 2, foot - head);
    const across = Math.floor(n / 4);
    const spot = (row: number, k: number): Dot => {
      const a = ((k + r[0]) / n) * TAU;
      return [half * Math.sin(a), foot + bow * 0.4 - row * tall - bow * Math.cos(a) + hand * (k / n) * tall];
    };
    for (let row = 0; row < rows; row++) {
      const each = (draw: (index: number, flat: number) => void) => {
        for (let k = -across - 1; k <= across + 1; k++) {
          const a = ((k + r[0]) / n) * TAU;
          if (Math.abs(a) > 1.42) continue;
          ctx.save();
          ctx.translate(...spot(row, k));
          ctx.transform(1, Math.sin(a) * 0.16 + (hand * tall) / (half * TAU), 0, 1, 0, 0);
          draw(k - hand * row * n, Math.cos(a));
          ctx.restore();
        }
      };
      each((index, flat) => niche(pen, paint, index, wide * flat, wide * flat, tall));
      for (const [color, width] of [[paint.line, 0.02], [paint.wall, 0.011]] as const) pen.stroke(color, width, (c) => {
        for (let k = -across - 1; k <= across + 1; k += 0.5) c.lineTo(...spot(row, k));
      });
      each((index, flat) => tenant(pen, index, wide * 0.86, 1 - flat));
    }
    // Light from the crown
    for (const [x, d] of [[-0.12, -0.42], [0.12, 0.46]]) pen.facet(withAlpha(paint.cloud, 0.22), [x - 0.05, head - 0.05], [x + 0.05, head - 0.05], [x + d + 0.13, foot], [x + d - 0.13, foot]);
    for (const s of [-1, 1]) pen.facet(withAlpha(paint.line, 0.26), [s * half, head], [s * (half - 0.12), head], [s * (half - 0.12), foot], [s * half, foot]);
    // Floor with a heap of grain
    const floor = foot - 0.06;
    pen.ball(paint.wall, 0, floor + 0.05, half * 1.02, 0.12, 0, 0.012);
    pen.disc(withAlpha(paint.cloud, 0.35), 0.0, floor + 0.04, 0.3, 0.05);

    // The winding stair and the keeper
    const reach = 0.23;
    const steps = 22;
    const rise = (floor - head - 0.36) / steps;
    const tread = (i: number) => {
      const a = (i + 0.5) * 0.52 + r[2] * 6;
      const [x, face] = [reach * Math.cos(a), Math.sin(a)];
      const y = floor + 0.02 - i * rise + face * 0.02;
      const half = 0.05 * Math.abs(face);
      const [left, right] = [Math.min(0, x) - half, Math.max(0, x) + half];
      const color = lerpColor(paint.tiles[0], face > 0 ? paint.cloud : paint.line, face > 0 ? 0.42 : 0.2);
      pen.box(lerpColor(color, paint.line, 0.4), left, y, right - left, 0.034, 0, 0.01);
      pen.flat(color, left, y - 0.002, right - left, 0.018);
      return [x, y, face] as const;
    };
    const facing = Array.from({ length: steps }, (_, i) => Math.sin((i + 0.5) * 0.52 + r[2] * 6));
    facing.forEach((f, i) => f <= 0 && tread(i));
    pen.box(paint.wood, -0.024, head + 0.3, 0.048, floor - head - 0.28, 0, 0.012);
    pen.ball(paint.brass, 0, head + 0.29, 0.04, 0.04, 0, 0.012);
    const places: (readonly [number, number, number])[] = [];
    facing.forEach((f, i) => f > 0 && places.push(tread(i)));
    const [kx, ky] = places.filter(([, y]) => y < floor - 0.3 && y > head + 0.55)[Math.floor(r[3] * 2)] ?? places[places.length - 1];
    pen.at(kx, ky, 0.42, (p) => {
      drawPerson(p, wear(), { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.56], [0.26, -0.54]], feet: [[-0.09, 0.03], [0.12, -0.04]], face: 1, mood: 'smile', arms: [1, 1] });
      p.form(paint.wood, (c) => c.arc(0.3, -0.62, 0.19, 0, Math.PI), 0.02);
      for (const [x, y] of [[0.18, -0.66], [0.3, -0.7], [0.42, -0.65]]) p.ball(paint.egg, x, y, 0.07, 0.08);
      p.box(paint.straw, 0.09, -0.64, 0.42, 0.045, 0.02);
    }, 0, kx > 0, 0.04);
    // On the floor: dinner
    pen.blob(paint.straw, [[-0.52, floor + 0.07], [-0.42, floor - 0.02], [-0.32, floor + 0.07]], 0.01);
    [[-0.24, 0.09, 1], [0.34, 0.08, 1], [0.5, 0.03, 0.9]].forEach(([x, dy, s], i) => pen.at(x, floor + dy, 0.16 * s, (p) => BIRDS[[1, 5, 1][i]](p, coats[(i + 1) % coats.length], paint), 0, x < 0, 0.05));
    wings(visit, [[-0.43, head + 0.5, 0.25, 0.7 + r[4]], [0.45, head + 0.94, 0.27, -0.9 - r[4]]]);
  });
  // On the roof and in the melon field
  const seats: Dot[] = [[-0.34, top - 0.11], [0.34, top - 0.11], [-0.78, top - 0.1], [0.77, top - 0.1]];
  seats.forEach(([x, y], i) => {
    if (i / 4 < crowd) pen.at(x, y, 0.17, (p) => BIRDS[[5, 6, 1, 11][i]](p, coats[(i + 2) % coats.length], paint), 0, i % 2 === 1, 0.05);
  });
  for (const [x, y, s] of [[-0.94, 0.02, 0.07], [-0.8, 0.07, 0.085], [0.84, 0.06, 0.09], [0.97, 0.01, 0.065]]) {
    pen.ball(lerpColor(paint.leaf, paint.straw, 0.5), x, base + y, s, s * 0.8, 0, 0.012);
    for (const k of [-0.45, 0, 0.45]) pen.curve(lerpColor(paint.leaf, paint.line, 0.3), 0.01, [[x + k * s, base + y - s * 0.68], [x + k * s * 1.4, base + y], [x + k * s, base + y + s * 0.68]]);
  }
}

const VIEWS = [fromTheSide, fromAbove, fromBelow] as const;

// scheme-mode: semantic — bg tints the ground, foregrounds give brick, glaze, cloth and the coats of the pigeons
export const pigeonTowerSpirals: PatternGenerator = {
  name: 'pigeon-tower-spirals',
  displayName: 'Pigeon Tower Spirals',
  description:
    'Round pigeon towers, cut open and seen from the side, from above and from below: spirals of nesting niches, pigeons that arrive, quarrel, dance and warm their eggs, a keeper with a basket on the winding stair, and small domes on the roof.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towerSize = getParam(options, paramDefs, 'towerSize');
    const niches = getParam(options, paramDefs, 'niches');
    const pigeons = getParam(options, paramDefs, 'pigeons');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 64);
    const [slideX, slideY, firstView, firstTone, birdStep] = rolls(forkRand(rand), 5);
    const towerAt = forkPlaces(rand);
    const tenantAt = forkPlaces(rand);
    const clothesAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const stride = pick([1, 5, 7, 11], birdStep);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.2, 2.3];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.9];

    const line = lerpColor(ink, single ? brights[0] : near(look, 20, 0.22), 0.14);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const ground = single ? toned(look, brights[0], night ? 0.2 : 0.8) : lerpColor(vivid(look, 172, night ? 17 : 74), bg, night ? 0.35 : 0.42);
    const paintOf = (k: number): Paint => {
      const [hue, a, b] = ([[18, 176, 44], [44, 205, 12], [340, 160, 44], [30, 230, 150]] as const)[wrap(k, 4)];
      const wall = lerpColor(color(hue, night ? 0.56 : 0.66), color(42, night ? 0.56 : 0.7), 0.3);
      return {
        line,
        wall,
        shade: lerpColor(wall, line, 0.35),
        plaster: single ? toned(look, brights[0], night ? 0.74 : 0.9) : lerpColor(color(42, 0.88), pale, night ? 0.3 : 0.55),
        hole: single ? toned(look, brights[0], 0.14) : lerpColor(line, color(hue, 0.24), 0.45),
        tiles: single ? [toned(look, brights[0], 0.42), toned(look, brights[0], 0.6)] : [vivid(look, a, night ? 46 : 42), color(b, night ? 0.66 : 0.62)],
        sky: single ? toned(look, brights[0], 0.8) : vivid(look, 205, night ? 60 : 72),
        cloud: pale,
        water: single ? toned(look, brights[0], 0.5) : vivid(look, 195, 52),
        brass: color(42, 0.7),
        straw: color(48, 0.78),
        leaf: single ? toned(look, brights[0], 0.4) : vivid(look, 130, night ? 34 : 40),
        wood: color(26, 0.4),
        egg: lerpColor(pale, color(30, 0.8), 0.14),
      };
    };
    const eye = line;
    const beak = single ? toned(look, brights[0], 0.55) : color(12, 0.6);
    const gleam = (hue: number) => (single ? toned(look, brights[0], 0.4) : vivid(look, hue, 44));
    const slate = single ? toned(look, brights[0], 0.6) : lerpColor(vivid(look, 212, 58), lerpColor(ink, pale, 0.6), 0.55);
    const coats: Coat[] = [
      { body: lerpColor(slate, pale, 0.3), wing: slate, bar: lerpColor(slate, ink, 0.6), neck: gleam(165), beak, eye },
      { body: pale, wing: lerpColor(pale, slate, 0.22), bar: lerpColor(pale, slate, 0.7), neck: lerpColor(pale, color(330, 0.7), 0.3), beak, eye },
      { body: lerpColor(color(18, 0.6), pale, 0.42), wing: color(18, 0.6), bar: color(18, 0.4), neck: lerpColor(color(18, 0.5), pale, 0.1), beak: color(44, 0.7), eye },
      { body: lerpColor(slate, pale, 0.55), wing: lerpColor(slate, ink, 0.24), bar: pale, neck: gleam(290), beak, eye },
      { body: lerpColor(color(44, 0.74), pale, 0.4), wing: color(40, 0.62), bar: pale, neck: gleam(175), beak, eye },
    ];

    // Ground: a net of stars, tone on tone
    const net = lerpColor(ground, night ? pale : line, night ? 0.09 : 0.1);
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const mesh = across / 4;
    for (let j = Math.floor((-halfY - offY) / mesh) - 1; j * mesh + offY < halfY + mesh; j++) {
      for (let i = Math.floor((-halfX - offX) / mesh) - 1; i * mesh + offX < halfX + mesh; i++) {
        const [x, y] = [offX + i * mesh, offY + j * mesh];
        pen.stroke(net, 0.014, (c) => {
          for (let k = 0; k < 16; k++) c.lineTo(...polar(k % 2 ? mesh * 0.3 : mesh * 0.42, (k / 16) * TAU, x, y));
          c.closePath();
          for (let k = 0; k < 4; k++) {
            c.moveTo(...polar(mesh * 0.42, (k / 4) * TAU, x, y));
            c.lineTo(...polar(mesh * 0.5, (k / 4) * TAU, x, y));
          }
        });
        pen.form(net, (c) => star(c, 4, mesh * 0.16, mesh * 0.08, Math.PI / 4), 0);
        pen.at(x + mesh / 2, y + mesh / 2, mesh, (p) => p.form(net, (c) => star(c, 4, 0.15, 0.07), 0));
      }
    }

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const own = rolls(towerAt(row, col), 9);
        const [x, y] = [shift + col * across, offY + row * down];
        const paint = paintOf(col + row * 2 + Math.floor(firstTone * 4));
        // Between the towers somebody is always on the way
        const sky = rolls(skyAt(row, col), 6);
        [[1.1, -0.55 + sky[0] * 0.3, sky[1]], [1.1, 0.5 + sky[2] * 0.3, sky[3]]].forEach(([dx, dy, roll], i) => {
          if (i === 0 || roll < pigeons + 0.2) pen.at(x + dx, y + dy - 0.12, 0.3, (p) => flyer(p, pick(coats, (roll * 7) % 1), i, roll < 0.4 ? paint : undefined), (sky[4 + i] - 0.5) * 3, false, 0.045);
        });
        const tenant: Tenant = (p, index, s, slant) => {
          const [here, kind, coat, flip] = rolls(tenantAt(row, col, index), 4);
          if (here > pigeons * 0.86 || slant > 0.55) return;
          if (p.pixel * s < 7) {
            p.disc(pick(coats, coat).body, 0, -s * 0.4, s * 0.4, s * 0.36);
            return;
          }
          p.at(0, -s * 0.06, s * (1 - slant * 0.4), (b) => BIRDS[wrap(Math.floor(kind * BIRDS.length) * stride + index, BIRDS.length)](b, pick(coats, coat), paint), 0, flip < 0.5, 0.05);
        };
        pen.at(x, y + (wrap(col + row, 3) === Math.floor(firstView * 3) ? 0.06 : 0), towerSize, (p) => {
          VIEWS[wrap(col + row - Math.floor(firstView * 3), 3)]({
            pen: p,
            paint,
            n: niches,
            rolls: own,
            tenant,
            coats,
            crowd: pigeons,
            wear: () => ({ ...wearOf(look, clothesAt(row, col), paint.plaster, single ? brights : brights.map((tone) => toned(look, tone, night ? 0.6 : 0.5))), hat: 'straw', hatColor: paint.straw, cloth: 1 }),
          });
        });
      }
    }
    ctx.restore();
  },
};
