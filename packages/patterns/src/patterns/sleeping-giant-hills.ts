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
  { type: 'slider', key: 'giantSize', label: 'Giant Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sleep', label: 'Sleep', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'countryside', label: 'Countryside', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── The land ─────────

interface Land {
  pen: Pen;
  look: Look;
  line: string;
  skin: string;
  skinLow: string;
  skinHigh: string;
  cheek: string;
  /** Leaves, light to dark */
  leaves: readonly string[];
  hedge: string;
  fields: readonly string[];
  soil: string;
  road: string;
  roofs: readonly string[];
  wall: string;
  cloud: string;
  water: string;
  sheet: string;
  /** Tiny things are left out below this size in pixels */
  fine: boolean;
  countryside: number;
  sleep: number;
  own: Rand;
  person: (x: number, y: number, k: number, size?: number) => void;
}

/** Height of the land at any x, smooth through the given points */
function ridge(points: readonly Dot[]): (x: number) => number {
  return (x) => {
    const last = points.length - 1;
    if (x <= points[0][0]) return points[0][1];
    if (x >= points[last][0]) return points[last][1];
    let i = 0;
    while (points[i + 1][0] < x) i++;
    const slope = (k: number) => {
      const [a, b] = [points[Math.max(0, k - 1)], points[Math.min(last, k + 1)]];
      return (b[1] - a[1]) / (b[0] - a[0]);
    };
    const [a, b] = [points[i], points[i + 1]];
    const wide = b[0] - a[0];
    const t = (x - a[0]) / wide;
    const [t2, t3] = [t * t, t * t * t];
    return (2 * t3 - 3 * t2 + 1) * a[1] + (t3 - 2 * t2 + t) * slope(i) * wide * 0.9 + (3 * t2 - 2 * t3) * b[1] + (t3 - t2) * slope(i + 1) * wide * 0.9;
  };
}

/** Tree tops side by side: a wood, a beard, eyebrows */
function wood({ pen, leaves, line, look }: Land, spots: readonly (readonly [number, number, number])[], rim = 0.011) {
  spots.forEach(([x, y, r], i) => {
    const tone = leaves[(i * 7 + Math.floor(i / 3)) % leaves.length];
    pen.form(tone, (c) => c.arc(x, y, r, 0, TAU), rim, line);
    pen.disc(lerpColor(tone, look.pale, 0.24), x - r * 0.28, y - r * 0.32, r * 0.42, r * 0.34);
  });
}

function pine({ pen, leaves, line }: Land, x: number, y: number, h: number, turn = 0) {
  pen.at(x, y, h, (p) => {
    p.line(line, 0.12, [0, 0.05], [0, -0.3]);
    p.form(leaves[leaves.length - 1], (c) => {
      c.moveTo(0, -1);
      c.lineTo(0.2, -0.62);
      c.lineTo(0.12, -0.62);
      c.lineTo(0.3, -0.14);
      c.lineTo(-0.3, -0.14);
      c.lineTo(-0.12, -0.62);
      c.lineTo(-0.2, -0.62);
      c.closePath();
    }, 0.07, line);
  }, turn);
}

function sheep({ pen, cloud, line }: Land, x: number, y: number, s: number, flip = false) {
  pen.at(x, y, s, (p) => {
    for (const dx of [-0.26, 0.2]) p.line(line, 0.12, [dx, -0.2], [dx, 0.04]);
    p.form(cloud, (c) => {
      for (const [a, b, r] of [[-0.3, -0.42, 0.26], [0, -0.52, 0.3], [0.26, -0.42, 0.26], [-0.1, -0.3, 0.26], [0.14, -0.3, 0.24]]) {
        c.moveTo(a + r, b);
        c.arc(a, b, r, 0, TAU);
      }
    }, 0.1, line);
    p.ball(line, 0.54, -0.5, 0.17, 0.13, 0.5, 0);
  }, 0, flip);
}

function cottage({ pen, wall, roofs, line, look }: Land, x: number, y: number, s: number, k: number) {
  const roof = roofs[wrap(k, roofs.length)];
  pen.at(x, y, s, (p) => {
    const [w, h] = [0.5 + (k % 3) * 0.12, 0.5 + (k % 2) * 0.2];
    p.form(wall, (c) => c.rect(-w, -h, w * 2, h), 0.09, line);
    p.form(roof, (c) => {
      c.moveTo(-w - 0.16, -h);
      c.lineTo(-w + 0.24, -h - 0.5);
      c.lineTo(w - 0.24, -h - 0.5);
      c.lineTo(w + 0.16, -h);
      c.closePath();
    }, 0.09, line);
    p.flat(line, -w + 0.16, -0.34, 0.22, 0.34);
    p.flat(near(look, 48, 0.8), w - 0.42, -h * 0.76, 0.24, 0.22);
    if (k % 3 === 0) p.form(wall, (c) => c.rect(w * 0.3, -h - 0.76, 0.18, 0.36), 0.08, line);
  });
}

/** A church that rings very softly */
function church({ pen, wall, roofs, line, look }: Land, x: number, y: number, s: number) {
  pen.at(x, y, s, (p) => {
    p.form(wall, (c) => c.rect(-0.3, -0.62, 1.1, 0.62), 0.08, line);
    p.form(roofs[0], (c) => {
      c.moveTo(-0.3, -0.62);
      c.lineTo(-0.3, -1.06);
      c.lineTo(0.66, -1.06);
      c.lineTo(0.92, -0.62);
      c.closePath();
    }, 0.08, line);
    p.form(wall, (c) => c.rect(-0.7, -1.4, 0.56, 1.4), 0.08, line);
    p.form(roofs[0], (c) => {
      c.moveTo(-0.82, -1.4);
      c.lineTo(-0.42, -2.3);
      c.lineTo(-0.02, -1.4);
      c.closePath();
    }, 0.08, line);
    p.disc(line, -0.42, -1.12, 0.15, 0.18);
    p.disc(near(look, 46, 0.76), -0.42, -1.08, 0.09, 0.1);
    for (const dx of [0.1, 0.46]) p.flat(line, dx, -0.42, 0.14, 0.26, [0.07, 0.07, 0, 0]);
    for (const k of [0, 1]) for (const side of [-1, 1]) p.arc(line, 0.05, -0.42, -1.12, 0.52 + k * 0.2, side > 0 ? -0.45 : Math.PI - 0.45, side > 0 ? 0.45 : Math.PI + 0.45);
  });
}

function village(land: Land, x: number, y: number, s: number, k: number, count: number) {
  const spread = 1.5 * s;
  if (count > 3) church(land, x - spread * 0.4, y - s * 0.35, s * 0.9);
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count - 0.5;
    cottage(land, x + t * spread * count * 0.72, y + (i % 2 ? 0.16 : -0.08) * s, s * (0.86 + (i % 3) * 0.1), k + i * 2);
  }
  if (land.fine) for (let i = 0; i <= count; i++) wood(land, [[x + (i / count - 0.5) * spread * count * 0.8, y + s * 0.1, s * 0.26]], 0.008);
}

/** Breath that turns into small clouds */
function breath({ pen, cloud, line, sleep }: Land, x: number, y: number, way: number) {
  const count = Math.round(1 + sleep * 3);
  for (let i = 0; i < count; i++) {
    const s = (0.026 + i * 0.017) * (0.6 + sleep * 0.6);
    const [cx, cy] = [x + way * (i * 0.085 + 0.02 * i * i), y - i * 0.075];
    pen.form(cloud, (c) => {
      c.moveTo(cx - s * 2, cy + s * 0.6);
      c.arc(cx - s * 1.2, cy, s * 0.85, Math.PI * 0.7, Math.PI * 1.6);
      c.arc(cx, cy - s * 0.6, s * 1.15, Math.PI * 1.1, Math.PI * 1.9);
      c.arc(cx + s * 1.3, cy, s * 0.8, Math.PI * 1.4, Math.PI * 0.35);
      c.closePath();
    }, 0.01, lerpColor(cloud, line, 0.6));
  }
}

// ── The blanket of fields ─────────

type Spread = (u: number, v: number) => Dot;

/**
 * Fields over a body. `u` runs along it and `v` from the ridge (0) down to the
 * hem (1), so furrows and hedges bend with the form.
 */
function blanket(land: Land, height: (x: number) => number, x0: number, x1: number, vines: readonly Dot[]) {
  const { pen, line, hedge, fields, soil, leaves, look, fine, countryside, own, road } = land;
  const steps = 46;
  const top = Array.from({ length: steps + 1 }, (_, i): Dot => {
    const x = mix(x0, x1, i / steps);
    return [x, -height(x)];
  });
  const outline = (c: Ctx) => {
    c.moveTo(x0, 0.2);
    for (const point of top) c.lineTo(...point);
    c.lineTo(x1, 0.2);
    c.closePath();
  };
  const at: Spread = (u, v) => {
    const x = mix(x0, x1, u) + (0.5 - v) * 0.16 * Math.sin(u * 5);
    return [x, -height(x) * Math.cos((v * Math.PI) / 2) ** 0.9 + 0.13 * v];
  };
  pen.form(fields[0], outline, 0.022, line);
  const run = (from: Dot, to: Dot, count = 7): Dot[] => Array.from({ length: count + 1 }, (_, i) => at(mix(from[0], to[0], i / count), mix(from[1], to[1], i / count)));
  pen.clip(outline, () => {
    const wide = Math.round(4 + countryside * 5);
    const bands = [-0.05, 0.42, 0.72, 1.04];
    for (let band = 0; band < 3; band++) {
      const cuts = Array.from({ length: wide + 2 }, (_, i) => (i - 0.5 + (own() - 0.5) * 0.5 + band * 0.33) / wide);
      for (let i = 0; i <= wide; i++) {
        const [ua, ub] = [i === 0 ? -0.05 : cuts[i], i === wide ? 1.05 : cuts[i + 1]];
        const [va, vb] = [bands[band], bands[band + 1]];
        const roll = own();
        const pickField = own();
        const mid = at((ua + ub) / 2, 0)[0];
        const vine = band < 2 && vines.some(([a, b]) => mid > a && mid < b);
        const kind = vine ? 2 : Math.floor(roll * 7);
        const tone = kind === 1 ? soil : fields[Math.floor(pickField * fields.length)];
        const shape = (c: Ctx) => {
          for (const point of [...run([ua, va], [ub, va]), ...run([ub, va], [ub, vb], 4), ...run([ub, vb], [ua, vb]), ...run([ua, vb], [ua, va], 4)]) c.lineTo(...point);
          c.closePath();
        };
        pen.form(tone, shape, 0);
        const dim = lerpColor(tone, line, 0.24);
        const lit = lerpColor(tone, look.pale, 0.34);
        const rows = fine ? 6 : 3;
        if (kind === 0 || kind === 5) for (let k = 1; k < rows * 1.6; k++) pen.curve(kind ? lit : dim, 0.011, run([mix(ua, ub, k / (rows * 1.6)), va], [mix(ua, ub, k / (rows * 1.6)), vb], 4));
        else if (kind === 1) for (let k = 1; k < rows; k++) pen.curve(dim, 0.012, run([ua, mix(va, vb, k / rows)], [ub, mix(va, vb, k / rows)]));
        else if (kind === 2 || kind === 3) {
          const many = fine ? 7 : 4;
          for (let k = 1; k < rows * 0.8; k++) {
            const v = mix(va, vb, k / (rows * 0.8));
            if (kind === 2) pen.curve(dim, 0.007, run([ua, v], [ub, v]));
            for (let j = 0; j < many; j++) {
              const [x, y] = at(mix(ua, ub, (j + 0.5) / many), v);
              pen.disc(kind === 2 ? leaves[(j + k) % leaves.length] : lit, x, y - 0.008, kind === 2 ? 0.02 : 0.014, kind === 2 ? 0.017 : 0.01);
            }
          }
        } else if (kind === 4 && fine) for (let k = 0; k < 9; k++) {
          const [x, y] = at(mix(ua, ub, 0.14 + ((k * 0.37) % 0.76)), mix(va, vb, 0.2 + ((k * 0.61) % 0.66)));
          pen.line(dim, 0.009, [x - 0.012, y], [x, y - 0.016], [x + 0.012, y]);
        }
      }
      // Hedges between the fields
      const stitch = (points: Dot[]) => {
        pen.curve(hedge, 0.013, points);
        if (fine) for (let k = 0; k < points.length; k++) pen.disc(k % 2 ? hedge : lerpColor(hedge, look.pale, 0.16), points[k][0], points[k][1] - 0.006, 0.0145, 0.012);
      };
      if (band > 0) stitch(run([-0.05, bands[band]], [1.05, bands[band]], 34));
      for (let i = 1; i <= wide; i++) stitch(run([cuts[i], bands[band]], [cuts[i], bands[band + 1]], 5));
    }
    // Shade under the ridge and a road over the body
    const lane = Array.from({ length: 19 }, (_, i) => at(-0.03 + i * 0.06, 0.56 + 0.2 * Math.sin(i * 0.72 + own() * 0.2)));
    pen.curve(line, 0.044, lane);
    pen.curve(road, 0.03, lane);
    for (let i = 0; i < Math.round(2 + countryside * 5); i++) {
      const [a, b] = [own(), own()];
      const u = 0.06 + ((i * 0.618 + a * 0.2) % 0.88);
      if (i % 3 === 1) land.person(...at(u, 0.52 + b * 0.1), i, 1);
      else sheep(land, ...at(u, 0.16 + b * 0.68), 0.062, a < 0.5);
    }
  });
  return at;
}

// ── Heads of radius one ─────────

type Hair = 'beard' | 'bald' | 'cap' | 'plaits' | 'curls';

/** From the side, looking to the right */
function sideHead(land: Land, x: number, y: number, r: number, turn: number, hair: Hair, awake: boolean) {
  const { skin, skinLow, skinHigh, cheek, line, look, roofs, sheet } = land;
  land.pen.at(x, y, r, (pen) => {
    const own: Land = { ...land, pen };
    pen.form(skin, (c) => {
      c.moveTo(-0.5, 1.5);
      c.bezierCurveTo(-0.6, 0.9, -1.12, 0.6, -1.08, -0.1);
      c.bezierCurveTo(-1.02, -0.9, -0.36, -1.18, 0.16, -1.08);
      c.bezierCurveTo(0.62, -0.98, 0.84, -0.62, 0.86, -0.26);
      c.quadraticCurveTo(0.82, -0.12, 0.92, -0.04);
      c.bezierCurveTo(1.2, 0.0, 1.62, 0.14, 1.56, 0.36);
      c.bezierCurveTo(1.48, 0.54, 1.1, 0.5, 0.94, 0.46);
      c.quadraticCurveTo(1.14, 0.56, 1.02, 0.66);
      c.quadraticCurveTo(1.12, 0.76, 0.96, 0.84);
      c.quadraticCurveTo(1.02, 1.06, 0.72, 1.12);
      c.quadraticCurveTo(0.4, 1.16, 0.3, 1.5);
      c.closePath();
    }, 0.06, line);
    pen.disc(skinHigh, 0.24, -0.62, 0.36, 0.2, 0.5);
    pen.disc(cheek, 0.56, 0.4, 0.22, 0.18);
    pen.curve(skinLow, 0.05, [[1.3, 0.4], [1.14, 0.34], [1.06, 0.42]]);
    pen.curve(line, 0.05, [[0.98, 0.66], [0.84, 0.68], [0.7, 0.62]]);
    if (awake) {
      pen.ball(look.pale, 0.62, -0.1, 0.13, 0.12, 0, 0.05);
      pen.disc(line, 0.68, -0.08, 0.07);
    } else {
      pen.arc(line, 0.065, 0.62, -0.18, 0.17, 0.2, Math.PI - 0.3);
      for (const k of [0.6, 1.1, 1.6]) pen.line(line, 0.045, polar(0.17, k, 0.62, -0.18), polar(0.27, k - 0.1, 0.62, -0.18));
    }
    pen.ball(skin, -0.12, 0.14, 0.22, 0.28, 0, 0.05);
    pen.curve(skinLow, 0.06, [[-0.06, 0.02], [-0.18, 0.08], [-0.1, 0.24]]);
    wood(own, [[0.5, -0.44, 0.12], [0.66, -0.46, 0.13], [0.8, -0.4, 0.11]], 0.045);
    if (hair === 'beard' || hair === 'cap') wood(own, [[0.08, 0.62, 0.2], [0.3, 0.86, 0.24], [0.02, 0.92, 0.26], [0.6, 1.0, 0.24], [0.86, 1.08, 0.2], [0.34, 1.2, 0.3], [0.74, 1.3, 0.26], [1.02, 1.32, 0.2], [0.5, 1.5, 0.3], [0.9, 1.56, 0.24], [0.16, 1.44, 0.26]], 0.045);
    if (hair === 'beard' || hair === 'curls') wood(own, [[-0.36, 0.42, 0.24], [-0.66, 0.36, 0.28], [-0.94, 0.0, 0.28], [-0.96, -0.42, 0.28], [-0.7, -0.78, 0.28], [-0.34, -0.96, 0.26], [0.02, -1.02, 0.22], [-0.6, -0.4, 0.3], [-0.5, 0.02, 0.26], [-0.3, -0.6, 0.27]], 0.045);
    if (hair === 'cap') {
      const cloth = roofs[0];
      const shape = (c: Ctx) => {
        c.moveTo(0.62, -0.92);
        c.bezierCurveTo(0.2, -1.5, -0.8, -1.5, -1.2, -0.9);
        c.bezierCurveTo(-1.5, -0.4, -1.9, 0.2, -2.0, 0.5);
        c.quadraticCurveTo(-1.5, 0.6, -1.16, 0.3);
        c.quadraticCurveTo(-0.5, -0.2, 0.62, -0.92);
      };
      pen.form(cloth, shape, 0.06, line);
      pen.clip(shape, () => {
        for (let i = 0; i < 6; i++) pen.curve(sheet, 0.12, [[0.3 - i * 0.42, -1.7 + i * 0.12], [0.1 - i * 0.42, -0.9 + i * 0.24], [-0.1 - i * 0.36, 0.1 + i * 0.2]]);
      });
      pen.limb(sheet, [[0.72, -0.86], [0.1, -0.42], [-0.7, -0.02], [-1.12, 0.36]], [0.14, 0.17, 0.17, 0.14], 0.06);
      pen.ball(sheet, -2.06, 0.6, 0.24, 0.24, 0, 0.06);
    }
  }, turn);
}

/** From the front, with a nose large enough for a small wood */
function frontHead(land: Land, x: number, y: number, r: number, turn: number, hair: Hair, awake: boolean, k: number) {
  const { skin, skinLow, skinHigh, cheek, line, look, roofs, sheet, leaves } = land;
  land.pen.at(x, y, r, (pen) => {
    const own: Land = { ...land, pen };
    if (hair === 'curls' || hair === 'plaits') wood(own, Array.from({ length: 13 }, (_, i) => [...polar(1.02, Math.PI * (0.94 + i * 0.094), 0, -0.02), 0.3] as const), 0.045);
    if (hair === 'plaits') for (const side of [-1, 1]) for (let i = 0; i < 7; i++) {
      const [px, py] = [side * (1.1 + Math.sin(i * 0.5) * 0.24), 0.34 + i * 0.27];
      pen.ball(leaves[i % leaves.length], px, py, 0.24 - i * 0.012, 0.18, side * 0.5, 0.045);
      if (i === 6) pen.poly(roofs[0], [[px, py + 0.12], [px - 0.24, py + 0.3], [px + 0.24, py + 0.3]], 0.045);
    }
    for (const side of [-1, 1]) {
      pen.ball(skin, side * 1.0, 0.1, 0.2, 0.28, side * 0.2, 0.05);
      pen.disc(skinLow, side * 1.0, 0.12, 0.09, 0.15, side * 0.2);
    }
    pen.form(skin, (c) => traceSmooth(c, [[0, -1.02], [0.62, -0.86], [0.98, -0.3], [1.0, 0.3], [0.7, 0.84], [0, 1.04], [-0.7, 0.84], [-1.0, 0.3], [-0.98, -0.3], [-0.62, -0.86]]), 0.06, line);
    pen.disc(skinHigh, -0.16, -0.68, 0.4, 0.17, -0.1);
    for (const side of [-1, 1]) {
      pen.disc(cheek, side * 0.62, 0.36, 0.22, 0.17);
      if (awake && side < 0) {
        pen.ball(look.pale, side * 0.46, -0.06, 0.17, 0.13, 0, 0.05);
        pen.disc(line, side * 0.42, -0.04, 0.08);
      } else {
        pen.arc(line, 0.065, side * 0.46, -0.12, 0.2, 0.25, Math.PI - 0.25);
        for (const a of [0.7, 1.57, 2.44]) pen.line(line, 0.04, polar(0.2, a, side * 0.46, -0.12), polar(0.29, a, side * 0.46, -0.12));
      }
      wood(own, [0, 1, 2, 3].map((i) => [side * (0.24 + i * 0.15), -0.42 - Math.sin(i * 0.9 + 0.3) * 0.07, 0.115] as const), 0.045);
    }
    // Mouth, moustache and beard
    if (hair === 'beard' || hair === 'cap') {
      wood(own, [[-0.92, 0.42, 0.2], [0.92, 0.42, 0.2], [-0.86, 0.72, 0.24], [0.86, 0.72, 0.24], [-0.6, 0.98, 0.27], [0.6, 0.98, 0.27], [-0.24, 1.08, 0.27], [0.24, 1.08, 0.27], [-0.44, 1.32, 0.27], [0.44, 1.32, 0.27], [0, 1.36, 0.28], [-0.2, 1.62, 0.25], [0.22, 1.62, 0.25], [0.02, 1.86, 0.22]], 0.045);
      wood(own, [[-0.44, 0.6, 0.15], [0.44, 0.6, 0.15], [-0.22, 0.56, 0.17], [0.22, 0.56, 0.17]], 0.045);
      pen.form(lerpColor(line, cheek, 0.2), (c) => c.ellipse(0, 0.76, 0.17, 0.1 + land.sleep * 0.06, 0, 0, TAU), 0.05, line);
    } else pen.form(lerpColor(line, cheek, 0.2), (c) => c.ellipse(0.04, 0.68, 0.17, 0.08 + land.sleep * 0.08, 0, 0, TAU), 0.05, line);
    pen.form(lerpColor(skin, cheek, 0.7), (c) => {
      c.moveTo(-0.13, -0.34);
      c.bezierCurveTo(-0.16, -0.02, -0.44, 0.06, -0.42, 0.3);
      c.bezierCurveTo(-0.38, 0.56, 0.38, 0.56, 0.42, 0.3);
      c.bezierCurveTo(0.44, 0.06, 0.16, -0.02, 0.13, -0.34);
    }, 0.06, line);
    pen.disc(skinHigh, -0.14, 0.18, 0.15, 0.1);
    if (hair === 'cap') {
      const shape = (c: Ctx) => {
        c.moveTo(-1.04, -0.36);
        c.bezierCurveTo(-1.0, -1.4, -0.3, -1.7, 0.3, -1.7);
        c.bezierCurveTo(1.0, -1.7, 1.7, -1.2, 1.9, -0.6);
        c.quadraticCurveTo(1.4, -0.8, 1.04, -0.36);
        c.quadraticCurveTo(0, -0.96, -1.04, -0.36);
      };
      pen.form(roofs[k % roofs.length], shape, 0.06, line);
      pen.clip(shape, () => {
        for (let i = 0; i < 5; i++) pen.curve(sheet, 0.12, [[-1.2 + i * 0.7, -0.4], [-0.7 + i * 0.6, -1.1], [0 + i * 0.42, -1.9]]);
      });
      pen.limb(sheet, [[-1.06, -0.36], [-0.5, -0.66], [0, -0.76], [0.5, -0.66], [1.06, -0.36]], [0.14, 0.15, 0.15, 0.15, 0.14], 0.06);
      pen.ball(sheet, 1.94, -0.5, 0.23, 0.23, 0, 0.06);
    }
  }, turn);
  // The pines on the nose always point to the sky
  const [nx, ny] = [x + Math.sin(turn) * r * 0.1, y - Math.cos(turn) * r * 0.1];
  if (hair !== 'plaits') for (const [dx, h] of [[-0.14, 0.4], [0.02, 0.52], [0.18, 0.36]]) pine(land, nx + dx * r, ny + Math.abs(dx) * r * 0.3 - r * 0.06, h * r);
}

/** Fingers and a thumb round a village, the wrist below */
function holdingHand(land: Land, x: number, y: number, s: number, k: number, sleeve: string) {
  const { skin, skinHigh, line } = land;
  land.pen.at(x, y, s, (pen) => {
    pen.limb(sleeve, [[0.05, 1.5], [0.02, 0.86]], [0.34, 0.36], 0.05);
    pen.limb(skin, [[0.02, 0.96], [0, 0.6]], [0.26, 0.28], 0.05);
    for (const [fx, tip] of [[-0.62, -0.3], [-0.34, -0.42], [0.62, -0.26]]) pen.limb(skin, [[fx * 0.7, 0.4], [fx * 1.24, 0.06], [fx * 1.16, tip]], [0.17, 0.15, 0.11], 0.05);
    for (const [fx, tip] of [[-0.62, -0.3], [-0.34, -0.42], [0.62, -0.26]]) pen.disc(skinHigh, fx * 1.17, tip - 0.01, 0.06, 0.08);
  });
  village(land, x, y + s * 0.16, s * 0.34, k, 4);
  land.pen.at(x, y, s, (pen) => {
    pen.form(skin, (c) => traceSmooth(c, [[-0.78, 0.1], [0, 0.24], [0.78, 0.1], [0.62, 0.56], [0.2, 0.86], [-0.26, 0.84], [-0.62, 0.5]]), 0.05, line);
    for (const fx of [-0.36, 0, 0.36]) pen.curve(land.skinLow, 0.04, [[fx - 0.1, 0.34], [fx, 0.4], [fx + 0.1, 0.34]]);
  });
}

/** Two feet in striped socks that stick out at the end of the blanket */
function feet({ pen, line, roofs, sheet }: Land, x: number, y: number, s: number) {
  for (const [dx, dy, front] of [[0.34, -0.06, 0], [0, 0, 1]]) pen.at(x + dx * s, y + dy * s, s, (p) => {
    const sock = roofs[front ? 0 : 1 % roofs.length];
    const shape = (c: Ctx) => {
      c.moveTo(-0.8, 0.5);
      c.bezierCurveTo(-0.6, 0.02, -0.38, -0.2, -0.3, -0.6);
      c.bezierCurveTo(-0.26, -0.96, -0.24, -1.3, 0.04, -1.32);
      c.bezierCurveTo(0.36, -1.32, 0.4, -0.98, 0.32, -0.74);
      c.bezierCurveTo(0.26, -0.5, 0.2, -0.4, 0.26, -0.16);
      c.bezierCurveTo(0.42, 0.04, 0.42, 0.3, 0.3, 0.5);
      c.closePath();
    };
    p.form(sock, shape, 0.055, line);
    p.clip(shape, () => {
      for (const k of [-0.72, -0.4, -0.08, 0.24]) p.curve(sheet, 0.13, [[-0.9, k + 0.02], [-0.1, k + 0.07], [0.7, k - 0.02]]);
      p.disc(line, 0.36, 0.24, 0.2, 0.26);
      p.disc(lerpColor(sock, line, 0.2), 0.4, 0.24, 0.2, 0.26);
    });
    p.clip(shape, () => p.form(sheet, (c) => c.ellipse(0.06, -1.34, 0.42, 0.36, 0.1, 0, TAU), 0.05, line));
  }, front ? 0.05 : 0.22);
}

/** A turned-back sheet at the neck, and the sheep that walk on it */
function hem(land: Land, points: readonly Dot[], w: number) {
  land.pen.limb(land.sheet, points, points.map((_, i) => w * (i === 0 || i === points.length - 1 ? 0.8 : 1)), 0.022);
  if (land.fine) land.pen.curve(lerpColor(land.sheet, land.line, 0.3), 0.009, points.map(([x, y], i) => [x + (i === 0 ? 0.01 : w * 0.3), y] as const));
}

// ── Sleepers. The ground is at y = 0, the head lies on the left. ─────────

type Sleeper = (land: Land, awake: boolean, k: number) => void;

const SLEEPERS: readonly Sleeper[] = [
  (land, awake, k) => { // On the back, both knees up, a beard like a forest
    const { sleep, countryside } = land;
    const rise = sleep * 0.07;
    feet(land, 1.3, 0.02, 0.36);
    wood(land, [[-1.36, 0, 0.14], [-1.2, 0.04, 0.16], [-1.02, 0.06, 0.16]]);
    sideHead(land, -0.98, -0.25, 0.25, -Math.PI / 2 + 0.06, 'beard', awake);
    const height = ridge([[-0.72, 0.24], [-0.5, 0.4], [-0.12, 0.5 + rise], [0.2, 0.42], [0.42, 0.5], [0.66, 0.84], [0.82, 0.74], [1.0, 0.4], [1.22, 0.1], [1.42, -0.12]]);
    const at = blanket(land, height, -0.72, 1.42, [[0.46, 1.0]]);
    hem(land, [[-0.74, -0.27], [-0.69, -0.07], [-0.72, 0.12]], 0.05);
    for (const [dx, h] of [[-0.05, 0.13], [0.0, 0.17], [0.06, 0.12]]) pine(land, -0.93 + dx, -0.63 + Math.abs(dx) * 0.3, h);
    if (countryside > 0.45) village(land, ...at(0.28, 0.1), 0.068, k, 4);
    land.person(...at(0.66, -0.01), 11, 1.1);
    land.person(...at(0.7, 0.0), 12, 1.1);
    breath(land, -0.84, -0.62, 1);
  },
  (land, awake, k) => { // On the side, one hand under the cheek
    const { pen, skin, line, sleep, countryside, roofs } = land;
    const height = ridge([[-0.62, 0.36], [-0.4, 0.52], [-0.1, 0.46], [0.2, 0.42], [0.5, 0.66 + sleep * 0.03], [0.74, 0.6], [1.0, 0.36], [1.26, 0.18], [1.52, -0.12]]);
    feet(land, 1.44, 0.04, 0.24);
    const at = blanket(land, height, -0.72, 1.52, [[0.34, 0.8]]);
    hem(land, [[-0.6, -0.4], [-0.5, -0.18], [-0.58, 0.12]], 0.055);
    pen.limb(roofs[1 % roofs.length], [[-0.62, 0.06], [-0.98, 0.1]], [0.09, 0.1], 0.02);
    pen.limb(skin, [[-0.98, 0.1], [-1.18, 0.06], [-1.24, -0.08]], [0.075, 0.08, 0.07], 0.02);
    frontHead(land, -0.92, -0.28, 0.27, -0.72, k % 2 ? 'cap' : 'beard', awake, k);
    for (const i of [0, 1, 2]) pen.limb(skin, [[-1.2 + i * 0.05, -0.02 + i * 0.02], [-1.13 + i * 0.05, -0.13 + i * 0.025]], [0.034, 0.028], 0.018);
    if (countryside > 0.4) village(land, ...at(0.63, 0.04), 0.062, k + 1, 5);
    breath(land, -0.6, -0.5, 1);
    pen.disc(line, 0, 0, 0);
  },
  (land, awake, k) => { // On the belly, head on folded arms
    const { pen, skin, sleep, countryside, roofs } = land;
    const height = ridge([[-0.72, 0.3], [-0.4, 0.42], [-0.06, 0.36 + sleep * 0.05], [0.24, 0.44], [0.52, 0.7], [0.78, 0.6], [1.0, 0.3], [1.3, 0.12], [1.52, -0.12]]);
    const at = blanket(land, height, -0.9, 1.52, [[0.3, 0.76]]);
    hem(land, [[-0.52, -0.42], [-0.44, -0.2], [-0.5, 0.12]], 0.05);
    pen.limb(roofs[2 % roofs.length], [[-0.46, -0.06], [-0.62, 0.12], [-0.92, 0.12]], [0.1, 0.1, 0.09], 0.02);
    pen.limb(roofs[2 % roofs.length], [[-1.44, 0.06], [-1.2, 0.12]], [0.1, 0.09], 0.02);
    pen.limb(skin, [[-1.24, 0.12], [-0.98, 0.12]], [0.07, 0.07], 0.02);
    frontHead(land, -0.94, -0.2, 0.28, -0.16, k % 2 ? 'curls' : 'cap', awake, k);
    pen.limb(skin, [[-0.72, 0.13], [-1.0, 0.13], [-1.12, 0.1]], [0.075, 0.075, 0.06], 0.02);
    for (const i of [0, 1, 2, 3]) pen.limb(skin, [[-1.08 - i * 0.012, 0.07 + i * 0.036], [-1.19 - i * 0.008, 0.075 + i * 0.034]], [0.028, 0.024], 0.016);
    if (countryside > 0.35) {
      village(land, ...at(0.36, 0.1), 0.066, k, 4);
      wood(land, [at(0.56, -0.02), at(0.6, -0.02), at(0.64, 0.0)].map(([x, y]) => [x, y - 0.03, 0.055] as const));
    }
    breath(land, -0.86, -0.02, 1.1);
  },
  (land, awake, k) => { // Curled up, with a village in the hand
    const { pen, sleep, roofs, skin, countryside } = land;
    const height = ridge([[-1.04, -0.12], [-0.72, 0.5], [-0.3, 0.74 + sleep * 0.05], [0.14, 0.8 + sleep * 0.05], [0.56, 0.68], [0.88, 0.4], [1.14, -0.12]]);
    const at = blanket(land, height, -1.04, 1.14, [[0.3, 0.7]]);
    pen.limb(roofs[1 % roofs.length], [[-0.3, -0.36], [-0.02, -0.06], [0.24, 0.02]], [0.13, 0.12, 0.1], 0.02);
    frontHead(land, -0.62, -0.2, 0.27, -0.95, k % 2 ? 'beard' : 'plaits', awake, k);
    pen.limb(skin, [[0.24, 0.02], [0.42, 0.06]], [0.08, 0.08], 0.02);
    holdingHand(land, 0.62, -0.1, 0.24, k, roofs[1 % roofs.length]);
    if (countryside > 0.3) church(land, ...at(0.5, 0.02), 0.085);
    for (let i = 0; i < 4; i++) sheep(land, ...at(0.6 + i * 0.05, 0.02 + i * 0.02), 0.06, true);
    breath(land, -0.36, -0.2, 1);
  },
  (land, awake, k) => { // Seen from the feet: two soles like cliffs, then the belly and the nose
    const { pen, skin, skinLow, skinHigh, line, sleep, cheek, countryside } = land;
    const swell = sleep * 0.08;
    frontHead(land, 0, -0.84, 0.25, 0, 'curls', awake, k);
    const height = ridge([[-1.2, -0.12], [-0.84, 0.26], [-0.44, 0.52], [0, 0.66 + swell], [0.44, 0.52], [0.84, 0.26], [1.2, -0.12]]);
    const at = blanket(land, height, -1.2, 1.2, [[-0.6, -0.2], [0.2, 0.6]]);
    if (countryside > 0.35) village(land, ...at(0.27, 0.05), 0.066, k, 4);
    for (const side of [-1, 1]) pen.at(side * 0.33, 0.14, 0.36, (p) => {
      p.form(skin, (c) => traceSmooth(c, [[-0.34, 0.2], [-0.36, -0.2], [-0.42, -0.66], [-0.52, -1.04], [0, -1.28], [0.5, -1.08], [0.52, -0.7], [0.36, -0.36], [0.36, 0.2]]), 0.055, line);
      p.disc(cheek, 0, -0.94, 0.38, 0.2);
      p.disc(cheek, 0, -0.06, 0.24, 0.2);
      p.curve(skinLow, 0.05, [[-0.2, -0.62], [0.06, -0.5], [0.12, -0.3]]);
      [[-0.44, -1.2, 0.2], [-0.14, -1.42, 0.16], [0.12, -1.44, 0.145], [0.34, -1.36, 0.13], [0.52, -1.2, 0.115]].forEach(([tx, ty, r]) => {
        p.ball(skin, tx, ty, r, r * 1.12, 0, 0.055);
        p.disc(skinHigh, tx, ty + r * 0.2, r * 0.5, r * 0.5);
      });
    }, side * 0.16, side < 0);
    // Somebody climbs the cliff
    pen.curve(line, 0.008, [[0.2, -0.34], [0.22, -0.1], [0.2, 0.06]]);
    land.person(0.2, 0.0, 21, 1.1);
    land.person(-0.5, 0.14, 22, 1.1);
    sheep(land, -0.27, -0.36, 0.06);
    breath(land, 0.12, -0.72, 1);
  },
  (land, awake, k) => { // On the back, one hand in the air with a village on it
    const { roofs, sleep, sheet } = land;
    feet(land, 1.34, 0.03, 0.28);
    sideHead(land, -1.0, -0.24, 0.24, -Math.PI / 2 - 0.1, 'cap', awake);
    holdingHand(land, 0.46, -0.94, 0.26, k, roofs[2 % roofs.length]);
    land.pen.limb(roofs[2 % roofs.length], [[0.47, -0.6], [0.42, -0.3]], [0.1, 0.13], 0.02);
    land.pen.limb(sheet, [[0.38, -0.66], [0.56, -0.67]], [0.03, 0.03], 0.018);
    const height = ridge([[-0.74, 0.22], [-0.5, 0.42], [-0.14, 0.56 + sleep * 0.08], [0.24, 0.46], [0.56, 0.34], [0.9, 0.3], [1.2, 0.16], [1.46, -0.12]]);
    const at = blanket(land, height, -0.74, 1.46, [[-0.4, 0.1]]);
    hem(land, [[-0.76, -0.27], [-0.71, -0.07], [-0.74, 0.12]], 0.05);
    for (const [dx, h] of [[-0.04, 0.12], [0.02, 0.16], [0.07, 0.11]]) pine(land, -1.0 + dx, -0.6 + Math.abs(dx) * 0.2, h);
    for (let i = 0; i < 5; i++) sheep(land, ...at(0.6 + i * 0.05, 0.02), 0.064, true);
    land.person(...at(0.3, 0), 31, 1.1);
    breath(land, -0.88, -0.6, 1);
  },
];

// scheme-mode: semantic — bg for the sky, foregrounds for fields, woods, roofs and skin
export const sleepingGiantHills: PatternGenerator = {
  name: 'sleeping-giant-hills',
  displayName: 'Sleeping Giant Hills',
  description:
    'Hills that are giants asleep under a blanket of fields: a nose with pine trees, knees with vineyards, a beard that is a forest and a hand that holds a village, with sheep, small roads and a church that rings very softly.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const giantSize = getParam(options, paramDefs, 'giantSize');
    const sleep = getParam(options, paramDefs, 'sleep');
    const countryside = getParam(options, paramDefs, 'countryside');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.45, 74);
    const [slideX, slideY, firstPose, poseStep, firstTone] = rolls(forkRand(rand), 5);
    const stride = pick([1, 5], poseStep);
    const cellAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.1, 0.96];
    const [offX, offY] = [(slideX - 0.5) * across, 0.4 + (slideY - 0.5) * 0.5];
    const reach = halfX + 0.2;
    const line = lerpColor(ink, single ? look.brights[0] : near(look, 230, 0.2), 0.12);
    const green = (level: number) => (single ? toned(look, look.brights[0], level) : lerpColor(near(look, 130, level), near(look, 60, level), night ? 0.08 : 0.22));
    const dim = night ? 0.94 : 1;
    const skin = single ? toned(look, look.brights[0], 0.8) : lerpColor(lerpColor(near(look, 14, 0.68 * (night ? 0.94 : 1)), near(look, 42, 0.74), 0.5), pale, 0.16);
    const base: Omit<Land, 'pen' | 'own' | 'person'> = {
      look,
      line,
      skin,
      skinLow: lerpColor(skin, line, 0.32),
      skinHigh: lerpColor(skin, pale, 0.4),
      cheek: single ? lerpColor(skin, line, 0.14) : lerpColor(skin, near(look, 6, 0.6), 0.3),
      leaves: [green(0.42), green(0.34), green(0.27)],
      hedge: green(0.24),
      fields: single
        ? [0.6, 0.74, 0.5, 0.86].map((level) => toned(look, look.brights[0], level * dim))
        : [green(0.56 * dim), green(0.68 * dim), near(look, 46, 0.74 * dim), lerpColor(near(look, 46, 0.7 * dim), near(look, 12, 0.56), 0.4), green(0.48 * dim), lerpColor(near(look, 300, 0.52 * dim), pale, 0.12)],
      soil: single ? toned(look, look.brights[0], 0.4) : lerpColor(near(look, 20, 0.42), near(look, 45, 0.5), 0.3),
      road: lerpColor(pale, near(look, 40, 0.8), single ? 0 : 0.25),
      roofs: single ? [toned(look, look.brights[0], 0.36), toned(look, look.brights[0], 0.52)] : [near(look, 6, 0.44), near(look, 215, 0.42), near(look, 310, 0.44)],
      wall: pale,
      cloud: pale,
      water: vivid(look, 205, night ? 40 : 62),
      sheet: pale,
      fine: unit > 105,
      countryside,
      sleep,
    };
    const skies = single ? [look.brights[0]] : [near(look, 205, 0.6), near(look, 14, 0.7), near(look, 46, 0.76), near(look, 280, 0.62)];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5 + wrap(row, 3) * 0.2;
      const hue = skies[wrap(row + Math.floor(firstTone * 9), skies.length)];
      // Mist in front of the row behind, then far hills
      const sky = night ? toned(look, lerpColor(bg, hue, 0.4), 0.16) : lerpColor(bg, hue, single ? 0.12 : 0.24);
      const mist = pen.ctx.createLinearGradient(0, ground - down + 0.04, 0, ground - 0.5);
      mist.addColorStop(0, withAlpha(sky, 0));
      mist.addColorStop(0.42, sky);
      mist.addColorStop(1, night ? lerpColor(sky, hue, 0.2) : lerpColor(sky, pale, 0.4));
      pen.flat(mist, -reach, ground - down + 0.04, reach * 2, down + 0.3);
      for (let i = Math.floor((-halfX - shift) / 0.62) - 1; i * 0.62 + shift < halfX + 0.6; i++) {
        const [a, b, c] = rolls(landAt(row, i, 5), 3);
        const tone = lerpColor(sky, green(0.4), night ? 0.3 : 0.26 + a * 0.12);
        const [x, r] = [shift + (i + b * 0.5) * 0.62, 0.36 + a * 0.2];
        pen.form(tone, (p) => p.ellipse(x, ground + 0.02, r, r * (0.62 + c * 0.3), 0, Math.PI, TAU), 0.009, lerpColor(tone, line, 0.3));
        if (unit > 90 && c < 0.6) for (const k of [-0.05, 0, 0.05]) pen.facet(lerpColor(tone, line, 0.24), [x + k - 0.022, ground + 0.03 - r * (0.6 + c * 0.3)], [x + k + 0.022, ground + 0.03 - r * (0.6 + c * 0.3)], [x + k, ground - r * (0.6 + c * 0.3) - 0.05]);
      }

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const landOf = (p: Pen, col: number, extra: number): Land => ({
        ...base,
        pen: p,
        own: landAt(row, col, extra),
        person: (x, y, k, grow = 1) => {
          const own = peopleAt(row, col, k + extra * 50);
          const wear = wearOf(look, own, base.fields[0], single ? look.brights : look.brights.map((color) => toned(look, color, night ? 0.6 : 0.46)));
          const [turn, stick] = rolls(own, 2);
          wear.hat = stick < 0.4 ? 'straw' : stick < 0.6 ? 'cap' : 'none';
          p.at(x, y, 0.1 * grow, (figure) => {
            drawPerson(figure, wear, { hip: [0, -0.47], neck: [0.03, -0.8], hands: [[-0.14, -0.5], [0.22, -0.56]], feet: [[-0.13, 0], [0.13, 0]] }, {
              back: (bag) => bag.box(wear.trim, -0.22, 0.02, 0.17, 0.26, 0.05, 0.04),
              held: [null, (hand) => hand.line(line, 0.03, [0, -0.1], [0.04, 0.56])],
            });
          }, 0, turn < 0.5, 0.05);
        },
      });

      // The valley between two sleepers, with a river and a bridge
      const meadow = green(night ? 0.48 : 0.6);
      pen.form(meadow, (c) => {
        c.moveTo(-reach, ground + 0.5);
        for (let x = -reach; x < reach + 0.1; x += 0.1) c.lineTo(x, ground - 0.09 - 0.05 * Math.sin((x - shift) * 2.03 * 2) - 0.03 * Math.sin((x - shift) * 7));
        c.lineTo(reach + 0.1, ground + 0.5);
        c.closePath();
      }, 0.014, line);
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const land = landOf(pen, col, 2);
        const [what, tilt, many, tint] = rolls(land.own, 4);
        pen.form(base.water, (c) => {
          c.moveTo(x - 0.03, ground - 0.1);
          c.bezierCurveTo(x + 0.12, ground, x - 0.3, ground + 0.06, x - 0.14, ground + 0.4);
          c.lineTo(x + 0.3, ground + 0.4);
          c.bezierCurveTo(x + 0.02, ground + 0.1, x + 0.26, ground + 0.02, x + 0.05, ground - 0.1);
          c.closePath();
        }, 0.014, line);
        pen.form(base.wall, (c) => {
          c.moveTo(x - 0.26, ground + 0.12);
          c.quadraticCurveTo(x + 0.02, ground - 0.1, x + 0.3, ground + 0.12);
          c.lineTo(x + 0.22, ground + 0.14);
          c.quadraticCurveTo(x + 0.02, ground - 0.02, x - 0.18, ground + 0.14);
          c.closePath();
        }, 0.016, line);
        land.person(x + 0.02, ground + 0.02, 1, 1.05);
        const wide = across * 0.5 - 1.3 * giantSize * 0.98;
        if (what < 0.45 + countryside * 0.4) village(land, x - 0.4 + tilt * 0.1, ground - 0.02, 0.085, Math.floor(tint * 9), 3 + Math.round(countryside * 2));
        wood(land, Array.from({ length: 4 + Math.round(many * 3) }, (_, i) => [x + 0.36 + i * 0.09, ground + 0.02 + (i % 2) * 0.05, 0.07 + wide * 0.02 + (i % 3) * 0.012] as const));
        if (tint < 0.6) for (const i of [0, 1, 2]) sheep(land, x + 0.4 + i * 0.13, ground + 0.16 + (i % 2) * 0.03, 0.075, i === 1);
      }
      // The sleepers
      for (let col = from; col <= to; col++) {
        const [side, big, stir] = rolls(cellAt(row, col), 3);
        const serial = col + row * 2;
        const k = wrap(serial * stride + Math.floor(firstPose * SLEEPERS.length), SLEEPERS.length);
        const size = giantSize * (0.94 + big * 0.1);
        pen.at(shift + col * across, ground + 0.06, size, (p) => SLEEPERS[k](landOf(p, col, 0), stir > 0.45 + sleep * 0.5, Math.floor(big * 8)), 0, side < 0.5);
      }
    }
    ctx.restore();
  },
};
