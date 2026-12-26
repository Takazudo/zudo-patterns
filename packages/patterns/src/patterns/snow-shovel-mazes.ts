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
  { type: 'slider', key: 'pathWidth', label: 'Path Width', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'snowDepth', label: 'Snow Depth', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'neighbours', label: 'Neighbours', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Everybody who is out, one unit tall ─────────

interface Yard {
  pen: Pen;
  look: Look;
  line: string;
  /** What lies behind the people */
  path: string;
  snow: string;
  tones: readonly string[];
  color: (hue: number, level: number) => string;
  own: Rand;
}

const wrapped = ({ look, path, tones, own }: Yard, change: Partial<Wear> = {}): Wear => {
  const wear = wearOf(look, own, path, tones);
  const roll = own();
  return { ...wear, sleeve: 0.95, legs: wear.legs === 'skirt' ? 'skirt' : 'trousers', hat: roll < 0.5 ? 'bobble' : roll < 0.72 ? 'scarf' : roll < 0.86 ? 'band' : 'cap', build: Math.max(1.12, wear.build), ...change };
};

const scarf = (tone: string) => (p: Pen) => {
  p.limb(tone, [[-0.06, 0], [0.06, 0]], [0.036, 0.036]);
  p.limb(tone, [[-0.03, 0.02], [-0.07, 0.17]], [0.03, 0.026]);
};

const shovel = ({ look, line, color, snow }: Yard, turn: number, long: number, load = false) => (p: Pen) => p.at(0, 0, 1, (q) => {
  q.limb(color(30, 0.54), [[-0.12, 0], [long, 0]], [0.014, 0.014]);
  q.line(line, 0.032, [-0.14, -0.045], [-0.14, 0.045]);
  q.blob(lerpColor(color(210, 0.5), look.pale, 0.1), [[long - 0.02, -0.08], [long + 0.18, -0.085], [long + 0.22, 0], [long + 0.18, 0.085], [long - 0.02, 0.08]]);
  if (load) q.blob(snow, [[long, -0.06], [long + 0.08, -0.13], [long + 0.2, -0.1], [long + 0.2, 0.05], [long + 0.04, 0.06]]);
}, turn);

const WALK: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.16, -0.5], [0.2, -0.52]], feet: [[-0.15, -0.01], [0.13, 0]] };

type Folk = (yard: Yard) => void;

/** Fit into any path */
const NARROW: readonly Folk[] = [
  (y) => drawPerson(y.pen, wrapped(y), { ...WALK, hands: [[0.1, -0.52], [0.26, -0.66]], neck: [0.05, -0.76], mood: 'puff' }, { chest: scarf(y.tones[0]), held: [null, shovel(y, -0.7, 0.34, true)] }),
  (y) => { // The postman turns for the third time
    const blue = y.color(215, 0.4);
    drawPerson(y.pen, wrapped(y, { top: blue, low: deep(y.look, blue, 0.25), hat: 'cap', hatColor: blue, cloth: 0, legs: 'trousers' }), { ...WALK, hands: [[-0.2, -0.62], [0.24, -0.72]], face: 0, arms: [1, -1], mood: 'open' }, {
      chest: (p) => {
        p.line(y.color(40, 0.72), 0.03, [-0.07, 0], [0.09, 0.3]);
        p.box(y.color(40, 0.72), 0.04, 0.26, 0.2, 0.17, 0.02);
        p.box(y.look.pale, 0.08, 0.2, 0.1, 0.08, 0, 0.012);
      },
      held: [null, (p) => {
        p.box(y.look.pale, -0.02, -0.09, 0.15, 0.1, 0.005);
        p.line(y.line, 0.01, [-0.02, -0.09], [0.055, -0.04], [0.13, -0.09]);
      }],
    });
  },
  (y) => drawPerson(y.pen, wrapped(y), { ...WALK, hands: [[-0.17, -0.4], [0.2, -0.4]], mood: 'smile' }, { chest: scarf(y.tones[1]), held: [bag(y, 0.2), bag(y, 0.9)] }),
  (y) => { // Coffee first, clothes later
    drawPerson(y.pen, wrapped(y, { hat: 'none', cloth: 1, low: y.color(200, 0.72), top: y.color(200, 0.72), trim: y.look.pale, shoe: y.color(340, 0.66), style: 4, legs: 'trousers' }), { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.1, -0.68]], feet: [[-0.07, 0], [0.08, 0]], face: 0, arms: [1, -1], mood: 'sleep' }, { held: [null, (p) => {
      p.box(y.color(4, 0.54), -0.035, -0.09, 0.08, 0.09, 0.01);
      for (const k of [0, 1]) p.curve(withAlpha(y.look.pale, 0.9), 0.012, [[-0.01 + k * 0.03, -0.11], [0.01 + k * 0.03, -0.15], [-0.01 + k * 0.03, -0.2]]);
    }] });
  },
  (y) => drawPerson(y.pen, wrapped(y, { child: true }), { ...WALK, hands: [[-0.2, -0.56], [-0.12, -0.98]], neck: [-0.02, -0.76], mood: 'laugh' }, { chest: scarf(y.tones[2]), held: [null, (p) => p.ball(y.snow, -0.02, -0.06, 0.055)] }),
  (y) => { // A map does not help
    drawPerson(y.pen, wrapped(y), { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.62], [0.17, -0.62]], feet: [[-0.08, 0], [0.09, 0]], face: 0, arms: [1, -1], mood: 'open' }, {});
    y.pen.poly(y.color(46, 0.84), [[-0.2, -0.7], [-0.07, -0.66], [0.07, -0.7], [0.2, -0.66], [0.2, -0.46], [0.07, -0.5], [-0.07, -0.46], [-0.2, -0.5]]);
    y.pen.curve(y.color(4, 0.52), 0.02, [[-0.15, -0.54], [-0.06, -0.6], [0.02, -0.54], [0.14, -0.6]]);
  },
  (y) => { // Leans on the shovel
    drawPerson(y.pen, wrapped(y), { hip: [0, -0.46], neck: [0.06, -0.77], hands: [[0.24, -0.6], [0.25, -0.64]], feet: [[-0.08, 0], [0.06, 0]], mood: 'puff' }, { chest: scarf(y.tones[1]), held: [null, shovel(y, 1.5, 0.42)] });
    for (const k of [0, 1]) y.pen.disc(withAlpha(y.look.pale, 0.8), 0.3 + k * 0.09, -0.93 - k * 0.04, 0.035 + k * 0.02);
  },
  (y) => { // Bread for the whole street
    drawPerson(y.pen, wrapped(y, { hat: 'baker', hatColor: y.look.pale, top: y.look.pale, trim: y.color(4, 0.5) }), { ...WALK, hands: [[0.16, -0.56], [0.24, -0.58]], mood: 'smile' }, { held: [null, (p) => {
      for (let i = 0; i < 4; i++) p.limb(y.color(36, 0.66), [[-0.12 + i * 0.07, 0], [-0.08 + i * 0.08, -0.32]], [0.032, 0.03]);
      p.box(y.color(28, 0.5), -0.17, -0.1, 0.32, 0.17, 0.03);
    }] });
  },
];

const bag = ({ tones, look }: Yard, roll: number) => (p: Pen) => {
  const tone = pick(tones, roll);
  p.arc(p.look.ink, 0.014, 0, 0.04, 0.05, Math.PI, TAU);
  p.box(tone, -0.09, 0.04, 0.18, 0.2, 0.01);
  p.limb(look.pale, [[-0.04, 0.04], [-0.08, -0.06]], [0.02, 0.018]);
  p.ball(p.look.single ? look.pale : near(look, 130, 0.5), 0.04, 0.02, 0.04);
};

/** Need a path from left to right */
const BROAD: readonly Folk[] = [
  (y) => { // Snow flies
    drawPerson(y.pen, wrapped(y), { hip: [-0.12, -0.45], neck: [-0.02, -0.75], hands: [[0.12, -0.6], [0.24, -0.76]], feet: [[-0.26, 0], [0.02, 0]], mood: 'shut' }, { chest: scarf(y.tones[0]), held: [null, shovel(y, -0.55, 0.3)] });
    for (const [x, dy, r] of [[0.74, -1.14, 0.06], [0.86, -1.2, 0.045], [0.84, -1.04, 0.035], [0.98, -1.1, 0.05], [0.96, -0.94, 0.03]]) y.pen.ball(y.snow, x, dy, r, r * 0.9, 0, 0.012);
  },
  (y) => { // Two who have not met since yesterday
    drawPerson(y.pen, wrapped(y), { hip: [-0.28, -0.46], neck: [-0.24, -0.78], hands: [[-0.14, -0.96], [-0.02, -0.62]], feet: [[-0.36, 0], [-0.2, 0]], face: 1, mood: 'laugh' }, { chest: scarf(y.tones[2]) });
    drawPerson(y.pen, wrapped(y), { hip: [0.28, -0.46], neck: [0.24, -0.78], hands: [[0.36, -0.52], [0.02, -0.62]], feet: [[0.36, 0], [0.2, 0]], face: -1, mood: 'smile' }, { chest: scarf(y.tones[0]) });
  },
  (y) => { // The sledge is the bus today
    const wood = y.color(30, 0.56);
    y.pen.line(y.line, 0.014, [-0.14, -0.52], [-0.38, -0.2]);
    y.pen.limb(y.color(4, 0.5), [[-0.92, -0.02], [-0.4, -0.02], [-0.32, -0.1]], [0.018, 0.018, 0.016]);
    for (const x of [-0.82, -0.5]) y.pen.line(wood, 0.03, [x, -0.03], [x, -0.12]);
    y.pen.box(wood, -0.94, -0.15, 0.54, 0.05, 0.015);
    y.pen.at(-0.68, -0.13, 0.72, (p) => drawPerson(p, wrapped(y, { child: true }), { hip: [0, -0.06], neck: [0, -0.38], hands: [[0.16, -0.5], [0.22, -0.3]], feet: [[0.3, -0.03], [0.34, -0.03]], mood: 'laugh' }, { chest: scarf(y.tones[1]) }));
    drawPerson(y.pen, wrapped(y), { hip: [0.08, -0.45], neck: [0.17, -0.75], hands: [[-0.14, -0.54], [0.3, -0.5]], feet: [[-0.1, -0.02], [0.24, 0]], mood: 'puff' });
  },
  (y) => { // On skis to the baker
    for (const dy of [0.02, -0.03]) y.pen.limb(y.color(4, 0.5), [[-0.42, dy], [0.36, dy], [0.46, dy - 0.05]], [0.014, 0.014, 0.012]);
    const stick = (turn: number) => (p: Pen) => p.at(0, 0, 1, (q) => { q.line(y.line, 0.018, [-0.05, 0], [0.56, 0]); q.ball(y.line, 0.5, 0, 0.012, 0.04); }, turn);
    drawPerson(y.pen, wrapped(y), { hip: [-0.06, -0.4], neck: [0.08, -0.68], hands: [[0.02, -0.52], [0.3, -0.54]], feet: [[-0.12, -0.03], [0.1, -0.02]], mood: 'shut' }, { chest: scarf(y.tones[2]), held: [stick(2.1), stick(1.95)] });
  },
  (y) => { // The dog helps
    drawPerson(y.pen, wrapped(y), { hip: [-0.26, -0.46], neck: [-0.24, -0.78], hands: [[-0.4, -0.52], [-0.06, -0.58]], feet: [[-0.34, 0], [-0.17, 0]], mood: 'laugh' }, { chest: scarf(y.tones[1]) });
    y.pen.at(0.3, 0, 0.6, (p) => {
      const coat = y.color(30, 0.54);
      p.limb(coat, [[0.3, -0.5], [0.42, -0.7]], [0.05, 0.025]);
      for (const x of [0.12, 0.28]) p.limb(coat, [[x, -0.3], [x + 0.03, -0.02]], [0.07, 0.05]);
      p.blob(coat, [[-0.24, -0.26], [0.04, -0.5], [0.34, -0.52], [0.36, -0.26], [0.1, -0.16], [-0.2, -0.1]]);
      p.limb(coat, [[-0.18, -0.2], [-0.36, 0]], [0.07, 0.05]);
      p.ball(coat, -0.3, -0.3, 0.15, 0.13);
      p.limb(coat, [[-0.36, -0.28], [-0.5, -0.2]], [0.08, 0.05]);
      p.ball(y.line, -0.53, -0.2, 0.035);
      p.limb(deep(y.look, coat, 0.35), [[-0.22, -0.4], [-0.12, -0.24]], [0.05, 0.05]);
      p.disc(y.line, -0.35, -0.34, 0.022);
      for (const [x, dy, r] of [[0.5, -0.1, 0.09], [0.64, -0.24, 0.06], [0.72, -0.06, 0.07]]) p.ball(y.snow, x, dy, r, r, 0, 0.014);
    }, 0, false, 0.036);
  },
  (y) => { // Tea over the corner
    y.pen.box(y.color(28, 0.46), -0.1, -0.36, 0.2, 0.36, 0.02);
    y.pen.at(0, -0.36, 1, (p) => { p.ball(y.tones[0], 0, -0.07, 0.075, 0.065); p.limb(y.tones[0], [[0.06, -0.07], [0.12, -0.13]], [0.02, 0.014]); p.ball(y.look.pale, 0, -0.14, 0.018); });
    for (const s of [-1, 1]) drawPerson(y.pen, wrapped(y), { hip: [s * 0.32, -0.46], neck: [s * 0.3, -0.78], hands: [[s * 0.36, -0.5], [s * 0.14, -0.66]], feet: [[s * 0.4, 0], [s * 0.25, 0]], face: s < 0 ? 1 : -1, arms: [-s, -s], mood: s < 0 ? 'smile' : 'laugh' }, { chest: scarf(y.tones[s < 0 ? 1 : 2]), held: [null, (p) => p.box(y.look.pale, -0.03, -0.075, 0.06, 0.07, 0.01)] });
  },
  (y) => { // A tree has to come home
    y.pen.at(0.02, -0.68, 0.72, (p) => {
      p.limb(y.color(28, 0.4), [[-0.72, 0], [-0.5, 0]], [0.035, 0.035]);
      for (let k = 0; k < 3; k++) p.poly(k % 2 ? light(y.look, y.color(150, 0.34), 0.15) : y.color(150, 0.34), [[-0.56 + k * 0.34, -0.24 + k * 0.05], [-0.04 + k * 0.32, 0], [-0.56 + k * 0.34, 0.24 - k * 0.05]]);
    }, -0.04, false, 0.02);
    for (const [x, tone] of [[-0.34, 0], [0.32, 1]] as const) drawPerson(y.pen, wrapped(y), { hip: [x, -0.42], neck: [x + 0.02, -0.7], hands: [[x + 0.08, -0.6], [x + 0.1, -0.64]], feet: [[x - 0.13, 0], [x + 0.11, 0]], face: 1, mood: tone ? 'puff' : 'smile' }, { chest: scarf(y.tones[tone]) });
  },
];

// ── On top of the snow ─────────

const SITTERS: readonly Folk[] = [
  ({ pen, look, color, line, own }) => { // The cat walks where it likes
    const coat = pick([color(28, 0.58), lerpColor(line, look.pale, 0.2), color(24, 0.4)], own());
    pen.limb(coat, [[-0.3, -0.34], [-0.5, -0.5], [-0.46, -0.74]], [0.045, 0.04, 0.035]);
    for (const [x, x2] of [[-0.22, -0.3], [0.18, 0.28]]) pen.limb(deep(look, coat, 0.2), [[x, -0.28], [x2, -0.01]], [0.05, 0.035]);
    pen.blob(coat, [[-0.34, -0.38], [-0.1, -0.44], [0.2, -0.46], [0.32, -0.34], [0.18, -0.2], [-0.12, -0.22], [-0.32, -0.22]]);
    for (const [x, x2] of [[-0.27, -0.18], [0.24, 0.14]]) pen.limb(coat, [[x, -0.28], [x2, -0.01]], [0.055, 0.035]);
    for (const s of [0, 1]) pen.poly(coat, [[0.24 + s * 0.14, -0.58], [0.26 + s * 0.16, -0.74], [0.38 + s * 0.12, -0.6]]);
    pen.ball(coat, 0.36, -0.5, 0.15, 0.13);
    for (const x of [0.36, 0.46]) pen.arc(look.night || look.single ? look.pale : light(look, coat, 0.8), 0.022, x, -0.51, 0.026, Math.PI, TAU);
    pen.disc(color(350, 0.66), 0.42, -0.46, 0.018, 0.014);
  },
  ({ pen, look, color, line, snow, tones }) => { // Snowman, better dressed than most
    pen.ball(snow, 0, -0.24, 0.27, 0.25);
    pen.ball(snow, 0, -0.62, 0.19, 0.18);
    pen.ball(snow, 0, -0.93, 0.15, 0.14);
    pen.limb(tones[0], [[-0.13, -0.8], [0, -0.77], [0.13, -0.8]], [0.045, 0.045, 0.045]);
    pen.limb(tones[0], [[0.08, -0.78], [0.13, -0.55]], [0.04, 0.035]);
    pen.limb(color(28, 0.6), [[0.0, -0.92], [0.18, -0.9]], [0.032, 0.008]);
    for (const x of [-0.05, 0.05]) pen.disc(line, x, -0.98, 0.018);
    for (const y of [-0.64, -0.55, -0.3]) pen.disc(line, 0, y, 0.022);
    pen.box(line, -0.17, -1.09, 0.34, 0.045, 0.01);
    pen.box(line, -0.11, -1.29, 0.22, 0.21, 0.01);
    pen.flat(look.pale, -0.11, -1.14, 0.22, 0.04);
    for (const s of [-1, 1]) pen.limb(color(28, 0.4), [[s * 0.16, -0.66], [s * 0.36, -0.8]], [0.016, 0.01]);
  },
  ({ pen, look, color, snow }) => { // A fir bends under the snow
    const green = color(155, look.night ? 0.28 : 0.34);
    pen.box(color(28, 0.36), -0.05, -0.14, 0.1, 0.16);
    for (let k = 0; k < 3; k++) {
      const [w, top] = [0.36 - k * 0.08, -0.42 - k * 0.27];
      pen.blob(green, [[-w, top + 0.3], [0, top - 0.06], [w, top + 0.3], [w * 0.3, top + 0.25], [-w * 0.3, top + 0.27]]);
      pen.blob(snow, [[-w * 0.8, top + 0.2], [0, top - 0.08], [w * 0.7, top + 0.18], [w * 0.2, top + 0.12], [-w * 0.3, top + 0.17]], 0.012);
    }
  },
  ({ pen, look, color, snow, tones }) => { // Only the chimney looks out, and somebody waves
    const brick = color(12, 0.46);
    for (const k of [0, 1, 2]) pen.disc(withAlpha(look.pale, 0.8), 0.06 + k * 0.08, -0.66 - k * 0.15, 0.06 + k * 0.026);
    pen.box(brick, -0.13, -0.52, 0.26, 0.54, 0.01);
    for (const y of [-0.4, -0.27, -0.14]) pen.line(deep(look, brick, 0.35), 0.014, [-0.12, y], [0.12, y]);
    pen.blob(snow, [[-0.19, -0.5], [-0.12, -0.61], [0.12, -0.61], [0.19, -0.5]]);
    pen.limb(tones[1], [[0.3, 0], [0.32, -0.2], [0.4, -0.3]], [0.045, 0.04, 0.035]);
    pen.ball(tones[2], 0.42, -0.36, 0.06, 0.065);
    pen.blob(snow, [[-0.4, 0.04], [-0.2, -0.05], [0.1, -0.04], [0.4, -0.05], [0.5, 0.04]]);
  },
  ({ pen, color, snow, line }) => { // A bird table and its guests
    pen.box(color(28, 0.5), -0.03, -0.42, 0.06, 0.44);
    pen.box(color(28, 0.58), -0.24, -0.46, 0.48, 0.05);
    for (const x of [-0.2, 0.17]) pen.box(color(28, 0.5), x, -0.66, 0.03, 0.2);
    pen.poly(color(28, 0.44), [[-0.32, -0.64], [0, -0.84], [0.32, -0.64]]);
    pen.blob(snow, [[-0.35, -0.66], [0, -0.96], [0.35, -0.66], [0, -0.8]]);
    for (const [x, y, s] of [[-0.05, -0.5, 1], [0.08, -0.5, -1], [0.3, -0.9, -1]]) pen.at(x, y, 1, (p) => {
      p.blob(color(24, 0.4), [[-0.09, -0.02], [-0.02, -0.08], [0.06, -0.06], [0.05, 0.02], [-0.03, 0.03]]);
      p.disc(color(8, 0.56), 0.03, 0.0, 0.03);
      p.disc(line, 0.04, -0.045, 0.01);
      p.facet(color(44, 0.74), [0.065, -0.045], [0.1, -0.03], [0.065, -0.025]);
    }, 0, s < 0);
  },
];

// ── Houses, one unit wide, up to the windows in snow ─────────

function drawHouse(pen: Pen, { look, line, snow, color }: Yard, wall: string, kind: number, deepness: number, lamp: string) {
  const high = [0.5, 0.62, 0.4][kind];
  const trim = light(look, wall, 0.62);
  // The front, and its gable
  const gable: readonly Dot[] = kind === 1 ? [[-0.4, 0.06], [-0.4, -high], [0.4, -high], [0.4, 0.06]] : [[-0.42, 0.06], [-0.42, -high], [0, -high - 0.36], [0.42, -high], [0.42, 0.06]];
  pen.box(color(12, 0.42), 0.18, -high - 0.42, 0.13, 0.36, 0.01);
  for (const k of [0, 1, 2]) pen.disc(withAlpha(look.pale, 0.75), 0.26 + k * 0.07, -high - 0.52 - k * 0.12, 0.05 + k * 0.022);
  pen.poly(wall, gable);
  pen.clip((c) => {
    for (const spot of gable) c.lineTo(...spot);
  }, () => {
    if (kind === 2) for (let i = -4; i <= 4; i++) pen.line(deep(look, wall, 0.22), 0.01, [i * 0.095, 0.1], [i * 0.095, -1]);
    else for (let i = 0; i < 9; i++) pen.line(deep(look, wall, 0.2), 0.009, [-0.5, -i * 0.1], [0.5, -i * 0.1]);
  });
  for (const x of kind === 2 ? [] : [-0.27, 0.27]) {
    pen.box(lamp, x - 0.085, -high + 0.12, 0.17, 0.2, 0.01);
    pen.line(trim, 0.02, [x, -high + 0.12], [x, -high + 0.32]);
    pen.line(trim, 0.02, [x - 0.085, -high + 0.22], [x + 0.085, -high + 0.22]);
    pen.blob(snow, [[x - 0.12, -high + 0.34], [x, -high + 0.29], [x + 0.12, -high + 0.34], [x, -high + 0.37]]);
  }
  if (kind !== 1) pen.ball(lamp, 0, -high - 0.1, 0.055, 0.055);
  // The roof carries its share
  if (kind === 1) pen.blob(snow, [[-0.5, -high + 0.03], [-0.48, -high - 0.12], [-0.2, -high - 0.22], [0.1, -high - 0.2], [0.38, -high - 0.21], [0.5, -high - 0.1], [0.5, -high + 0.03], [0.2, -high + 0.06], [-0.1, -high + 0.02]]);
  else pen.blob(snow, [[-0.54, -high + 0.09], [-0.52, -high - 0.05], [-0.26, -high - 0.3], [0, -high - 0.52], [0.26, -high - 0.3], [0.52, -high - 0.05], [0.54, -high + 0.09], [0.4, -high + 0.05], [0.2, -high - 0.14], [0, -high - 0.31], [-0.2, -high - 0.14], [-0.4, -high + 0.05]]);
  // Snow against the wall, open only at the door
  pen.blob(snow, [[-0.56, 0.09], [-0.42, -0.08], [-0.24, -0.05], [-0.14, 0.02], [-0.16, 0.1]], 0);
  pen.blob(snow, [[0.56, 0.09], [0.42, -0.1], [0.24, -0.04], [0.14, 0.02], [0.16, 0.1]], 0);
  const step = deepness;
  const door = distinct(wall, [color(150, 0.4), color(40, 0.66), look.pale], 70);
  pen.box(trim, -0.13, step - 0.42, 0.26, 0.42, [0.05, 0.05, 0, 0]);
  pen.box(door, -0.1, step - 0.39, 0.2, 0.39, [0.04, 0.04, 0, 0]);
  pen.arc(color(150, 0.44), 0.03, 0, step - 0.26, 0.045, 0, TAU);
  pen.disc(color(4, 0.52), 0, step - 0.215, 0.018);
  pen.disc(line, 0.065, step - 0.17, 0.012);
}

function plough(pen: Pen, { look, line, snow, color, tones, own, path }: Yard) {
  const body = color(30, 0.6);
  for (const x of [-0.42, 0.24]) {
    pen.ball(line, x, -0.13, 0.13);
    pen.disc(look.pale, x, -0.13, 0.055);
  }
  pen.box(body, -0.6, -0.5, 1, 0.34, 0.04);
  pen.box(tones[1], -0.62, -0.72, 0.52, 0.26, 0.02);
  pen.blob(snow, [[-0.6, -0.72], [-0.4, -0.86], [-0.2, -0.82], [-0.1, -0.72]]);
  pen.box(body, -0.06, -0.92, 0.42, 0.46, [0.06, 0.1, 0, 0]);
  pen.box(lerpColor(color(200, 0.8), look.pale, 0.3), 0.0, -0.86, 0.32, 0.26, 0.03);
  pen.at(0.13, -0.68, 0.11, (p) => drawHead(p, { ...wearOf(look, own, path, tones), hat: 'bobble', hatColor: tones[0] }, 1, 'smile'), 0, false, 0.14);
  pen.box(color(8, 0.56), 0.08, -0.99, 0.1, 0.07, 0.02);
  pen.blob(color(48, 0.76), [[0.56, -0.44], [0.72, -0.3], [0.66, -0.02], [0.5, 0.03], [0.56, -0.2]]);
  for (const [x, y, r] of [[0.76, -0.04, 0.12], [0.86, -0.18, 0.09], [0.94, -0.03, 0.09], [0.84, -0.32, 0.06], [1.02, -0.2, 0.05]]) pen.ball(snow, x, y, r, r, 0, 0.014);
}

/** The car has not moved for days, and has been given a hat */
function snowedCar(pen: Pen, { look, line, snow, color, tones }: Yard) {
  for (const x of [-0.34, 0.34]) {
    pen.ball(line, x, -0.08, 0.13);
    pen.disc(look.pale, x, -0.08, 0.055);
  }
  pen.blob(tones[2 % tones.length], [[-0.62, -0.1], [-0.6, -0.34], [-0.34, -0.42], [0.3, -0.42], [0.6, -0.32], [0.64, -0.1], [0.3, -0.12], [-0.3, -0.12]]);
  pen.blob(color(200, 0.76), [[-0.34, -0.4], [-0.24, -0.62], [0.18, -0.62], [0.34, -0.4]]);
  pen.line(tones[2 % tones.length], 0.04, [-0.02, -0.62], [-0.02, -0.4]);
  pen.blob(snow, [[-0.68, -0.28], [-0.6, -0.46], [-0.4, -0.52], [-0.3, -0.72], [-0.06, -0.84], [0.2, -0.76], [0.34, -0.54], [0.58, -0.46], [0.68, -0.28], [0.4, -0.4], [0.22, -0.6], [-0.2, -0.58], [-0.4, -0.38]]);
  pen.at(-0.04, -0.68, 0.2, (p) => drawHat(p, 'bobble', tones[0], true), 0, false, 0.07);
  pen.ball(color(48, 0.86), 0.58, -0.24, 0.05, 0.06);
}

// scheme-mode: semantic — bg tints the snow, foregrounds give coats, doors and shovels
export const snowShovelMazes: PatternGenerator = {
  name: 'snow-shovel-mazes',
  displayName: 'Snow Shovel Mazes',
  description:
    'After the big snow everybody shovels a way out, and the ways have become a maze: neighbours meet at corners, a postman turns for the third time, children build a tunnel, a snowed-in car has a hat and a cat walks on top of it all.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pathWidth = getParam(options, paramDefs, 'pathWidth');
    const snowDepth = getParam(options, paramDefs, 'snowDepth');
    const neighbours = getParam(options, paramDefs, 'neighbours');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 62);
    const [slideX, slideY, firstBroad, firstNarrow, firstSitter, folkStep] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 5], folkStep);
    const wayAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const topAt = forkPlaces(rand);

    const line = lerpColor(ink, single ? brights[0] : near(look, 220, 0.2), 0.25);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const blue = (level: number) => (single ? toned(look, brights[0], level) : lerpColor(vivid(look, 214, level * 100), bg, 0.06));
    const snow = lerpColor(pale, blue(0.6), night ? 0.24 : 0.06);
    const lip = lerpColor(pale, blue(0.8), night ? 0.05 : 0);
    const walls = night ? [0.42, 0.34, 0.27].map(blue) : [0.68, 0.58, 0.5].map(blue);
    const path = blue(night ? 0.4 : 0.78);
    const tones = single ? [0.16, 0.5, 0.92].map((level) => toned(look, brights[0], level)) : [color(4, 0.5), color(46, 0.76), color(150, 0.42), color(290, 0.46), color(24, 0.6)];
    const houses = single ? [0.3, 0.44, 0.2].map((level) => toned(look, brights[0], level)) : [color(6, 0.42), color(42, 0.7), color(155, 0.38), color(320, 0.5)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [slideX - 0.5, (slideY - 0.5) * 2.4 + 0.3];
    const wide = 0.5 * pathWidth;
    const sunk = 0.05 + snowDepth * 0.27;
    // Four rows of paths and one of road
    const [pitch, period] = [0.92, 5];
    const roadPitch = 1.24;
    const rowY = (row: number) => {
      const [turn, rest] = [Math.floor(row / period), wrap(row, period)];
      return offY + turn * (4 * pitch + roadPitch) + (rest === 0 ? 0 : (roadPitch - pitch) / 2 + rest * pitch);
    };
    const isRoad = (row: number) => wrap(row, period) === 0;
    // Every house is alone in its cell; its door leads to the cell below
    const isHouse = (row: number, col: number) => {
      const rest = wrap(row, period);
      return (rest === 2 || rest === 4) && wrap(col + (rest === 4 ? 2 : 0) + Math.floor(row / period), 4) === 0;
    };
    const opensUp = (row: number, col: number): boolean => {
      if (isHouse(row, col)) return false;
      if (isHouse(row - 1, col)) return true;
      const [a, b] = rolls(wayAt(row, col), 2);
      if (isRoad(row)) return a < 0.4;
      return a < 0.5 || isHouse(row, col - 1) || b < 0.14;
    };
    const opensLeft = (row: number, col: number): boolean => {
      if (isRoad(row)) return true;
      if (isHouse(row, col) || isHouse(row, col - 1)) return false;
      const [a, , b] = rolls(wayAt(row, col), 3);
      return a >= 0.5 || b < 0.14 || isHouse(row - 1, col);
    };

    const [firstCol, lastCol] = [Math.floor(-halfX - offX) - 1, Math.ceil(halfX - offX) + 1];
    let firstRow = 0;
    while (rowY(firstRow) > -halfY - 1.2) firstRow--;
    let lastRow = 0;
    while (rowY(lastRow) < halfY + 1.6) lastRow++;
    const [colX, rows] = [(col: number) => offX + col, Array.from({ length: lastRow - firstRow + 1 }, (_, i) => firstRow + i)];
    const cols = Array.from({ length: lastCol - firstCol + 1 }, (_, i) => firstCol + i);

    // The snow has soft hills on it
    pen.flat(snow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const row of rows) for (const col of cols) {
      const [a, b, c] = rolls(topAt(row, col), 3);
      pen.disc(withAlpha(blue(night ? 0.42 : 0.82), 0.45), colX(col) + 0.4 + a * 0.2, rowY(row) + 0.5 + b * 0.1, 0.14 + c * 0.1, 0.045 + a * 0.03);
    }

    // All ways as one shape
    const ways = (dy: number, grow: number) => (c: Ctx) => {
      const r = wide / 2 + grow;
      for (const row of rows) for (const col of cols) {
        const [x, y] = [colX(col), rowY(row) + dy];
        if (isRoad(row)) {
          c.moveTo(x - 1.02, y - 0.42 - grow);
          c.rect(x - 1.02, y - 0.42 - grow, 1.04, 0.84 + grow * 2);
        } else {
          if (!isHouse(row, col)) {
            c.moveTo(x + r, y);
            c.arc(x, y, r, 0, TAU);
          }
          if (opensLeft(row, col)) c.rect(x - 1, y - r, 1, r * 2);
        }
        if (opensUp(row, col)) c.rect(x - r, rowY(row - 1) + dy, r * 2, y - rowY(row - 1) - dy);
      }
    };
    pen.form(lerpColor(blue(night ? 0.5 : 0.7), snow, 0.55), ways(-0.02, 0.075), 0);
    pen.form(lip, ways(0, 0.045), 0);
    pen.form(walls[0], ways(0, 0), 0);
    pen.clip(ways(0, 0), () => {
      for (const k of [1, 2]) pen.form(walls[k], ways((sunk * k) / 3, 0), 0);
      pen.form(path, ways(sunk, 0), 0);
      // Footprints and tyre marks
      const mark = blue(night ? 0.31 : 0.66);
      for (const row of rows) for (const col of cols) {
        const [x, y] = [colX(col), rowY(row) + sunk * 0.8];
        if (isRoad(row)) {
          for (const dy of [-0.16, 0.02, 0.18]) for (let i = 0; i < 6; i++) pen.line(mark, 0.03, [x + i / 6, y + dy], [x + i / 6 + 0.09, y + dy + 0.03]);
          continue;
        }
        if (isHouse(row, col)) continue;
        if (opensLeft(row, col)) for (let i = 0; i < 6; i++) pen.disc(mark, x - 0.9 + i * 0.16, y + (i % 2 ? 0.03 : -0.03), 0.026, 0.014);
        if (opensUp(row, col) && !isHouse(row - 1, col)) for (let i = 0; i < 4; i++) pen.disc(mark, x + (i % 2 ? 0.035 : -0.035), y - 0.2 - i * 0.15, 0.016, 0.026);
      }
    });

    // From the back to the front
    const size = 0.52;
    for (const row of rows) {
      const y = rowY(row);
      if (y - 1.4 > halfY || y + 0.8 < -halfY) continue;
      const yard = (p: Pen, col: number, k: number): Yard => ({ pen: p, look, line, path, snow, tones, color, own: folkAt(row, col, k) });
      for (const col of cols) {
        const x = colX(col);
        if (Math.abs(x) > halfX + 1.2) continue;
        const own = rolls(folkAt(row, col), 6);
        if (isRoad(row)) {
          const kind = wrap(col + Math.floor(row / period) * 2 + Math.floor(firstSitter * 5), 5);
          if (kind === 0) pen.at(x, y + sunk + 0.12, 0.86, (p) => plough(p, yard(p, col, 1)), 0, false, 0.018);
          else if (kind === 2) pen.at(x + 0.1, y + sunk + 0.08, 0.7, (p) => snowedCar(p, yard(p, col, 1)), 0, own[1] < 0.5, 0.02);
          else if (own[0] < neighbours + 0.1) {
            const n = wrap(col * stride + row * 2 + Math.floor(firstBroad * BROAD.length), BROAD.length);
            pen.at(x, y + sunk + 0.02 + own[2] * 0.12, size, (p) => BROAD[n](yard(p, col, 2)), 0, own[1] < 0.5, 0.026);
          }
        } else if (isHouse(row, col)) {
          const kind = wrap(col + row, 3);
          pen.at(x, y - 0.03, 1, (p) => drawHouse(p, yard(p, col, 1), pick(houses, own[0]), kind, sunk + 0.05, night ? color(46, 0.76) : color(46, 0.82)));
        } else {
          const [left, right] = [opensLeft(row, col), opensLeft(row, col + 1)];
          const broad = left && right;
          const below = opensUp(row + 1, col);
          if (own[0] < neighbours) {
            const list = broad ? BROAD : NARROW;
            const n = wrap((col + row * 2) * stride + Math.floor((broad ? firstBroad : firstNarrow) * list.length), list.length);
            const draw = () => pen.at(x + (own[2] - 0.5) * 0.06, y + sunk + 0.02, size, (p) => list[n](yard(p, col, 2)), 0, own[1] < 0.5, 0.026);
            // The near wall hides the feet when the snow is deep
            if (below) draw();
            else pen.clip((c) => c.rect(x - 1.4, y - 1.6, 2.8, 1.6 + wide / 2), draw);
          }
          // A tunnel, dug by the smallest
          if (!opensUp(row, col) && left && own[3] < 0.3 && !isHouse(row - 1, col)) pen.at(x - 0.5, y - wide / 2 + sunk, 0.42, (p) => {
            const child = yard(p, col, 3);
            const hole = (c: Ctx) => {
              c.moveTo(-0.3, 0);
              c.bezierCurveTo(-0.34, -0.66, 0.34, -0.66, 0.3, 0);
              c.closePath();
            };
            p.form(lip, (c) => {
              c.moveTo(-0.38, 0);
              c.bezierCurveTo(-0.44, -0.8, 0.44, -0.8, 0.38, 0);
              c.closePath();
            }, 0);
            p.form(blue(night ? 0.14 : 0.3), hole, 0);
            if (own[4] < neighbours + 0.15) {
              const wear = wrapped(child, { child: true, hat: 'bobble' });
              p.at(0, -0.24, 0.17, (h) => drawHead(h, wear, 0, 'laugh'), 0, false, 0.13);
              for (const s of [-1, 1]) p.limb(wear.top, [[s * 0.08, -0.03], [s * 0.2, 0.04]], [0.05, 0.045]);
            }
          }, 0, false, 0.03);
        }
        // Between four cells there is room for a cat
        const corner = isRoad(row) || isRoad(row + 1);
        const topper = wrap(col * 2 + row * 3 + Math.floor(firstSitter * SITTERS.length), SITTERS.length);
        if (own[5] < (corner ? 0.2 : 0.42) && !isHouse(row + 1, col) && !isHouse(row + 1, col + 1)) pen.at(x + 0.5, (y + rowY(row + 1)) / 2 + 0.1 + (isRoad(row) ? 0.12 : 0), 0.44, (p) => {
          p.disc(withAlpha(blue(night ? 0.25 : 0.6), 0.4), 0.05, 0.01, 0.34, 0.07);
          SITTERS[topper](yard(p, col, 4));
        }, 0, own[4] < 0.5, 0.03);
      }
    }
    // Some flakes are late
    const cell = 0.42;
    for (let j = Math.floor((-halfY - offY) / cell); j <= Math.ceil((halfY - offY) / cell); j++) for (let i = Math.floor((-halfX - offX) / cell); i <= Math.ceil((halfX - offX) / cell); i++) {
      const [a, b, c, d] = rolls(topAt(j, i, 1), 4);
      if (d < snowDepth * 0.7) pen.disc(withAlpha(lip, 0.95), offX + (i + a) * cell, offY + (j + b) * cell, 0.012 + c * 0.012);
    }
    ctx.restore();
  },
};
