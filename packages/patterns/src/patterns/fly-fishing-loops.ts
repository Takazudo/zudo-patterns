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
  { type: 'slider', key: 'loopSize', label: 'Loop Size', min: 0.7, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'casts', label: 'Casts', min: 1, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'stream', label: 'Stream', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Lines in the air ─────────

/** The way of a line from the tip of the rod to the fly, to the right and up */
type Cast = (turns: number, roll: number) => Dot[];

const along = (count: number, place: (t: number) => Dot): Dot[] => Array.from({ length: count + 1 }, (_, i) => place(i / count));

const CASTS: readonly Cast[] = [
  // Rolls out in loops that get smaller
  (turns) => along(26 * turns + 16, (t) => {
    const a = t * (turns * TAU + 1.2) - 0.9;
    const r = mix(0.4, 0.13, t ** 0.8);
    return [t * 1.0 + Math.sin(a) * r + 0.31, -0.34 - Math.sin(t * Math.PI) * 0.24 - Math.cos(a) * r + 0.25];
  }),
  // A snail's house with the fly in the middle
  (turns) => along(30 * turns + 14, (t) => {
    const a = -2.7 + t * (turns + 0.35) * TAU;
    const r = mix(0.56, 0.07, t ** 0.75);
    return [0.42 + Math.cos(a) * r * 1.06, -0.36 + Math.sin(a) * r * 0.94];
  }),
  // Writes a bow, or a flower when it has the time
  (turns) => {
    const leaves = Math.max(2, turns);
    const [cx, cy] = [0.5, -0.44];
    const dots: Dot[] = [[0, 0], [0.16, -0.16], [0.32, -0.32]];
    for (let i = 0; i < leaves; i++) {
      const side = leaves === 2 ? (i ? -0.32 : Math.PI + 0.32) : -Math.PI / 2 - 1.9 + (i / (leaves - 1)) * 3.8;
      const long = leaves === 2 ? 0.56 : 0.56 - leaves * 0.012;
      const fat = leaves === 2 ? 0.5 : 1.15 / leaves + 0.12;
      for (let k = 0; k <= 14; k++) {
        const a = (k / 14) * Math.PI;
        const r = Math.sin(a) ** 0.8 * long;
        dots.push([cx + Math.cos(side + Math.cos(a) * fat) * r, cy + Math.sin(side + Math.cos(a) * fat) * r]);
      }
    }
    dots.push([cx + 0.1, cy + 0.2], [cx + 0.28, cy + 0.36], [cx + 0.42, cy + 0.44]);
    return dots;
  },
  // A lasso that climbs
  (turns) => along(24 * turns + 14, (t) => {
    const a = 1.6 + t * (turns * TAU + 0.8);
    const r = 0.2 + Math.sin(t * Math.PI * 0.85) * 0.3;
    return [0.3 + t * 0.22 + Math.cos(a) * r - Math.cos(1.6) * 0.2, 0.02 - t * 0.8 + Math.sin(a) * r * 0.42];
  }),
  // Eights
  (turns) => along(26 * turns + 16, (t) => {
    const a = -1.75 + t * (turns + 0.45) * TAU * 0.78;
    const r = 0.62 - t * 0.2;
    return [0.58 + Math.sin(a) * r, -0.4 - Math.sin(a * 2) * r * 0.62 - t * 0.06];
  }),
];

/** Thick to thin, with a dark edge, so that every crossing shows what is on top */
function castLine(pen: Pen, dots: readonly Dot[], color: string, edge: string, wide: number, detail: number) {
  const { ctx } = pen;
  const fine = sampleLimb(dots, dots.map((_, i) => mix(wide, wide * 0.26, (i / dots.length) ** 0.8)), detail);
  const chunk = 5;
  ctx.lineJoin = 'round';
  const pass = (from: number, to: number, width: number, tone: string, cap: CanvasLineCap) => {
    ctx.lineCap = cap;
    ctx.strokeStyle = tone;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (let i = Math.max(0, from); i <= Math.min(fine.length - 1, to); i++) ctx.lineTo(fine[i][0], fine[i][1]);
    ctx.stroke();
  };
  const least = 1.5 / pen.pixel;
  for (let i = 0; i < fine.length - 1; i += chunk) {
    const w = Math.max(least, fine[i][2]);
    pass(i, i + chunk, w + Math.max(0.018, 2.2 / pen.pixel), edge, 'butt');
    pass(i - 1, i + chunk, w, color, 'round');
  }
}

// ── The anglers, one unit tall, in the water up to the thighs ─────────

interface Reach {
  pen: Pen;
  look: Look;
  line: string;
  water: string;
  tones: readonly string[];
  color: (hue: number, level: number) => string;
  own: Rand;
}

interface Angler {
  pose: Partial<Pose>;
  /** Angle and length of the rod in the near hand */
  rod: readonly [number, number];
  wear: Partial<Wear>;
  extra?: (reach: Reach, pen: Pen) => void;
}

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.16, -0.62], [0.2, -0.7]], feet: [[-0.09, 0], [0.1, 0]], face: 1 };

const ANGLERS: readonly Angler[] = [
  { pose: { hands: [[-0.2, -0.6], [0.26, -0.86]], neck: [0.02, -0.78], mood: 'smile' }, rod: [-0.95, 0.5], wear: { hat: 'straw', style: 6 } },
  { pose: { hands: [[0.24, -0.94], [0.2, -1]], neck: [-0.05, -0.77], mood: 'laugh' }, rod: [-1.5, 0.46], wear: { hat: 'cap', style: 3 } },
  { pose: { hands: [[0.12, -0.54], [0.3, -0.6]], neck: [0.05, -0.76], mood: 'puff' }, rod: [-0.6, 0.55], wear: { hat: 'bobble', style: 1, build: 1.35 } },
  { pose: { hands: [[-0.28, -0.98], [0.28, -0.8]], neck: [-0.02, -0.78], mood: 'open' }, rod: [-1.15, 0.5], wear: { hat: 'none', style: 4 } },
  { pose: { hands: [[0.24, -0.78], [0.2, -0.66]], neck: [-0.08, -0.77], mood: 'shut' }, rod: [-0.8, 0.52], wear: { hat: 'cap', style: 2, build: 1.15 }, extra: ({ look, line }, p) => {
    for (const x of [0.42, 0.72]) p.arc(line, 0.07, x, 0, 0.2, 0, TAU);
    p.disc(withAlpha(look.pale, 0.4), 0.72, 0, 0.14);
  } },
  { pose: { hands: [[-0.22, -0.52], [0.24, -0.96]], neck: [0.03, -0.77], mood: 'smile' }, rod: [-1.25, 0.46], wear: { hat: 'band', style: 7 } },
  { pose: { hands: [[0.1, -0.88], [0.27, -0.9]], neck: [-0.03, -0.78], mood: 'open' }, rod: [-1.0, 0.44], wear: { hat: 'straw', style: 5, child: true } },
  { pose: { hands: [[-0.1, -1.02], [0.24, -0.72]], neck: [0, -0.77], mood: 'sleep' }, rod: [-0.7, 0.54], wear: { hat: 'scarf', style: 0 } },
];

/** Draws somebody and tells where the tip of the rod is */
function angler(reach: Reach, who: Angler, x: number, y: number, size: number, way: number): Dot {
  const { pen, look, line, tones, color, water, own } = reach;
  const [turn, long] = who.rod;
  const pose: Pose = { ...STAND, ...who.pose };
  const hand = pose.hands[1];
  // Lighter than the stream above the belt, darker below it
  const waders = pick([color(150, 0.24), color(28, 0.26), color(220, 0.24)], own());
  const base = wearOf(look, own, water, [color(4, 0.68), color(46, 0.78), look.pale, color(290, 0.72), color(24, 0.72), color(350, 0.76)]);
  const wear: Wear = { ...base, sleeve: 0.95, legs: 'trousers', low: waders, shoe: waders, cloth: 1 + Math.floor(own() * 4), ...who.wear, hatColor: distinct(base.top, [pick(tones, own()), look.pale], 60) };
  const tip = polar(long, turn, ...hand);
  pen.at(x, y, size, (p) => {
    p.disc(withAlpha(line, 0.28), 0.1, -0.2, 0.34, 0.08);
    // Only what is above the water
    p.clip((c) => c.rect(-1.5, -2.2, 3, 2), () => {
      p.limb(lerpColor(line, look.pale, 0.12), [polar(-0.12, turn, ...hand), polar(0.1, turn, ...hand)], [0.022, 0.022]);
      drawPerson(p, wear, pose, {
        chest: (q) => {
          q.poly(waders, [[-0.08, 0.42], [-0.06, 0.25], [0.07, 0.25], [0.09, 0.42]]);
          for (const s of [-1, 1]) q.line(waders, 0.02, [s * 0.05, 0.26], [s * 0.06, 0.02]);
          q.box(light(look, waders, 0.3), -0.03, 0.29, 0.07, 0.06, 0.01, 0.012);
        },
        held: [null, (q) => {
          const bent = polar(long * 0.55, turn, 0, 0);
          q.limb(color(28, 0.5), [polar(-0.1, turn), bent, polar(long, turn)], [0.016, 0.011, 0.006], 0.014);
          q.ball(lerpColor(line, look.pale, 0.55), ...polar(-0.05, turn, 0.03, 0.02), 0.035);
        }],
        head: who.extra ? (h) => who.extra?.(reach, h) : undefined,
      });
    });
    for (const [k, r] of [[0, 0.2], [1, 0.32]]) p.stroke(withAlpha(look.pale, 0.75 - k * 0.35), 0.022, (c) => c.ellipse(0, -0.2, r, r * 0.26, 0, k ? 0.3 : 0, k ? 2.9 : TAU));
  }, 0, way < 0);
  return [x + tip[0] * size * way, y + tip[1] * size];
}

// ── What hangs on the hook ─────────

function trout(pen: Pen, body: string, belly: string, line: string) {
  pen.poly(body, [[-0.4, 0], [-0.66, -0.17], [-0.6, 0], [-0.66, 0.17]]);
  pen.blob(body, [[-0.48, 0], [-0.2, -0.17], [0.16, -0.19], [0.42, -0.06], [0.45, 0.03], [0.2, 0.16], [-0.2, 0.14]]);
  pen.blob(belly, [[-0.36, 0.04], [0, 0.06], [0.36, 0.06], [0.16, 0.14], [-0.18, 0.12]], 0);
  pen.poly(body, [[-0.1, -0.17], [0.02, -0.3], [0.14, -0.18]]);
  for (const [x, y] of [[-0.26, -0.04], [-0.12, -0.09], [0.02, -0.06], [-0.02, -0.13], [0.14, -0.11]]) pen.disc(pen.look.pale, x, y, 0.022);
  pen.disc(line, 0.29, -0.05, 0.026);
  pen.curve(line, 0.018, [[0.44, 0.03], [0.36, 0.05], [0.31, 0.03]]);
}

type Catch = (reach: Reach, x: number, y: number, size: number, way: number) => void;

const fly = ({ pen, look, tones, line }: Reach, x: number, y: number, size: number, way: number) => pen.at(x, y, size * 0.16, (p) => {
  for (const [turn, k] of [[-2.5, 0], [-2.1, 1], [-1.6, 2]]) p.blob(k === 1 ? look.pale : tones[k % tones.length], [[0, 0], polar(0.55, turn - 0.22), polar(0.95, turn), polar(0.55, turn + 0.22)], 0.07);
  p.limb(tones[0], [[-0.3, 0.02], [0.3, 0]], [0.1, 0.14], 0.07);
  p.arc(line, 0.07, -0.2, 0.22, 0.2, -0.6, 2.4);
}, 0.3, way < 0);

const CATCHES: readonly Catch[] = [
  fly,
  // Somebody's hat
  ({ pen, tones, color }, x, y, size, way) => pen.at(x, y, size * 0.34, (p) => {
    p.ball(color(46, 0.76), 0, 0.1, 0.62, 0.16);
    p.form(color(46, 0.76), (c) => {
      c.moveTo(-0.32, 0.1);
      c.bezierCurveTo(-0.32, -0.42, 0.32, -0.42, 0.32, 0.1);
      c.quadraticCurveTo(0, 0.2, -0.32, 0.1);
    });
    p.stroke(tones[0], 0.1, (c) => {
      c.moveTo(-0.3, 0.02);
      c.quadraticCurveTo(0, 0.12, 0.3, 0.02);
    });
  }, -0.35 * way),
  fly,
  // The trout would like to read this first
  ({ pen, look, color, line, tones }, x, y, size, way) => {
    fly({ pen, look, color, line, tones } as Reach, x, y, size, way);
    pen.at(x - way * 0.02, y + size * 0.3, size * 0.42, (p) => {
      p.disc(withAlpha(look.pale, 0.8), 0.02, 0.26, 0.42, 0.08);
      p.at(0, 0, 1, (q) => {
        trout(q, color(20, 0.56), light(look, color(40, 0.8), 0.4), line);
        q.arc(line, 0.026, 0.29, -0.05, 0.07, 0, TAU);
        q.line(line, 0.026, [0.22, -0.06], [0.1, -0.1]);
      }, -1.05);
    }, 0, way < 0);
  },
  // An old boot
  ({ pen, look, color }, x, y, size, way) => pen.at(x, y, size * 0.3, (p) => {
    const boot = color(26, 0.4);
    p.blob(boot, [[-0.2, -0.05], [0.2, -0.05], [0.2, 0.4], [0.56, 0.5], [0.62, 0.72], [0.4, 0.76], [-0.22, 0.76]]);
    p.poly(deep(look, boot, 0.35), [[-0.24, 0.7], [0.64, 0.7], [0.64, 0.8], [-0.24, 0.8]]);
    for (const k of [0, 1, 2]) p.line(look.pale, 0.05, [0.02, 0.1 + k * 0.12], [0.2, 0.12 + k * 0.12]);
    p.limb(color(205, 0.6), [[-0.1, 0.76], [-0.12, 0.95]], [0.03, 0.01], 0);
    p.limb(color(205, 0.6), [[0.12, 0.8], [0.12, 1.05]], [0.03, 0.01], 0);
  }, 0.3, way < 0),
  fly,
  // The kingfisher was quicker
  ({ pen, look, color, line }, x, y, size, way) => pen.at(x, y - size * 0.03, size * 0.4, (p) => {
    const blue = color(200, 0.56);
    p.poly(line, [[0.02, -0.04], [0.3, -0.2], [0.24, -0.04]]);
    p.blob(deep(look, blue, 0.2), [[0.62, 0.2], [0.5, -0.1], [0.72, -0.4], [0.86, -0.1]]);
    p.blob(color(24, 0.62), [[0.24, -0.02], [0.42, 0.14], [0.76, 0.24], [0.8, 0.06], [0.44, -0.2]]);
    p.blob(blue, [[0.5, -0.12], [0.62, -0.5], [0.86, -0.62], [0.82, -0.2], [0.84, 0.1], [1.06, 0.24], [0.78, 0.22]]);
    p.ball(blue, 0.38, -0.14, 0.18, 0.16);
    p.disc(look.pale, 0.48, -0.02, 0.05, 0.035);
    p.disc(line, 0.34, -0.17, 0.034);
  }, 0, way < 0),
];

// ── On stones and small islands ─────────

function heron(pen: Pen, look: Look, line: string, bill: string) {
  const grey = lerpColor(line, look.pale, 0.62);
  for (const x of [-0.04, 0.05]) pen.line(bill, 0.028, [x, -0.42], [x + 0.02, -0.01]);
  pen.blob(grey, [[0.16, -0.62], [0.02, -0.72], [-0.2, -0.6], [-0.4, -0.36], [-0.08, -0.38], [0.14, -0.46]]);
  pen.blob(deep(look, grey, 0.3), [[-0.04, -0.62], [-0.2, -0.54], [-0.46, -0.3], [-0.12, -0.42]]);
  pen.limb(look.pale, [[0.1, -0.56], [0.22, -0.72], [0.08, -0.88], [0.14, -1.02]], [0.08, 0.055, 0.05, 0.05]);
  pen.poly(bill, [[0.2, -1.08], [0.52, -1.0], [0.2, -0.99]]);
  pen.ball(look.pale, 0.16, -1.05, 0.085, 0.075);
  pen.limb(line, [[0.18, -1.12], [0.04, -1.13], [-0.14, -1.04]], [0.022, 0.028, 0.008], 0);
  pen.disc(line, 0.19, -1.05, 0.018);
  pen.line(line, 0.02, [0.14, -1.09], [0.23, -1.075]);
}

function dogWithBasket(pen: Pen, coat: string, line: string, wicker: string, fish: string) {
  const { look } = pen;
  pen.limb(coat, [[-0.36, -0.42], [-0.52, -0.6], [-0.48, -0.72]], [0.04, 0.035, 0.02]);
  for (const x of [-0.24, 0.26]) pen.limb(deep(look, coat, 0.2), [[x, -0.3], [x + 0.03, -0.02]], [0.06, 0.04]);
  pen.blob(coat, [[-0.38, -0.44], [-0.1, -0.48], [0.24, -0.52], [0.36, -0.4], [0.26, -0.22], [-0.1, -0.24], [-0.34, -0.24]]);
  for (const x of [-0.32, 0.18]) pen.limb(coat, [[x, -0.3], [x, -0.02]], [0.065, 0.042]);
  pen.limb(coat, [[0.26, -0.46], [0.38, -0.66]], [0.11, 0.1]);
  pen.ball(coat, 0.42, -0.72, 0.13, 0.12);
  pen.limb(coat, [[0.46, -0.7], [0.62, -0.66]], [0.075, 0.05]);
  pen.blob(deep(look, coat, 0.35), [[0.36, -0.82], [0.26, -0.74], [0.27, -0.54], [0.38, -0.6]]);
  pen.ball(line, 0.67, -0.69, 0.03);
  pen.disc(line, 0.47, -0.75, 0.018);
  pen.arc(wicker, 0.03, 0.58, -0.44, 0.17, Math.PI, TAU);
  pen.at(0.58, -0.4, 0.3, (p) => trout(p, fish, look.pale, line), -1.2);
  pen.box(wicker, 0.38, -0.46, 0.42, 0.26, [0.02, 0.02, 0.08, 0.08]);
  for (const y of [-0.39, -0.32, -0.26]) pen.line(deep(look, wicker, 0.3), 0.014, [0.4, y], [0.78, y]);
}

// scheme-mode: semantic — bg tints the stream, foregrounds give the lines, jumpers and stones
export const flyFishingLoops: PatternGenerator = {
  name: 'fly-fishing-loops',
  displayName: 'Fly Fishing Loops',
  description:
    'Fly fishers stand in the stream and their lines draw great loops in the air: one line has caught a hat, one writes a bow, one is tangled with a neighbour, a heron judges, a trout reads the lure and a dog carries the basket.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loopSize = getParam(options, paramDefs, 'loopSize');
    const casts = getParam(options, paramDefs, 'casts');
    const stream = getParam(options, paramDefs, 'stream');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 92);
    const [slideX, slideY, firstCast, firstAngler, firstCatch, castStep, windA, windB, side, firstPair] = rolls(forkRand(rand), 10);
    const wayFirst = side < 0.5 ? 1 : -1;
    const anglerAt = forkPlaces(rand);
    const waterAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);

    const line = lerpColor(ink, single ? brights[0] : near(look, 200, 0.2), 0.2);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const teal = (level: number) => (single ? toned(look, brights[0], level) : lerpColor(lerpColor(vivid(look, 196, level * 100), vivid(look, 160, level * 100), 0.4), bg, 0.06));
    const water = teal(night ? 0.2 : 0.42);
    const tones = single ? [0.76, 0.5, 0.9].map((level) => toned(look, brights[0], level)) : [color(4, 0.54), color(46, 0.76), color(290, 0.5), color(220, 0.5), color(24, 0.62)];
    const lines = single ? [pale, toned(look, brights[0], 0.84)] : [color(48, 0.84), pale, color(18, 0.68), color(350, 0.74), color(90, 0.82)];
    const stone = lerpColor(lerpColor(line, pale, 0.5), water, 0.16);
    const grass = single ? toned(look, brights[0], night ? 0.36 : 0.62) : lerpColor(vivid(look, 118, night ? 30 : 54), color(46, night ? 0.4 : 0.74), 0.24);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.44, 1.3];
    const [offX, offY] = [(slideX - 0.5) * across, 0.52 + (slideY - 0.5) * 0.5];
    const drift = (x: number, y: number) => Math.sin(x * 1.1 + windA * 9 + y * 2.1) * 0.08 + Math.sin(x * 2.3 + windB * 9 - y * 1.3) * 0.035;

    // The stream: broad bands that bend, and stones that part them
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const pitch = 0.17;
    const [firstBand, lastBand] = [Math.floor((-halfY - offY) / pitch) - 2, Math.ceil((halfY - offY) / pitch) + 2];
    const steps = Math.ceil(halfX * 2 / 0.12) + 4;
    for (let k = firstBand; k <= lastBand; k++) {
      const [here, thick, tone] = rolls(waterAt(k, 0), 3);
      const y = offY + k * pitch;
      const x = (i: number) => -halfX - 0.2 + i * 0.12;
      pen.form(withAlpha(tone < 0.5 ? teal(night ? 0.3 : 0.56) : teal(night ? 0.13 : 0.32), here < 0.25 + stream * 0.75 ? 0.8 : 0.35), (c) => {
        for (let i = 0; i <= steps; i++) c.lineTo(x(i), y + drift(x(i), y));
        for (let i = steps; i >= 0; i--) c.lineTo(x(i), y + drift(x(i), y) + (0.02 + thick * 0.07) * (0.5 + 0.5 * Math.sin(x(i) * 1.7 + k * 2.3)) + 0.012);
        c.closePath();
      }, 0);
    }
    const [fromW, toW] = [Math.floor((-halfX - offX) / 0.5) - 1, Math.ceil((halfX - offX) / 0.5) + 1];
    const [fromH, toH] = [Math.floor((-halfY - offY) / 0.34) - 1, Math.ceil((halfY - offY) / 0.34) + 1];
    for (let j = fromH; j <= toH; j++) for (let i = fromW; i <= toW; i++) {
      const [a, b, kind, size, turn] = rolls(waterAt(j, i, 1), 5);
      const [x, y] = [offX + (i + a) * 0.5, offY + (j + b) * 0.34];
      if (kind < stream * 0.4) pen.at(x, y, 0.2 + size * 0.14, (p) => {
        // Fish below the surface
        p.blob(withAlpha(line, night ? 0.6 : 0.42), [[-0.5, 0], [-0.1, -0.13], [0.3, -0.12], [0.5, 0], [0.3, 0.12], [-0.1, 0.13]], 0);
        p.facet(withAlpha(line, night ? 0.6 : 0.42), [-0.4, 0], [-0.66, -0.15], [-0.6, 0], [-0.66, 0.15]);
      }, (turn - 0.5) * 0.7, turn < 0.5);
      else if (kind > 1 - stream * 0.3) {
        const r = 0.05 + size * 0.07;
        pen.disc(withAlpha(pale, 0.5), x, y + r * 0.2, r * 1.3, r * 0.62);
        pen.ball(stone, x, y, r, r * 0.46);
        pen.disc(light(look, stone, 0.4), x - r * 0.12, y - r * 0.12, r * 0.7, r * 0.24);
      } else if (kind > 0.45) pen.curve(withAlpha(pale, 0.35 + stream * 0.35), 0.01, [[x - 0.1 - size * 0.08, y], [x - 0.03, y - 0.012], [x + 0.04, y + 0.006], [x + 0.1 + size * 0.08, y - 0.006]]);
    }

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 2];
    const size = 0.66;
    /** Two of every six have a knot in common */
    const pairOf = (row: number, col: number, way: number) => wrap(col * way + row * 2 + Math.floor(firstPair * 6), 6);
    for (let row = firstRow; row <= lastRow; row++) {
      const y0 = offY + row * down;
      if (y0 - 1.5 > halfY || y0 + 0.4 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 2, Math.ceil((halfX - shift) / across) + 2];
      const way = wrap(row, 2) ? -wayFirst : wayFirst;
      // Islands and stones for those who only watch
      for (let col = from; col <= to; col++) {
        const own = rolls(stoneAt(row, col), 6);
        const [x, y] = [shift + (col + 0.5) * across + (own[0] - 0.5) * 0.16, y0 + 0.02 + own[1] * 0.08];
        const guest = wrap(col + row * 2, 4);
        const big = guest !== 0;
        pen.disc(withAlpha(pale, 0.55), x, y + 0.02, big ? 0.37 : 0.23, big ? 0.115 : 0.075);
        pen.ball(stone, x, y, big ? 0.34 : 0.2, big ? 0.095 : 0.062);
        if (big) pen.disc(grass, x, y - 0.018, 0.31, 0.075);
        else pen.disc(light(look, stone, 0.35), x - 0.02, y - 0.015, 0.15, 0.035);
        if (big) for (let i = 0; i < 7; i++) {
          const gx = x - 0.24 + i * 0.08;
          pen.line(lerpColor(grass, line, 0.4), 0.01, [gx, y + 0.02 - (i % 2) * 0.05], [gx + 0.012, y - 0.05 - (i % 2) * 0.05]);
        }
        if (guest === 0) pen.at(x, y, 0.46, (p) => heron(p, look, line, color(42, 0.7)), 0, own[2] < 0.5, 0.026);
        else if (guest === 1) pen.at(x - 0.02, y + 0.01, 0.5, (p) => dogWithBasket(p, pick([color(28, 0.56), pale, color(24, 0.38)], own[3]), line, color(38, 0.64), color(200, 0.5)), 0, own[2] < 0.5, 0.024);
        else {
          const green = lerpColor(color(150, night ? 0.3 : 0.34), line, 0.1);
          for (const [dx, h] of guest === 2 ? [[-0.13, 0.34], [0.1, 0.44]] : [[0.12, 0.3]]) pen.at(x + dx, y, h, (p) => {
            p.box(color(26, 0.36), -0.05, -0.16, 0.1, 0.18);
            for (let k = 0; k < 3; k++) p.poly(k % 2 ? light(look, green, 0.12) : green, [[-0.32 + k * 0.07, -0.14 - k * 0.27], [0, -0.62 - k * 0.27], [0.32 - k * 0.07, -0.14 - k * 0.27]]);
          }, 0, false, 0.03);
          if (guest === 3) pen.at(x - 0.1, y, 0.32, (p) => {
            // A basket and a flask for later
            p.box(color(38, 0.64), -0.3, -0.36, 0.6, 0.36, 0.06);
            for (const gy of [-0.26, -0.16, -0.07]) p.line(deep(look, color(38, 0.64), 0.3), 0.024, [-0.27, gy], [0.27, gy]);
            p.poly(tones[0], [[-0.34, -0.4], [0.34, -0.4], [0.3, -0.24], [0.1, -0.34], [-0.1, -0.24], [-0.3, -0.34]]);
            p.limb(pale, [[0.44, -0.05], [0.44, -0.32]], [0.07, 0.07]);
            p.box(tones[1], 0.37, -0.46, 0.14, 0.1, 0.02);
          }, 0, false, 0.034);
        }
      }
      // Everybody, and only then the lines, so that they fly in front
      const tips: { tip: Dot; col: number; x: number }[] = [];
      for (let col = from; col <= to; col++) {
        const own = rolls(anglerAt(row, col), 4);
        const x = shift + col * across + (own[0] - 0.5) * 0.14 - way * 0.3;
        const n = wrap(col * way + row * 3 + Math.floor(firstAngler * ANGLERS.length), ANGLERS.length);
        // The second one of a tangled pair stands the other way round
        const twin = pairOf(row, col, way) === 1;
        const reach: Reach = { pen, look, line, water, tones, color, own: anglerAt(row, col, 1) };
        tips.push({ tip: angler(reach, ANGLERS[n], x, y0 + 0.1 + own[1] * 0.06, size, twin ? -way : way), col, x });
      }
      tips.forEach(({ tip, col }, i) => {
        const own = rolls(anglerAt(row, col, 2), 5);
        const pair = pairOf(row, col, way);
        const reach: Reach = { pen, look, line, water, tones, color, own: anglerAt(row, col, 3) };
        const string = lines[wrap(col + row * 2, lines.length)];
        const detail = unit > 170 ? 3 : 2;
        const cast = (dots: Dot[], tone: string) => {
          pen.curve(withAlpha(line, night ? 0.4 : 0.22), 0.02, dots.map(([x, y]): Dot => [x + 0.05, y + 0.16]));
          castLine(pen, dots, tone, line, 0.034, detail);
        };
        if (pair === 1) return;
        if (pair === 0) {
          // Two lines that have become one knot
          const other = tips[i + way];
          if (!other) return;
          const [mx, my] = [(tip[0] + other.tip[0]) / 2, Math.min(tip[1], other.tip[1]) - 0.16 * loopSize];
          const knot = (start: Dot, s: number, phase: number): Dot[] => along(30 + casts * 26, (t) => {
            // A pretzel that starts at the rod
            const a = phase + t * (1 + casts * 0.62) * TAU;
            const inside: Dot = [mx - s * Math.cos(a) * 0.36 * loopSize * (1 - t * 0.25), my + Math.sin(a * 1.5 + phase) * 0.27 * loopSize];
            const pull = Math.min(1, t * (30 + casts * 26) / 16);
            return between(start, inside, pull * pull * (3 - 2 * pull));
          });
          cast(knot(tip, way, 0), string);
          cast(knot(other.tip, -way, 0.5), lines[wrap(col + row * 2 + 2, lines.length)]);
          fly(reach, mx + way * 0.06, my + 0.34 * loopSize, size, way);
          return;
        }
        const kind = wrap((col * way) * pick([1, 2, 3, 4], castStep) + row * 2 + Math.floor(firstCast * CASTS.length), CASTS.length);
        const path = CASTS[kind](casts, own[0]);
        const zero = path[0];
        const dots = path.map(([x, y]): Dot => [tip[0] + (x - zero[0]) * way * loopSize, tip[1] + (y - zero[1]) * loopSize]);
        cast(dots, string);
        const [ex, ey] = dots[dots.length - 1];
        CATCHES[wrap(col * way * 2 + row * 3 + Math.floor(firstCatch * CATCHES.length), CATCHES.length)](reach, ex, ey, size, way);
      });
    }
    ctx.restore();
  },
};
