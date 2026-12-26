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
  { type: 'slider', key: 'fogDepth', label: 'Fog Depth', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  { type: 'slider', key: 'drift', label: 'Drift', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'landmarks', label: 'Landmarks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── What looks out of the fog; the fog begins at zero ─────────

interface Morning {
  pen: Pen;
  look: Look;
  line: string;
  /** Colour of a thing at its distance */
  tone: (hue: number, level: number) => string;
  lamp: string;
  air: string;
  tones: readonly string[];
  own: Rand;
  /** 0 is far away, 2 is close */
  near: number;
}

type Thing = (morning: Morning) => void;

const wearOut = ({ look, air, tones, own }: Morning, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, own, air, tones), sleeve: 0.95, legs: 'trousers', ...change });

const STAND: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.15, -0.46], [0.16, -0.46]], feet: [[-0.07, 0], [0.08, 0]] };

const windows = ({ pen, lamp }: Morning, spots: readonly Dot[], w = 0.05, h = 0.09) => {
  for (const [x, y] of spots) pen.flat(lamp, x - w / 2, y, w, h, [w / 2, w / 2, 0, 0]);
};

const THINGS: readonly Thing[] = [
  (m) => { // A church, up to the bells
    const { pen, tone, look } = m;
    const wall = tone(215, 0.24);
    pen.poly(tone(8, 0.3), [[0.02, 0.4], [0.02, -0.12], [0.14, -0.3], [0.56, -0.3], [0.66, -0.12], [0.66, 0.4]]);
    pen.box(wall, -0.2, -0.62, 0.34, 1.1);
    pen.poly(tone(8, 0.26), [[-0.25, -0.6], [-0.03, -1.18], [0.19, -0.6]]);
    pen.ball(look.pale, -0.03, -0.42, 0.075, 0.075);
    pen.line(wall, 0.016, [-0.03, -0.46], [-0.03, -0.42], [0.005, -0.4]);
    windows(m, [[-0.1, -0.26], [0.04, -0.26]], 0.055, 0.12);
    pen.line(tone(215, 0.2), 0.018, [-0.03, -1.16], [-0.03, -1.32]);
    pen.poly(tone(42, 0.5), [[-0.13, -1.34], [-0.08, -1.27], [0.02, -1.27], [0.07, -1.38], [0, -1.32], [-0.07, -1.32]], 0.012);
  },
  (m) => { // The castle has been a rumour since six o'clock
    const { pen, tone } = m;
    const wall = tone(270, 0.28);
    pen.box(wall, -0.42, -0.34, 0.84, 0.9);
    for (let i = 0; i < 6; i++) pen.box(wall, -0.4 + i * 0.14, -0.41, 0.08, 0.09, 0, 0.012);
    for (const [x, high, w] of [[-0.42, 0.62, 0.11], [0.42, 0.52, 0.11], [0.06, 0.86, 0.13]]) {
      pen.box(wall, x - w, -high, w * 2, high + 0.4);
      pen.poly(tone(8, 0.32), [[x - w - 0.04, -high], [x, -high - 0.36], [x + w + 0.04, -high]]);
      windows(m, [[x, -high + 0.12]]);
    }
  },
  ({ pen, tone, look }) => { // Tree tips, and a heron who has the best of them
    for (const [x, h, w, k] of [[-0.44, 0.62, 0.2, 0], [0.38, 0.8, 0.22, 1], [-0.12, 1.02, 0.25, 0], [0.62, 0.45, 0.16, 0], [-0.66, 0.36, 0.15, 1]]) {
      const green = tone(150, 0.24 + k * 0.07);
      pen.poly(green, [[x - w, 0.35], [x - w * 0.55, -h * 0.28], [x - w * 0.7, -h * 0.28], [x - w * 0.28, -h * 0.66], [x - w * 0.4, -h * 0.66], [x, -h], [x + w * 0.4, -h * 0.66], [x + w * 0.28, -h * 0.66], [x + w * 0.7, -h * 0.28], [x + w * 0.55, -h * 0.28], [x + w, 0.35]]);
    }
    pen.at(-0.12, -1.0, 0.3, (p) => {
      p.line(tone(24, 0.3), 0.05, [0, 0.05], [0.02, -0.4]);
      p.blob(look.pale, [[-0.4, -0.35], [-0.1, -0.62], [0.2, -0.6], [0.16, -0.4], [-0.1, -0.34]], 0.05);
      p.limb(look.pale, [[0.14, -0.55], [0.26, -0.75], [0.14, -0.95], [0.24, -1.06]], [0.07, 0.05, 0.045, 0.06], 0.05);
      p.poly(tone(42, 0.6), [[0.28, -1.1], [0.58, -1.02], [0.28, -1.0]], 0.04);
    });
  },
  (m) => { // The mill grinds fog when there is no corn
    const { pen, tone, look } = m;
    pen.poly(tone(28, 0.3), [[-0.28, 0.4], [-0.18, -0.52], [0.18, -0.52], [0.28, 0.4]]);
    pen.blob(tone(8, 0.32), [[-0.22, -0.5], [-0.12, -0.72], [0.12, -0.72], [0.22, -0.5]]);
    windows(m, [[0, -0.28]], 0.08, 0.12);
    for (let i = 0; i < 4; i++) pen.at(0, -0.56, 1, (p) => {
      p.line(tone(28, 0.22), 0.024, [0, 0], [0, -0.66]);
      p.poly(look.pale, [[0.012, -0.16], [0.13, -0.18], [0.13, -0.64], [0.012, -0.66]], 0.012);
      for (const y of [-0.28, -0.4, -0.52]) p.line(tone(28, 0.3), 0.012, [0.012, y], [0.13, y]);
    }, 0.42 + (i * Math.PI) / 2);
    pen.disc(tone(42, 0.5), 0, -0.56, 0.035);
  },
  ({ pen, tone, line, look }) => { // Two who can see over all this
    for (const [x, h, s] of [[-0.22, 0.98, 1], [0.24, 0.76, -1]]) pen.at(x, 0, 1, (p) => {
      const hide = tone(42, 0.66);
      const spot = tone(20, 0.36);
      p.limb(hide, [[-0.1, 0.35], [-0.02, -h * 0.4], [0.03, -h]], [0.17, 0.095, 0.07]);
      for (const [sx, sy, r] of [[-0.06, 0.12, 0.055], [0.04, 0, 0.045], [-0.05, -0.12, 0.045], [0.02, -h * 0.32, 0.036], [-0.03, -h * 0.5, 0.034], [0.03, -h * 0.64, 0.03], [-0.01, -h * 0.8, 0.026]]) p.disc(spot, sx, sy, r, r * 0.9);
      p.curve(spot, 0.03, [[-0.13, -h * 0.4], [-0.06, -h * 0.75], [-0.03, -h * 0.98]]);
      for (const k of [0, 1]) { p.line(spot, 0.026, [k * 0.07, -h - 0.06], [-0.01 + k * 0.08, -h - 0.18]); p.disc(spot, -0.01 + k * 0.08, -h - 0.18, 0.026); }
      p.ball(hide, -0.07, -h - 0.05, 0.06, 0.028, 0.4);
      p.blob(hide, [[-0.05, -h - 0.02], [0.02, -h - 0.1], [0.12, -h - 0.08], [0.26, -h + 0.02], [0.25, -h + 0.09], [0.1, -h + 0.08], [-0.02, -h + 0.07]]);
      p.disc(light(look, hide, 0.5), 0.23, -h + 0.05, 0.045, 0.035);
      p.disc(line, 0.085, -h - 0.03, 0.017);
      p.arc(line, 0.013, 0.2, -h + 0.045, 0.03, 0.4, 1.9);
    }, 0, s < 0);
  },
  ({ pen, tone, lamp, look }) => { // Lit since yesterday, to be sure
    pen.facet(withAlpha(lamp, 0.4), [0, -0.86], [1.0, -1.04], [1.0, -0.68]);
    pen.facet(withAlpha(lamp, 0.4), [0, -0.86], [-1.0, -1.0], [-1.0, -0.72]);
    pen.poly(look.pale, [[-0.2, 0.4], [-0.13, -0.72], [0.13, -0.72], [0.2, 0.4]]);
    for (const [y, w] of [[-0.6, 0.137], [-0.22, 0.162]]) pen.facet(tone(4, 0.42), [-w, y], [w, y], [w + 0.012, y + 0.19], [-w - 0.012, y + 0.19]);
    pen.box(tone(215, 0.24), -0.18, -0.76, 0.36, 0.05, 0.01);
    pen.box(lamp, -0.09, -0.95, 0.18, 0.19, 0.01);
    pen.poly(tone(4, 0.36), [[-0.14, -0.94], [0, -1.12], [0.14, -0.94]]);
  },
  (m) => { // The painter waits; the canvas is finished, strictly speaking
    const { pen, tone, look } = m;
    pen.blob(tone(140, 0.3), [[-0.8, 0.4], [-0.62, -0.02], [-0.2, -0.2], [0.3, -0.2], [0.66, 0], [0.84, 0.4]]);
    const wood = tone(28, 0.36);
    for (const [x, x2] of [[0.36, 0.24], [0.36, 0.5], [0.36, 0.38]]) pen.line(wood, 0.026, [x, -0.98], [x2, -0.16]);
    pen.box(look.pale, 0.14, -0.86, 0.44, 0.36, 0.01);
    pen.disc(light(look, tone(215, 0.6), 0.6), 0.36, -0.66, 0.14, 0.05);
    pen.at(-0.24, -0.18, 0.72, (p) => {
      p.box(wood, -0.16, -0.3, 0.32, 0.06, 0.01);
      for (const x of [-0.12, 0.12]) p.line(wood, 0.04, [x, -0.25], [x, 0]);
      drawPerson(p, wearOut(m, { hat: 'cap', hatColor: tone(4, 0.44), top: look.pale, cloth: 1, trim: tone(215, 0.36) }), { hip: [0, -0.33], neck: [0, -0.66], hands: [[0.16, -0.42], [0.24, -0.72]], feet: [[0.22, 0], [0.28, 0]], mood: 'puff' }, { chest: (q) => q.limb(tone(4, 0.44), [[-0.05, 0], [0.06, 0], [0.02, 0.12]], [0.03, 0.03, 0.02]), held: [(q) => { q.ball(wood, 0.04, 0.02, 0.12, 0.07); for (const [k, hue] of [[0, 4], [1, 46], [2, 210]]) q.disc(tone(hue, 0.6), -0.02 + k * 0.06, 0.02 - (k % 2) * 0.03, 0.02); }, (q) => q.line(wood, 0.02, [-0.03, 0.03], [0.1, -0.1])] });
    }, 0, false, 0.026);
  },
  (m) => { // On the ridge, where the fishing is good
    const { pen, tone, line } = m;
    pen.poly(tone(8, 0.36), [[-0.86, 0.4], [-0.5, -0.32], [0.5, -0.32], [0.86, 0.4]]);
    for (const y of [-0.18, -0.03, 0.12]) pen.line(tone(8, 0.26), 0.016, [-0.55 + (y - 0.1) * -0.45 - 0.1, y], [0.55 - (y - 0.1) * -0.45 + 0.1, y]);
    pen.box(tone(20, 0.3), 0.26, -0.62, 0.17, 0.36, 0.01);
    for (const k of [0, 1, 2]) pen.disc(withAlpha(m.look.pale, 0.85), 0.36 + k * 0.08, -0.72 - k * 0.12, 0.055 + k * 0.02);
    pen.at(-0.2, -0.32, 0.6, (p) => {
      drawPerson(p, wearOut(m, { hat: 'straw' }), { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[-0.2, -0.28], [-0.24, -0.32]], feet: [[-0.32, 0.12], [-0.28, 0.16]], face: -1, legs: [-1, -1], mood: 'smile' });
      p.line(tone(28, 0.36), 0.03, [-0.16, -0.26], [-1.02, -0.86]);
      p.line(line, 0.014, [-1.02, -0.86], [-1.06, 0.5]);
    }, 0, false, 0.03);
  },
  ({ pen, tone, look, line }) => { // Someone in the crow's nest reports: white
    const wood = tone(28, 0.32);
    for (const [x, h] of [[-0.42, 0.74], [0.42, 0.66], [0, 1.02]]) {
      pen.line(wood, 0.036, [x, 0.4], [x, -h]);
      for (const [y, w, d] of [[-h + 0.08, 0.17, 0.2], [-h + 0.34, 0.24, 0.26]]) {
        if (x === 0 && y < -0.9) continue;
        pen.blob(look.pale, [[x - w, y], [x + w, y], [x + w * 1.05, y + d], [x, y + d * 0.84], [x - w * 1.05, y + d]], 0.014);
        pen.line(wood, 0.026, [x - w - 0.03, y], [x + w + 0.03, y]);
      }
    }
    pen.box(wood, -0.11, -0.95, 0.22, 0.13, 0.02);
    pen.at(0, -1.06, 0.075, (p) => drawHead(p, { skin: look.skins[2 % look.skins.length], hair: tone(20, 0.3), style: 6, hat: 'scarf', hatColor: tone(4, 0.44) }, 1, 'open'), 0, false, 0.18);
    pen.line(line, 0.028, [0.05, -1.07], [0.2, -1.1]);
    for (const s of [-1, 1]) pen.line(wood, 0.012, [0, -0.96], [s * 0.42, -0.4]);
  },
  ({ pen, tone, look }) => { // The balloon has booked a view
    const tone1 = tone(4, 0.46);
    pen.ball(tone1, 0, -0.98, 0.32, 0.34);
    pen.blob(look.pale, [[-0.1, -1.31], [-0.19, -0.98], [-0.08, -0.66], [0.08, -0.66], [0.19, -0.98], [0.1, -1.31]], 0);
    pen.blob(tone(42, 0.62), [[-0.03, -1.32], [-0.07, -0.98], [-0.03, -0.65], [0.03, -0.65], [0.07, -0.98], [0.03, -1.32]], 0);
    for (const s of [-1, 1]) pen.line(tone(28, 0.3), 0.012, [s * 0.14, -0.68], [s * 0.07, -0.44]);
    pen.box(tone(28, 0.42), -0.09, -0.45, 0.18, 0.14, 0.02);
    for (const [x, k] of [[-0.035, 1], [0.045, 3]]) pen.at(x, -0.5, 0.042, (p) => drawHead(p, { skin: look.skins[k % look.skins.length], hair: look.hairs[k % look.hairs.length], style: 0, hat: 'none', hatColor: tone1 }, 0, 'smile'), 0, false, 0.18);
  },
  ({ pen, tone, look }) => { // The general and his pigeon
    const stone = tone(215, 0.38);
    pen.box(stone, -0.12, -0.5, 0.24, 0.95);
    pen.box(stone, -0.18, -0.56, 0.36, 0.08, 0.01);
    pen.at(0, -0.56, 0.62, (p) => drawPerson(p, { skin: stone, hair: stone, top: stone, low: stone, trim: stone, shoe: stone, hat: 'none', hatColor: stone, style: 6, cloth: 0, legs: 'trousers', sleeve: 1, build: 1.2, child: false }, { ...STAND, hands: [[-0.16, -0.5], [0.34, -0.96]], mood: 'shut' }), 0, false, 0.026);
    pen.blob(look.pale, [[-0.12, -1.17], [-0.04, -1.24], [0.03, -1.31], [0.09, -1.28], [0.05, -1.17], [-0.04, -1.13]], 0.014);
    pen.facet(tone(42, 0.6), [0.09, -1.3], [0.13, -1.275], [0.09, -1.265]);
  },
];

/** They take the fog for water */
const TRAVELLERS: readonly Thing[] = [
  (m) => { // The ferryman and his only guest
    const { pen, tone, lamp } = m;
    pen.line(tone(28, 0.36), 0.04, [0.12, -0.66], [-0.34, 0.16]);
    pen.at(0.32, -0.06, 0.8, (p) => drawPerson(p, wearOut(m, { hat: 'bow' }), { hip: [0, -0.06], neck: [0.02, -0.38], hands: [[-0.16, -0.14], [-0.1, -0.12]], feet: [[-0.26, 0.02], [-0.2, 0.02]], face: -1, legs: [-1, -1], mood: 'smile' }));
    pen.at(-0.22, -0.04, 0.88, (p) => drawPerson(p, wearOut(m, { hat: 'straw' }), { hip: [0, -0.42], neck: [0.1, -0.7], hands: [[0.24, -0.52], [0.32, -0.68]], feet: [[-0.1, 0.02], [0.12, 0.02]], mood: 'puff' }));
    pen.line(tone(28, 0.36), 0.04, [0.12, -0.66], [-0.04, -0.38]);
    pen.poly(tone(4, 0.4), [[-0.72, -0.28], [-0.5, 0.1], [0.5, 0.1], [0.76, -0.3], [0.48, -0.16], [-0.46, -0.16]]);
    pen.line(m.look.pale, 0.03, [-0.52, -0.05], [0.52, -0.05]);
    pen.line(m.line, 0.022, [0.7, -0.26], [0.7, -0.52]);
    pen.disc(withAlpha(lamp, 0.45), 0.7, -0.58, 0.15);
    pen.ball(lamp, 0.7, -0.58, 0.055, 0.07);
  },
  ({ pen, tone, look }) => { // It was here before the valley
    const skin = tone(215, 0.3);
    pen.limb(skin, [[-0.02, 0.2], [0, -0.2], [0.02, -0.36]], [0.15, 0.085, 0.06]);
    pen.blob(skin, [[0.02, -0.3], [-0.16, -0.42], [-0.44, -0.44], [-0.56, -0.62], [-0.26, -0.66], [0.02, -0.5], [0.3, -0.66], [0.6, -0.62], [0.48, -0.44], [0.2, -0.42]]);
    pen.curve(light(look, skin, 0.5), 0.02, [[-0.42, -0.57], [-0.2, -0.56], [-0.02, -0.4]]);
    for (const [x, y] of [[-0.3, -0.2], [0.34, -0.24], [0.44, -0.08]]) pen.ball(look.pale, x, y, 0.04, 0.05, 0, 0.012);
  },
  (m) => { // With a snorkel one sees just as little, but closer
    const { pen, tone, look } = m;
    const wear = wearOut(m, { hat: 'none', style: 0 });
    pen.limb(wear.skin, [[-0.18, 0.1], [-0.4, -0.16], [-0.62, 0.04]], [0.065, 0.055, 0.045]);
    pen.limb(tone(4, 0.46), [[0.42, 0.1], [0.6, -0.08], [0.78, -0.2]], [0.05, 0.075, 0.09]);
    pen.at(0, -0.08, 0.2, (p) => {
      drawHead(p, wear, -1, 'shut');
      p.box(tone(46, 0.66), -0.98, -0.36, 0.72, 0.42, 0.14, 0.1);
      p.box(look.pale, -0.88, -0.28, 0.5, 0.26, 0.1, 0);
      p.line(tone(4, 0.46), 0.2, [-0.5, 0.42], [0.3, 0.3], [0.36, -1.5]);
    }, 0, false, 0.13);
  },
  (m) => { // The swan boat came with a swan
    const { pen, tone, look, line } = m;
    pen.blob(look.pale, [[-0.5, 0.12], [-0.6, -0.2], [-0.42, -0.36], [-0.1, -0.2], [0.24, -0.2], [0.36, 0.12]]);
    pen.limb(look.pale, [[0.24, -0.06], [0.46, -0.34], [0.3, -0.62], [0.4, -0.82]], [0.12, 0.08, 0.07, 0.085]);
    pen.poly(tone(24, 0.56), [[0.47, -0.88], [0.66, -0.78], [0.46, -0.75]]);
    pen.disc(line, 0.42, -0.85, 0.02);
    pen.at(-0.12, -0.18, 0.62, (p) => drawPerson(p, wearOut(m, { child: true, hat: 'bobble' }), { hip: [0, -0.04], neck: [0.02, -0.36], hands: [[0.24, -0.3], [0.28, -0.34]], feet: [[0.2, 0.06], [0.24, 0.06]], mood: 'laugh' }), 0, false, 0.03);
    pen.curve(tone(215, 0.5), 0.024, [[-0.44, -0.2], [-0.2, -0.04], [0.08, -0.08]]);
  },
];

// ── Bridges, two and a half units long, deck at minus 0.5 ─────────

const LONG = 2.5;
const DECK = -0.5;

const BRIDGES: readonly Thing[] = [
  (m) => { // The train comes out of white and goes into white
    const { pen, tone, look, line, lamp, own } = m;
    const stone = tone(24, 0.34);
    const wide = LONG / 7;
    pen.form(stone, (c) => {
      c.moveTo(-0.15, DECK);
      c.lineTo(LONG + 0.15, DECK);
      c.lineTo(LONG + 0.15, DECK + 0.12);
      for (let k = 7; k > 0; k--) {
        const [a, b] = [k * wide - 0.055, (k - 1) * wide + 0.055];
        c.lineTo(a, 0.9);
        c.lineTo(a, DECK + 0.28);
        c.bezierCurveTo(a, DECK + 0.06, b, DECK + 0.06, b, DECK + 0.28);
        c.lineTo(b, 0.9);
      }
      c.lineTo(-0.15, DECK + 0.12);
      c.closePath();
    });
    pen.line(light(look, stone, 0.3), 0.024, [-0.1, DECK + 0.045], [LONG + 0.1, DECK + 0.045]);
    const red = tone(4, 0.44);
    for (let k = 0; k < 4; k++) pen.at(0.3 + k * 0.42, DECK, 1, (p) => {
      p.box(red, -0.19, -0.27, 0.38, 0.22, 0.02);
      p.box(line, -0.205, -0.31, 0.41, 0.055, 0.015);
      for (const x of [-0.14, -0.025, 0.09]) p.flat(lamp, x, -0.225, 0.08, 0.085, 0.01);
      for (const x of [-0.12, 0.12]) p.ball(line, x, -0.035, 0.04);
      p.line(line, 0.02, [0.19, -0.08], [0.23, -0.08]);
    });
    pen.at(2.0, DECK, 1, (p) => {
      p.box(line, -0.2, -0.36, 0.17, 0.31, 0.01);
      p.flat(lamp, -0.16, -0.3, 0.085, 0.1, 0.01);
      p.box(red, -0.03, -0.26, 0.26, 0.2, [0, 0.06, 0.02, 0]);
      p.poly(line, [[0.12, -0.26], [0.1, -0.41], [0.22, -0.41], [0.2, -0.26]]);
      p.disc(lamp, 0.24, -0.17, 0.03);
      for (const x of [-0.12, 0.02, 0.15]) p.ball(line, x, -0.05, 0.05);
    });
    for (let k = 0; k < 7; k++) pen.disc(withAlpha(look.pale, 0.95), 2.14 - k * 0.2, DECK - 0.5 - k * 0.035 - own() * 0.05, 0.06 + k * 0.014, 0.05 + k * 0.012);
  },
  (m) => { // Cables, and commuters who trust them
    const { pen, tone, line } = m;
    const steel = tone(8, 0.36);
    const cable = (x: number) => {
      const u = x < 0.6 ? (0.6 - x) / 0.75 : x > 1.9 ? (x - 1.9) / 0.75 : null;
      return u === null ? DECK - 0.12 - 0.62 * ((x - 1.25) / 0.65) ** 2 : DECK - 0.74 + 0.74 * Math.min(1, u) ** 0.9;
    };
    for (let i = 0; i <= 24; i++) pen.line(tone(215, 0.36), 0.011, [i * 0.104, cable(i * 0.104)], [i * 0.104, DECK]);
    pen.line(steel, 0.03, ...Array.from({ length: 41 }, (_, i): Dot => [-0.1 + i * 0.0675, cable(-0.1 + i * 0.0675)]));
    pen.box(steel, -0.15, DECK, LONG + 0.3, 0.08, 0.01);
    for (let i = 0; i < 19; i++) pen.line(steel, 0.016, [i * 0.14, DECK + 0.08], [i * 0.14 + 0.07, DECK + 0.17], [i * 0.14 + 0.14, DECK + 0.08]);
    for (const x of [0.6, 1.9]) {
      for (const s of [-1, 1]) pen.box(steel, x + s * 0.065 - 0.028, DECK - 0.8, 0.056, 1.8, 0.01);
      for (const y of [-0.74, -0.38, 0.22]) pen.box(steel, x - 0.07, DECK + y, 0.14, 0.05);
    }
    for (const [i, x] of [0.98, 1.45].entries()) pen.at(x, DECK, 0.36, (p) => {
      for (const s of [-0.3, 0.3]) p.arc(line, 0.05, s, -0.2, 0.2, 0, TAU);
      p.line(tone(4, 0.46), 0.05, [-0.3, -0.2], [-0.08, -0.5], [0.22, -0.5], [0.3, -0.2]);
      drawPerson(p, wearOut(m, { hat: i ? 'helmet' : 'scarf' }), { hip: [-0.13, -0.6], neck: [0.02, -0.94], hands: [[0.22, -0.66], [0.26, -0.68]], feet: [[-0.04, -0.14], [0.08, -0.26]], mood: 'shut' });
    }, 0, false, 0.036);
  },
  (m) => { // The old one, with its lamps still on
    const { pen, tone, look, lamp } = m;
    const stone = tone(215, 0.34);
    const deck = (x: number) => DECK + 0.12 - 0.26 * Math.sin((Math.max(0, Math.min(LONG, x)) / LONG) * Math.PI);
    const top = Array.from({ length: 27 }, (_, i): Dot => [-0.15 + i * 0.1077, deck(-0.15 + i * 0.1077)]);
    pen.form(stone, (c) => {
      for (const spot of top) c.lineTo(...spot);
      c.lineTo(LONG + 0.15, 0.7);
      for (const [a, b] of [[2.28, 1.76], [1.6, 0.9], [0.74, 0.22]]) {
        const crown = deck((a + b) / 2) + 0.13;
        c.lineTo(a, 0.7);
        c.lineTo(a, crown + 0.36);
        c.bezierCurveTo(a, crown - 0.12, b, crown - 0.12, b, crown + 0.36);
        c.lineTo(b, 0.7);
      }
      c.lineTo(-0.15, 0.7);
      c.closePath();
    });
    for (const [x, y] of [[0.12, -0.2], [0.82, -0.3], [1.68, -0.28], [2.38, -0.22], [0.84, 0], [1.68, 0]]) pen.line(light(look, stone, 0.3), 0.016, [x - 0.06, y], [x + 0.05, y]);
    pen.line(light(look, stone, 0.35), 0.03, ...top);
    for (const x of [0.3, 1.25, 2.2]) {
      pen.line(tone(215, 0.2), 0.022, [x, deck(x)], [x, deck(x) - 0.42]);
      pen.disc(withAlpha(lamp, 0.42), x, deck(x) - 0.46, 0.12);
      pen.ball(lamp, x, deck(x) - 0.46, 0.042, 0.05, 0, 0.012);
    }
    for (const [i, x] of [0.62, 0.95, 1.72].entries()) pen.at(x, deck(x), 0.38, (p) => {
      drawPerson(p, wearOut(m), { ...STAND, hands: i === 0 ? [[0.1, -0.62], [0.22, -0.72]] : [[-0.16, -0.46], [0.2, -0.5]], feet: [[-0.13, 0], [0.13, 0]], face: i === 1 ? -1 : 1, mood: i === 1 ? 'laugh' : 'smile' });
      if (i === 2) { // The dog has gone on ahead
        p.line(tone(4, 0.46), 0.02, [0.2, -0.5], [0.62, -0.26]);
        for (const s of [0.52, 0.78]) p.limb(look.pale, [[s, -0.18], [s, 0]], [0.035, 0.03]);
        p.blob(look.pale, [[0.46, -0.32], [0.8, -0.32], [0.84, -0.16], [0.48, -0.14]]);
        p.ball(look.pale, 0.88, -0.38, 0.1, 0.09);
        p.limb(tone(24, 0.36), [[0.83, -0.42], [0.8, -0.3]], [0.03, 0.035]);
        p.disc(tone(215, 0.16), 0.97, -0.38, 0.026);
      }
    }, 0, i === 1, 0.036);
  },
  (m) => { // Ropes, planks and a donkey with doubts
    const { pen, tone, look, line } = m;
    const sag = (x: number) => DECK - 0.16 + 0.24 * Math.sin((x / LONG) * Math.PI);
    const rope = tone(28, 0.36);
    for (const x of [0.08, LONG - 0.08]) pen.box(rope, x - 0.05, sag(x) - 0.42, 0.1, 1.5, 0.01);
    const walk = Array.from({ length: 26 }, (_, i): Dot => [i * 0.1, sag(i * 0.1)]);
    for (const [x, y] of walk) pen.line(rope, 0.014, [x, y], [x + 0.03, y - 0.3]);
    pen.line(rope, 0.024, ...walk.map(([x, y]): Dot => [x, y - 0.3]));
    for (const [x, y] of walk) pen.box(tone(30, 0.5), x - 0.045, y - 0.012, 0.08, 0.045, 0.005, 0.01);
    pen.at(0.98, sag(0.98), 0.42, (p) => {
      const coat = tone(230, 0.44);
      for (const x of [-0.28, -0.18, 0.16, 0.26]) p.limb(coat, [[x, -0.3], [x, -0.02]], [0.045, 0.035]);
      p.blob(coat, [[-0.36, -0.52], [0, -0.52], [0.3, -0.56], [0.34, -0.34], [0, -0.24], [-0.34, -0.3]]);
      p.limb(coat, [[0.26, -0.5], [0.42, -0.76]], [0.11, 0.08]);
      p.limb(coat, [[0.42, -0.78], [0.62, -0.62]], [0.09, 0.07]);
      p.disc(light(look, coat, 0.6), 0.62, -0.61, 0.07, 0.06);
      for (const k of [0, 1]) p.limb(coat, [[0.38 + k * 0.06, -0.84], [0.28 + k * 0.1, -1.06]], [0.035, 0.02]);
      p.disc(line, 0.46, -0.77, 0.018);
      for (const x of [-0.12, 0.08]) p.box(tone(x < 0 ? 4 : 46, 0.5), x - 0.1, -0.66, 0.18, 0.26, 0.03);
    }, 0, false, 0.034);
    pen.at(1.5, sag(1.5), 0.44, (p) => {
      p.line(rope, 0.02, [-0.86, -0.62], [-0.2, -0.56]);
      drawPerson(p, wearOut(m, { hat: 'bobble' }), { hip: [0.06, -0.44], neck: [0.14, -0.74], hands: [[-0.2, -0.58], [-0.14, -0.6]], feet: [[-0.06, 0], [0.2, 0]], face: -1, mood: 'puff' });
    }, 0, false, 0.034);
  },
];

// scheme-mode: semantic — bg tints the fog, foregrounds give the shapes that look out of it
export const fogValleyBridges: PatternGenerator = {
  name: 'fog-valley-bridges',
  displayName: 'Fog Valley Bridges',
  description:
    'In the morning the valley is full of fog: only bridges, church tops, tree tips and the necks of two giraffes look out, a ferryman rows on the fog itself, a painter waits and a train comes out of white and goes into white.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fogDepth = getParam(options, paramDefs, 'fogDepth');
    const drift = getParam(options, paramDefs, 'drift');
    const landmarks = getParam(options, paramDefs, 'landmarks');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34, 76);
    const [slideX, slideY, firstBridge, firstThing, firstTraveller, firstNear, step] = rolls(forkRand(rand), 7);
    const rowAt = forkPlaces(rand);
    const slotAt = forkPlaces(rand);

    const line = night ? lerpColor(bg, single ? brights[0] : near(look, 230, 0.2), 0.2) : lerpColor(ink, single ? brights[0] : near(look, 230, 0.2), 0.25);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const tones = single ? [0.16, 0.5, 0.92].map((level) => toned(look, brights[0], level)) : [color(4, 0.48), color(46, 0.76), color(290, 0.44), color(180, 0.4), color(24, 0.58)];
    // One morning from the first pink to the plain white, and round again
    const base = night ? lerpColor(bg, pale, 0.42) : pale;
    const tint = (hue: number, level: number, by: number) => lerpColor(base, single ? toned(look, brights[0], level / 100) : vivid(look, hue, level), by);
    const morning = night
      ? [tint(215, 40, 0.5), tint(270, 38, 0.5), tint(330, 46, 0.36), tint(215, 56, 0.4), tint(205, 34, 0.62), tint(215, 26, 0.66)]
      : [tint(205, 74, 0.34), tint(215, 66, 0.44), tint(290, 74, 0.34), tint(350, 78, 0.4), tint(46, 84, 0.36), tint(46, 90, 0.08)];
    const fogTone = (step9: number) => {
      const t = (wrap(step9, 9) / 9) * morning.length;
      return lerpColor(morning[Math.floor(t)], morning[(Math.floor(t) + 1) % morning.length], t % 1);
    };
    const lamp = color(48, 0.88);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.014);
    const [pitch, group] = [1, 4.75];
    const y00 = (slideY - 0.5) * pitch;
    const sunk = (fogDepth - 0.4) * 0.42;
    const shift = Math.floor(firstNear * 3);
    const strideThing = pick([3, 5, 7], step);

    const firstRow = Math.floor((-halfY - y00) / pitch) - 1;
    const lastRow = Math.ceil((halfY - y00 + 1.2) / pitch);
    pen.flat(fogTone((firstRow + shift) * 3 - 1), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = firstRow; row <= lastRow; row++) {
      const depth = wrap(row + shift, 3);
      const size = [0.74, 0.9, 1.08][depth];
      const y0 = y00 + row * pitch;
      const wave = rolls(rowAt(row, 0), 12).map((roll) => roll * TAU);
      const long = group * size;
      const x00 = (slideX + row * 0.37 + wave[11] / TAU / 8) * long;
      const [k0, k1] = [Math.floor((-halfX - x00) / long) - 1, Math.ceil((halfX - x00) / long)];
      const behind = fogTone((row + shift) * 3 - 1);
      const haze = [0.46, 0.2, 0][depth];
      const tone = (hue: number, level: number) => lerpColor(color(hue, night ? level * 0.8 : level), behind, haze);
      const edge = night ? line : lerpColor(line, behind, haze);
      const scene = (p: Pen, k: number, n: number): Morning => ({ pen: p, look, line: edge, tone, lamp, air: behind, tones: tones.map((t) => lerpColor(t, behind, haze * 0.6)), own: slotAt(row, k, n), near: depth });

      // The sun is only a guess
      if (depth === 0) for (let k = k0; k <= k1; k++) {
        const x = x00 + (k + 0.79) * long;
        pen.disc(withAlpha(single ? pale : color(night ? 48 : 40, night ? 0.84 : 0.8), 0.32), x, y0 - 0.5, 0.52);
        pen.disc(single ? pale : color(night ? 48 : 34, night ? 0.88 : 0.78), x, y0 - 0.5, 0.36);
      }
      // A quiet bank behind everything
      const bank = (level: number, high: number, n: number) => (x: number) => {
        const flow = Math.sin(x * 0.9 + wave[n]) * 0.5 + Math.sin(x * 2.1 + wave[n + 1] + Math.sin(x * 0.7 + wave[n + 2]) * (0.6 + drift * 1.4)) * 0.32 + Math.sin(x * 4.3 + wave[n + 2]) * 0.1 * (0.4 + drift);
        return y0 + level + flow * high;
      };
      const layer = (tint2: string, y: (x: number) => number) => {
        const spots: Dot[] = [];
        for (let x = -halfX - 0.1; x <= halfX + 0.15; x += 0.05) spots.push([x, y(x)]);
        pen.facet(lerpColor(tint2, pale, night ? 0.18 : 0.5), ...spots.map(([x, py]): Dot => [x, py - 0.022]), [halfX + 0.2, halfY + 0.1], [-halfX - 0.1, halfY + 0.1]);
        pen.facet(tint2, ...spots, [halfX + 0.2, halfY + 0.1], [-halfX - 0.1, halfY + 0.1]);
      };
      const n9 = (row + shift) * 3;
      const low = bank(0, 0.1 + drift * 0.05, 0);

      // Things first, then the bridge, then the fog that holds them
      for (let k = k0; k <= k1; k++) {
        const x = x00 + k * long;
        for (const [n, at] of [[0, 3.05], [1, 4.12]] as const) {
          const [there, sway, side] = rolls(slotAt(row, k, n), 3);
          if (there > landmarks) continue;
          const thing = wrap((row * 2 + k) * strideThing * 2 + n * strideThing + Math.floor(firstThing * THINGS.length), THINGS.length);
          pen.at(x + (at + (sway - 0.5) * 0.12) * size, y0 + sunk * size + 0.03, size * 0.98, (p) => THINGS[thing](scene(p, k, n + 4)), 0, side < 0.5, 0.018);
        }
        const bridge = wrap(row + k * 2 + Math.floor(firstBridge * BRIDGES.length), BRIDGES.length);
        pen.at(x, y0 + sunk * size * 0.7, size, (p) => BRIDGES[bridge](scene(p, k, 6)), 0, false, 0.016);
      }
      layer(fogTone(n9), low);
      // Nobody sees where a bridge begins
      for (let k = k0; k <= k1; k++) for (const [e, end] of [0, LONG].entries()) {
        const [grow, turn] = rolls(slotAt(row, k, 12 + e), 2);
        const x = x00 + k * long + end * size;
        const s = turn < 0.5 ? -1 : 1;
        const puffs = [[-0.36, 0.12, 0.26], [0.36, 0.13, 0.25], [s * 0.6, 0.16, 0.17], [-0.17, -0.1, 0.27], [0.19, -0.12, 0.26], [0.0, -0.36, 0.27 + grow * 0.03], [s * 0.2, -0.36, 0.2], [s * 0.1, -0.6, 0.21 + grow * 0.03]];
        for (const [tint4, up] of [[lerpColor(fogTone(n9), pale, night ? 0.3 : 0.75), 0.024], [fogTone(n9), 0]] as const) for (const [dx, dy, r] of puffs) pen.disc(tint4, x + dx * size, y0 + (dy + sunk * 0.6) * size - up, r * size);
        const curl = lerpColor(fogTone(n9), night ? pale : fogTone(n9 + 2), night ? 0.16 : 0.75);
        for (const [cx, cy, r, m] of [[0.03, -0.36, 0.15, s], [-0.18 * s, -0.04, 0.13, -s]]) pen.curve(curl, 0.024, Array.from({ length: 13 }, (_, i): Dot => {
          const t = i / 12;
          const [px, py] = polar(r * size * (1 - t * 0.78), -2.6 + t * 6.4);
          return [x + cx * size + px * m, y0 + (cy + sunk * 0.6) * size + py];
        }));
      }

      const mid = bank(0.2, 0.09, 3);
      for (let k = k0; k <= k1; k++) {
        const [there, sway, side] = rolls(slotAt(row, k, 2), 3);
        if (there > landmarks) continue;
        const x = x00 + (k * group + 1.25 + (sway - 0.5) * 0.7) * size;
        const n = wrap(row * 3 + k + Math.floor(firstTraveller * TRAVELLERS.length), TRAVELLERS.length);
        const ground = Math.min(low(x) + 0.22, mid(x) + 0.02);
        pen.at(x, ground, size * 0.56, (p) => TRAVELLERS[depth === 0 ? 1 : depth === 2 && n === 1 ? 0 : n](scene(p, k, 8)), 0, side < 0.5, 0.03);
        for (const s of [-1, 1]) pen.curve(lerpColor(fogTone(n9 + 1), pale, 0.6), 0.02, [[x + s * 0.2 * size, ground + 0.06], [x + s * 0.42 * size, ground + 0.02], [x + s * 0.66 * size, ground + 0.05]]);
      }
      layer(fogTone(n9 + 1), mid);
      // Long scarves of fog lie across things, more of them when the air moves
      for (let k = k0 * 3; k <= k1 * 3 + 2; k++) {
        const [there, dx, dy, len, thin, split] = rolls(rowAt(row, k, 1), 6);
        if (there > 0.12 + drift * 0.6) continue;
        const [x, y, w, h] = [x00 + ((k + dx) * long) / 3, y0 - 0.02 - dy * 0.42 * size, (0.5 + len * 0.7) * size, 0.05 + thin * 0.035];
        const tint3 = fogTone(n9 + (dy > 0.5 ? 0 : 1));
        pen.flat(tint3, x - w / 2, y - h / 2, w, h, h / 2);
        pen.flat(tint3, x - w / 2 + (split - 0.2) * w * 0.7, y + h * 0.3, w * 0.62, h * 0.8, h * 0.4);
      }
      layer(fogTone(n9 + 2), bank(0.44, 0.08, 6));
    }
    ctx.restore();
  },
};
