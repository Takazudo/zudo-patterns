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
  { type: 'slider', key: 'wellSize', label: 'Well Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stairs', label: 'Stairs', min: 3, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── A well is a funnel of terraces, seen from above at a slant ─────────

const SLANT = 0.74;
const RISE = 0.56;
const SHRINK = 0.8;

interface Well {
  round: boolean;
  /** Half of its width and half of its length at the rim */
  rx: number;
  rz: number;
  levels: number;
  /** Flights of stairs on the wide side */
  cells: number;
}

/** A place on the stairs: `u` runs along a side from 0 to 1, `level` counts the terraces downwards. */
function place({ round, rx, rz }: Well, side: number, u: number, level: number): Dot {
  const f = SHRINK ** level;
  const deepness = (1 - f) * 0.95 * Math.min(rx, rz);
  let x: number;
  let z: number;
  if (round) {
    const a = (side + u) * (Math.PI / 2) - Math.PI * 0.75;
    [x, z] = [Math.cos(a) * rx, -Math.sin(a) * rz];
  } else [x, z] = side === 0 ? [mix(-rx, rx, u), rz] : side === 1 ? [rx, mix(rz, -rz, u)] : side === 2 ? [mix(rx, -rx, u), -rz] : [-rx, mix(-rz, rz, u)];
  return [x * f, -z * f * SLANT + deepness * RISE];
}

interface Stone {
  /** Terraces, lit flights, flights in shade, the walls below them */
  floor: string;
  lit: string;
  dim: string;
  wall: string;
  line: string;
  sand: string;
}

const outlineOf = (well: Well, level: number): Dot[] => Array.from({ length: well.round ? 40 : 4 }, (_, i) => (well.round ? place(well, Math.floor(i / 10), (i % 10) / 10, level) : place(well, i, 0, level)));

function drawStairs(pen: Pen, well: Well, stone: Stone, fine: boolean) {
  const { ctx, pixel } = pen;
  const { levels, round, rx, rz } = well;
  const poly = (points: readonly Dot[]) => {
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  };
  pen.form(stone.sand, (c) => {
    const rim = outlineOf({ ...well, rx: rx + 0.07, rz: rz + 0.07 }, 0);
    for (const point of rim) c.lineTo(...point);
    c.closePath();
  }, 0.014, stone.line);
  // Light comes from the upper left: the right side is bright, the left one in shade
  const shade = [0.04, 0, 0.16, 0.34];
  for (let side = 0; side < 4; side++) {
    const count = round ? Math.max(3, Math.round(well.cells * 0.9)) : Math.max(2, Math.round((side % 2 ? rz / rx : 1) * well.cells));
    const at = (u: number, level: number) => place(well, side, u, level);
    const dark = (color: string, more = 0) => lerpColor(color, stone.line, shade[side] + more);
    ctx.save();
    if (!round) {
      ctx.beginPath();
      poly([at(0, 0), at(1, 0), at(1, levels), at(0, levels)]);
      ctx.clip();
    }
    for (let level = 0; level < levels; level++) {
      const depth = (level / levels) * 0.2;
      const start = level % 2 ? -0.5 : 0;
      const cells = Array.from({ length: count + (level % 2 && !round ? 1 : 0) }, (_, i) => i + start);
      const layer = (color: string, trace: (k: number) => void) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const k of cells) trace(k);
        ctx.fill();
      };
      layer(dark(stone.floor, depth), (k) => poly([at(k / count - 0.002, level), at((k + 1) / count + 0.002, level), at((k + 1) / count + 0.002, level + 1.01), at(k / count - 0.002, level + 1.01)]));
      const inner = 0.44;
      const apex = (k: number, v: number) => at((k + 0.5) / count, level + v);
      const foot = (k: number, s: number) => at((k + 0.5 + s * 0.5) / count, level + 0.96);
      layer(dark(stone.wall, depth), (k) => poly([apex(k, inner), foot(k, -(1 - inner)), foot(k, 1 - inner)]));
      layer(dark(stone.lit, depth), (k) => poly([apex(k, 0.04), foot(k, -0.98), foot(k, -(1 - inner)), apex(k, inner)]));
      layer(dark(stone.dim, depth), (k) => poly([apex(k, 0.04), foot(k, 0.98), foot(k, 1 - inner), apex(k, inner)]));
      // Treads
      if (pixel * rx > 42) {
        const steps = pixel * rx > 150 ? 6 : 4;
        ctx.strokeStyle = dark(lerpColor(stone.dim, stone.line, 0.5), depth);
        ctx.lineWidth = Math.max(0.006, 0.55 / pixel);
        ctx.beginPath();
        for (const k of cells) for (let i = 1; i < steps; i++) {
          const v = i / steps;
          const out = 0.98 * v;
          const back = Math.max(0, (v * 0.92 + 0.04 - inner) / (0.96 - inner)) * (1 - inner);
          for (const s of [-1, 1]) {
            ctx.moveTo(...at((k + 0.5 + s * out * 0.5) / count, level + 0.04 + v * 0.92));
            ctx.lineTo(...at((k + 0.5 + s * back * 0.5) / count, level + 0.04 + v * 0.92));
          }
        }
        ctx.stroke();
      }
      // The edge of a terrace, and now and then a small niche with a lamp
      pen.stroke(dark(stone.lit, depth - 0.05), 0.012, (c) => {
        for (let i = 0; i <= 8; i++) c.lineTo(...at(i / 8, level + 1));
      });
      if (fine && level < 3 && side === 0) for (const k of cells) {
        const [x, y] = apex(k, 0.86);
        const w = 0.028 * SHRINK ** level;
        pen.form(lerpColor(stone.wall, stone.line, 0.6), (c) => {
          c.moveTo(x - w, y);
          c.lineTo(x - w, y - w * 1.6);
          c.quadraticCurveTo(x, y - w * 3.4, x + w, y - w * 1.6);
          c.lineTo(x + w, y);
          c.closePath();
        }, 0);
      }
    }
    ctx.restore();
  }
  if (!round) for (let i = 0; i < 4; i++) pen.line(lerpColor(stone.dim, stone.line, 0.35), 0.01, place(well, i, 0, 0), place(well, i, 0, levels));
}

// ── Pavilions ─────────

/** A dome with a tip, one unit wide */
function dome(pen: Pen, color: string, line: string, x: number, y: number, w: number) {
  pen.form(color, (c) => {
    c.moveTo(x - w * 0.5, y);
    c.bezierCurveTo(x - w * 0.62, y - w * 0.42, x - w * 0.2, y - w * 0.52, x, y - w * 0.72);
    c.bezierCurveTo(x + w * 0.2, y - w * 0.52, x + w * 0.62, y - w * 0.42, x + w * 0.5, y);
    c.closePath();
  }, undefined, line);
  for (const s of [-0.28, 0, 0.28]) pen.curve(lerpColor(color, line, 0.3), w * 0.03, [[x + s * w, y], [x + s * w * 1.1, y - w * 0.26], [x + s * w * 0.3, y - w * 0.56]]);
  pen.line(line, w * 0.05, [x, y - w * 0.7], [x, y - w * 0.94]);
  pen.disc(line, x, y - w * 0.86, w * 0.06);
}

/** An open hall on carved pillars, `w` wide, standing on y = 0 */
function pavilion(pen: Pen, stone: Stone, roof: string, accent: string, w: number, arches: number) {
  const h = 0.32;
  pen.box(stone.sand, -w / 2 - 0.04, -0.05, w + 0.08, 0.07, 0.008, 0.011);
  pen.flat(lerpColor(stone.wall, stone.line, 0.55), -w / 2, -h, w, h - 0.05);
  const step = w / arches;
  for (let i = 0; i < arches; i++) {
    const x = -w / 2 + (i + 0.5) * step;
    if (i % 2) pen.facet(accent, [x - step * 0.34, -h], [x + step * 0.34, -h], [x + step * 0.1, -h * 0.55], [x + step * 0.3, -0.05], [x - step * 0.3, -0.05], [x - step * 0.12, -h * 0.55]);
    // A cusped arch between two pillars
    pen.form(stone.lit, (c) => {
      c.rect(x - step / 2, -h - 0.05, step, 0.13);
      c.moveTo(x + step * 0.36, -h + 0.09);
      c.quadraticCurveTo(x + step * 0.36, -h + 0.02, x + step * 0.2, -h + 0.03);
      c.quadraticCurveTo(x + step * 0.14, -h - 0.03, x, -h - 0.03);
      c.quadraticCurveTo(x - step * 0.14, -h - 0.03, x - step * 0.2, -h + 0.03);
      c.quadraticCurveTo(x - step * 0.36, -h + 0.02, x - step * 0.36, -h + 0.09);
      c.closePath();
    }, 0);
  }
  for (let i = 0; i <= arches; i++) {
    const x = -w / 2 + i * step;
    pen.box(stone.lit, x - 0.018, -h, 0.036, h - 0.05, 0, 0.009);
    pen.flat(stone.dim, x - 0.026, -h * 0.62, 0.052, 0.02);
    pen.flat(stone.dim, x - 0.026, -0.09, 0.052, 0.035);
    pen.flat(stone.dim, x - 0.03, -h + 0.04, 0.06, 0.02);
  }
  pen.poly(stone.floor, [[-w / 2 - 0.08, -h - 0.03], [w / 2 + 0.08, -h - 0.03], [w / 2 + 0.03, -h - 0.09], [-w / 2 - 0.03, -h - 0.09]], 0.011);
  for (let i = 0; i < arches * 3; i++) pen.disc(stone.wall, -w / 2 + (i + 0.5) * (step / 3), -h - 0.058, 0.009);
  for (const [x, size] of arches > 3 ? [[-w * 0.34, 0.17], [w * 0.34, 0.17], [0, 0.27]] as const : [[0, 0.24]] as const) {
    pen.box(stone.lit, x - size * 0.46, -h - 0.13, size * 0.92, 0.045, 0, 0.009);
    dome(pen, roof, stone.line, x, -h - 0.125, size);
  }
}

// ── Visitors, one unit tall ─────────

interface Crowd {
  pen: Pen;
  look: Look;
  line: string;
  brass: string;
  water: string;
  parrot: string;
  tones: readonly string[];
  behind: string;
  own: Rand;
}

const dress = ({ look, behind, tones, own }: Crowd, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, own, behind, tones), cloth: 0, ...change });

function pot(pen: Pen, brass: string, line: string, x: number, y: number, s: number) {
  pen.at(x, y, s, (p) => {
    p.blob(brass, [[-0.26, -0.86], [-0.2, -0.66], [-0.5, -0.4], [-0.4, -0.08], [0, 0.02], [0.4, -0.08], [0.5, -0.4], [0.2, -0.66], [0.26, -0.86]]);
    p.ball(lerpColor(brass, line, 0.4), 0, -0.86, 0.28, 0.08);
    p.curve(lerpColor(brass, p.look.pale, 0.65), 0.08, [[-0.3, -0.42], [-0.26, -0.24], [-0.12, -0.12]]);
    p.curve(lerpColor(brass, line, 0.35), 0.05, [[-0.44, -0.3], [0, -0.2], [0.44, -0.3]]);
  }, 0, false, 0.1);
}

type Visitor = (crowd: Crowd) => void;

const STAND: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.17, -0.42], [0.18, -0.42]], feet: [[-0.08, 0], [0.08, 0]] };
const STRIDE: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.2, -0.5], [0.22, -0.52]], feet: [[-0.2, 0], [0.17, -0.02]] };

const VISITORS: readonly Visitor[] = [
  (c) => { // Carries two pots on the head
    const wear = dress(c, { hat: 'veil', legs: 'skirt', style: 0, sleeve: 0.45 });
    drawPerson(c.pen, wear, { ...STRIDE, hands: [[-0.17, -0.42], [0.1, -1.06]], arms: [1, 1] });
    pot(c.pen, c.brass, c.line, 0.04, -1.08, 0.3);
    pot(c.pen, lerpColor(c.brass, c.line, 0.12), c.line, 0.05, -1.33, 0.22);
  },
  (c) => { // A pot on the hip
    const wear = dress(c, { hat: 'veil', legs: 'skirt', style: 3 });
    drawPerson(c.pen, wear, { ...STRIDE, hands: [[-0.18, -0.42], [0.24, -0.56]] });
    pot(c.pen, c.brass, c.line, 0.22, -0.42, 0.34);
  },
  (c) => { // Two friends who have put the pots down
    const [a, b] = [dress(c, { hat: 'scarf', legs: 'skirt' }), dress(c, { legs: 'skirt', style: 5, hat: 'none' })];
    drawPerson(c.pen, a, { ...STAND, hip: [-0.24, -0.46], neck: [-0.22, -0.78], hands: [[-0.36, -0.44], [0.0, -0.72]], feet: [[-0.32, 0], [-0.16, 0]], face: 1, mood: 'laugh' });
    drawPerson(c.pen, b, { ...STAND, hip: [0.26, -0.46], neck: [0.24, -0.78], hands: [[0.4, -0.44], [0.12, -0.96]], feet: [[0.34, 0], [0.18, 0]], face: -1, mood: 'smile', arms: [1, -1] });
    pot(c.pen, c.brass, c.line, -0.52, 0.02, 0.32);
    pot(c.pen, c.brass, c.line, 0.56, 0.02, 0.26);
  },
  (c) => { // A lost goat
    goat(c.pen, c.look.pale, lerpColor(c.look.pale, near(c.look, 24, 0.4), 0.8), c.line, c.tones[0]);
  },
  (c) => { // And the one who has lost it
    const wear = dress(c, { hat: 'turban', legs: 'trousers', style: 6 });
    drawPerson(c.pen, wear, { ...STAND, hands: [[-0.16, -0.98], [0.16, -0.98]], arms: [-1, 1], face: 0, mood: 'open' });
  },
  (c) => { // Asleep on a warm step
    const wear = dress(c, { hat: 'turban', legs: 'trousers', style: 6 });
    drawPerson(c.pen, wear, { hip: [0.1, -0.09], neck: [-0.22, -0.13], hands: [[-0.1, -0.2], [-0.02, -0.18]], feet: [[0.54, -0.04], [0.5, -0.03]], face: 0, mood: 'sleep', legs: [-1, -1], nod: 0.9 });
  },
  (c) => { // Plays a long-necked lute
    const wear = dress(c, { hat: 'turban', legs: 'trousers', style: 7 });
    const wood = near(c.look, 26, 0.46);
    drawPerson(c.pen, wear, { hip: [0, -0.14], neck: [0.0, -0.47], hands: [[0.26, -0.5], [-0.12, -0.24]], feet: [[0.24, -0.03], [-0.24, -0.03]], face: 0, mood: 'shut', legs: [1, -1], arms: [-1, 1] }, {
      chest: (p) => {
        p.line(wood, 0.04, [-0.14, 0.24], [0.42, -0.14]);
        p.ball(wood, -0.14, 0.24, 0.12, 0.1, -0.6);
        for (const t of [0.2, 0.3]) p.line(c.line, 0.012, [t, -0.02 - t * 0.02], [t + 0.02, 0.05 - t * 0.02]);
      },
    });
    for (const [x, y] of [[0.44, -0.9], [0.6, -1.06]]) {
      c.pen.disc(c.line, x, y, 0.036, 0.028, -0.4);
      c.pen.line(c.line, 0.014, [x + 0.032, y], [x + 0.032, y - 0.13], [x + 0.08, y - 0.1]);
    }
  },
  (c) => { // Washes long cloth and lets it dry on the stairs
    const wear = dress(c, { hat: 'scarf', legs: 'skirt' });
    const cloth = pick(c.tones, 0.6);
    c.pen.poly(cloth, [[0.2, -0.24], [0.62, -0.2], [0.76, 0.34], [0.3, 0.32]], 0.02);
    for (const t of [0.24, 0.62]) c.pen.line(c.look.pale, 0.03, [mix(0.21, 0.31, t), mix(-0.24, 0.32, t)], [mix(0.62, 0.75, t), mix(-0.2, 0.34, t)]);
    drawPerson(c.pen, wear, { hip: [-0.12, -0.34], neck: [0.1, -0.58], hands: [[0.26, -0.24], [0.34, -0.22]], feet: [[-0.2, 0], [0.0, 0]], face: 1, mood: 'smile' });
  },
  (c) => { // Counts the steps and has just lost the number
    const wear = dress(c, { hat: 'none', style: 6, hair: lerpColor(c.look.ink, c.look.pale, 0.8), legs: 'trousers' });
    drawPerson(c.pen, wear, { ...STAND, neck: [0.06, -0.75], hands: [[-0.12, -1.0], [0.24, -0.5]], arms: [-1, 1], face: 1, mood: 'open' }, { held: [null, (p) => p.limb(near(c.look, 28, 0.42), [[0, -0.06], [0.03, 0.5]], [0.016, 0.012])] });
    for (let i = 0; i < 3; i++) c.pen.disc(c.line, -0.24 - i * 0.1, -1.22 - i * 0.05, 0.022);
  },
  (c) => { // Up again, two steps at a time
    const wear = dress(c, { child: true, legs: 'shorts', hat: 'none', style: 0 });
    c.pen.at(0, 0, 0.82, (p) => drawPerson(p, wear, { hip: [0, -0.48], neck: [0.1, -0.78], hands: [[-0.2, -0.7], [0.3, -0.76]], feet: [[-0.26, -0.02], [0.2, -0.2]], face: 1, mood: 'laugh', arms: [-1, 1] }));
  },
  (c) => { // Paints the well and needs more paper
    const wear = dress(c, { hat: 'straw', legs: 'skirt', style: 1 });
    const wood = near(c.look, 28, 0.44);
    for (const x of [0.24, 0.42, 0.6]) c.pen.line(wood, 0.022, [0.42, -0.86], [x, 0.02]);
    c.pen.box(c.look.pale, 0.2, -0.78, 0.44, 0.42, 0, 0.02);
    for (let i = 0; i < 3; i++) c.pen.line(pick(c.tones, i / 3), 0.034, [0.26, -0.44 - i * 0.1], [0.36, -0.54 - i * 0.1], [0.46, -0.44 - i * 0.1], [0.58, -0.54 - i * 0.08]);
    drawPerson(c.pen, wear, { ...STAND, hip: [-0.12, -0.46], neck: [-0.1, -0.78], hands: [[-0.26, -0.5], [0.18, -0.62]], feet: [[-0.2, 0], [-0.04, 0]], face: 1 });
  },
  (c) => { // Tea, high from the kettle
    const wear = dress(c, { hat: 'cap', legs: 'trousers', style: 0 });
    drawPerson(c.pen, wear, { ...STAND, hands: [[0.28, -0.4], [0.14, -1.0]], arms: [1, 1], face: 1, mood: 'shut' });
    c.pen.curve(near(c.look, 22, 0.4), 0.022, [[0.27, -1.0], [0.31, -0.8], [0.3, -0.46]]);
    c.pen.ball(c.brass, 0.14, -1.06, 0.1, 0.09);
    c.pen.limb(c.brass, [[0.2, -1.04], [0.28, -1.08]], [0.03, 0.016]);
    c.pen.poly(c.look.pale, [[0.24, -0.48], [0.36, -0.48], [0.34, -0.36], [0.26, -0.36]], 0.014);
  },
  (c) => { // Seeds for the parrots
    const wear = dress(c, { hat: 'none', style: 5, legs: 'skirt', child: true });
    c.pen.at(0, 0, 0.86, (p) => drawPerson(p, wear, { ...STAND, hands: [[-0.36, -0.72], [0.36, -0.72]], arms: [-1, 1], face: 0, mood: 'smile' }));
    parrot(c.pen, -0.32, -0.66, 0.2, c.parrot, c.tones[0], c.line, false);
    parrot(c.pen, 0.32, -0.66, 0.2, c.parrot, c.tones[0], c.line, true);
    parrot(c.pen, 0.02, -0.94, 0.18, c.parrot, c.tones[0], c.line, true);
  },
  (c) => { // Two over a board game
    const [a, b] = [dress(c, { child: true, legs: 'shorts', hat: 'none' }), dress(c, { child: true, legs: 'trousers', hat: 'none', style: 3 })];
    c.pen.poly(c.look.pale, [[-0.16, -0.05], [0.16, -0.05], [0.22, 0.06], [-0.22, 0.06]], 0.016);
    for (const [x, y, k] of [[-0.08, -0.01, 0], [0.06, 0.02, 1], [0.1, -0.02, 0]]) c.pen.disc(pick(c.tones, k * 0.6), x, y, 0.025, 0.018);
    c.pen.at(-0.38, 0, 0.8, (p) => drawPerson(p, a, { hip: [0, -0.14], neck: [0.06, -0.46], hands: [[0.24, -0.28], [0.3, -0.16]], feet: [[0.24, 0], [0.14, 0.03]], face: 1, mood: 'smile' }));
    c.pen.at(0.38, 0, 0.8, (p) => drawPerson(p, b, { hip: [0, -0.14], neck: [-0.06, -0.46], hands: [[-0.14, -0.4], [-0.02, -0.62]], feet: [[-0.24, 0], [-0.14, 0.03]], face: -1, mood: 'open', arms: [1, -1] }));
  },
  (c) => { // A guest with a sun hat takes it all in
    const wear = dress(c, { hat: 'straw', legs: 'shorts', style: 7 });
    drawPerson(c.pen, wear, { ...STAND, hands: [[0.12, -0.86], [0.2, -0.86]], arms: [1, 1], face: 1, mood: 'open' }, { back: (p) => p.box(wear.trim, -0.2, 0.03, 0.16, 0.24, 0.05) });
    c.pen.box(c.line, 0.12, -0.95, 0.15, 0.1, 0.02, 0.012);
    c.pen.disc(lerpColor(c.water, c.look.pale, 0.4), 0.25, -0.9, 0.032);
  },
  (c) => peacock(c.pen, vivid(c.look, 205, 44), vivid(c.look, 160, 40), c.brass, c.line),
];

function goat(pen: Pen, coat: string, patch: string, line: string, collar: string) {
  for (const [x, dx] of [[-0.2, -0.04], [0.2, 0.05]]) pen.limb(lerpColor(coat, line, 0.25), [[x + 0.06, -0.3], [x + 0.06 + dx, 0]], [0.045, 0.03]);
  pen.blob(coat, [[-0.36, -0.44], [-0.3, -0.56], [0.1, -0.54], [0.32, -0.62], [0.38, -0.4], [0.2, -0.26], [-0.26, -0.26]]);
  pen.disc(patch, -0.14, -0.44, 0.13, 0.09);
  for (const [x, dx] of [[-0.24, 0.02], [0.2, -0.02]]) pen.limb(coat, [[x, -0.32], [x + dx, 0]], [0.05, 0.032]);
  pen.limb(coat, [[-0.34, -0.5], [-0.44, -0.6]], [0.04, 0.02]);
  pen.limb(coat, [[0.28, -0.48], [0.42, -0.72]], [0.1, 0.08]);
  pen.line(collar, 0.045, [0.28, -0.62], [0.42, -0.56]);
  for (const x of [0.4, 0.46]) pen.curve(line, 0.035, [[x, -0.84], [x - 0.05, -0.98], [x - 0.16, -1.02]]);
  pen.blob(coat, [[0.34, -0.8], [0.46, -0.88], [0.62, -0.78], [0.7, -0.68], [0.62, -0.62], [0.42, -0.66]]);
  pen.blob(patch, [[0.36, -0.78], [0.2, -0.76], [0.18, -0.68], [0.36, -0.7]]);
  pen.disc(line, 0.5, -0.78, 0.022);
  pen.poly(coat, [[0.52, -0.62], [0.6, -0.62], [0.56, -0.5]], 0.014);
}

function parrot(pen: Pen, x: number, y: number, s: number, green: string, red: string, line: string, flip: boolean) {
  pen.at(x, y, s, (p) => {
    p.poly(green, [[-0.1, 0.1], [-0.36, 0.86], [-0.12, 0.8], [0.14, 0.1]]);
    p.blob(green, [[-0.24, -0.3], [0, -0.62], [0.28, -0.5], [0.24, 0.0], [0, 0.3], [-0.22, 0.12]]);
    p.blob(lerpColor(green, line, 0.25), [[-0.22, -0.24], [0.02, -0.26], [0.04, 0.2], [-0.2, 0.42]]);
    p.ball(green, 0.14, -0.62, 0.25, 0.23);
    p.blob(red, [[0.32, -0.74], [0.54, -0.62], [0.42, -0.42], [0.32, -0.52]]);
    p.disc(line, 0.18, -0.66, 0.05);
  }, 0, flip, 0.08);
}

/** Wings up or down, over the well */
function flyingParrot(pen: Pen, x: number, y: number, s: number, green: string, red: string, line: string, up: boolean, turn: number) {
  pen.at(x, y, s, (p) => {
    p.poly(green, [[-0.4, -0.08], [-1.4, 0.02], [-1.1, 0.09], [-1.24, 0.2], [-0.36, 0.14]]);
    p.poly(lerpColor(green, line, 0.25), up ? [[-0.12, -0.1], [-0.4, -0.6], [-0.62, -1.0], [-0.1, -0.8], [0.26, -0.1]] : [[-0.12, 0], [-0.36, 0.5], [-0.62, 0.86], [-0.06, 0.66], [0.26, 0.1]]);
    p.blob(green, [[-0.5, 0], [-0.1, -0.2], [0.4, -0.16], [0.4, 0.14], [-0.1, 0.22]]);
    p.poly(green, up ? [[-0.02, -0.06], [-0.06, -0.7], [-0.2, -1.16], [0.24, -0.86], [0.36, -0.04]] : [[-0.02, 0.04], [-0.06, 0.6], [-0.24, 1.0], [0.24, 0.7], [0.36, 0.04]]);
    p.ball(green, 0.52, -0.06, 0.22, 0.2);
    p.blob(red, [[0.68, -0.16], [0.88, -0.04], [0.76, 0.12], [0.66, 0.04]]);
    p.disc(line, 0.56, -0.1, 0.045);
  }, turn, false, 0.08);
}

function peacock(pen: Pen, blue: string, green: string, gold: string, line: string) {
  for (let i = 0; i < 9; i++) {
    const a = Math.PI * (1.08 + i * 0.105);
    pen.limb(green, [[0, -0.3], polar(0.72, a, 0, -0.3)], [0.03, 0.1]);
    pen.disc(gold, ...polar(0.7, a, 0, -0.3), 0.06);
    pen.disc(blue, ...polar(0.7, a, 0, -0.3), 0.034);
  }
  for (const x of [-0.05, 0.05]) pen.line(line, 0.022, [x, -0.14], [x, 0]);
  pen.blob(blue, [[0, -0.68], [0.08, -0.5], [0.17, -0.26], [0, -0.12], [-0.17, -0.26], [-0.08, -0.5]]);
  pen.ball(blue, 0, -0.72, 0.075);
  pen.poly(gold, [[-0.03, -0.71], [0.03, -0.71], [0, -0.63]], 0.012);
  for (const s of [-1, 1]) pen.disc(line, s * 0.03, -0.74, 0.012);
  for (const s of [-1, 0, 1]) {
    pen.line(blue, 0.012, [0, -0.78], [s * 0.06, -0.9]);
    pen.disc(blue, s * 0.06, -0.9, 0.022);
  }
}

/** Those who take the short way down, near the water at `x`, `y` */
const JUMPERS: readonly Visitor[] = [
  (c) => { // Knees to the chest
    const wear = dress(c, { child: true, legs: 'shorts', hat: 'none', style: 0, cloth: 1 });
    drawPerson(c.pen, wear, { hip: [0, -0.5], neck: [0.04, -0.78], hands: [[0.16, -0.46], [0.2, -0.5]], feet: [[0.04, -0.3], [0.1, -0.3]], face: 1, mood: 'laugh', legs: [-1, -1] });
    for (const x of [-0.16, 0, 0.16]) c.pen.line(c.look.pale, 0.03, [x, -1.16], [x, -1.4]);
  },
  (c) => { // A star in the air
    const wear = dress(c, { child: true, legs: 'shorts', hat: 'none', style: 4 });
    drawPerson(c.pen, wear, { hip: [0, -0.5], neck: [0, -0.82], hands: [[-0.34, -1.06], [0.34, -1.06]], feet: [[-0.3, -0.16], [0.3, -0.16]], face: 0, mood: 'laugh', arms: [-1, 1], legs: [1, -1] });
    for (const x of [-0.2, 0.2]) c.pen.line(c.look.pale, 0.03, [x, -1.3], [x, -1.5]);
  },
  (c) => { // Head first
    const wear = dress(c, { child: true, legs: 'shorts', hat: 'none', style: 0 });
    c.pen.at(0, -0.5, 1, (p) => drawPerson(p, wear, { hip: [0, -0.06], neck: [0, -0.38], hands: [[0.02, -0.86], [0.08, -0.86]], feet: [[0, 0.42], [0.05, 0.42]], face: 1, mood: 'shut', arms: [1, -1], point: true }), 2.4);
  },
];

function swimmer(c: Crowd) {
  const wear = dress(c, { child: true, hat: 'none', legs: 'shorts' });
  const { pen, look } = c;
  pen.disc(withAlpha(look.pale, 0.7), 0, 0, 0.42, 0.13);
  pen.disc(c.water, 0, 0.0, 0.3, 0.08);
  pen.ctx.save();
  pen.ctx.beginPath();
  pen.ctx.rect(-1, -2, 2, 2);
  pen.ctx.clip();
  drawPerson(pen, wear, { hip: [0, 0.2], neck: [0, -0.12], hands: [[-0.28, -0.42], [0.26, -0.12]], feet: [[-0.1, 0.6], [0.1, 0.6]], face: 0, mood: 'laugh', arms: [-1, -1] });
  pen.ctx.restore();
  pen.curve(look.pale, 0.035, [[-0.34, 0.03], [0, 0.07], [0.34, 0.03]]);
}

/** The water shows what stands above it, upside down, with a piece of sky */
function mirror(pen: Pen, well: Well, stone: Stone, sky: string, water: string, roof: string, accent: string, hall: number) {
  const { look } = pen;
  const pool = outlineOf(well, well.levels);
  const trace = (c: Ctx) => {
    for (const point of pool) c.lineTo(...point);
    c.closePath();
  };
  const [left, right] = [Math.min(...pool.map(([x]) => x)), Math.max(...pool.map(([x]) => x))];
  const [top, low] = [Math.min(...pool.map(([, y]) => y)), Math.max(...pool.map(([, y]) => y))];
  pen.form(water, trace, 0.014, stone.line);
  pen.clip(trace, () => {
    const [cx, w, h] = [(left + right) / 2, right - left, low - top];
    pen.blob(sky, [[cx - w * 0.6, low + 0.04], [cx - w * 0.36, top + h * 0.6], [cx, top + h * 0.72], [cx + w * 0.3, top + h * 0.5], [cx + w * 0.6, top + h * 0.7], [cx + w * 0.6, low + 0.04]], 0);
    for (const [dx, dy] of [[-0.2, 0.86], [0.22, 0.8]]) pen.blob(lerpColor(sky, look.pale, 0.7), [[cx + (dx - 0.12) * w, top + dy * h], [cx + dx * w, top + (dy - 0.08) * h], [cx + (dx + 0.12) * w, top + dy * h], [cx + dx * w, top + (dy + 0.05) * h]], 0);
    const wet = (color: string) => lerpColor(color, water, 0.42);
    const soft: Stone = { floor: wet(stone.floor), lit: wet(stone.lit), dim: wet(stone.dim), wall: wet(stone.wall), line: lerpColor(stone.line, water, 0.3), sand: wet(stone.sand) };
    pen.ctx.save();
    pen.ctx.translate(cx, top);
    pen.ctx.scale(0.74, -0.62);
    pavilion(pen, soft, wet(roof), wet(accent), hall, hall > 0.8 ? 5 : 3);
    pen.ctx.restore();
    for (let i = 0; i < 7; i++) {
      const y = top + ((i + 0.7) / 7.4) * h;
      const x = cx + Math.sin(i * 2.3) * w * 0.26;
      pen.curve(i % 2 ? lerpColor(water, look.pale, 0.55) : lerpColor(water, stone.line, 0.25), 0.007, [[x - w * 0.16, y], [x - w * 0.05, y - 0.007], [x + w * 0.05, y + 0.005], [x + w * 0.17, y]]);
    }
  });
}

// scheme-mode: semantic — bg tints the sand, foregrounds give stone, water, cloth and brass
export const stepwellMirrorStairs: PatternGenerator = {
  name: 'stepwell-mirror-stairs',
  displayName: 'Stepwell Mirror Stairs',
  description:
    'Deep stepped wells with hundreds of crossing stairs that lead down to green water: women with brass pots, boys who jump in, a goat that is lost, parrots, pavilions with carved pillars and a piece of sky in the water.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wellSize = getParam(options, paramDefs, 'wellSize');
    const stairs = getParam(options, paramDefs, 'stairs');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 64);
    const [slideX, slideY, firstKind, firstTone, firstVisitor, visitorStep] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 5, 7], visitorStep);
    const wellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const yardAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.62, 1.98];
    const [offX, offY] = [(slideX - 0.5) * across, 0.1 + (slideY - 0.5) * 0.7];
    const reach = halfX + 0.2;
    const line = lerpColor(ink, single ? look.brights[0] : near(look, 16, 0.24), 0.16);
        const color = (hue: number, level: number) => (single ? toned(look, look.brights[0], level) : near(look, hue, level));
    const warm = (a: number, b: number, t: number, level: number) => (single ? toned(look, look.brights[0], level) : toned(look, lerpColor(near(look, a, level), near(look, b, level), t), level));
    const ground = night ? lerpColor(warm(42, 300, 0.5, 0.34), bg, 0.45) : lerpColor(warm(42, 14, 0.25, 0.86), bg, 0.4);
    const stoneOf = (k: number): Stone => {
      const [a, b, t] = ([[42, 14, 0.3], [12, 42, 0.32], [42, 300, 0.3], [14, 210, 0.36]] as const)[wrap(k, 4)];
      return {
        floor: warm(a, b, t, night ? 0.5 : 0.72),
        lit: lerpColor(warm(a, b, t, night ? 0.72 : 0.88), pale, night ? 0.22 : 0.52),
        dim: warm(a, b, t, night ? 0.4 : 0.56),
        wall: lerpColor(warm(a, b, t, night ? 0.22 : 0.32), line, 0.25),
        line,
        sand: lerpColor(warm(a, b, t, night ? 0.62 : 0.86), pale, night ? 0.1 : 0.36),
      };
    };
    const water = single ? toned(look, look.brights[0], night ? 0.36 : 0.44) : lerpColor(vivid(look, 160, night ? 30 : 38), near(look, 200, 0.4), 0.12);
    const sky = single ? toned(look, look.brights[0], 0.84) : vivid(look, 205, night ? 52 : 70);
    const tones = single ? [0.36, 0.7, 0.2].map((level) => toned(look, look.brights[0], level)) : look.brights.map((tone) => toned(look, tone, night ? 0.68 : 0.46));
    const brass = color(46, 0.74);
    const leaf = [color(135, 0.46), color(135, 0.36), color(110, 0.52)];
    const green = single ? toned(look, look.brights[0], 0.5) : vivid(look, 130, night ? 50 : 42);
    const fine = unit > 130;
    const person = 0.25;

    // Paving
    pen.flat(ground, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    const joint = lerpColor(ground, line, night ? 0.24 : 0.12);
    const flag = 0.3;
    for (let j = Math.floor((-halfY - offY) / (flag * SLANT)) - 1; j * flag * SLANT + offY < halfY + 0.2; j++) {
      const y = offY + j * flag * SLANT;
      pen.line(joint, 0.006, [-reach, y], [reach, y]);
      for (let i = Math.floor((-halfX - offX) / flag) - 1; i * flag + offX < halfX + flag; i++) {
        const x = offX + (i + (wrap(j, 2) ? 0.5 : 0)) * flag;
        pen.line(joint, 0.006, [x, y], [x, y + flag * SLANT]);
        if (yardAt(j, i, 3)() < 0.12) pen.flat(lerpColor(ground, line, 0.06), x, y, flag, flag * SLANT);
      }
    }

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const y0 = offY + row * down;
      const crowdOf = (p: Pen, col: number, k: number, behind: string): Crowd => ({ pen: p, look, line, brass, water, parrot: green, tones, behind, own: crowdAt(row, col, k) });

      for (let col = from; col <= to; col++) {
        const [bend, sizeRoll, hallRoll, toneRoll, jump, splash] = rolls(wellAt(row, col), 6);
        const kind = wrap(col + row * 2 + Math.floor(firstKind * 3), 3);
        const size = wellSize * (0.93 + sizeRoll * 0.1);
        const well: Well = { round: kind === 1, rx: (kind === 2 ? 1.12 : 0.96) * size, rz: (kind === 2 ? 0.78 : 0.94) * size, levels: 5, cells: Math.max(3, stairs + (kind === 2 ? 1 : 0)) };
        const stone = stoneOf(col + row + Math.floor(firstTone * 4 + toneRoll));
        const roof = tones[wrap(col * 2 + row + Math.floor(hallRoll * 3), tones.length)];
        const accent = tones[wrap(col + row + 1, tones.length)];
        const hall = kind === 2 ? 1.24 : 0.92;
        pen.at(shift + col * across + (bend - 0.5) * 0.1, y0 + 0.06, 1, (p) => {
          // The hall stands at the far rim
          p.at(0, -well.rz * SLANT - 0.06, 1, (h) => {
            h.disc(withAlpha(line, 0.2), 0, 0.02, hall * 0.62, 0.05);
            pavilion(h, stone, roof, accent, hall, 5);
          });
          drawStairs(p, well, stone, fine);
          mirror(p, well, stone, sky, water, roof, accent, hall);
          // Small pavilions on two corners
          if (kind !== 1) for (const s of [-1, 1]) p.at(s * well.rx, well.rz * SLANT * (kind === 2 ? 0.2 : 0.1), 0.62, (h) => pavilion(h, stone, accent, roof, 0.34, 2));

          // Who is on the stairs
          const list: [number, () => void][] = [];
          const taken: Dot[] = [[0, 0.02 * size]];
          const slots = Math.round(3 + visitors * 11);
          for (let i = 0; i < slots; i++) {
            const own = crowdAt(row, col, 100 + i);
            const [sideRoll, u, dy, flip] = rolls(own, 4);
            const side = [0, 1, 3, 0, 2, 1, 3, 0][i % 8];
            const level = side === 0 ? 1 + ((i * 2 + Math.floor(dy * 2)) % 4) : side === 2 ? 0.9 + (i % 2) : 1 + ((i + Math.floor(dy * 3)) % 3);
            const spot = (k: number) => place(well, side, 0.1 + ((sideRoll * 0.3 + i * 0.29 + u * 0.12 + k * 0.17) % 0.8), level + (k % 3) * 0.5);
            const step = [0, 1, 2, 3, 4, 5, 6, 7, 8].find((k) => taken.every(([tx, ty]) => Math.hypot(spot(k)[0] - tx, (spot(k)[1] - ty) * 0.8) > person * 0.74));
            if (step === undefined) continue;
            const [x, y] = spot(step);
            taken.push([x, y]);
            list.push([y, () => p.at(x, y, person * SHRINK ** (level * 0.3), (v) => {
              v.disc(withAlpha(line, 0.3), 0, 0.01, 0.26, 0.06);
              VISITORS[wrap((i + col * 3 + row * 5) * stride + Math.floor(firstVisitor * VISITORS.length), VISITORS.length)](crowdOf(v, col, i, stone.floor));
            }, 0, flip < 0.5, 0.05)]);
          }
          const pool = place(well, 0, 0.5, well.levels);
          const near2 = place(well, 2, 0.5, well.levels);
          const middle = (pool[1] + near2[1]) / 2;
          list.push([middle, () => p.at(-0.12 * size, middle + 0.02, person * 0.8, (v) => swimmer(crowdOf(v, col, 60, water)), 0, false, 0.05)]);
          if (jump < 0.35 + visitors * 0.65) list.push([middle + 0.4, () => {
            p.at(0.14 * size, middle - 0.1, person * 0.95, (v) => pick(JUMPERS, splash)(crowdOf(v, col, 61, stone.wall)), 0, splash < 0.5, 0.05);
          }]);
          list.sort((a, b) => a[0] - b[0]);
          for (const [, draw] of list) draw();
          // Parrots cross the well
          for (let i = 0; i < Math.round(1 + visitors * 3); i++) {
            const [a, b, d] = rolls(crowdAt(row, col, 200 + i), 3);
            flyingParrot(p, (a - 0.5) * 1.5 * size, -0.5 * size + b * 0.7, 0.085, green, tones[0], line, i % 2 === 0, -0.3 + d * 0.5);
          }
        });
      }

      // The yard between the wells: trees, pots, a bed in the shade and more people
      for (let col = from; col <= to; col++) {
        const [a, b, what, tree, more, flip] = rolls(yardAt(row, col), 6);
        const x = shift + (col + 0.5) * across + (a - 0.5) * 0.16;
        const y = y0 - 0.3 + b * 0.16;
        const crown = 0.24 + tree * 0.06;
        pen.disc(withAlpha(line, 0.2), x + 0.06, y + 0.02, crown * 1.1, crown * 0.4);
        pen.limb(color(24, 0.34), [[x, y + 0.02], [x + 0.02, y - 0.2], [x - 0.02, y - 0.36]], [0.036, 0.028, 0.03]);
        const lobes: Dot[] = [[-0.8, -0.1], [0.8, -0.1], [-0.42, -0.5], [0.42, -0.5], [0, -0.16], [0, -0.86], [-0.5, 0.2], [0.5, 0.2]];
        lobes.forEach(([dx, dy], i) => {
          const [lx, ly, r] = [x + dx * crown * 0.8, y - 0.44 + dy * crown * 0.7, crown * 0.46];
          pen.ball(leaf[i % 3], lx, ly, r, r * 0.86);
          pen.disc(lerpColor(leaf[i % 3], pale, 0.28), lx - r * 0.3, ly - r * 0.3, r * 0.36, r * 0.26);
        });
        for (const [dx, dy] of [[-0.12, -0.6], [0.12, -0.38]]) parrot(pen, x + dx, y + dy, 0.075, green, tones[0], line, dx > 0);
        for (let i = 0; i < 3 + Math.round(what * 3); i++) pot(pen, i % 2 ? brass : color(14, 0.5), line, x - 0.22 + i * 0.09, y + 0.12 + (i % 2) * 0.04, 0.085 + (i % 3) * 0.012);
        for (const k of [0, 1]) if (more < visitors + 0.1 || k === 0) pen.at(x + (k ? 0.12 : -0.16), y + 0.34 + k * 0.2, person, (v) => {
          v.disc(withAlpha(line, 0.25), 0, 0.01, 0.26, 0.06);
          VISITORS[wrap(col * 5 + row * 3 + k * 7 + Math.floor(firstVisitor * 9), VISITORS.length)](crowdOf(v, col, 80 + k, ground));
        }, 0, flip < 0.5, 0.05);
      }
    }
    ctx.restore();
  },
};
