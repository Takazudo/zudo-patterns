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
  { type: 'slider', key: 'doorSize', label: 'Door Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'residents', label: 'Residents', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'yard', label: 'Yard', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Heads over the door; the door ends at zero ─────────

interface Coat {
  coat: string;
  mane: string;
  /** Muzzle and shadows */
  dark: string;
  /** Star or blaze, or none */
  blaze: string | null;
  patch: string | null;
  dapple: string | null;
}

interface Stall {
  pen: Pen;
  look: Look;
  line: string;
  inside: string;
  wall: string;
  tones: readonly string[];
  color: (hue: number, level: number) => string;
  coat: (roll: number) => Coat;
  own: Rand;
}

type Temper = 'calm' | 'sleep' | 'laugh' | 'chew' | 'stern';

/** Seen from the side, looking to the right; about one unit high */
function sideHead(stall: Stall, { coat, mane, dark, blaze, patch, dapple }: Coat, temper: Temper, halter: string, ribbon: string | null = null) {
  const { pen, look, line } = stall;
  const shade = deep(look, coat, look.night ? 0.2 : 0.16);
  // Neck
  pen.blob(coat, [[-0.5, 0.12], [-0.46, -0.24], [-0.3, -0.6], [-0.08, -0.84], [0.1, -0.86], [0.18, -0.6], [0.14, -0.42], [0.12, -0.2], [0.2, 0.12]]);
  if (patch) pen.blob(patch, [[-0.42, 0.06], [-0.36, -0.3], [-0.16, -0.36], [-0.06, -0.12], [-0.14, 0.08]], 0);
  if (dapple) for (const [x, y] of [[-0.3, -0.16], [-0.16, -0.3], [-0.2, -0.05], [-0.04, -0.14], [-0.06, -0.46], [-0.22, -0.48]]) pen.disc(dapple, x, y, 0.045, 0.04);
  pen.curve(shade, 0.022, [[0.1, -0.44], [0.03, -0.3], [0.02, -0.1]]);
  // Far ear, head
  pen.poly(shade, [[0.1, -0.86], [0.18, -1.08], [0.22, -0.84]]);
  pen.blob(coat, [[-0.0, -0.8], [0.1, -0.9], [0.26, -0.86], [0.42, -0.66], [0.58, -0.44], [0.66, -0.32], [0.65, -0.2], [0.56, -0.14], [0.46, -0.18], [0.36, -0.3], [0.22, -0.4], [0.08, -0.46], [-0.02, -0.6]]);
  pen.facet(dark, [0.545, -0.445], [0.6, -0.41], [0.665, -0.3], [0.65, -0.2], [0.56, -0.145], [0.47, -0.185], [0.49, -0.3]);
  if (blaze) pen.blob(blaze, [[0.22, -0.86], [0.31, -0.81], [0.46, -0.61], [0.58, -0.44], [0.54, -0.44], [0.4, -0.58], [0.27, -0.76]], 0);
  pen.curve(shade, 0.022, [[0.24, -0.4], [0.28, -0.52], [0.2, -0.64]]);
  // Halter
  const strap = halter;
  pen.line(strap, 0.034, [0.02, -0.72], [0.36, -0.36]);
  pen.line(strap, 0.034, [0.34, -0.3], [0.5, -0.56]);
  pen.disc(look.single ? look.pale : light(look, near(look, 46, 0.8), 0.1), 0.35, -0.36, 0.026);
  // Eye, nostril, mouth
  if (temper === 'sleep' || temper === 'laugh') pen.arc(line, 0.024, 0.25, -0.7, 0.036, temper === 'sleep' ? 0.1 : Math.PI + 0.2, temper === 'sleep' ? Math.PI - 0.1 : TAU - 0.2);
  else {
    pen.ball(look.pale, 0.25, -0.69, 0.045, 0.04, 0.5, 0.012);
    pen.disc(line, temper === 'chew' ? 0.265 : 0.255, -0.685, 0.03);
    pen.disc(look.pale, 0.265, -0.7, 0.01);
    if (temper === 'stern') pen.line(line, 0.022, [0.19, -0.75], [0.31, -0.72]);
  }
  pen.disc(line, 0.6, -0.32, 0.022, 0.03, 0.5);
  if (temper === 'laugh') {
    pen.blob(line, [[0.44, -0.24], [0.63, -0.22], [0.6, -0.1], [0.5, -0.08]], 0);
    pen.flat(look.pale, 0.49, -0.225, 0.13, 0.05, 0.01);
    pen.limb(dark, [[0.4, -0.2], [0.48, -0.07], [0.58, -0.06]], [0.04, 0.04, 0.035]);
  } else if (temper === 'chew') pen.curve(line, 0.018, [[0.64, -0.24], [0.56, -0.21], [0.5, -0.25]]);
  else pen.curve(line, 0.018, [[0.64, -0.235], [0.55, -0.22], [0.47, temper === 'stern' ? -0.21 : -0.26]]);
  // Mane from the poll to the withers, and near ear
  pen.blob(mane, [[0.06, -0.9], [-0.1, -0.92], [-0.32, -0.7], [-0.5, -0.32], [-0.56, 0.08], [-0.42, 0.02], [-0.38, -0.14], [-0.3, -0.1], [-0.28, -0.3], [-0.18, -0.28], [-0.18, -0.48], [-0.06, -0.48], [-0.08, -0.66], [0.04, -0.68]]);
  pen.blob(mane, [[0.04, -0.92], [0.18, -0.94], [0.32, -0.82], [0.34, -0.72], [0.24, -0.76], [0.2, -0.7], [0.12, -0.8]]);
  pen.blob(coat, [[-0.02, -0.84], [-0.04, -1.0], [0.04, -1.14], [0.12, -0.98], [0.1, -0.84]]);
  pen.facet(shade, [0.01, -0.87], [0.04, -1.06], [0.08, -0.87]);
  if (ribbon) for (const [x, y] of [[-0.3, -0.72], [-0.46, -0.42]]) {
    for (const s of [-1, 1]) pen.poly(ribbon, [[x, y], [x - 0.1, y - 0.03 + s * 0.08], [x - 0.09 + s * 0.09, y + s * 0.1]], 0.014);
    pen.ball(ribbon, x, y, 0.03, 0.03, 0, 0.012);
  }
}

/** Seen from the front, over the door */
function frontHead(stall: Stall, { coat, mane, dark, blaze, patch }: Coat, temper: Temper, halter: string, sort: 'horse' | 'donkey' | 'zebra') {
  const { pen, look, line } = stall;
  const shade = deep(look, coat, look.night ? 0.2 : 0.16);
  const donkey = sort === 'donkey';
  pen.blob(coat, [[-0.36, 0.12], [-0.3, -0.3], [-0.18, -0.58], [0.18, -0.58], [0.3, -0.3], [0.36, 0.12]]);
  if (sort === 'zebra') for (const [y, w] of [[-0.02, 0.33], [-0.16, 0.32], [-0.3, 0.29]]) for (const s of [-1, 1]) pen.facet(line, [s * w, y - 0.05], [s * w, y + 0.03], [s * 0.1, y + 0.05]);
  for (const s of [-1, 1]) {
    const ear: readonly Dot[] = donkey ? [[s * 0.08, -0.84], [s * 0.18, -1.16], [s * 0.34, -1.34], [s * 0.34, -1.08], [s * 0.22, -0.82]] : [[s * 0.06, -0.86], [s * 0.1, -1.04], [s * 0.2, -1.14], [s * 0.24, -0.98], [s * 0.21, -0.82]];
    pen.blob(coat, ear);
    pen.blob(donkey ? light(look, coat, 0.6) : shade, ear.map(([x, y]): Dot => [mix(s * (donkey ? 0.24 : 0.16), x, 0.5), mix(donkey ? -1.08 : -0.97, y, 0.62)]), 0);
  }
  pen.blob(coat, [[0, -0.92], [-0.18, -0.88], [-0.25, -0.7], [-0.21, -0.48], [-0.15, -0.26], [-0.18, -0.1], [-0.1, 0.02], [0.1, 0.02], [0.18, -0.1], [0.15, -0.26], [0.21, -0.48], [0.25, -0.7], [0.18, -0.88]]);
  if (patch) pen.blob(patch, [[0.03, -0.9], [0.18, -0.86], [0.24, -0.7], [0.2, -0.5], [0.08, -0.56]], 0);
  if (blaze) pen.blob(blaze, [[0, -0.84], [-0.06, -0.72], [-0.045, -0.4], [-0.07, -0.2], [0.07, -0.2], [0.045, -0.4], [0.06, -0.72]], 0);
  if (sort === 'zebra') {
    for (const [y, w] of [[-0.78, 0.2], [-0.49, 0.2], [-0.38, 0.17], [-0.27, 0.145]]) for (const s of [-1, 1]) pen.facet(line, [s * w, y - 0.045], [s * w, y + 0.02], [s * 0.035, y + 0.045]);
    pen.facet(line, [-0.03, -0.9], [0.03, -0.9], [0, -0.62]);
  }
  // Muzzle
  pen.blob(donkey ? light(look, coat, 0.72) : dark, [[-0.15, -0.22], [-0.19, -0.1], [-0.11, 0.025], [0.11, 0.025], [0.19, -0.1], [0.15, -0.22], [0, -0.26]], 0);
  for (const s of [-1, 1]) pen.disc(line, s * 0.09, -0.13, 0.026, 0.036, s * 0.4);
  if (temper === 'laugh') {
    pen.blob(line, [[-0.12, -0.05], [0.12, -0.05], [0.09, 0.09], [-0.09, 0.09]], 0.014);
    pen.flat(look.pale, -0.085, -0.045, 0.17, 0.05, 0.01);
    pen.line(line, 0.01, [0, -0.045], [0, 0.0]);
  } else if (temper === 'stern') pen.line(line, 0.02, [-0.08, -0.035], [0.08, -0.035]);
  else pen.curve(line, 0.02, [[-0.09, -0.05], [0, -0.02], [0.09, -0.05]]);
  if (sort !== 'zebra') {
    pen.line(halter, 0.034, [-0.165, -0.33], [0.165, -0.33]);
    for (const s of [-1, 1]) pen.line(halter, 0.034, [s * 0.165, -0.33], [s * 0.225, -0.74]);
  }
  for (const s of [-1, 1]) {
    if (temper === 'laugh') pen.arc(line, 0.024, s * 0.165, -0.62, 0.036, Math.PI + 0.2, TAU - 0.2);
    else {
      pen.ball(look.pale, s * 0.17, -0.63, 0.04, 0.046, 0, 0.014);
      pen.disc(line, s * 0.165, -0.625, 0.028, 0.034);
      if (temper === 'stern') pen.facet(sort === 'zebra' ? coat : shade, [s * 0.12, -0.69], [s * 0.225, -0.69], [s * 0.225, -0.64], [s * 0.12, -0.65]);
    }
  }
  if (sort === 'zebra') for (let i = 0; i < 5; i++) pen.poly(i % 2 ? coat : line, [[-0.1 + i * 0.04, -0.88], [-0.11 + i * 0.045, -1.08 + Math.abs(i - 2) * 0.03], [-0.05 + i * 0.045, -1.08 + Math.abs(i - 2) * 0.03], [-0.06 + i * 0.04, -0.88]], 0.01);
  else if (donkey) pen.blob(mane, [[-0.09, -0.86], [-0.06, -1.0], [0, -0.94], [0.05, -1.02], [0.09, -0.86], [0, -0.8]]);
  return shade;
}

type Resident = (stall: Stall, halter: string) => void;

const hen = ({ look, color, line }: Stall) => (p: Pen) => {
  p.poly(look.pale, [[-0.24, -0.3], [-0.46, -0.6], [-0.3, -0.16]]);
  p.blob(look.pale, [[-0.36, -0.32], [-0.16, -0.3], [0.06, -0.4], [0.14, -0.66], [0.28, -0.7], [0.34, -0.54], [0.3, -0.2], [0.08, 0], [-0.22, -0.02]]);
  for (const [x, y] of [[0.16, -0.72], [0.23, -0.75], [0.3, -0.71]]) p.disc(color(4, 0.54), x, y, 0.055);
  p.poly(color(42, 0.74), [[0.33, -0.6], [0.46, -0.55], [0.33, -0.5]], 0.03);
  p.disc(line, 0.24, -0.59, 0.03);
};

const SINGLES: readonly Resident[] = [
  (s, halter) => { // Behind the fringe somebody is thinking
    const coat = s.coat(s.own());
    frontHead(s, coat, 'calm', halter, 'horse');
    s.pen.blob(coat.mane, [[-0.16, -0.92], [0, -1.0], [0.16, -0.92], [0.27, -0.7], [0.22, -0.5], [0.14, -0.56], [0.09, -0.46], [0.01, -0.54], [-0.06, -0.45], [-0.13, -0.56], [-0.22, -0.5], [-0.27, -0.7]]);
    for (const [x, x2] of [[-0.06, -0.13], [0.02, 0.0], [0.09, 0.14]]) s.pen.curve(deep(s.look, coat.mane, 0.3), 0.016, [[x * 0.6, -0.94], [x, -0.78], [x2, -0.6]]);
  },
  (s, halter) => { // The donkey knows a good one
    const grey = s.look.single ? toned(s.look, s.look.brights[0], 0.56) : lerpColor(lerpColor(s.line, s.look.pale, 0.5), s.color(230, 0.5), 0.2);
    frontHead(s, { coat: grey, mane: deep(s.look, grey, 0.5), dark: grey, blaze: null, patch: null, dapple: null }, 'laugh', halter, 'donkey');
  },
  (s, halter) => { // The zebra says nothing
    frontHead(s, { coat: s.look.pale, mane: s.line, dark: s.look.single ? toned(s.look, s.look.brights[0], 0.3) : lerpColor(s.line, s.look.pale, 0.24), blaze: null, patch: null, dapple: null }, 'stern', halter, 'zebra');
  },
  (s, halter) => { sideHead(s, s.coat(s.own()), 'laugh', halter); },
  (s, halter) => { // Asleep on duty, with a passenger
    s.pen.at(-0.06, 0, 1, (p) => sideHead({ ...s, pen: p }, s.coat(s.own()), 'sleep', halter), 0.1);
    s.pen.at(0.14, -0.88, 0.36, hen(s), 0.06, false, 0.045);
  },
  (s, halter) => { // Only came for the hay
    const { pen, color } = s;
    s.pen.at(-0.1, 0, 1, (p) => sideHead({ ...s, pen: p }, s.coat(s.own()), 'chew', halter));
    for (const [x, y, x2, y2] of [[0.5, -0.2, 0.74, -0.34], [0.5, -0.2, 0.76, -0.2], [0.5, -0.19, 0.72, -0.06], [0.5, -0.2, 0.68, -0.4], [0.48, -0.18, 0.62, 0.02]]) pen.line(color(46, 0.74), 0.026, [x, y], [x2, y2]);
  },
  (s) => { // The llama does not discuss how it got the room
    const { pen, look, line, tones } = s;
    const wool = look.single ? look.pale : lerpColor(s.color(36, 0.8), look.pale, 0.4);
    pen.blob(wool, [[-0.24, 0.12], [-0.22, -0.3], [-0.16, -0.64], [0.16, -0.64], [0.22, -0.3], [0.24, 0.12]]);
    for (const m of [-1, 1]) pen.blob(wool, [[m * 0.08, -0.98], [m * 0.1, -1.2], [m * 0.18, -1.3], [m * 0.22, -1.14], [m * 0.19, -0.96]]);
    pen.blob(wool, [[-0.2, -0.74], [-0.22, -0.92], [-0.1, -1.06], [0.02, -1.1], [0.14, -1.05], [0.22, -0.9], [0.2, -0.72], [0.12, -0.58], [-0.12, -0.58]]);
    pen.ball(light(look, wool, 0.5), 0, -0.68, 0.12, 0.1);
    for (const m of [-1, 1]) {
      pen.disc(line, m * 0.12, -0.84, 0.03, 0.034);
      pen.line(line, 0.022, [m * 0.07, -0.88], [m * 0.17, -0.89]);
      pen.disc(line, m * 0.035, -0.71, 0.012);
    }
    pen.line(line, 0.018, [0, -0.69], [0, -0.65], [-0.05, -0.63]);
    pen.limb(tones[0], [[-0.2, -0.36], [0, -0.32], [0.2, -0.36]], [0.045, 0.045, 0.045]);
    pen.ball(s.color(46, 0.78), 0, -0.26, 0.05, 0.055);
  },
];

const PAIRS: readonly Resident[] = [
  (s, halter) => { // The ribbon was for the show
    const ribbon = s.color(340, 0.62);
    s.pen.at(0.36, 0, 1, (p) => sideHead({ ...s, pen: p }, s.coat(0.1 + s.own() * 0.3), 'stern', halter, ribbon));
    s.pen.at(-0.62, 0.0, 0.98, (p) => sideHead({ ...s, pen: p }, s.coat(0.5 + s.own() * 0.45), 'chew', halter));
    s.pen.curve(ribbon, 0.045, [[-0.04, -0.23], [0.0, -0.34], [-0.04, -0.42], [0.02, -0.5]]);
    s.pen.curve(ribbon, 0.045, [[-0.05, -0.22], [-0.02, -0.1], [-0.09, -0.02]]);
  },
  (s, halter) => { // Mother and child, both curious
    const roll = s.own();
    s.pen.at(-0.3, 0, 1, (p) => sideHead({ ...s, pen: p }, s.coat(roll), 'calm', halter));
    s.pen.at(0.44, 0.1, 0.72, (p) => frontHead({ ...s, pen: p }, s.coat(roll), 'calm', halter, 'horse'), 0.06, false, 0.026);
  },
  (s, halter) => { // An old argument
    s.pen.at(-0.52, 0, 0.98, (p) => sideHead({ ...s, pen: p }, s.coat(s.own() * 0.5), 'laugh', halter));
    s.pen.at(0.56, 0, 0.98, (p) => sideHead({ ...s, pen: p }, s.coat(0.5 + s.own() * 0.49), 'stern', halter), 0, true);
  },
];

/** Side view, one unit high */
function drawGoat(pen: Pen, coat: string, horn: string, line: string) {
  const { look } = pen;
  for (const x of [-0.24, -0.15, 0.15, 0.24]) pen.limb(coat, [[x, -0.34], [x, -0.03]], [0.05, 0.034]);
  pen.limb(coat, [[-0.32, -0.6], [-0.42, -0.74]], [0.045, 0.025]);
  pen.blob(coat, [[-0.35, -0.6], [0, -0.62], [0.28, -0.64], [0.32, -0.42], [0.1, -0.3], [-0.24, -0.3], [-0.36, -0.42]]);
  pen.limb(coat, [[0.22, -0.56], [0.34, -0.82]], [0.13, 0.085]);
  pen.limb(deep(look, horn, 0.2), [[0.32, -0.92], [0.24, -1.14], [0.08, -1.2]], [0.04, 0.032, 0.012]);
  pen.blob(coat, [[0.26, -0.9], [0.4, -0.95], [0.6, -0.84], [0.62, -0.74], [0.46, -0.7], [0.3, -0.74]]);
  pen.limb(horn, [[0.36, -0.93], [0.3, -1.16], [0.14, -1.24]], [0.042, 0.034, 0.012]);
  pen.limb(deep(look, coat, 0.35), [[0.31, -0.86], [0.18, -0.8]], [0.04, 0.026]);
  pen.limb(deep(look, coat, 0.35), [[0.52, -0.7], [0.5, -0.56]], [0.035, 0.012]);
  pen.disc(line, 0.43, -0.85, 0.022);
  pen.arc(line, 0.016, 0.56, -0.78, 0.04, 0.4, 2);
}

// ── In the yard ─────────

const wearOf2 = ({ look, wall, tones, own }: Stall, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, own, wall, tones), sleeve: 0.95, legs: 'trousers', ...change });

const STAND: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.15, -0.46], [0.16, -0.46]], feet: [[-0.07, 0], [0.08, 0]] };

const YARD: readonly ((stall: Stall) => void)[] = [
  (s) => { // One apple. Everybody has seen it
    const { pen, color } = s;
    drawPerson(pen, wearOf2(s, { hat: 'cap' }), { ...STAND, hands: [[-0.24, -0.6], [0.22, -1.06]], face: 0, arms: [1, -1], mood: 'open' }, { held: [null, (p) => { p.ball(color(4, 0.52), 0.01, -0.07, 0.075, 0.07); p.line(color(130, 0.4), 0.025, [0.01, -0.13], [0.05, -0.18]); }] });
  },
  (s) => { // Straw goes in, straw comes out
    const { pen, color, line } = s;
    pen.ball(line, 0.62, -0.13, 0.13);
    pen.disc(color(46, 0.76), 0.62, -0.13, 0.05);
    pen.line(color(28, 0.42), 0.045, [-0.06, -0.44], [0.24, -0.34], [0.6, -0.14]);
    pen.blob(color(46, 0.74), [[0.16, -0.38], [0.26, -0.62], [0.46, -0.72], [0.7, -0.6], [0.78, -0.38]]);
    for (const [x, y] of [[0.3, -0.62], [0.5, -0.72], [0.68, -0.6]]) pen.line(color(46, 0.74), 0.026, [x, y], [x + 0.07, y - 0.12]);
    pen.poly(color(150, 0.4), [[0.12, -0.42], [0.82, -0.42], [0.7, -0.16], [0.28, -0.16]]);
    drawPerson(pen, wearOf2(s), { hip: [-0.3, -0.45], neck: [-0.22, -0.76], hands: [[-0.08, -0.46], [-0.04, -0.46]], feet: [[-0.46, 0], [-0.18, 0]], mood: 'puff' });
  },
  (s) => { // Two buckets, three legs to spare
    const { pen, color, look } = s;
    for (const [x, tone] of [[-0.2, color(215, 0.44)], [0.24, color(4, 0.5)]] as const) {
      pen.arc(s.line, 0.02, x, -0.3, 0.14, Math.PI, TAU);
      pen.poly(tone, [[x - 0.17, -0.32], [x + 0.17, -0.32], [x + 0.12, 0], [x - 0.12, 0]]);
      pen.ball(x < 0 ? light(look, color(200, 0.7), 0.3) : color(30, 0.62), x, -0.32, 0.165, 0.045);
    }
    for (const [x, y] of [[0.16, -0.38], [0.28, -0.4]]) pen.limb(color(28, 0.64), [[x, y + 0.04], [x + 0.03, y - 0.08]], [0.035, 0.03]);
  },
  (s) => { // The brush needs a taller brusher
    const { pen, color } = s;
    pen.box(color(28, 0.5), -0.24, -0.24, 0.48, 0.24, 0.02);
    pen.line(color(28, 0.36), 0.02, [-0.22, -0.12], [0.22, -0.12]);
    pen.at(0, -0.24, 1, (p) => drawPerson(p, wearOf2(s, { child: true }), { ...STAND, hands: [[-0.2, -0.52], [0.18, -1.0]], feet: [[-0.06, -0.03], [0.09, 0]], mood: 'laugh' }, { held: [null, (q) => { q.box(color(28, 0.5), -0.09, -0.1, 0.2, 0.06, 0.02); q.flat(color(46, 0.8), -0.08, -0.14, 0.18, 0.05); }] }));
  },
  (s) => { // Hens inspect the ground
    for (const [x, k, m] of [[-0.24, 0.52, 0], [0.24, 0.44, 1]]) s.pen.at(x, -0.06, k, hen(s), 0, m === 1, 0.05);
    for (const x of [-0.16, 0.14]) for (const d of [-0.05, 0.05]) s.pen.line(s.color(42, 0.7), 0.02, [x + d - (x < 0 ? 0.1 : -0.1), -0.08], [x + d - (x < 0 ? 0.1 : -0.1), 0]);
  },
  (s) => { // The saddle waits as well
    const { pen, color } = s;
    for (const x of [-0.24, 0.24]) pen.line(color(28, 0.42), 0.05, [x * 0.7, -0.44], [x, 0]);
    pen.box(color(28, 0.5), -0.32, -0.48, 0.64, 0.07, 0.02);
    pen.blob(color(290, 0.46), [[-0.28, -0.46], [0.28, -0.46], [0.26, -0.18], [-0.26, -0.18]]);
    pen.blob(color(18, 0.42), [[-0.3, -0.62], [-0.18, -0.54], [0.08, -0.56], [0.26, -0.7], [0.28, -0.52], [0.16, -0.44], [0.14, -0.26], [-0.12, -0.26], [-0.16, -0.44], [-0.3, -0.5]]);
    pen.line(s.line, 0.02, [0.02, -0.3], [0.02, -0.14]);
    pen.arc(s.line, 0.026, 0.02, -0.1, 0.05, 0, TAU);
  },
];

// scheme-mode: semantic — bg tints the trim, foregrounds give wall, doors and coats
export const stableDoorHorses: PatternGenerator = {
  name: 'stable-door-horses',
  displayName: 'Stable Door Horses',
  description:
    'A long stable with half doors, and out of each looks somebody: a horse with a fringe, one who chews the neighbour’s ribbon, a pony who only reaches with the ears, a donkey, a goat on a box, a zebra who says nothing, and a groom with one apple.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorSize = getParam(options, paramDefs, 'doorSize');
    const residents = getParam(options, paramDefs, 'residents');
    const yard = getParam(options, paramDefs, 'yard');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 78);
    const [slideX, slideY, firstSingle, firstPair, firstSmall, firstYard, singleStep, yardStep] = rolls(forkRand(rand), 8);
    const doorAt = forkPlaces(rand);
    const hangAt = forkPlaces(rand);
    const yardAt = forkPlaces(rand);

    const line = night ? lerpColor(bg, single ? brights[0] : near(look, 230, 0.2), 0.2) : lerpColor(ink, single ? brights[0] : near(look, 20, 0.2), 0.2);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const tones = single ? [0.16, 0.44, 0.94].map((level) => toned(look, brights[0], level)) : [color(4, 0.5), color(46, 0.78), color(215, 0.38), color(290, 0.44), color(24, 0.6)];
    const wall = single ? toned(look, brights[0], night ? 0.4 : 0.8) : lerpColor(vivid(look, 176, night ? 34 : 72), pale, night ? 0.04 : 0.36);
    const trim = lerpColor(pale, single ? brights[0] : color(36, 0.7), night ? 0.26 : 0.08);
    const inside = single ? toned(look, brights[0], night ? 0.14 : 0.3) : lerpColor(color(270, night ? 0.16 : 0.26), line, 0.3);
    const roof = single ? toned(look, brights[0], night ? 0.3 : 0.42) : color(10, night ? 0.36 : 0.44);
    const ground = single ? toned(look, brights[0], night ? 0.56 : 0.68) : lerpColor(color(36, night ? 0.5 : 0.72), pale, night ? 0.05 : 0.2);
    const boards = single ? [0.5, 0.22, 0.62].map((level) => toned(look, brights[0], level)) : [color(4, 0.5), color(215, 0.42), color(42, 0.7), color(150, 0.38), color(320, 0.52), color(24, 0.6)];
    const coats: readonly Coat[] = [
      { coat: color(24, 0.5), mane: color(20, 0.26), dark: color(20, 0.3), blaze: pale, patch: null, dapple: null },
      { coat: pale, mane: color(40, 0.66), dark: lerpColor(pale, color(350, 0.6), 0.34), blaze: null, patch: color(18, 0.42), dapple: null },
      { coat: color(42, 0.68), mane: pale, dark: color(28, 0.48), blaze: pale, patch: null, dapple: null },
      { coat: lerpColor(pale, single ? brights[0] : color(230, 0.4), 0.42), mane: lerpColor(pale, line, 0.55), dark: lerpColor(pale, line, 0.68), blaze: null, patch: null, dapple: lerpColor(pale, single ? brights[0] : color(230, 0.4), 0.14) },
      { coat: color(16, 0.42), mane: color(30, 0.6), dark: color(16, 0.28), blaze: null, patch: null, dapple: null },
      { coat: single ? toned(look, brights[0], 0.42) : lerpColor(lerpColor(ink, bg, night ? 0.62 : 0.26), color(230, 0.4), 0.18), mane: night ? line : ink, dark: single ? toned(look, brights[0], 0.24) : lerpColor(line, pale, 0.12), blaze: pale, patch: null, dapple: null },
    ];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // One row: eaves, wall with doors, yard
    const [eaves, above, opening, half, floor] = [0.2, 0.2, 0.72 * doorSize, 0.42 * doorSize, 0.2];
    const pitch = eaves + above + opening + half + floor;
    const kinds = [0, 0, 1, 2, 0, 1, 2]; // 0 one resident, 1 two, 2 somebody small
    const widths = [0.8, 1.52, 0.56].map((w) => w * doorSize);
    const gap = 0.24;
    const lap = kinds.reduce((sum, kind) => sum + widths[kind] + gap, 0);
    const y00 = (slideY - 0.5) * pitch;
    const strideSingle = pick([1, 2, 3], singleStep);
    const strideYard = pick([1, 5], yardStep);

    for (let row = Math.floor((-halfY - y00) / pitch) - 1; y00 + row * pitch < halfY; row++) {
      const top = y00 + row * pitch;
      const sill = top + eaves + above + opening;
      const base = sill + half;
      const x00 = (slideX + row * 0.43) * lap;
      pen.flat(wall, -halfX - 0.1, top, halfX * 2 + 0.2, base - top + 0.01);
      for (let i = Math.floor((-halfX - x00) / 0.155); i <= Math.ceil((halfX - x00) / 0.155); i++) pen.line(deep(look, wall, night ? 0.3 : 0.12), 0.012, [x00 + i * 0.155, top], [x00 + i * 0.155, base]);
      pen.box(ground, -halfX - 0.2, base, halfX * 2 + 0.4, floor + 0.02);
      // Cobbles
      for (let j = 0; j < 3; j++) for (let i = Math.floor((-halfX - x00) / 0.19) - 1; i <= Math.ceil((halfX - x00) / 0.19); i++) {
        const [a, b] = rolls(yardAt(row, i, j), 2);
        pen.disc(lerpColor(ground, line, 0.1 + b * 0.1), x00 + (i + (j % 2) * 0.5 + a * 0.2) * 0.19, base + 0.045 + j * 0.055, 0.07, 0.02);
      }

      interface Door { x: number; w: number; kind: number; k: number }
      const doors: Door[] = [];
      for (let turn = Math.floor((-halfX - x00) / lap) - 1; turn <= Math.ceil((halfX - x00) / lap); turn++) {
        let x = x00 + turn * lap;
        kinds.forEach((kind, i) => {
          const w = widths[kind];
          if (x + w > -halfX - 0.4 && x < halfX + 0.4) doors.push({ x: x + w / 2, w, kind, k: turn * kinds.length + i });
          x += w + gap;
        });
      }

      for (const { x, w, kind, k } of doors) {
        const own = rolls(doorAt(row, k), 8);
        const board = pick(boards, own[0]);
        const halter = distinct(board, [color(4, 0.52), color(180, 0.6), color(46, 0.78)], 60);
        const high = kind === 2 ? opening * 0.86 : opening;
        const arch = own[1] < 0.62 || kind === 1;
        const hole = (more: number) => (c: Ctx) => {
          c.moveTo(x - w / 2 - more, base);
          c.lineTo(x - w / 2 - more, sill - high * (arch ? 0.62 : 1) - (arch ? 0 : more));
          if (arch) c.bezierCurveTo(x - w * 0.46 - more, sill - high * 1.12 - more, x + w * 0.46 + more, sill - high * 1.12 - more, x + w / 2 + more, sill - high * 0.62);
          else c.lineTo(x + w / 2 + more, sill - high - more);
          c.lineTo(x + w / 2 + more, base);
          c.closePath();
        };
        pen.form(trim, hole(0.065));
        if (arch) pen.box(trim, x - 0.055, sill - high * 1.0 - 0.1, 0.11, 0.14, 0.01);
        pen.form(inside, hole(0), 0.012);
        // Light from the other side of the stable
        pen.disc(withAlpha(color(46, 0.8), night ? 0.08 : 0.11), x, sill - high * 0.42, w * 0.36, high * 0.34);
        const stall = (p: Pen): Stall => ({ pen: p, look, line, inside, wall, tones, color, coat: (roll) => pick(coats, roll), own: doorAt(row, k, 1) });
        const at = wrap(k, kinds.length);
        const home = own[2] < residents;
        const small = kind === 2 ? wrap((row + k) + Math.floor(firstSmall * 2), 2) : 0;
        const size = 0.72 * doorSize;
        const flip = own[3] < 0.5;
        if (home && kind === 0) {
          const n = wrap((row * 3 + Math.floor(k / kinds.length) * 3 + [0, 1, 0, 0, 2][at]) * strideSingle + Math.floor(firstSingle * SINGLES.length), SINGLES.length);
          // Noses may cross the frame, necks may not
          pen.clip((c) => c.rect(x - w / 2 - (flip ? 0.3 : 0), sill - 1.2, w + 0.3, 1.24), () => pen.at(x, sill + 0.02, size, (p) => SINGLES[n](stall(p), halter), 0, flip, 0.02));
        } else if (home && kind === 1) {
          const n = wrap(row + k + Math.floor(firstPair * PAIRS.length), PAIRS.length);
          pen.clip((c) => c.rect(x - w / 2, sill - 1.2, w, 1.24), () => pen.at(x, sill + 0.02, size, (p) => PAIRS[n](stall(p), halter), 0, flip, 0.02));
        } else if (!home) pen.at(x, sill - high * 0.42, doorSize, (p) => { // Out for a walk; the hay is still there
          const hay = color(46, 0.7);
          for (let i = 0; i < 7; i++) p.line(hay, 0.026, [-0.15 + i * 0.05, 0.02], [-0.21 + i * 0.07, -0.13 - (i % 3) * 0.03]);
          p.poly(hay, [[-0.19, -0.05], [-0.08, -0.1], [0.06, -0.09], [0.19, -0.05], [0.1, 0.18], [-0.1, 0.18]]);
          for (let i = 0; i < 5; i++) p.line(color(28, 0.5), 0.022, [-0.2 + i * 0.1, -0.03], [-0.11 + i * 0.055, 0.19]);
          p.line(color(28, 0.5), 0.03, [-0.23, -0.03], [0.23, -0.03]);
          p.line(color(28, 0.5), 0.03, [-0.13, 0.19], [0.13, 0.19]);
        });
        if (kind === 2 && small === 1) { // The goat has found a box, so it is a goat with a view
          pen.box(color(30, 0.58), x - w * 0.36, base - 0.26 * doorSize, w * 0.72, 0.26 * doorSize, 0.01);
          for (const dy of [0.09, 0.17]) pen.line(color(28, 0.36), 0.014, [x - w * 0.34, base - dy * doorSize], [x + w * 0.34, base - dy * doorSize]);
          if (home) pen.at(x - (flip ? -0.03 : 0.03), base - 0.26 * doorSize, 0.6 * doorSize, (p) => drawGoat(p, own[4] < 0.5 ? pale : color(28, 0.56), lerpColor(color(40, 0.6), pale, 0.2), line), 0, flip, 0.024);
          pen.poly(board, [[x + w / 2, sill], [x + w / 2 + 0.1, sill + 0.04], [x + w / 2 + 0.1, base + 0.05], [x + w / 2, base]]);
          continue;
        }
        if (home && kind === 2) pen.at(x, sill + 0.01, 0.62 * doorSize, (p) => { // From inside one sees very little
          const { coat, mane } = pick(coats, own[5]);
          for (const s of [-1, 1]) {
            const ear: readonly Dot[] = [[s * 0.08, 0.1], [s * 0.1, -0.2], [s * 0.22, -0.4], [s * 0.3, -0.18], [s * 0.26, 0.1]];
            p.blob(coat, ear);
            p.blob(deep(look, coat, 0.3), ear.map(([ex, ey]): Dot => [mix(s * 0.19, ex, 0.5), mix(-0.1, ey, 0.6)]), 0);
          }
          p.blob(mane, [[-0.2, 0.1], [-0.17, -0.1], [-0.09, -0.2], [-0.02, -0.14], [0.07, -0.22], [0.16, -0.1], [0.2, 0.1]]);
        }, 0, flip, 0.022);

        // Lower half of the door
        const leaves = kind === 1 ? [-1, 1] : [0];
        for (const leaf of leaves) {
          const [lw, lx] = kind === 1 ? [w / 2, x + (leaf * w) / 4] : [w, x];
          pen.box(board, lx - lw / 2, sill, lw, half);
          const planks = Math.round(lw / 0.14);
          for (let i = 1; i < planks; i++) pen.line(deep(look, board, 0.34), 0.012, [lx - lw / 2 + (i * lw) / planks, sill + 0.05], [lx - lw / 2 + (i * lw) / planks, base - 0.02]);
          const brace = light(look, board, 0.24);
          pen.poly(brace, [[lx - lw / 2 + 0.02, base - 0.075], [lx - lw / 2 + 0.02, base - 0.155], [lx + lw / 2 - 0.02, sill + 0.085], [lx + lw / 2 - 0.02, sill + 0.165]], 0.01);
          pen.box(brace, lx - lw / 2, base - 0.085, lw, 0.06, 0, 0.01);
          pen.box(trim, lx - lw / 2 - 0.015, sill - 0.025, lw + 0.03, 0.075, 0.012);
          const hinge = leaf || (own[6] < 0.5 ? -1 : 1);
          for (const y of [sill + 0.12, base - 0.055]) {
            pen.line(line, 0.026, [lx + (hinge * lw) / 2, y], [lx + hinge * (lw / 2 - 0.2), y]);
            pen.disc(line, lx + hinge * (lw / 2 - 0.21), y, 0.022);
          }
          pen.box(line, lx - hinge * (lw / 2 - 0.09) - 0.045, sill + 0.09, 0.09, 0.03, 0.01, 0);
        }
        // Straw always finds a way out
        for (let i = 0; i < 6; i++) {
          const [a, b] = rolls(yardAt(row, k, 20 + i), 2);
          const sx = x + (a - 0.5) * w;
          pen.line(color(46, 0.74), 0.018, [sx, base + 0.03 + b * 0.05], [sx + (a - 0.3) * 0.16, base + 0.02 + b * 0.09]);
        }
      }

      // Between the doors: hooks, bridles, lamps
      for (const { x, w, k } of doors) {
        const [a, b, c] = rolls(hangAt(row, k), 3);
        const hx = x + w / 2 + gap / 2;
        const y = sill - opening * 0.72;
        if (a < 0.36) { // A lamp
          pen.line(line, 0.022, [hx - 0.05, y - 0.05], [hx + 0.02, y - 0.09], [hx + 0.02, y - 0.02]);
          pen.disc(withAlpha(color(48, 0.86), 0.45), hx + 0.02, y + 0.05, 0.11);
          pen.box(color(48, 0.86), hx - 0.025, y, 0.09, 0.11, 0.015);
          pen.box(line, hx - 0.04, y - 0.02, 0.12, 0.03, 0.01, 0);
        } else if (a < 0.72) { // A bridle
          const strap = pick([color(18, 0.4), color(4, 0.5), color(215, 0.38)], b);
          pen.disc(line, hx, y - 0.03, 0.022);
          pen.stroke(strap, 0.024, (p) => p.ellipse(hx, y + 0.12, 0.055, 0.15, 0, 0, TAU));
          pen.line(strap, 0.024, [hx - 0.055, y + 0.14], [hx + 0.055, y + 0.14]);
          pen.curve(strap, 0.02, [[hx - 0.04, y + 0.24], [hx - 0.06, y + 0.42], [hx + 0.02, y + 0.46], [hx + 0.05, y + 0.24]]);
          for (const s of [-1, 1]) pen.arc(color(46, 0.8), 0.016, hx + s * 0.055, y + 0.2, 0.022, 0, TAU);
        } else { // A horseshoe, for luck
          pen.arc(line, 0.04, hx, y + 0.08, 0.065, -0.7, Math.PI + 0.7);
          if (c < 0.5) pen.disc(color(46, 0.8), hx, y + 0.2, 0.016);
        }
      }

      // Tiles, the gutter, and those who live under it
      const tile = 0.19;
      for (const j of [0, 1]) for (let i = Math.floor((-halfX - x00) / tile) - 1; i <= Math.ceil((halfX - x00) / tile); i++) {
        const [a] = rolls(hangAt(row, i, 1 + j), 1);
        const tx = x00 + (i + (j % 2) * 0.5) * tile;
        pen.form(lerpColor(roof, a < 0.5 ? line : pale, a < 0.5 ? a * 0.24 : (a - 0.5) * 0.2), (c) => {
          c.moveTo(tx, top - 0.04 + j * 0.08);
          c.lineTo(tx, top + 0.05 + j * 0.08);
          c.arc(tx + tile / 2, top + 0.05 + j * 0.08, tile / 2, Math.PI, 0, true);
          c.lineTo(tx + tile, top - 0.04 + j * 0.08);
        }, 0.012);
      }
      pen.box(trim, -halfX - 0.2, top - 0.05, halfX * 2 + 0.4, 0.06, 0, 0.012);
      for (let i = Math.floor((-halfX - x00) / 1.3) - 1; i <= Math.ceil((halfX - x00) / 1.3); i++) {
        const [a, b, c] = rolls(hangAt(row, i, 4), 3);
        const sx = x00 + (i + a * 0.7) * 1.3;
        if (b < 0.4) pen.at(sx, top + 0.3, 0.26, (p) => { // A swallow's nest
          for (const dx of [-0.2, 0.02, 0.24]) { p.ball(line, dx, -0.16, 0.11, 0.12); p.poly(color(46, 0.8), [[dx - 0.06, -0.2], [dx, -0.34], [dx + 0.06, -0.2]], 0.03); }
          p.blob(color(28, 0.48), [[-0.42, -0.2], [0.44, -0.2], [0.3, 0.12], [-0.28, 0.12]]);
        }, 0, false, 0.05);
        else if (b < 0.8) pen.at(sx, top + 0.31 + c * 0.05, 0.25, (p) => { // And its owner, always in a hurry
          const blue = night ? color(215, 0.6) : lerpColor(color(215, 0.34), line, 0.3);
          p.poly(blue, [[-0.3, -0.02], [-0.72, -0.16], [-0.46, 0.0], [-0.74, 0.14], [-0.26, 0.08]], 0.03);
          p.blob(blue, [[-0.34, 0], [0, -0.13], [0.3, -0.1], [0.38, 0.0], [0.2, 0.12], [-0.1, 0.13]], 0.03);
          p.blob(pale, [[-0.2, 0.07], [0.1, 0.04], [0.26, 0.05], [0.12, 0.13], [-0.08, 0.13]], 0);
          p.poly(blue, [[0.12, -0.06], [-0.1, -0.6], [-0.18, -0.08]], 0.03);
          p.disc(color(8, 0.52), 0.3, 0.02, 0.06);
          p.poly(line, [[0.37, -0.06], [0.48, -0.02], [0.37, 0.02]], 0);
        }, (c - 0.5) * 0.5, a < 0.5, 0.03);
      }

      // The yard is never empty for long
      const place = 1.22;
      for (let i = Math.floor((-halfX - x00) / place) - 1; i <= Math.ceil((halfX - x00) / place); i++) {
        const [a, b, c] = rolls(yardAt(row, i, 9), 3);
        if (b > yard) continue;
        const n = wrap((row * 4 + i) * strideYard + Math.floor(firstYard * YARD.length), YARD.length);
        const px = x00 + (i + 0.3 + a * 0.4) * place;
        pen.disc(withAlpha(line, 0.22), px, base + floor * 0.72, 0.2, 0.03);
        pen.at(px, base + floor * 0.76, 0.58, (p) => YARD[n]({ pen: p, look, line, inside, wall, tones, color, coat: (roll) => pick(coats, roll), own: yardAt(row, i, 10) }), 0, c < 0.5, 0.028);
      }
    }
    ctx.restore();
  },
};
