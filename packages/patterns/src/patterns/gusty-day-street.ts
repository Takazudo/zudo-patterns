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
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windStrength', label: 'Wind Strength', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'clutter', label: 'Clutter', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'swirl', label: 'Swirl', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── What flies. One unit is the radius, the wind blows to the right. ─────────

interface Goods {
  look: Look;
  line: string;
  tones: readonly string[];
  wood: string;
  straw: string;
  leaf: string;
  red: string;
  blue: string;
  skin: string;
}

type Flyer = (pen: Pen, g: Goods, k: number) => void;
const tint = ({ tones }: Goods, k: number) => tones[wrap(k, tones.length)];

/** Lines that spell nothing */
function scribble(pen: Pen, color: string, x: number, y: number, w: number, rows: number, gap: number) {
  for (let i = 0; i < rows; i++) pen.curve(color, 0.035, [[x, y + i * gap], [x + w * 0.3, y + i * gap - 0.02], [x + w * (i % 3 === 2 ? 0.5 : 0.86), y + i * gap + 0.02]]);
}

/** Cloth with a wavy lower edge, held up by nobody */
const sheetTrace = (w: number, h: number, wave: number) => (c: Ctx) => {
  c.moveTo(-w, -h * 0.8);
  c.bezierCurveTo(-w * 0.4, -h * 0.8 - wave, w * 0.2, -h * 0.8 + wave, w, -h);
  c.bezierCurveTo(w * 0.8, -h * 0.3, w * 1.2, h * 0.2, w * 0.96, h * 0.74);
  c.bezierCurveTo(w * 0.4, h * 0.6 + wave, -w * 0.2, h * 0.9 - wave * 1.4, -w * 0.92, h);
  c.bezierCurveTo(-w * 1.2, h * 0.3, -w * 0.8, -h * 0.2, -w, -h * 0.8);
};

function umbrella(pen: Pen, g: Goods, k: number, inside: boolean) {
  const { look, line, wood } = g;
  const color = tint(g, k);
  pen.line(line, 0.07, [0, -0.5], [0, 0.72]);
  pen.stroke(wood, 0.11, (c) => {
    c.moveTo(0, 0.62);
    c.lineTo(0, 0.74);
    c.arc(0.13, 0.74, 0.13, Math.PI, Math.PI * 0.1, true);
  });
  const shape = (c: Ctx) => {
    if (inside) {
      c.moveTo(-0.92, -0.86);
      c.quadraticCurveTo(-0.7, -0.1, 0, 0.02);
      c.quadraticCurveTo(0.7, -0.1, 0.92, -0.86);
      c.quadraticCurveTo(0.6, -0.56, 0.36, -0.78);
      c.quadraticCurveTo(0, -0.46, -0.36, -0.78);
      c.quadraticCurveTo(-0.6, -0.56, -0.92, -0.86);
    } else {
      c.moveTo(-0.98, -0.1);
      c.bezierCurveTo(-0.9, -1.24, 0.9, -1.24, 0.98, -0.1);
      c.quadraticCurveTo(0.66, -0.32, 0.36, -0.1);
      c.quadraticCurveTo(0, -0.32, -0.36, -0.1);
      c.quadraticCurveTo(-0.66, -0.32, -0.98, -0.1);
    }
  };
  pen.form(color, shape);
  pen.clip(shape, () => {
    const other = lerpColor(color, look.pale, 0.7);
    if (inside) for (const s of [-1, 1]) pen.facet(other, [0, 0.06], [s * 0.36, -0.9], [s * 0.66, -0.9]);
    else for (const s of [-1, 1]) pen.form(other, (c) => {
      c.moveTo(0, -1.0);
      c.quadraticCurveTo(s * 0.36, -0.7, s * 0.36, 0);
      c.lineTo(s * 0.72, 0);
      c.quadraticCurveTo(s * 0.7, -0.8, 0, -1.0);
    }, 0);
  });
  pen.line(line, 0.07, [0, inside ? 0 : -0.96], [0, inside ? 0.1 : -1.08]);
}

/** Large things that cross a whole street */
const LARGE: readonly Flyer[] = [
  (pen, g, k) => { // A whole market stall, with its fruit
    const { look, wood, line, red, leaf, straw } = g;
    for (const x of [-0.74, 0.7]) pen.line(wood, 0.08, [x, -0.5], [x * 0.94, 0.84]);
    pen.box(wood, -0.82, 0.14, 1.64, 0.34, 0.03);
    for (const x of [-0.42, 0, 0.42]) pen.line(line, 0.03, [x, 0.16], [x, 0.46]);
    for (const [x, y, tone] of [[-0.62, 0.06, red], [-0.42, 0.04, red], [-0.52, -0.1, red], [-0.14, 0.06, straw], [0.06, 0.05, straw], [-0.04, -0.09, straw], [0.34, 0.04, leaf], [0.58, 0.05, leaf], [0.46, -0.12, leaf]] as const) pen.ball(tone, x, y, 0.12, 0.115, 0, 0.04);
    const roof = (c: Ctx) => {
      c.moveTo(-0.76, -0.94);
      c.quadraticCurveTo(0, -1.08, 0.76, -0.94);
      c.lineTo(0.98, -0.46);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.98 - (i + 0.5) * 0.327, -0.24, 0.98 - (i + 1) * 0.327, -0.46);
      c.closePath();
    };
    pen.form(look.pale, roof);
    pen.clip(roof, () => {
      for (const i of [0, 2, 4]) pen.facet(tint(g, k), [-0.76 + i * 0.253, -1.1], [-0.507 + i * 0.253, -1.1], [-0.65 + i * 0.327, -0.2], [-0.98 + i * 0.327, -0.2]);
    });
    pen.ball(straw, 0.96, 0.7, 0.11, 0.11, 0, 0.04);
    pen.ball(red, 1.12, 0.3, 0.11, 0.11, 0, 0.04);
  },
  (pen, g, k) => { // A sheet with flowers
    const shape = sheetTrace(0.94, 0.62, 0.26);
    const color = lerpColor(g.look.pale, tint(g, k), 0.16);
    pen.form(color, shape);
    pen.clip(shape, () => {
      for (let i = 0; i < 11; i++) {
        const [x, y] = [-0.8 + (i % 4) * 0.52 + (Math.floor(i / 4) % 2) * 0.24, -0.42 + Math.floor(i / 4) * 0.44];
        for (let j = 0; j < 5; j++) pen.disc(tint(g, k), ...polar(0.075, (j / 5) * TAU, x, y), 0.05);
        pen.disc(g.straw, x, y, 0.04);
      }
      pen.curve(lerpColor(color, g.line, 0.3), 0.05, [[-0.36, -0.7], [-0.44, 0], [-0.3, 0.8]]);
      pen.curve(lerpColor(color, g.line, 0.3), 0.05, [[0.34, -0.7], [0.28, 0], [0.44, 0.8]]);
    });
    for (const x of [-0.8, 0.84]) pen.line(g.wood, 0.09, [x, x < 0 ? -0.66 : -0.76], [x, x < 0 ? -0.42 : -0.52]);
  },
  (pen, g, k) => umbrella(pen, g, k, false),
  (pen, g, k) => { // A dress that dances alone
    const color = tint(g, k);
    const shape = (c: Ctx) => {
      c.moveTo(-0.5, -0.62);
      c.lineTo(-0.72, -0.86);
      c.lineTo(-0.44, -1.0);
      c.quadraticCurveTo(-0.24, -0.84, 0, -0.96);
      c.lineTo(0.26, -0.74);
      c.lineTo(0.04, -0.56);
      c.quadraticCurveTo(0.0, -0.3, 0.06, -0.14);
      c.bezierCurveTo(0.5, 0.1, 0.96, 0.1, 1.04, 0.5);
      c.bezierCurveTo(0.76, 0.5, 0.74, 0.8, 0.4, 0.68);
      c.bezierCurveTo(0.16, 0.76, 0.06, 1.0, -0.28, 0.8);
      c.bezierCurveTo(-0.3, 0.4, -0.38, 0.1, -0.36, -0.12);
      c.quadraticCurveTo(-0.42, -0.4, -0.5, -0.62);
    };
    pen.form(color, shape);
    pen.clip(shape, () => {
      for (let i = 0; i < 26; i++) pen.disc(g.look.pale, -0.5 + (i % 6) * 0.3 + (Math.floor(i / 6) % 2) * 0.15, -0.8 + Math.floor(i / 6) * 0.38, 0.055);
    });
    pen.limb(lerpColor(color, g.line, 0.3), [[-0.36, -0.13], [0.06, -0.13]], [0.05, 0.05], 0.03);
  },
  (pen, g, k) => { // An armchair, with the cat that will not leave it
    const { line, wood } = g;
    const color = tint(g, k);
    for (const [x, y] of [[-0.56, 0.7], [0.56, 0.7]]) pen.limb(wood, [[x, y - 0.1], [x * 1.1, y + 0.2]], [0.08, 0.05]);
    pen.box(color, -0.62, -0.86, 1.24, 1.3, [0.4, 0.4, 0.1, 0.1]);
    for (const [x, y] of [[-0.28, -0.5], [0, -0.56], [0.28, -0.5], [-0.14, -0.26], [0.14, -0.26]]) pen.disc(line, x, y, 0.035);
    pen.box(lerpColor(color, g.look.pale, 0.25), -0.52, 0.12, 1.04, 0.32, 0.12);
    const fur = lerpColor(line, g.look.pale, 0.2);
    pen.blob(fur, [[-0.34, 0.14], [-0.3, -0.12], [0, -0.22], [0.28, -0.1], [0.34, 0.12], [0, 0.18]]);
    pen.poly(fur, [[-0.4, -0.2], [-0.36, -0.42], [-0.22, -0.32], [-0.08, -0.42], [-0.04, -0.18]]);
    pen.ball(fur, -0.22, -0.14, 0.2, 0.17);
    for (const x of [-0.3, -0.14]) pen.arc(g.straw, 0.035, x, -0.16, 0.045, 0.2, Math.PI - 0.2);
    pen.limb(fur, [[0.3, 0.06], [0.56, -0.06], [0.72, -0.3]], [0.06, 0.055, 0.04]);
    for (const x of [-0.78, 0.5]) pen.box(color, x, -0.14, 0.28, 0.78, [0.14, 0.14, 0.05, 0.05]);
  },
  (pen, g, k) => { // A bicycle without its rider
    const { line, look } = g;
    for (const x of [-0.56, 0.56]) {
      pen.arc(line, 0.09, x, 0.3, 0.4, 0, TAU);
      for (let i = 0; i < 4; i++) pen.line(lerpColor(line, look.pale, 0.5), 0.025, polar(0.36, i * 0.785, x, 0.3), polar(-0.36, i * 0.785, x, 0.3));
    }
    const color = tint(g, k);
    pen.line(color, 0.1, [-0.56, 0.3], [-0.2, -0.3], [0.36, -0.3], [0.02, 0.32], [-0.56, 0.3]);
    pen.line(color, 0.1, [-0.24, -0.38], [0.02, 0.32]);
    pen.line(color, 0.1, [0.56, 0.3], [0.34, -0.5]);
    pen.curve(line, 0.09, [[0.18, -0.6], [0.36, -0.56], [0.5, -0.44]]);
    pen.limb(line, [[-0.38, -0.46], [-0.1, -0.46]], [0.08, 0.05], 0);
    pen.box(g.straw, 0.44, -0.56, 0.4, 0.3, 0.05);
    for (const x of [0.54, 0.66, 0.78]) pen.line(g.wood, 0.03, [x, -0.54], [x, -0.28]);
    pen.ball(g.leaf, 0.56, -0.64, 0.13, 0.11, 0, 0.04);
    pen.ball(g.red, 0.74, -0.62, 0.1, 0.1, 0, 0.04);
  },
];

const MIDDLE: readonly Flyer[] = [
  (pen, g) => { // Top hat
    pen.form(g.line, (c) => {
      c.moveTo(-0.6, 0.36);
      c.lineTo(-0.7, -0.8);
      c.quadraticCurveTo(0, -0.98, 0.7, -0.8);
      c.lineTo(0.6, 0.36);
      c.closePath();
    }, 0.06, lerpColor(g.line, g.look.pale, 0.5));
    pen.poly(g.red, [[-0.63, 0.1], [0.63, 0.1], [0.6, 0.38], [-0.6, 0.38]], 0);
    pen.form(g.line, (c) => c.ellipse(0, 0.42, 1, 0.24, 0, 0, TAU), 0.06, lerpColor(g.line, g.look.pale, 0.5));
    pen.line(lerpColor(g.line, g.look.pale, 0.4), 0.07, [-0.44, -0.62], [-0.4, -0.04]);
  },
  (pen, g, k) => { // Lady's hat with a ribbon that is longer than the street
    pen.limb(tint(g, k), [[0.5, 0.1], [0.9, -0.1], [1.2, 0.14], [1.6, -0.06]], [0.09, 0.09, 0.08, 0.03]);
    pen.ball(g.straw, 0, 0.2, 1, 0.3);
    pen.form(g.straw, (c) => {
      c.moveTo(-0.56, 0.14);
      c.bezierCurveTo(-0.56, -0.8, 0.56, -0.8, 0.56, 0.14);
      c.quadraticCurveTo(0, 0.3, -0.56, 0.14);
    });
    pen.stroke(tint(g, k), 0.17, (c) => {
      c.moveTo(-0.55, 0.02);
      c.quadraticCurveTo(0, 0.18, 0.55, 0.02);
    });
    for (let i = 0; i < 5; i++) pen.ball(g.look.pale, ...polar(0.14, (i / 5) * TAU, -0.36, 0.02), 0.1, 0.1, 0, 0.03);
    pen.disc(g.red, -0.36, 0.02, 0.08);
  },
  (pen, g, k) => { // A shirt that waves
    const color = tint(g, k);
    const shape = (c: Ctx) => {
      for (const [x, y] of [[-0.28, -0.62], [0, -0.48], [0.28, -0.66], [0.56, -0.6], [1.0, -0.86], [1.1, -0.52], [0.52, -0.18], [0.58, 0.66], [0.2, 0.56], [-0.16, 0.74], [-0.46, 0.62], [-0.44, -0.14], [-0.8, 0.2], [-1.02, -0.06], [-0.6, -0.54]]) c.lineTo(x, y);
      c.closePath();
    };
    pen.form(color, shape);
    pen.clip(shape, () => {
      for (const y of [-0.36, -0.06, 0.24, 0.54]) pen.line(g.look.pale, 0.12, [-1.1, y + 0.05], [1.1, y - 0.05]);
    });
    pen.curve(lerpColor(color, g.line, 0.5), 0.05, [[-0.28, -0.62], [0, -0.42], [0.28, -0.66]]);
  },
  (pen, g) => { // Trousers that run away
    pen.poly(g.blue, [[-0.62, -0.7], [0.06, -0.86], [0.24, -0.5], [0.98, 0.06], [0.76, 0.44], [0.06, 0.04], [-0.06, 0.86], [-0.46, 0.82], [-0.5, 0.1]]);
    pen.line(lerpColor(g.blue, g.line, 0.5), 0.05, [-0.6, -0.54], [0.12, -0.7]);
    pen.box(lerpColor(g.blue, g.look.pale, 0.3), -0.44, -0.4, 0.26, 0.24, 0.03, 0.04);
    for (const [x, y] of [[-0.3, -0.98], [-0.14, -1.0]]) pen.line(g.line, 0.045, [x, y + 0.2], [x + 0.3, y - 0.02]);
  },
  (pen, g) => { // Newspaper
    pen.poly(g.look.pale, [[-0.92, -0.5], [-0.08, -0.7], [0.06, 0.4], [-0.74, 0.7]]);
    pen.poly(lerpColor(g.look.pale, g.line, 0.1), [[-0.08, -0.7], [0.86, -0.44], [0.94, 0.6], [0.06, 0.4]]);
    pen.poly(lerpColor(g.look.pale, g.line, 0.45), [[-0.66, -0.34], [-0.26, -0.44], [-0.2, -0.04], [-0.6, 0.06]], 0);
    scribble(pen, g.line, -0.62, 0.2, 0.52, 3, 0.13);
    scribble(pen, g.line, 0.12, -0.42, 0.62, 6, 0.15);
  },
  (pen, g, k) => umbrella(pen, g, k + 1, true),
  (pen, g, k) => { // Flower pot with the flower still in it
    pen.curve(g.leaf, 0.08, [[0, 0.1], [0.06, -0.3], [0.3, -0.56]]);
    pen.blob(g.leaf, [[0.02, -0.1], [-0.4, -0.3], [-0.52, -0.1], [-0.2, 0.02]], 0.05);
    for (let i = 0; i < 7; i++) pen.ball(tint(g, k), ...polar(0.24, (i / 7) * TAU, 0.34, -0.64), 0.17, 0.17, 0, 0.045);
    pen.ball(g.straw, 0.34, -0.64, 0.16, 0.16, 0, 0.04);
    pen.poly(g.red, [[-0.48, 0.14], [0.48, 0.14], [0.34, 0.9], [-0.34, 0.9]]);
    pen.box(g.red, -0.56, 0.02, 1.12, 0.24, 0.04);
    for (const [x, y] of [[-0.76, 0.2], [-0.86, 0.46], [-0.7, 0.62]]) pen.disc(g.wood, x, y, 0.06);
  },
  (pen, g) => { // Birdcage. The bird enjoys it.
    pen.form(withAlpha(g.look.pale, 0.55), (c) => {
      c.moveTo(-0.62, 0.7);
      c.lineTo(-0.62, -0.2);
      c.bezierCurveTo(-0.6, -1, 0.6, -1, 0.62, -0.2);
      c.lineTo(0.62, 0.7);
      c.closePath();
    }, 0.09, g.line);
    pen.ball(g.straw, -0.02, 0.2, 0.26, 0.22);
    pen.ball(g.straw, -0.18, -0.06, 0.17);
    pen.poly(g.red, [[-0.32, -0.08], [-0.5, -0.02], [-0.32, 0.04]], 0.03);
    pen.disc(g.line, -0.22, -0.1, 0.035);
    pen.poly(g.leaf, [[0, 0.12], [0.36, 0.0], [0.26, 0.24]], 0.04);
    for (const x of [-0.36, -0.12, 0.12, 0.36]) pen.line(g.line, 0.035, [x, -0.78 + Math.abs(x) * 0.5], [x, 0.7]);
    pen.box(g.wood, -0.72, 0.64, 1.44, 0.18, 0.05);
    pen.arc(g.line, 0.07, 0, -0.92, 0.12, 0, TAU);
  },
  (pen, g) => { // Baguettes in a bag
    for (const [x, turn] of [[-0.16, -0.2], [0.1, 0.02], [0.34, 0.24]]) pen.at(x, -0.24, 1, (bread) => {
      bread.box(g.straw, -0.13, -0.76, 0.26, 1, 0.13);
      for (const y of [-0.56, -0.32, -0.08]) bread.line(g.wood, 0.05, [-0.08, y + 0.06], [0.08, y - 0.04]);
    }, turn);
    pen.poly(lerpColor(g.wood, g.look.pale, 0.45), [[-0.5, -0.14], [-0.3, -0.04], [-0.1, -0.16], [0.14, -0.04], [0.32, -0.16], [0.54, -0.06], [0.48, 0.94], [-0.46, 0.94]]);
    pen.line(lerpColor(g.wood, g.line, 0.2), 0.04, [-0.2, 0.2], [-0.24, 0.7]);
  },
  (pen, g) => { // Teddy, arms wide, having the time of its life
    const fur = lerpColor(g.wood, g.look.pale, 0.12);
    for (const [x, y] of [[-0.62, -0.02], [0.62, -0.02], [-0.42, 0.78], [0.42, 0.78]]) pen.ball(fur, x, y, 0.24, 0.24);
    pen.ball(fur, 0, 0.36, 0.44, 0.48);
    pen.disc(lerpColor(fur, g.look.pale, 0.5), 0, 0.42, 0.24, 0.28);
    for (const s of [-1, 1]) pen.ball(fur, s * 0.34, -0.72, 0.18);
    pen.ball(fur, 0, -0.38, 0.45, 0.42);
    pen.disc(lerpColor(fur, g.look.pale, 0.5), 0, -0.24, 0.2, 0.15);
    pen.disc(g.line, 0, -0.3, 0.07, 0.05);
    for (const s of [-1, 1]) pen.disc(g.line, s * 0.18, -0.46, 0.05, 0.06);
    pen.arc(g.line, 0.04, 0, -0.26, 0.1, 0.4, Math.PI - 0.4);
    pen.limb(g.red, [[-0.3, 0.0], [0, 0.06], [0.3, 0.0]], [0.07, 0.07, 0.07], 0.04);
    pen.limb(g.red, [[0.28, 0.0], [0.66, -0.2], [0.96, -0.1]], [0.07, 0.07, 0.05], 0.04);
  },
  (pen, g) => { // A gull that flies backwards and cannot believe it
    pen.poly(g.look.pale, [[0.44, 0.1], [0.94, 0.0], [0.86, 0.24]]);
    pen.blob(g.look.pale, [[-0.62, -0.02], [-0.3, -0.24], [0.24, -0.16], [0.62, 0.1], [0.2, 0.34], [-0.36, 0.28]]);
    const wing = lerpColor(g.line, g.look.pale, 0.55);
    pen.poly(wing, [[-0.2, -0.06], [0.1, -0.86], [0.5, -1.0], [0.3, -0.12]]);
    pen.poly(wing, [[-0.24, 0.02], [-0.3, 0.7], [0.06, 1.0], [0.2, 0.16]]);
    pen.ball(g.look.pale, -0.6, -0.14, 0.24, 0.22);
    pen.poly(g.straw, [[-0.78, -0.24], [-1.12, -0.2], [-0.8, -0.13]], 0.035);
    pen.poly(g.straw, [[-0.78, -0.1], [-1.04, 0.02], [-0.72, -0.01]], 0.035);
    pen.disc(g.line, -0.66, -0.2, 0.05);
  },
  (pen, g, k) => { // A birthday cake, candles out
    pen.ball(lerpColor(g.look.pale, g.line, 0.12), 0, 0.62, 0.92, 0.18);
    pen.box(lerpColor(g.wood, g.look.pale, 0.35), -0.66, -0.06, 1.32, 0.66, 0.06);
    pen.form(tint(g, k), (c) => {
      c.moveTo(-0.7, 0.18);
      c.lineTo(-0.7, -0.14);
      c.quadraticCurveTo(0, -0.34, 0.7, -0.14);
      c.lineTo(0.7, 0.18);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.7 - (i + 0.5) * 0.28, 0.5, 0.7 - (i + 1) * 0.28, 0.18);
      c.closePath();
    });
    for (const x of [-0.4, 0, 0.4]) {
      pen.line(g.look.pale, 0.09, [x, -0.2], [x, -0.52]);
      pen.curve(g.line, 0.035, [[x, -0.56], [x + 0.16, -0.68], [x + 0.36, -0.62], [x + 0.5, -0.74]]);
    }
  },
  (pen, g, k) => { // The postman's bag, open
    pen.curve(g.wood, 0.1, [[-0.5, -0.2], [-0.2, -0.96], [0.5, -0.86], [0.56, -0.2]]);
    for (const [x, y, turn] of [[-0.24, -0.3, -0.3], [0.12, -0.42, 0.1], [0.42, -0.28, 0.5]]) pen.at(x, y, 0.36, (post) => envelope(post, g, k), turn);
    pen.box(tint(g, k), -0.72, -0.22, 1.44, 0.98, 0.12);
    pen.poly(lerpColor(tint(g, k), g.line, 0.2), [[-0.72, -0.12], [0.72, -0.12], [0.44, 0.3], [-0.44, 0.3]]);
    pen.box(g.straw, -0.1, 0.18, 0.2, 0.22, 0.03, 0.04);
  },
];

const envelope: Flyer = (pen, g, k) => {
  pen.box(g.look.pale, -0.86, -0.56, 1.72, 1.12, 0.04);
  pen.line(g.line, 0.07, [-0.82, -0.5], [0, 0.14], [0.82, -0.5]);
  pen.disc(tint(g, k), 0, 0.14, 0.17);
};

const SMALL: readonly Flyer[] = [
  envelope,
  (pen, g, k) => { // Sock
    pen.poly(tint(g, k), [[-0.5, -0.9], [0.06, -0.96], [0.12, -0.1], [0.72, 0.24], [0.6, 0.7], [-0.1, 0.62], [-0.44, 0.24]], 0.09);
    pen.line(g.look.pale, 0.17, [-0.44, -0.66], [0.06, -0.7]);
    pen.line(g.look.pale, 0.17, [-0.42, -0.24], [0.08, -0.28]);
  },
  (pen, g) => { // Apple
    pen.ball(g.red, 0, 0.1, 0.72, 0.7, 0, 0.1);
    pen.line(g.line, 0.1, [0, -0.5], [0.12, -0.86]);
    pen.blob(g.leaf, [[0.1, -0.66], [0.46, -1.0], [0.7, -0.7], [0.4, -0.54]], 0.08);
    pen.disc(lerpColor(g.red, g.look.pale, 0.6), -0.3, -0.12, 0.15, 0.2, 0.5);
  },
  (pen, g) => { // Leaf
    pen.blob(g.leaf, [[-0.9, 0.1], [-0.3, -0.5], [0.4, -0.4], [0.96, 0], [0.36, 0.42], [-0.34, 0.44]], 0.09);
    pen.line(lerpColor(g.leaf, g.look.pale, 0.55), 0.08, [-0.9, 0.1], [0.7, 0]);
  },
  (pen, g) => { // Cap
    pen.form(g.blue, (c) => {
      c.moveTo(-0.7, 0.3);
      c.bezierCurveTo(-0.7, -0.8, 0.5, -0.8, 0.56, 0.24);
      c.closePath();
    }, 0.09);
    pen.blob(lerpColor(g.blue, g.line, 0.3), [[-0.4, 0.2], [-1.0, 0.24], [-1.1, 0.46], [-0.4, 0.42]], 0.08);
  },
  (pen, g) => { // Orange
    pen.ball(g.straw, 0, 0, 0.74, 0.74, 0, 0.1);
    pen.disc(g.leaf, 0.1, -0.6, 0.2, 0.12, -0.4);
    for (const [x, y] of [[-0.3, 0.1], [0.1, 0.3], [0.3, -0.1]]) pen.disc(lerpColor(g.straw, g.line, 0.3), x, y, 0.05);
  },
  (pen, g, k) => { // A glove that says goodbye
    const color = tint(g, k);
    for (const [x, y] of [[-0.42, -0.62], [-0.14, -0.86], [0.16, -0.86], [0.44, -0.62]]) pen.limb(color, [[x * 0.7, 0], [x, y]], [0.17, 0.15], 0.09);
    pen.limb(color, [[0.3, 0.24], [0.84, -0.06]], [0.17, 0.14], 0.09);
    pen.box(color, -0.42, -0.2, 0.84, 0.74, 0.2, 0.09);
    pen.box(g.look.pale, -0.46, 0.5, 0.92, 0.28, 0.08, 0.09);
  },
];

// ── People. The wind comes from the left, one unit is the height of a grown-up. ─────────

interface Street {
  pen: Pen;
  g: Goods;
  strong: number;
  dress: (k: number, change?: Partial<Wear>) => Wear;
}

/** Coat tails, a scarf and hair that stream away with the wind */
function streaming(wear: Wear, { g, strong }: Street, kind: 'coat' | 'scarf' | 'both', long = 1): Extras {
  const lift = mix(0.2, -0.06, strong);
  return {
    back: (p) => {
      if (kind !== 'scarf') {
        const coat = lerpColor(wear.top, g.line, 0.16);
        p.blob(coat, [[-0.08, 0.02], [0.1, 0.03], [0.24, 0.24 + lift * 0.4], [0.5 * long, 0.28 + lift], [0.62 * long, 0.36 + lift], [0.5 * long, 0.44 + lift], [0.6 * long, 0.55 + lift], [0.3, 0.56 + lift * 0.6], [0.06, 0.5], [-0.08, 0.4]]);
        p.curve(lerpColor(coat, g.line, 0.4), 0.012, [[0.08, 0.26], [0.3, 0.38 + lift * 0.7], [0.5 * long, 0.43 + lift]]);
      }
      if (kind !== 'coat') p.limb(wear.trim, [[0, 0.02], [0.2, -0.05], [0.36, 0.05], [0.54, -0.04], [0.68, 0.02]], [0.04, 0.045, 0.045, 0.045, 0.03]);
    },
    chest: kind === 'coat' ? undefined : (p) => p.limb(wear.trim, [[-0.06, 0.02], [0.05, 0.02]], [0.045, 0.045]),
    head: wear.style === 1 || wear.style === 3 || wear.style === 5 ? (h) => {
      const y = wear.hat === 'none' ? 0 : 0.2;
      h.blob(wear.hair, [[0.3, -0.9 + y], [0.96, -0.6 + y], [1.7, -0.5 + lift], [2.4, -0.66 + lift], [2.0, -0.26 + lift], [2.5, 0.0 + lift], [1.7, 0.06 + lift], [2.0, 0.4 + lift], [1.1, 0.4], [0.5, 0.5]]);
    } : undefined,
  };
}

type Walker = (street: Street, k: number) => void;

const leaning = (strong: number): Pose => ({ hip: [0.06, -0.45], neck: [-0.14 - strong * 0.14, -0.76 + strong * 0.03], hands: [[-0.34, -0.5], [-0.4, -0.62]], feet: [[0.3 + strong * 0.1, -0.02], [-0.06, 0]], face: -1, legs: [1, 1], arms: [-1, -1] });

const WALKERS: readonly Walker[] = [
  ({ pen, dress, g, strong, ...rest }, k) => { // Leans into it and holds the hat
    const wear = dress(k, { hat: 'top', hatColor: g.line, legs: 'trousers', style: 0 });
    const pose = leaning(strong);
    drawPerson(pen, wear, { ...pose, hands: [[-0.16, -0.36], [pose.neck[0] - 0.08, -1.0]], arms: [-1, 1], mood: 'puff' }, streaming(wear, { pen, dress, g, strong, ...rest }, 'coat'));
  },
  (street, k) => { // The postman laughs: all of it is delivered at once
    const { pen, dress, g, strong } = street;
    const wear = dress(k, { hat: 'cap', hatColor: g.blue, top: g.blue, trim: g.straw, cloth: 3, legs: 'trousers', style: 6 });
    drawPerson(pen, wear, { hip: [0, -0.46], neck: [0.06, -0.78], hands: [[-0.3, -0.92], [0.34, -0.9]], feet: [[-0.14, 0], [0.14, 0]], face: 0, mood: 'laugh', arms: [1, -1] }, {
      chest: (p) => p.line(g.wood, 0.03, [-0.08, 0.0], [0.1, 0.34]),
    });
    pen.box(g.wood, 0.02, -0.52, 0.24, 0.2, 0.03);
    for (let i = 0; i < 9; i++) pen.at(0.26 + i * 0.14, -0.6 - Math.sin(i * 1.1) * 0.14 - i * (0.03 + strong * 0.05), 0.07, (post) => envelope(post, g, i), i * 0.9);
  },
  (street, k) => { // Hangs on a lamp post like a flag
    const { pen, dress, g, strong } = street;
    lamp(street, -0.34, strong * 0.03);
    const wear = dress(k, { legs: 'trousers', style: 3 });
    const up = mix(0.24, 0, strong);
    drawPerson(pen, wear, { hip: [0.42, -0.66 + up], neck: [0.1, -0.72 + up * 0.3], hands: [[-0.32, -0.78], [-0.32, -0.64]], feet: [[0.84, -0.72 + up * 1.6], [0.86, -0.58 + up * 1.6]], face: -1, mood: 'open', arms: [1, -1], legs: [1, -1], point: true, nod: 1.1 }, {
      ...streaming(wear, street, 'coat', 0.8),
    });
  },
  (street, k) => { // The small dog has taken off, the lead holds
    const { pen, dress, g, strong } = street;
    const wear = dress(k, { hat: 'none', legs: 'skirt', style: 1 });
    const [x, y] = [0.94, -0.62 - strong * 0.2];
    drawPerson(pen, wear, { ...leaning(strong * 0.7), hands: [[-0.3, -0.46], [0.24, -0.66]], arms: [-1, 1], mood: 'open' }, streaming(wear, street, 'scarf'));
    pen.curve(g.red, 0.016, [[0.24, -0.66], [0.46, -0.56], [x - 0.26, y + 0.02]]);
    pen.at(x, y, 0.27, (dog) => flyingDog(dog, g, k));
  },
  (street, k) => { // Pulls at an umbrella that is a bowl by now
    const { pen, dress, g, strong } = street;
    const wear = dress(k, { hat: 'none', style: 7 });
    pen.at(0.5, -1.02, 0.4, (p) => umbrella(p, g, k + 2, true), 0.86);
    drawPerson(pen, wear, { hip: [-0.02, -0.44], neck: [-0.16 - strong * 0.06, -0.74], hands: [[0.2, -0.82], [0.24, -0.86]], feet: [[-0.1, 0], [0.28, -0.01]], face: 1, mood: 'puff', arms: [1, 1], legs: [-1, -1] }, streaming(wear, street, 'both'));
  },
  (street, k) => { // A child flies its own coat, grandmother holds on
    const { pen, dress, g, strong } = street;
    const gran = dress(k, { hat: 'scarf', legs: 'skirt', hair: lerpColor(g.line, g.look.pale, 0.75), style: 2, build: 1.3 });
    const kid = dress(k + 40, { child: true, legs: 'trousers', style: 0 });
    const up = strong * 0.16;
    pen.at(0.74, -0.42 - up, 0.68, (p) => {
      p.blob(kid.top, [[-0.3, -0.98], [0.1, -1.16], [0.62, -1.02], [0.5, -0.76], [0.64, -0.46], [0.1, -0.5], [-0.24, -0.54]]);
      drawPerson(p, kid, { hip: [0.32, -0.58], neck: [0.06, -0.76], hands: [[0.2, -1.12], [-0.34, -0.62]], feet: [[0.72, -0.6], [0.72, -0.44]], face: -1, mood: 'laugh', arms: [1, -1], point: true, nod: 0.6 });
    });
    drawPerson(pen, gran, { hip: [0, -0.44], neck: [-0.08, -0.74], hands: [[-0.2, -0.4], [0.44, -0.74 - up * 1.1]], feet: [[-0.12, 0], [0.12, 0]], face: 1, mood: 'smile', arms: [-1, 1] }, streaming(gran, street, 'scarf'));
  },
  (street, k) => { // Runs after a hat that is always one step ahead
    const { pen, dress, g } = street;
    const wear = dress(k, { hat: 'none', legs: 'trousers', style: 6 });
    drawPerson(pen, wear, { hip: [0, -0.46], neck: [0.18, -0.74], hands: [[0.52, -0.66], [0.56, -0.8]], feet: [[-0.36, -0.2], [0.3, 0]], face: 1, mood: 'open', arms: [1, -1] }, streaming(wear, street, 'coat', 0.9));
    pen.at(0.84, -0.84, 0.17, (hat) => MIDDLE[0](hat, g, 0), 0.6);
  },
  (street, k) => { // A waiter whose order is on its way to another table
    const { pen, dress, g, strong } = street;
    const wear = dress(k, { hat: 'none', top: g.look.pale, low: g.line, legs: 'trousers', style: 0, cloth: 0, trim: g.red, sleeve: 0.95 });
    drawPerson(pen, wear, { hip: [0, -0.46], neck: [-0.1, -0.77], hands: [[-0.3, -0.6], [0.26, -0.98]], feet: [[0.2, 0], [-0.12, 0]], face: 1, mood: 'open', arms: [-1, 1], legs: [1, 1] }, {
      chest: (p) => p.poly(g.line, [[-0.05, 0.02], [0.05, 0.08], [0.05, 0.0], [-0.05, 0.08]], 0.01),
    });
    pen.at(0.27, -1.02, 1, (tray) => {
      tray.box(lerpColor(g.line, g.look.pale, 0.6), -0.2, -0.03, 0.4, 0.03, 0.01, 0.014);
    }, -0.2);
    const drift = 0.12 + strong * 0.12;
    pen.box(lerpColor(g.look.pale, g.blue, 0.2), 0.36 + drift, -1.26, 0.09, 0.13, [0, 0, 0.03, 0.03]);
    pen.ball(g.wood, 0.62 + drift, -1.14, 0.09, 0.05, 0.3);
    pen.disc(g.straw, 0.55 + drift, -1.3, 0.03, 0.02);
    pen.disc(g.straw, 0.72 + drift, -1.28, 0.026, 0.018);
  },
  (street, k) => { // Pedals as fast as possible and does not move
    const { pen, dress, g, strong } = street;
    const wear = dress(k, { hat: 'helmet', legs: 'shorts', style: 7 });
    for (const x of [-0.36, 0.34]) {
      pen.arc(g.line, 0.036, x, -0.22, 0.21, 0, TAU);
      for (let i = 0; i < 4; i++) pen.line(lerpColor(g.line, g.look.pale, 0.55), 0.011, polar(0.19, i * 0.785 + 0.2, x, -0.22), polar(-0.19, i * 0.785 + 0.2, x, -0.22));
    }
    pen.line(tint(g, k), 0.042, [0.34, -0.22], [0.12, -0.52], [-0.28, -0.5], [0, -0.2], [0.34, -0.22]);
    pen.line(tint(g, k), 0.042, [-0.36, -0.22], [-0.26, -0.62]);
    pen.line(g.line, 0.036, [-0.26, -0.62], [-0.36, -0.64]);
    drawPerson(pen, wear, { hip: [0.13, -0.6], neck: [-0.14 - strong * 0.06, -0.86 + strong * 0.06], hands: [[-0.33, -0.63], [-0.34, -0.64]], feet: [[0.06, -0.3], [-0.06, -0.12]], face: -1, mood: 'puff', arms: [-1, -1], legs: [1, 1] }, streaming(wear, street, 'both', 0.8));
    for (const y of [-0.1, -0.24]) pen.curve(lerpColor(g.look.pale, g.line, 0.2), 0.012, [[0.6, y], [0.72, y - 0.02], [0.84, y]]);
  },
  (street, k) => { // Two hug the same lamp post
    const { pen, dress, strong } = street;
    const [a, b] = [dress(k, { style: 1, legs: 'skirt' }), dress(k + 60, { hat: 'bobble', legs: 'trousers', style: 0 })];
    drawPerson(pen, a, { hip: [-0.2, -0.45], neck: [-0.13, -0.77], hands: [[0.08, -0.7], [0.08, -0.56]], feet: [[-0.3, 0], [-0.16, 0]], face: 1, mood: 'shut', arms: [1, 1] });
    lamp(street, 0, strong * 0.05);
    drawPerson(pen, b, { hip: [0.26, -0.45], neck: [0.15, -0.76], hands: [[-0.08, -0.62], [-0.08, -0.74]], feet: [[0.44, -0.02], [0.24, 0]], face: -1, mood: 'smile', arms: [-1, -1] }, streaming(b, street, 'both'));
  },
  (street, k) => { // Too heavy with shopping to be blown away
    const { pen, dress, g } = street;
    const wear = dress(k, { hat: 'none', style: 2, legs: 'skirt', build: 1.36 });
    drawPerson(pen, wear, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.24, -0.4], [0.24, -0.4]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'smile', arms: [1, -1] }, streaming(wear, street, 'scarf'));
    for (const s of [-1, 1]) {
      pen.arc(g.line, 0.014, s * 0.25, -0.36, 0.06, Math.PI, TAU);
      for (const [dx, tone] of [[-0.06, g.leaf], [0.04, g.red]] as const) pen.ball(tone, s * 0.25 + dx, -0.33, 0.06);
      pen.poly(tint(g, k + s), [[s * 0.25 - 0.13, -0.33], [s * 0.25 + 0.13, -0.33], [s * 0.25 + 0.11, -0.06], [s * 0.25 - 0.11, -0.06]]);
    }
  },
  (street, k) => { // A pram with a sail
    const { pen, dress, g, strong } = street;
    const wear = dress(k, { style: 5, hat: 'bow' });
    drawPerson(pen, wear, { hip: [-0.24, -0.45], neck: [-0.34, -0.76], hands: [[0.02, -0.56], [0.03, -0.54]], feet: [[-0.36, 0], [-0.02, -0.03]], face: 1, mood: 'open', arms: [1, 1], legs: [-1, -1] }, streaming(wear, street, 'both', 0.7));
    const color = tint(g, k + 1);
    pen.line(g.line, 0.024, [0.02, -0.56], [0.24, -0.42]);
    pen.ball(g.skin, 0.38, -0.5, 0.075);
    for (const x of [0.35, 0.41]) pen.disc(g.line, x, -0.51, 0.009);
    pen.arc(g.line, 0.011, 0.38, -0.49, 0.024, 0.2, Math.PI - 0.2);
    pen.form(color, (c) => {
      c.moveTo(0.18, -0.44);
      c.lineTo(0.78, -0.44);
      c.bezierCurveTo(0.76, -0.14, 0.24, -0.14, 0.18, -0.44);
    });
    pen.form(lerpColor(color, g.look.pale, 0.4), (c) => {
      c.moveTo(0.48, -0.44);
      c.quadraticCurveTo(0.5, -0.78, 0.7 + strong * 0.1, -0.84);
      c.quadraticCurveTo(0.94, -0.66, 0.78, -0.44);
      c.closePath();
    });
    for (const x of [0.3, 0.66]) {
      pen.ball(g.look.pale, x, -0.1, 0.1);
      pen.disc(g.line, x, -0.1, 0.03);
    }
  },
];

/** The ears and legs stream too */
function flyingDog(pen: Pen, g: Goods, k: number) {
  const fur = k % 2 ? lerpColor(g.look.pale, g.wood, 0.2) : g.wood;
  const patch = k % 2 ? g.wood : g.look.pale;
  for (const [x, y] of [[-0.3, 0.22], [0.5, 0.18]]) pen.limb(lerpColor(fur, g.line, 0.2), [[x, y], [x + 0.36, y + 0.3], [x + 0.72, y + 0.3]], [0.13, 0.11, 0.09]);
  pen.limb(fur, [[0.72, -0.06], [1.0, -0.2], [1.26, -0.1]], [0.1, 0.08, 0.04]);
  pen.blob(fur, [[-0.62, -0.12], [-0.2, -0.3], [0.4, -0.28], [0.82, -0.06], [0.72, 0.24], [0.1, 0.3], [-0.5, 0.24]]);
  pen.disc(patch, 0.3, -0.1, 0.24, 0.14, 0.2);
  for (const [x, y] of [[-0.42, 0.2], [0.62, 0.14]]) pen.limb(fur, [[x, y], [x + 0.32, y + 0.42], [x + 0.66, y + 0.46]], [0.13, 0.11, 0.09]);
  pen.limb(g.red, [[-0.6, -0.16], [-0.5, 0.18]], [0.07, 0.07], 0.03);
  pen.ball(fur, -0.82, -0.18, 0.32, 0.29);
  pen.ball(patch, -1.06, -0.1, 0.2, 0.15);
  pen.disc(g.line, -1.2, -0.17, 0.08, 0.065);
  pen.disc(g.line, -0.88, -0.27, 0.05, 0.06);
  pen.arc(g.line, 0.04, -1.04, -0.06, 0.1, 0.3, 2.4);
  pen.blob(lerpColor(patch === g.wood ? patch : fur, g.line, 0.2), [[-0.74, -0.4], [-0.4, -0.62], [-0.02, -0.56], [-0.2, -0.36], [-0.56, -0.22]]);
}

function lamp({ pen, g }: Pick<Street, 'pen' | 'g'>, x: number, bend: number) {
  const iron = lerpColor(g.line, g.look.pale, 0.16);
  pen.limb(iron, [[x, 0], [x + bend * 0.4, -0.7], [x + bend * 1.6, -1.42]], [0.036, 0.028, 0.022]);
  pen.box(iron, x - 0.07, -0.1, 0.14, 0.1, 0.02);
  pen.at(x + bend * 1.6, -1.42, 1, (top) => {
    top.line(iron, 0.022, [-0.13, 0.05], [0.13, 0.05]);
    top.poly(lerpColor(g.straw, g.look.pale, 0.5), [[-0.07, -0.02], [0.07, -0.02], [0.11, -0.24], [-0.11, -0.24]]);
    top.poly(iron, [[-0.14, -0.24], [0.14, -0.24], [0.04, -0.33], [-0.04, -0.33]]);
    top.ball(iron, 0, -0.36, 0.025);
  }, bend * 1.6);
}

// scheme-mode: semantic — bg for the sky, foregrounds for houses, coats and flying things
export const gustyDayStreet: PatternGenerator = {
  name: 'gusty-day-street',
  displayName: 'Gusty Day Street',
  description:
    'The windiest day of the year: hats, umbrellas, washing, letters, a small dog on a lead and a whole market stall ride on broad streams of wind, while people hold on to lamp posts and the postman laughs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const strong = getParam(options, paramDefs, 'windStrength');
    const clutter = getParam(options, paramDefs, 'clutter');
    const swirl = getParam(options, paramDefs, 'swirl');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.66, 104);
    const [slideX, slideY, way, firstWalker, walkerStep, phaseA, phaseB, firstHouse] = rolls(forkRand(rand), 8);
    const stride = pick([1, 5, 7], walkerStep);
    const houseAt = forkPlaces(rand);
    const walkerAt = forkPlaces(rand);
    const streamAt = forkPlaces(rand);
    const layout = forkRand(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(way < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.007);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const down = 1.16;
    const [offX, offY] = [slideX, 0.24 + (slideY - 0.5) * 0.36];
    const reach = halfX + 0.1;
    const line = lerpColor(ink, single ? look.brights[0] : near(look, 230, 0.2), 0.12);
    const color = (hue: number, level: number) => (single ? toned(look, look.brights[0], level) : near(look, hue, level));
    const g: Goods = {
      look,
      line,
      tones: single ? [0.36, 0.6, 0.48].map((level) => toned(look, look.brights[0], level)) : look.brights.map((tone) => toned(look, tone, night ? 0.6 : 0.5)),
      wood: color(28, 0.46),
      straw: color(46, 0.76),
      leaf: color(130, 0.46),
      red: color(6, 0.48),
      blue: color(212, 0.4),
      skin: look.skins[0],
    };
    const hue = single ? look.brights[0] : near(look, 205, 0.6);
    const sky = night ? toned(look, lerpColor(bg, hue, 0.45), 0.2) : lerpColor(bg, single ? hue : vivid(look, 205, 66), single ? 0.26 : 0.5);
    const gust = night ? lerpColor(sky, pale, 0.24) : lerpColor(sky, pale, 0.78);

    // ── One flow for the whole picture ──
    const LANE = 0.29;
    const flow = (x: number, k: number) => k * LANE + (0.05 + strong * 0.11) * Math.sin(1.9 * x + phaseA * TAU + 0.8 * Math.sin(k * 0.4)) + (0.02 + strong * 0.035) * Math.sin(4.3 * x + phaseB * TAU + k * 0.55);
    const heading = (x: number, k: number) => Math.atan2(flow(x + 0.02, k) - flow(x - 0.02, k), 0.04);
    const streamOf = (x: number, y: number) => {
      let k = y / LANE;
      for (let i = 0; i < 4; i++) k -= (flow(x, k) - y) / LANE;
      return k;
    };

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY) / down) + 1];
    pen.flat(sky, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);

    // ── Houses, quiet behind the wind ──
    const walls = single ? [0.86, 0.74, 0.92].map((level) => toned(look, look.brights[0], night ? level * 0.52 : level)) : look.brights.map((tone) => (night ? toned(look, tone, 0.34) : lerpColor(toned(look, tone, 0.72), pale, 0.45)));
    for (let row = firstRow; row <= lastRow; row++) {
      const ground = offY + row * down;
      const base = offX + row * 0.37;
      const street = night ? lerpColor(sky, line, 0.4) : lerpColor(sky, line, 0.24);
      const wide = 0.42;
      for (let i = Math.floor((-halfX - base) / wide) - 1; i * wide + base < halfX + 0.1; i++) {
        const [tall, tone, kind, roof, shop, smoke] = rolls(houseAt(row, i), 6);
        const x = base + i * wide;
        const h = 0.44 + tall * 0.18;
        const wall = walls[wrap(i + row * 2 + Math.floor(tone * 2 + firstHouse * 5), walls.length)];
        const trim = lerpColor(wall, line, night ? 0.45 : 0.3);
        const glass = night ? lerpColor(g.straw, wall, 0.45) : lerpColor(wall, line, 0.32);
        const cap = lerpColor(wall, line, night ? 0.5 : 0.36);
        if (roof < 0.4) pen.poly(cap, [[x - 0.012, ground - h], [x + wide * 0.5, ground - h - 0.17], [x + wide + 0.012, ground - h]], 0.005);
        else if (roof < 0.7) pen.form(cap, (c) => {
          c.moveTo(x, ground - h);
          c.lineTo(x + 0.04, ground - h - 0.12);
          c.lineTo(x + wide - 0.04, ground - h - 0.12);
          c.lineTo(x + wide, ground - h);
          c.closePath();
        }, 0.005);
        else pen.flat(cap, x - 0.01, ground - h - 0.025, wide + 0.02, 0.03);
        if (smoke < 0.5) {
          pen.box(trim, x + wide * 0.68, ground - h - 0.17, 0.045, 0.12, 0, 0.005);
          pen.limb(gust, [[x + wide * 0.72, ground - h - 0.18], [x + wide * 0.9, ground - h - 0.23], [x + wide * 1.3, ground - h - 0.21], [x + wide * 1.7, ground - h - 0.26]], [0.012, 0.022, 0.022, 0.006], 0);
        }
        pen.box(wall, x, ground - h, wide, h, 0, 0.006);
        for (let j = 0; j < 2; j++) for (let n = 0; n < 3; n++) {
          const [wx, wy] = [x + 0.055 + n * 0.115, ground - h + 0.055 + j * 0.15];
          pen.box(glass, wx, wy, 0.062, 0.09, kind < 0.4 ? [0.03, 0.03, 0, 0] : 0, 0.004);
          pen.line(wall, 0.005, [wx + 0.031, wy], [wx + 0.031, wy + 0.09]);
          if (kind > 0.6) for (const s of [-1, 1]) pen.flat(trim, wx + 0.031 + s * 0.05 - 0.012, wy, 0.024, 0.09);
        }
        if (shop < 0.5) {
          pen.box(glass, x + 0.05, ground - 0.15, 0.22, 0.12, 0, 0.004);
          pen.box(cap, x + 0.3, ground - 0.17, 0.08, 0.17, 0, 0.004);
          for (let n = 0; n < 6; n++) pen.facet(n % 2 ? lerpColor(pale, wall, night ? 0.4 : 0.1) : trim, [x + 0.03 + n * 0.045, ground - 0.2], [x + 0.075 + n * 0.045, ground - 0.2], [x + 0.095 + n * 0.045, ground - 0.13 - (n % 3) * 0.012], [x + 0.05 + n * 0.045, ground - 0.13 - (n % 2) * 0.014]);
        } else pen.box(cap, x + wide * 0.4, ground - 0.17, 0.085, 0.17, [0.04, 0.04, 0, 0], 0.004);
      }
      pen.form(street, (c) => c.rect(-reach, ground - 0.012, reach * 2, 0.21), 0.007, line);
      pen.flat(lerpColor(street, pale, night ? 0.14 : 0.4), -reach, ground - 0.01, reach * 2, 0.055);
      for (let i = Math.floor((-halfX - base) / 0.24) - 1; i * 0.24 + base < halfX; i++) pen.flat(lerpColor(street, pale, night ? 0.3 : 0.7), base + i * 0.24, ground + 0.125, 0.12, 0.011);
    }

    // ── Streams of wind ──
    const [k0, k1] = [Math.floor(-halfY / LANE) - 2, Math.ceil(halfY / LANE) + 2];
    const seam = night ? lerpColor(gust, pale, 0.35) : lerpColor(sky, single ? line : hue, single ? 0.3 : 0.55);
    for (let k = k0; k <= k1; k++) {
      const span = 2.5;
      for (let i = Math.floor(-halfX / span) - 2; i <= halfX / span + 1; i++) {
        const [start, long, thick, curl, up] = rolls(streamAt(k, i), 5);
        const from = (i + start * 0.4) * span;
        const run = 1.5 + long * 0.9;
        const w = (0.034 + thick * 0.036) * (0.45 + strong * 0.75);
        const path: Dot[] = [];
        for (let x = 0; x <= run; x += 0.09) path.push([from + x, flow(from + x, k)]);
        const straight = path.length;
        const curled = curl < 0.2 + swirl * 0.8 && swirl > 0;
        if (curled) {
          // The end rolls up like a fern
          let [x, y] = path[path.length - 1];
          let turn = heading(x, k);
          const side = up < 0.62 ? -1 : 1;
          const size = 0.03 + swirl * 0.1 * (0.6 + long * 0.6);
          for (let s = 0; s < 40; s++) {
            turn += side * (0.075 + s * 0.0125);
            const step = size * (1.15 - s * 0.022) * 0.38;
            x += Math.cos(turn) * step;
            y += Math.sin(turn) * step;
            path.push([x, y]);
          }
        }
        const last = path.length - 1;
        const widths = path.map((_, n) => w * Math.min(1, (n + 0.2) / (straight * 0.5)) ** 0.7 * (curled ? (n < straight ? 1 : 1 - ((n - straight) / (last - straight + 1)) * 0.82) : Math.min(1, (last - n + 0.2) / (straight * 0.4)) ** 0.7));
        pen.limb(withAlpha(gust, night ? 0.72 : 0.86), path, widths, 0);
        // Threads inside the stream
        const inner = path.slice(3, curled ? path.length - 10 : straight - 3);
        for (const s of [-0.38, 0.42]) pen.curve(seam, 0.0055, inner.map(([x, y], n) => {
          const [a, b] = [path[n + 2], path[n + 4]];
          const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
          return [x - Math.sin(turn) * widths[n + 3] * s, y + Math.cos(turn) * widths[n + 3] * s] as const;
        }));
      }
    }

    // ── People ──
    const slot = 0.52;
    for (let row = firstRow; row <= lastRow; row++) {
      const ground = offY + row * down + 0.045;
      const base = offX * 0.7 + row * 0.23;
      for (let i = Math.floor((-halfX - base) / slot) - 1; i * slot + base < halfX + 0.4; i++) {
        const [jitter, depth, bare] = rolls(walkerAt(row, i), 3);
        const x = base + (i + 0.5 + (jitter - 0.5) * 0.3) * slot;
        if (wrap(i, 4) === 3) {
          pen.at(x + 0.12, ground - 0.02, 0.29, (p) => lamp({ pen: p, g }, 0, strong * 0.05), 0, false, 0.026);
        }
        pen.disc(withAlpha(line, 0.22), x + 0.02, ground + 0.035 + depth * 0.04, 0.13, 0.014);
        pen.at(x, ground + 0.035 + depth * 0.04, 0.265, (p) => {
          const own = walkerAt(row, i, 1);
          const street: Street = {
            pen: p,
            g,
            strong,
            dress: (k, change = {}) => {
              const wear = wearOf(look, walkerAt(row, i, 2, k), walls[0], g.tones);
              return { ...wear, hat: bare < 0.4 ? 'band' : 'bobble', ...change };
            },
          };
          WALKERS[wrap((i + row * 5) * stride + Math.floor(firstWalker * WALKERS.length), WALKERS.length)](street, Math.floor(own() * 30));
        }, 0, false, 0.026);
      }
    }

    // ── And all that flies ──
    const items = tossLayout(layout, {
      width,
      height,
      granularity: Math.min(width, height) / unit,
      tiers: [
        { radius: 0.15, jitter: 0.12, fill: 0.5 },
        { radius: 0.076, jitter: 0.14, fill: 0.55 },
        { radius: 0.027, jitter: 0.25, fill: 0.24 },
      ],
      gap: 0.012,
      accept: (px, py, pr) => {
        const y = (py - height / 2) / unit;
        const r = pr / unit;
        const above = wrap(y - offY, down);
        const lane = streamOf(((px - width / 2) / unit) * (way < 0.5 ? -1 : 1), y);
        return above + r < down - 0.35 && above - r > 0.02 && (r < 0.05 || Math.abs(lane - Math.round(lane)) < 0.36);
      },
    });
    const cargo: (() => void)[] = [];
    for (const { x: px, y: py, r: pr, tier, rand: own } of items) {
      const [there, kind, tone, spin] = rolls(own, 4);
      if (there > clutter) continue;
      const [x, y, r] = [((px - width / 2) / unit) * (way < 0.5 ? -1 : 1), (py - height / 2) / unit, pr / unit];
      if (r * unit < 3.2) continue;
      const k = streamOf(x, y);
      const angle = heading(x, k);
      // Two lines behind it, along the stream
      for (const s of [-0.5, 0.42]) {
        const from = x - r * 1.15;
        const long = r * (1.2 + strong * 1.4);
        const path = [0, 0.33, 0.66, 1].map((t): Dot => [from - long * t, flow(from - long * t, k) + s * r]);
        pen.curve(seam, 0.0075, path);
      }
      const list = [LARGE, MIDDLE, SMALL][tier];
      cargo.push(() => pen.at(x, y, r, (p) => pick(list, kind)(p, g, Math.floor(tone * 12)), angle * 1.3 + (spin - 0.5) * (tier === 2 ? 5 : 0.7) * strong, false, tier === 2 ? 0.1 : tier === 1 ? 0.075 : 0.05));
    }
    for (const draw of cargo) draw();
    ctx.restore();
  },
};
