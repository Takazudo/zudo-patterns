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
  { type: 'slider', key: 'hillSize', label: 'Hill Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bends', label: 'Bends', min: 0, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Helpers ─────────

interface Trip {
  pen: Pen;
  look: Look;
  line: string;
  /** What lies behind the people */
  field: string;
  tones: readonly string[];
  color: (hue: number, level: number) => string;
  own: Rand;
  full: number;
}

const wearOut = ({ look, field, tones, own }: Trip, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, own, field, tones), sleeve: 0.9, ...change });

const note = (pen: Pen, tone: string, x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
  p.disc(tone, 0, 0, 0.3, 0.22, -0.3);
  p.line(tone, 0.13, [0.26, -0.06], [0.26, -1], [0.62, -0.76]);
});

function hen(pen: Pen, { look, color, line }: Trip) {
  pen.poly(look.pale, [[-0.2, -0.34], [-0.42, -0.62], [-0.3, -0.18]]);
  pen.blob(look.pale, [[-0.34, -0.36], [-0.16, -0.32], [0.04, -0.4], [0.12, -0.66], [0.26, -0.7], [0.32, -0.54], [0.28, -0.22], [0.08, -0.04], [-0.2, -0.08]]);
  pen.blob(deep(look, look.pale, 0.14), [[-0.2, -0.26], [0.04, -0.3], [0.08, -0.16], [-0.1, -0.12]], 0);
  for (const [x, y] of [[0.14, -0.72], [0.21, -0.75], [0.28, -0.71]]) pen.disc(color(4, 0.54), x, y, 0.055);
  pen.facet(color(42, 0.74), [0.31, -0.6], [0.44, -0.55], [0.31, -0.51]);
  pen.disc(color(4, 0.54), 0.31, -0.46, 0.035, 0.05);
  pen.disc(line, 0.22, -0.59, 0.028);
}

// ── What goes on the roof; the pen stands on the middle of it ─────────

type Load = (trip: Trip) => void;

const LOADS: readonly Load[] = [
  ({ pen, look, color, line }) => { // The wardrobe, with everything still in it
    const wood = color(28, 0.5);
    pen.box(wood, -0.26, -0.44, 0.48, 0.44, 0.02);
    pen.box(light(look, wood, 0.2), -0.29, -0.48, 0.54, 0.06, 0.02);
    for (const x of [-0.23, 0]) pen.box(light(look, wood, 0.16), x, -0.39, 0.19, 0.33, 0.02, 0.014);
    for (const x of [-0.06, 0.03]) pen.disc(color(46, 0.8), x, -0.22, 0.016);
    pen.limb(color(320, 0.6), [[-0.02, -0.1], [0.04, -0.02], [0.02, 0.1]], [0.03, 0.035, 0.04], 0.014);
    for (const x of [-0.17, 0.12]) pen.line(color(4, 0.5), 0.022, [x, 0.02], [x, -0.48]);
    pen.ball(line, 0.2, -0.53, 0.07, 0.045);
  },
  ({ pen, color }) => { // Suitcases, skis, a bicycle
    pen.box(color(24, 0.48), -0.4, -0.17, 0.26, 0.17, 0.02);
    pen.box(color(215, 0.42), -0.12, -0.13, 0.24, 0.13, 0.02);
    pen.box(color(46, 0.76), -0.34, -0.29, 0.22, 0.12, 0.02);
    pen.box(color(150, 0.42), -0.09, -0.24, 0.17, 0.11, 0.02);
    for (const y of [-0.31, -0.34]) pen.line(color(4, 0.52), 0.022, [-0.46, y], [0.24, y - 0.02], [0.32, y - 0.07]);
    for (const x of [0.2, 0.4]) pen.arc(color(320, 0.5), 0.022, x, -0.09, 0.075, 0, TAU);
    pen.line(color(320, 0.5), 0.022, [0.2, -0.09], [0.26, -0.21], [0.36, -0.21], [0.4, -0.09], [0.3, -0.09], [0.26, -0.21]);
  },
  (t) => { // The best seat costs nothing extra
    const { pen, color } = t;
    const plush = color(320, 0.54);
    pen.box(plush, -0.3, -0.34, 0.54, 0.26, [0.09, 0.09, 0, 0]);
    pen.at(-0.03, -0.02, 0.62, (p) => {
      drawPerson(p, wearOut(t, { style: 2, legs: 'skirt' }), { hip: [-0.02, -0.18], neck: [-0.02, -0.5], hands: [[-0.2, -0.24], [0.2, -0.62]], feet: [[-0.1, 0.0], [0.12, 0.0]], face: 0, arms: [1, -1], mood: 'laugh' });
      p.line(color(28, 0.4), 0.03, [0.2, -0.5], [0.24, -1.02]);
      p.blob(color(46, 0.78), [[-0.12, -0.94], [0.02, -1.12], [0.24, -1.18], [0.46, -1.12], [0.6, -0.94], [0.42, -0.98], [0.24, -0.94], [0.06, -0.98]]);
    }, 0, false, 0.04);
    for (const x of [-0.35, 0.2]) pen.box(plush, x, -0.2, 0.1, 0.18, 0.04);
  },
  (t) => { // A boat has right of way, says its captain
    const { pen, look, color, line } = t;
    pen.at(0.02, -0.08, 0.52, (p) => {
      drawPerson(p, wearOut(t, { hat: 'cap' }), { hip: [-0.18, -0.08], neck: [-0.2, -0.4], hands: [[0.08, -0.3], [0.12, -0.34]], feet: [[0.2, 0], [0.24, 0]], mood: 'shut' });
      p.line(color(28, 0.4), 0.03, [0.06, -0.3], [0.8, -0.86]);
      p.line(line, 0.014, [0.8, -0.86], [0.86, -0.5]);
    }, 0, false, 0.05);
    pen.poly(color(180, 0.48), [[-0.42, -0.2], [-0.34, 0], [0.32, 0], [0.46, -0.2], [0.3, -0.14], [-0.3, -0.14]]);
    pen.line(look.pale, 0.026, [-0.35, -0.08], [0.36, -0.08]);
  },
  ({ pen, look, color, line }) => { // The apple tree moves house, tenants included
    pen.poly(color(16, 0.5), [[-0.13, -0.17], [-0.1, 0], [0.1, 0], [0.13, -0.17]]);
    pen.limb(color(28, 0.4), [[0, -0.15], [0.02, -0.34]], [0.03, 0.025]);
    pen.blob(color(140, 0.42), [[-0.24, -0.4], [-0.16, -0.58], [0.02, -0.64], [0.2, -0.56], [0.26, -0.4], [0.12, -0.3], [-0.12, -0.3]]);
    for (const [x, y] of [[-0.12, -0.42], [0.04, -0.52], [0.15, -0.4], [-0.02, -0.37]]) pen.disc(color(4, 0.54), x, y, 0.028);
    pen.at(0.2, -0.56, 0.16, (p) => { p.blob(color(215, 0.5), [[-0.5, -0.1], [0, -0.5], [0.4, -0.5], [0.4, -0.1], [0, 0.1]], 0.08); p.facet(color(44, 0.76), [0.42, -0.42], [0.66, -0.32], [0.42, -0.24]); p.disc(line, 0.24, -0.36, 0.06); });
    pen.disc(look.pale, 0.02, -0.08, 0.03);
  },
  (t) => { // Hens travel outside, except for one
    const { pen, color } = t;
    pen.box(color(36, 0.6), -0.36, -0.2, 0.66, 0.2, 0.01);
    for (let i = 0; i < 7; i++) pen.line(color(28, 0.4), 0.018, [-0.3 + i * 0.09, -0.19], [-0.3 + i * 0.09, -0.01]);
    for (const [x, m] of [[-0.24, 0], [0.0, 1], [0.2, 0]]) pen.at(x, -0.17, 0.3, (p) => hen(p, t), 0, m === 1, 0.05);
  },
];

type Mood5 = 'glad' | 'tired' | 'late' | 'asleep' | 'shocked';

/** One unit long, wheels at zero, on its way to the right */
function drawBus(trip: Trip, livery: string, kind: number, mood: Mood5) {
  const { pen, look, line, color, tones, own, full } = trip;
  const cream = look.single ? look.pale : lerpColor(color(44, 0.88), look.pale, 0.5);
  const glass = look.single ? lerpColor(look.pale, look.brights[0], 0.35) : light(look, color(200, 0.72), 0.25);
  const choir = kind === 6;
  // Luggage first, then the roof rail over it
  if (kind < LOADS.length) pen.at(-0.08, -0.6, 1, (p) => LOADS[kind]({ ...trip, pen: p }), 0, false, 0.02);
  pen.blob(cream, [[-0.47, -0.52], [-0.42, -0.61], [-0.1, -0.63], [0.28, -0.62], [0.41, -0.55], [0.44, -0.48], [0, -0.46]]);
  pen.form(livery, (c) => {
    c.moveTo(-0.5, -0.12);
    c.lineTo(-0.5, -0.5);
    c.quadraticCurveTo(-0.49, -0.55, -0.44, -0.55);
    c.lineTo(0.33, -0.55);
    c.quadraticCurveTo(0.41, -0.54, 0.43, -0.4);
    c.lineTo(0.45, -0.34);
    c.quadraticCurveTo(0.53, -0.32, 0.53, -0.24);
    c.lineTo(0.53, -0.12);
    c.closePath();
  });
  pen.facet(cream, [-0.49, -0.52], [0.36, -0.52], [0.42, -0.4], [0.43, -0.33], [-0.49, -0.33]);
  // Windows, and who looks out
  for (const [i, x] of [-0.455, -0.275, -0.095, 0.085].entries()) {
    pen.box(glass, x, -0.51, 0.155, 0.165, 0.025, 0.016);
    const wear = wearOf(look, own, glass, tones);
    const [there, sort] = rolls(own, 2);
    if (there > full && !(choir && i < 3)) continue;
    if (i === 1 && kind === 1) { // The dog likes the wind
      pen.ball(color(30, 0.56), x + 0.07, -0.4, 0.062, 0.055, 0, 0.014);
      pen.limb(color(30, 0.56), [[x + 0.09, -0.39], [x + 0.16, -0.37]], [0.035, 0.026], 0.014);
      pen.disc(line, x + 0.185, -0.38, 0.016);
      pen.limb(color(24, 0.38), [[x + 0.045, -0.435], [x + 0.005, -0.435]], [0.02, 0.024], 0.012);
      pen.disc(line, x + 0.09, -0.415, 0.011);
      continue;
    }
    pen.clip((c) => c.rect(x, -0.62, 0.155, 0.275), () => {
      pen.blob(wear.top, [[x + 0.01, -0.32], [x + 0.03, -0.37], [x + 0.125, -0.37], [x + 0.145, -0.32]], 0.012);
      pen.at(x + 0.078, -0.415, 0.062, (p) => drawHead(p, wear, choir ? 0 : sort < 0.25 ? -1 : sort < 0.5 ? 0 : 1, choir ? 'open' : mood === 'shocked' ? 'open' : mood === 'asleep' ? 'sleep' : sort < 0.6 ? 'smile' : 'laugh'), 0, false, 0.18);
    });
  }
  // The one who should know the way
  pen.poly(glass, [[0.265, -0.51], [0.345, -0.51], [0.405, -0.345], [0.265, -0.345]], 0.016);
  pen.at(0.315, -0.405, 0.06, (p) => drawHead(p, { ...wearOf(look, own, glass, tones), hat: 'cap', hatColor: color(215, 0.42) }, 1, mood === 'asleep' ? 'sleep' : mood === 'shocked' ? 'open' : 'smile'), 0, false, 0.18);
  pen.flat(deep(look, livery, 0.28), -0.5, -0.335, 0.95, 0.025);
  pen.line(light(look, livery, 0.45), 0.016, [-0.48, -0.17], [0.26, -0.17]);
  // The mirror shows what goes on behind the driver
  pen.line(line, 0.02, [0.38, -0.54], [0.48, -0.57]);
  if (kind === 5) {
    pen.ball(look.pale, 0.54, -0.545, 0.085, 0.095);
    pen.at(0.51, -0.43, 0.24, (p) => hen(p, trip), 0, false, 0.04);
    pen.arc(line, 0.022, 0.54, -0.545, 0.088, 0, TAU);
  } else pen.ball(glass, 0.51, -0.545, 0.034, 0.05, 0, 0.018);
  // Lamp for an eye, bumper for a mouth
  pen.ball(color(48, 0.88), 0.475, -0.245, 0.052, 0.056, 0, 0.018);
  if (mood === 'asleep') {
    pen.form(livery, (c) => { c.arc(0.475, -0.245, 0.053, Math.PI, TAU); c.closePath(); }, 0.016);
    pen.arc(line, 0.016, 0.475, -0.25, 0.05, 0.15, Math.PI - 0.15);
  } else {
    pen.disc(line, 0.492, mood === 'tired' ? -0.225 : -0.245, mood === 'shocked' ? 0.018 : 0.025, mood === 'shocked' ? 0.02 : 0.03);
    if (mood === 'tired' || mood === 'late') pen.line(line, 0.022, mood === 'late' ? [0.42, -0.315] : [0.42, -0.27], mood === 'late' ? [0.52, -0.27] : [0.53, -0.3]);
  }
  const lip = mood === 'glad' ? 0.03 : mood === 'asleep' ? 0.01 : -0.026;
  pen.curve(line, 0.026, [[0.36, -0.13 - lip * 0.6], [0.44, -0.125 + lip * 0.4], [0.53, -0.145 - lip * 0.7]]);
  for (const x of [-0.29, 0.25]) {
    pen.form(deep(look, livery, 0.45), (c) => { c.arc(x, -0.11, 0.135, Math.PI, TAU); c.closePath(); }, 0);
    pen.ball(line, x, -0.1, 0.1);
    pen.disc(cream, x, -0.1, 0.048);
    pen.disc(line, x, -0.1, 0.016);
  }
}

// ── Those who wait, with one thing too many ─────────

const WAIT: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.16, -0.46]], feet: [[-0.07, 0], [0.08, 0]] };

const WAITERS: readonly Load[] = [
  (t) => { // A small cloud, housetrained
    const { pen, look, color, line } = t;
    pen.line(line, 0.014, [0.2, -0.62], [0.4, -1.0]);
    for (const [x, y, r] of [[0.22, -1.1, 0.1], [0.38, -1.18, 0.15], [0.56, -1.12, 0.11]]) pen.ball(look.pale, x, y, r, r, 0, 0.02);
    pen.flat(look.pale, 0.16, -1.14, 0.46, 0.12, 0.06);
    for (const x of [0.28, 0.4, 0.52]) pen.line(color(205, 0.56), 0.02, [x, -0.96], [x - 0.03, -0.86]);
    drawPerson(pen, wearOut(t), { ...WAIT, hands: [[-0.15, -0.46], [0.2, -0.62]], mood: 'smile' });
  },
  (t) => { // The moon has to be back by nine
    const { pen, color } = t;
    drawPerson(pen, wearOut(t, { hat: 'bobble' }), { ...WAIT, hands: [[0.12, -0.62], [0.3, -0.36]], mood: 'shut' });
    pen.at(0.36, -0.52, 0.36, (p) => {
      p.form(color(48, 0.84), (c) => { c.arc(0, 0, 0.9, 0.9, 5.2); c.arc(0.42, -0.08, 0.72, 4.75, 1.35, true); c.closePath(); }, 0.06);
      p.arc(t.line, 0.06, -0.44, -0.1, 0.1, 0.2, Math.PI - 0.2);
      p.arc(t.line, 0.06, -0.3, 0.3, 0.12, 0.1, Math.PI - 0.6);
    }, 0.2);
  },
  (t) => { // Three penguins and one ticket
    const { pen, look, color, line } = t;
    for (const [x, s] of [[-0.24, 0.56], [0.04, 0.68], [0.3, 0.46]]) pen.at(x, 0, s, (p) => {
      for (const k of [-1, 1]) p.ball(color(40, 0.7), k * 0.1, -0.02, 0.09, 0.035);
      p.blob(line, [[-0.18, -0.04], [-0.24, -0.4], [-0.17, -0.78], [0, -0.92], [0.17, -0.78], [0.24, -0.4], [0.18, -0.04]], 0.03);
      p.blob(look.pale, [[-0.12, -0.06], [-0.15, -0.36], [-0.09, -0.6], [0, -0.52], [0.09, -0.6], [0.15, -0.36], [0.12, -0.06]], 0);
      for (const k of [-1, 1]) { p.disc(look.pale, k * 0.07, -0.72, 0.05); p.disc(line, k * 0.065, -0.72, 0.022); }
      p.facet(color(40, 0.7), [-0.05, -0.65], [0.05, -0.65], [0, -0.56]);
      p.limb(color(4, 0.52), [[-0.15, -0.55], [0, -0.51], [0.15, -0.55]], [0.035, 0.035, 0.035], 0.016);
    }, 0, false, 0.04);
  },
  (t) => { // Won first prize; now what
    const { pen, color, look } = t;
    const skin = color(30, 0.64);
    for (const [x, w] of [[-0.02, 0.2], [0.62, 0.2], [0.14, 0.2], [0.46, 0.2]]) pen.ball(skin, x, -0.32, w, 0.31);
    pen.ball(light(look, skin, 0.15), 0.3, -0.33, 0.2, 0.33);
    pen.limb(color(130, 0.4), [[0.3, -0.64], [0.34, -0.8], [0.44, -0.82]], [0.045, 0.035, 0.03]);
    drawPerson(pen, wearOut(t, { hat: 'straw' }), { ...WAIT, hip: [-0.36, -0.46], neck: [-0.34, -0.78], hands: [[-0.5, -0.5], [-0.12, -0.62]], feet: [[-0.42, 0], [-0.28, 0]], mood: 'puff' });
  },
  (t) => { // It only bites the timetable
    const { pen, color, line, look } = t;
    const hide = color(42, 0.74);
    for (const x of [0.2, 0.28, 0.46, 0.54]) pen.limb(hide, [[x, -0.6], [x, -0.02]], [0.04, 0.03]);
    pen.blob(hide, [[0.14, -0.78], [0.38, -0.86], [0.6, -0.7], [0.58, -0.54], [0.18, -0.54]]);
    pen.limb(hide, [[0.24, -0.74], [0.16, -1.15], [0.1, -1.46]], [0.1, 0.07, 0.055]);
    pen.limb(hide, [[0.1, -1.5], [-0.08, -1.42]], [0.075, 0.055]);
    for (const [x, y] of [[0.3, -0.72], [0.46, -0.74], [0.38, -0.62], [0.52, -0.62], [0.22, -0.9], [0.16, -1.08], [0.14, -1.26]]) pen.disc(color(24, 0.44), x, y, 0.045, 0.04);
    for (const x of [0.08, 0.14]) pen.line(color(24, 0.44), 0.025, [x, -1.54], [x + 0.01, -1.64]);
    pen.disc(line, 0.05, -1.51, 0.016);
    pen.arc(line, 0.014, -0.07, -1.42, 0.03, 0.2, 2.4);
    pen.line(color(4, 0.5), 0.022, [0.15, -1.12], [-0.12, -0.6]);
    drawPerson(pen, wearOut(t, { child: true }), { ...WAIT, hip: [-0.26, -0.46], neck: [-0.26, -0.78], hands: [[-0.4, -0.46], [-0.12, -0.6]], feet: [[-0.33, 0], [-0.18, 0]], face: 0, mood: 'laugh' });
    pen.disc(look.pale, -0.09, -1.39, 0.01);
  },
  (t) => { // A piano, upright, like its owner
    const { pen, look, color, line } = t;
    const black = look.night ? color(28, 0.34) : line;
    pen.box(black, 0.1, -0.68, 0.6, 0.62, 0.03);
    pen.box(black, 0.06, -0.38, 0.68, 0.1, 0.02);
    pen.flat(look.pale, 0.08, -0.375, 0.64, 0.045);
    for (let i = 0; i < 8; i++) pen.line(line, 0.018, [0.13 + i * 0.075, -0.375], [0.13 + i * 0.075, -0.345]);
    pen.box(light(look, black, 0.2), 0.18, -0.62, 0.44, 0.18, 0.02, 0);
    for (const x of [0.14, 0.66]) pen.ball(color(46, 0.74), x, -0.04, 0.045);
    drawPerson(pen, wearOut(t, { hat: 'top', hatColor: line }), { ...WAIT, hip: [-0.16, -0.46], neck: [-0.16, -0.78], hands: [[-0.32, -0.46], [0.1, -0.68]], feet: [[-0.24, 0], [-0.08, 0]], face: 0, mood: 'shut' });
  },
  (t) => { // A ladder is short until one takes the bus
    const { pen, color } = t;
    pen.at(0, -0.72, 1, (p) => {
      for (const y of [-0.05, 0.06]) p.line(color(36, 0.6), 0.03, [-0.72, y], [0.86, y]);
      for (let i = 0; i < 12; i++) p.line(color(36, 0.6), 0.024, [-0.66 + i * 0.133, -0.05], [-0.66 + i * 0.133, 0.06]);
    }, -0.06);
    for (const x of [-0.4, 0.5]) drawPerson(pen, wearOut(t, { hat: 'cap' }), { ...WAIT, hip: [x, -0.46], neck: [x, -0.8], hands: [[x - 0.12, -0.68], [x + 0.12, -0.7]], feet: [[x - 0.08, 0], [x + 0.08, 0]], face: 0, arms: [1, -1], mood: x < 0 ? 'smile' : 'puff' });
  },
  (t) => { // He would like the seat in the shade
    const { pen, look, color, line } = t;
    pen.ball(look.pale, 0.02, -0.22, 0.24, 0.23);
    pen.ball(look.pale, 0.02, -0.58, 0.17, 0.165);
    pen.ball(look.pale, 0.02, -0.87, 0.13, 0.125);
    pen.limb(color(28, 0.6), [[0.05, -0.87], [0.22, -0.85]], [0.03, 0.008]);
    for (const x of [-0.02, 0.09]) pen.disc(line, x, -0.92, 0.018);
    for (const y of [-0.62, -0.52]) pen.disc(line, 0.03, y, 0.02);
    pen.limb(color(28, 0.4), [[0.16, -0.62], [0.32, -0.8]], [0.016, 0.012]);
    pen.line(color(28, 0.4), 0.024, [0.32, -0.66], [0.32, -1.02]);
    pen.blob(color(4, 0.54), [[-0.14, -1.02], [0.06, -1.22], [0.32, -1.28], [0.58, -1.22], [0.78, -1.02], [0.54, -1.06], [0.32, -1.02], [0.08, -1.06]]);
    pen.blob(light(look, color(205, 0.7), 0.3), [[-0.34, 0.02], [-0.1, -0.03], [0.3, -0.03], [0.42, 0.02]], 0.014);
    pen.box(color(24, 0.48), 0.4, -0.2, 0.26, 0.2, 0.02);
    pen.arc(line, 0.02, 0.53, -0.2, 0.05, Math.PI, TAU);
  },
];

function cow(pen: Pen, { look, color, line }: Trip) {
  const patch = look.night ? color(24, 0.34) : line;
  for (const x of [-0.3, -0.2, 0.22, 0.32]) pen.limb(look.pale, [[x, -0.3], [x, -0.02]], [0.05, 0.038]);
  pen.limb(look.pale, [[0.4, -0.56], [0.5, -0.36], [0.47, -0.18]], [0.02, 0.018, 0.035]);
  pen.blob(look.pale, [[-0.4, -0.6], [0, -0.64], [0.38, -0.63], [0.44, -0.42], [0.34, -0.22], [0, -0.2], [-0.36, -0.24]]);
  pen.blob(patch, [[-0.12, -0.61], [0.12, -0.62], [0.16, -0.44], [0, -0.36], [-0.14, -0.44]], 0);
  pen.blob(patch, [[0.28, -0.42], [0.42, -0.48], [0.41, -0.32], [0.32, -0.26]], 0);
  pen.disc(color(350, 0.7), 0.18, -0.21, 0.08, 0.055);
  for (const s of [-1, 1]) {
    pen.limb(color(40, 0.7), [[-0.46 + s * 0.09, -0.78], [-0.46 + s * 0.16, -0.88]], [0.024, 0.012]);
    pen.ball(patch, -0.46 + s * 0.18, -0.7, 0.075, 0.04, s * 0.3);
  }
  pen.blob(look.pale, [[-0.58, -0.76], [-0.46, -0.82], [-0.34, -0.76], [-0.36, -0.52], [-0.46, -0.45], [-0.56, -0.52]]);
  pen.disc(color(350, 0.7), -0.46, -0.52, 0.1, 0.066);
  for (const s of [-1, 1]) { pen.disc(line, -0.46 + s * 0.055, -0.68, 0.02); pen.disc(line, -0.46 + s * 0.036, -0.52, 0.013); }
  pen.curve(color(120, 0.5), 0.022, [[-0.48, -0.46], [-0.56, -0.42], [-0.62, -0.46]]);
  pen.ball(color(46, 0.74), -0.38, -0.34, 0.05, 0.06);
}

// scheme-mode: semantic — bg tints the road, foregrounds give fields, buses and luggage
export const rollingHillBus: PatternGenerator = {
  name: 'rolling-hill-bus',
  displayName: 'Rolling Hill Bus',
  description:
    'A small country bus travels over hills like waves: it flies over the top, stops for a cow, carries a wardrobe on the roof, a choir, a hen in the driver’s mirror, and at each stop somebody waits with something impossible.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hillSize = getParam(options, paramDefs, 'hillSize');
    const bends = getParam(options, paramDefs, 'bends');
    const passengers = getParam(options, paramDefs, 'passengers');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 72);
    const [slideX, slideY, firstLoad, firstWaiter, firstTurn, loadStep, waitStep] = rolls(forkRand(rand), 7);
    const hillAt = forkPlaces(rand);
    const slotAt = forkPlaces(rand);

    const line = night ? lerpColor(bg, single ? brights[0] : near(look, 230, 0.2), 0.25) : lerpColor(ink, single ? brights[0] : near(look, 230, 0.2), 0.2);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const tones = single ? [0.16, 0.5, 0.92].map((level) => toned(look, brights[0], level)) : [color(4, 0.5), color(46, 0.8), color(290, 0.46), color(215, 0.42), color(24, 0.62)];
    const liveries = single ? [0.18, 0.4, 0.28].map((level) => toned(look, brights[0], level)) : [color(4, 0.5), color(215, 0.42), color(30, 0.62), color(290, 0.46), color(340, 0.6)];
    const dim = night ? 0.72 : 1;
    const green = (light100: number, sun: number) => (single ? toned(look, brights[0], (light100 / 100) * dim) : lerpColor(vivid(look, 138, light100 * dim), color(52, (light100 / 100) * dim), sun));
    const fields: readonly (readonly [string, string])[] = [
      [green(62, 0.3), green(54, 0.3)],
      [green(48, 0.12), green(42, 0.12)],
      [green(74, 0.5), green(66, 0.5)],
      single ? [green(82, 0), green(74, 0)] : [color(48, 0.78 * dim), color(44, 0.7 * dim)],
      [green(56, 0.05), green(49, 0.05)],
      single ? [green(68, 0), green(38, 0)] : [color(285, 0.56 * dim), green(56, 0.2)],
    ];
    const road = lerpColor(pale, color(36, 0.7), night ? 0.36 : 0.16);
    const hedge = single ? toned(look, brights[0], night ? 0.2 : 0.3) : lerpColor(vivid(look, 145, night ? 24 : 34), color(60, 0.4), 0.1);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [span, pitch] = [1.62 * hillSize, 0.98 * (0.55 + 0.45 * hillSize)];
    const loads = LOADS.length + 1;
    const [strideLoad, strideWait] = [pick([1, 2, 3], loadStep), pick([1, 3, 5], waitStep)];
    const y00 = slideY * pitch;

    const firstRow = Math.floor((-halfY - y00) / pitch) - 1;
    const lastRow = Math.ceil((halfY - y00 + 1) / pitch) + 1;
    for (let row = firstRow; row <= lastRow; row++) {
      const x00 = (slideX + wrap(row, 2) * 0.5) * span;
      const first = Math.floor((-halfX - x00) / span) - 1;
      const cols = Array.from({ length: Math.ceil((halfX * 2) / span) + 4 }, (_, i) => first + i);
      // Every other hill stands behind its neighbours, and its road comes back on the far side
      for (const front of [0, 1]) for (const col of cols) {
        if (wrap(col, 2) !== front) continue;
        const [dx, dh, fieldRoll, plotRoll, tree1, tree2, tree3, winding, side, extra] = rolls(hillAt(row, col), 10);
        const x0 = x00 + (col + (dx - 0.5) * 0.12) * span;
        if (Math.abs(x0) > halfX + span * 0.75) continue;
        const y0 = y00 + row * pitch + (front ? 0.07 : -0.05);
        const [a, h] = [0.68 * span, (0.52 + dh * 0.14) * (0.4 + 0.6 * hillSize)];
        const top = (x: number) => -h * Math.sqrt(Math.max(0, 1 - (x / a) ** 2));
        const lean = (x: number) => (h * x) / (a * a * Math.sqrt(Math.max(0.08, 1 - (x / a) ** 2)));
        const floor = pitch + 0.75;
        const slots = rolls(slotAt(row, col), 12);
        const fieldKind = Math.floor(fieldRoll * fields.length);
        const [main, second] = fields[fieldKind];
        const trip = (p: Pen, k: number): Trip => ({ pen: p, look, line, field: main, tones, color, own: slotAt(row, col, k), full: passengers });

        pen.at(x0, y0, 1, (p) => {
          const upright = (x: number, lift: number, size: number, draw: (q: Pen) => void, rim: number, mirror = false, part = 1) => p.at(x, top(x) + lift, size, draw, Math.atan(lean(x)) * part, mirror, rim);
          // On the far side of the road, all at right angles to the slope
          for (const [k, roll] of [tree1, tree2, tree3].entries()) {
            const x = (-0.42 + k * 0.4 + roll * 0.12) * span;
            const sort = wrap(Math.floor(roll * 40), 5);
            upright(x, 0.03, 0.3 + roll * 0.1, (q) => {
              if (sort === 0) { // A farm
                q.box(pale, -0.62, -0.62, 1.1, 0.7, 0.02);
                q.poly(color(8, 0.48), [[-0.78, -0.56], [-0.5, -1.02], [0.36, -1.02], [0.64, -0.56]]);
                q.box(color(8, 0.42), 0.14, -1.2, 0.16, 0.26, 0.02);
                for (const wx of [-0.46, 0.1]) q.box(color(46, 0.82), wx, -0.44, 0.24, 0.22, 0.02);
                q.box(color(215, 0.42), -0.14, -0.44, 0.18, 0.46, 0.02);
              } else if (sort < 3) {
                q.box(color(28, 0.4), -0.06, -0.4, 0.12, 0.44, 0);
                q.ball(sort === 1 ? hedge : light(look, hedge, 0.16), 0, -0.78, 0.4, 0.44);
                q.disc(light(look, hedge, 0.3), -0.12, -0.92, 0.13, 0.12);
              } else for (const px of [-0.26, 0, 0.26]) {
                q.box(color(28, 0.4), px - 0.03, -0.2, 0.06, 0.24, 0);
                q.ball(px ? hedge : light(look, hedge, 0.14), px, -0.72, 0.125, 0.6);
              }
            }, 0.045);
          }

          // The hill
          const edge = (inset: number): Dot[] => Array.from({ length: 27 }, (_, i): Dot => {
            const x = -Math.cos((i / 26) * Math.PI) * (a - inset);
            return [x, -(h - inset) * Math.sqrt(Math.max(0, 1 - (x / (a - inset)) ** 2))];
          });
          const mound = (inset: number) => (c: Ctx) => {
            for (const spot of edge(inset)) c.lineTo(...spot);
            c.lineTo(a - inset, floor);
            c.lineTo(-a + inset, floor);
            c.closePath();
          };
          p.form(road, mound(0), 0.018);
          p.form(hedge, mound(0.125), 0);
          p.form(main, mound(0.145), 0);
          const inner = edge(0.145);
          if (plotRoll < 0.4) { // Rows that follow the hill
            for (let k = 1; k < 9; k++) p.form(k % 2 ? second : main, mound(0.145 + k * 0.085), 0);
          } else { // Plots that meet far below, with hedges between them
            const deepness = floor + 0.4;
            const cuts = [0, 6, 11, 16, 20, 26];
            for (let k = 0; k < 5; k++) {
              const [plot, plot2] = fields[wrap(fieldKind + [0, 2, 1, 3, 4][k], fields.length)];
              p.facet(plot, ...inner.slice(cuts[k], cuts[k + 1] + 1), [0, deepness]);
              if (k % 2 === Math.round(extra)) for (let i = cuts[k]; i < cuts[k + 1]; i++) p.facet(plot2, inner[i], between(inner[i], inner[i + 1], 0.5), [0, deepness]);
            }
            for (const cut of cuts.slice(1, -1)) for (let i = 0; i < 11; i++) {
              const [x, y] = between(inner[cut], [0, deepness], i * 0.055);
              p.disc(hedge, x, y, 0.036, 0.032);
            }
          }
          // The old road takes the bends one by one
          if (bends > 0 && winding < 0.78) {
            const s = side < 0.5 ? -1 : 1;
            const steps = bends * 8 + 4;
            const way: Dot[] = Array.from({ length: steps + 1 }, (_, i) => {
              const t = i / steps;
              const sway = Math.sin(t * bends * Math.PI) * (0.1 + 0.2 * t) * Math.min(1, 3.2 / bends);
              return [s * (0.26 - t * 0.2) + sway, -h + 0.13 + t ** 1.15 * (floor + h - 0.5)];
            });
            const widths = way.map((_, i) => 0.018 + 0.052 * (i / steps));
            p.limb(road, way, widths, 0.02);
            const bend = way[Math.round(steps * 0.3)];
            if (extra < 0.55) p.at(bend[0], bend[1] + 0.02, 0.24, (q) => { // By bicycle it takes longer
              const t = trip(q, 9);
              for (const x of [-0.27, 0.27]) q.arc(line, 0.05, x, -0.18, 0.18, 0, TAU);
              q.line(color(4, 0.5), 0.05, [-0.27, -0.18], [-0.08, -0.46], [0.2, -0.46], [0.27, -0.18]);
              drawPerson(q, wearOut(t), { hip: [-0.12, -0.56], neck: [0.02, -0.92], hands: [[0.2, -0.6], [0.24, -0.62]], feet: [[-0.04, -0.12], [0.08, -0.24]], mood: 'shut' });
            }, 0, s > 0, 0.05);
          } else for (const [x, y, n] of [[-0.3, 0.3, 0], [0.02, 0.2, 1], [0.32, 0.34, 2]]) p.at(x * span * 0.8, top(x * span * 0.8) + y, 0.17, (q) => { // Sheep, or something for them
            if (extra < 0.5) {
              for (const lx of [-0.2, 0.2]) q.line(line, 0.1, [lx, -0.2], [lx, 0]);
              for (const [bx, by, r] of [[-0.24, -0.4, 0.22], [0, -0.5, 0.26], [0.24, -0.4, 0.22], [0, -0.32, 0.24]]) q.disc(pale, bx, by, r);
              q.disc(line, n === 1 ? 0.48 : -0.48, -0.42, 0.15, 0.18);
            } else {
              q.ball(color(42, 0.7), 0, -0.36, 0.42, 0.36, 0, 0.05);
              q.arc(color(36, 0.52), 0.05, 0, -0.36, 0.2, 0, TAU);
            }
          }, 0, false, 0.05);

          // Traffic
          const turn = wrap(row * 2 + col + Math.floor(firstTurn * 5), 5);
          const mirror = slots[0] < 0.5;
          const m = mirror ? -1 : 1;
          const kind = wrap((row * 3 + col) * strideLoad + Math.floor(firstLoad * loads), loads);
          const livery = pick(liveries, slots[2]);
          const size = 0.86;
          const bus = (x: number, mood: Mood5, lift = 0, tilt = 0) => p.at(x, top(x) + 0.05 - lift, size, (q) => drawBus(trip(q, 1), livery, kind, mood), Math.atan(lean(x)) * 0.94 + tilt, mirror, 0.02);
          const stop = (x: number, flip: boolean, k: number) => {
            const n = wrap((row * 5 + col * 2 + k) * strideWait + Math.floor(firstWaiter * WAITERS.length), WAITERS.length);
            p.at(x, top(x) + 0.07, 0.4, (q) => {
              q.line(line, 0.045, [-0.72, 0], [-0.72, -1.12]);
              q.ball(color(46, 0.8), -0.72, -1.2, 0.16, 0.16, 0, 0.04);
              q.disc(color(150, 0.4), -0.72, -1.2, 0.08);
              if (slots[4 + k] < passengers + 0.1) WAITERS[n](trip(q, 5 + k));
              else q.box(color(28, 0.5), -0.4, -0.26, 0.6, 0.07, 0.02);
            }, Math.atan(lean(x)) * 0.35, flip, 0.034);
          };
          if (turn === 0) { // Nobody is touching anything
            const x = (slots[3] - 0.5) * 0.2;
            p.disc(withAlpha(line, 0.28), x, top(x) + 0.06, 0.34, 0.026);
            bus(x, 'glad', 0.15, -0.13 * m);
            for (const k of [0, 1, 2]) p.curve(withAlpha(pale, 0.95), 0.02, [[x - m * (0.5 + k * 0.03), top(x) - 0.12 - k * 0.11], [x - m * (0.62 + k * 0.03), top(x) - 0.1 - k * 0.1], [x - m * (0.74 + k * 0.02), top(x) - 0.03 - k * 0.08]]);
          } else if (turn === 1) { // Uphill, one thought at a time
            bus(-m * 0.27 * span, 'tired');
            const [x, y] = [-m * (0.27 * span + 0.46), top(m * 0.27 * span + m * 0.42) + 0.0];
            for (const k of [0, 1, 2]) p.disc(withAlpha(pale, 0.9), x - m * k * 0.1, y - k * 0.05, 0.05 + k * 0.018);
            stop(m * 0.27 * span, mirror, 0);
          } else if (turn === 2) { // She was here first
            bus(-m * 0.25 * span, 'shocked');
            upright(m * 0.27 * span, 0.05, 0.5, (q) => cow(q, trip(q, 6)), 0.032, mirror, 0.7);
          } else if (turn === 3) { // No bus yet
            stop(0, mirror, 0);
            if (hillSize > 0.9) p.at(m * 0.34 * span, top(m * 0.34 * span) + 0.05, 0.3, (q) => hen(q, trip(q, 7)), 0.2 * m, mirror, 0.05);
          } else { // Downhill it is always late
            const nap = slots[8] < 0.3;
            bus(m * (nap ? 0.02 : 0.24) * span, nap ? 'asleep' : 'late');
            if (!nap) for (const k of [0, 1, 2]) {
              const x = m * (0.24 * span - 0.52);
              p.line(withAlpha(pale, 0.95), 0.02, [x, top(x) - 0.1 - k * 0.09], [x - m * (0.2 - k * 0.04), top(x) - 0.12 - k * 0.08]);
            }
          }
          if (turn !== 3 && kind === 6) for (const [k, nx] of [-0.3, 0, 0.26].entries()) {
            const bx = turn === 0 ? 0 : turn === 4 ? m * 0.24 * span : -m * 0.26 * span;
            note(p, k % 2 ? color(4, 0.5) : line, bx + nx, top(bx) - 0.72 - (k % 2) * 0.1 - (turn === 0 ? 0.12 : 0), 0.085);
          }
        });
      }
    }
    ctx.restore();
  },
};
