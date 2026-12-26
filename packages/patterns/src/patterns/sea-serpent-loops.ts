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
  { type: 'slider', key: 'loopSize', label: 'Loop Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waves', label: 'Waves', min: 0.4, max: 1.3, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── The body ─────────

interface Skin {
  line: string;
  back: string;
  scale: string;
  belly: string;
  fin: string;
  cheek: string;
  eye: string;
}

type Spine = [number, number, number][];

/** The two edges of a body, `k` in half widths to the left of its way */
const edgeOf = (spine: Spine, k: number): Dot[] => spine.map(([x, y, w], i) => {
  const [a, b] = [spine[Math.max(0, i - 1)], spine[Math.min(spine.length - 1, i + 1)]];
  const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
  return [x + Math.sin(way) * w * k, y - Math.cos(way) * w * k];
});

/** A piece of the serpent without ends, so that pieces join without a seam. The back is on the left of its way */
function body(pen: Pen, spine: Spine, skin: Skin, finned: (t: number) => boolean = () => true) {
  const { ctx, pixel } = pen;
  const [back, belly] = [edgeOf(spine, 1), edgeOf(spine, -1)];
  const wide = Math.max(...spine.map(([, , w]) => w));
  const lengths = spine.reduce<number[]>((sum, [x, y], i) => [...sum, i ? sum[i - 1] + Math.hypot(x - spine[i - 1][0], y - spine[i - 1][1]) : 0], []);
  const total = lengths[lengths.length - 1];
  /** A place on the body at a distance, `k` across it */
  const at = (distance: number, k: number): Dot => {
    const i = Math.min(spine.length - 2, Math.max(0, lengths.findIndex((l) => l > distance) - 1));
    const t = (distance - lengths[i]) / (lengths[i + 1] - lengths[i] || 1);
    const [x, y] = between([spine[i][0], spine[i][1]], [spine[i + 1][0], spine[i + 1][1]], t);
    const way = Math.atan2(spine[i + 1][1] - spine[i][1], spine[i + 1][0] - spine[i][0]);
    const w = mix(spine[i][2], spine[i + 1][2], t) * k;
    return [x + Math.sin(way) * w, y - Math.cos(way) * w];
  };
  const step = wide * 1.15;
  for (let d = step * 0.5; d < total - step * 0.5; d += step) {
    if (finned(d / total)) pen.poly(skin.fin, [at(d - step * 0.42, 0.8), at(d + step * 0.1, 1.75), at(d + step * 0.44, 0.8)], wide * 0.09);
  }
  const shape = (c: Ctx) => {
    for (const point of back) c.lineTo(...point);
    for (const point of [...belly].reverse()) c.lineTo(...point);
    c.closePath();
  };
  pen.form(skin.back, shape, 0);
  pen.clip(shape, () => {
    const inside = [...edgeOf(spine, -0.3), ...[...belly].reverse()];
    if (pixel * wide > 9) {
      ctx.strokeStyle = skin.scale;
      ctx.lineWidth = Math.max(wide * 0.11, 0.8 / pixel);
      ctx.beginPath();
      const step = wide * 0.44;
      let row = 0;
      for (let d = 0; d < total; d += step) {
        for (const k of row % 2 ? [0.76, 0.22] : [1.02, 0.48, -0.06]) {
          const [a, b, c] = [at(d, k + 0.26), at(d + step * 1.3, k), at(d, k - 0.26)];
          ctx.moveTo(...a);
          ctx.quadraticCurveTo(...b, ...c);
        }
        row++;
      }
      ctx.stroke();
    }
    pen.poly(skin.belly, inside, 0);
    pen.stroke(lerpColor(skin.belly, skin.line, 0.3), wide * 0.09, (c) => {
      const step = wide * 0.62;
      for (let d = step * 0.5; d < total; d += step) {
        c.moveTo(...at(d, -0.34));
        c.lineTo(...at(d + step * 0.16, -1));
      }
    });
    pen.stroke(lerpColor(skin.back, pen.look.pale, 0.4), wide * 0.13, (c) => {
      for (const point of edgeOf(spine, 0.72).slice(1, -1)) c.lineTo(...point);
    });
  });
  for (const side of [back, belly]) pen.stroke(skin.line, wide * 0.13, (c) => {
    for (const point of side) c.lineTo(...point);
  });
}

const bare = () => false;

/** One loop over the water, from its left foot to its right foot */
const loopSpine = (x: number, rx: number, ry: number, from: number, to: number): Spine => Array.from({ length: 27 }, (_, i) => {
  const t = i / 26;
  const a = Math.PI * (1.12 - t * 1.24);
  // A little wider above the water than at the feet
  return [x + Math.cos(a) * rx * (0.98 + Math.sin(a) ** 2 * 0.04), 0.06 - Math.sin(a) * ry, mix(from, to, t)];
});

interface Loop {
  x: number;
  rx: number;
  ry: number;
  w: number;
}

/** A place on top of a loop, 0 is its left foot and 1 its right foot */
function seat({ x, rx, ry, w }: Loop, t: number): readonly [number, number, number] {
  const a = Math.PI * (1 - t);
  const way = Math.atan2(-Math.cos(a) * ry, -Math.sin(a) * rx) + Math.PI;
  const turn = Math.atan2(Math.sin(way), Math.cos(way));
  return [x + Math.cos(a) * rx + Math.sin(turn) * w, 0.06 - Math.sin(a) * ry - Math.cos(turn) * w, turn];
}

// ── Heads, about one unit long, on the way to the right, the neck comes from below ─────────

type Trim = (pen: Pen, skin: Skin, tones: readonly string[]) => void;

function head(pen: Pen, skin: Skin, trim: Trim, tones: readonly string[], mood: 'smile' | 'laugh' | 'sleep' | 'puzzled') {
  const dark = lerpColor(skin.back, skin.line, 0.3);
  for (const [a, l] of [[-2.5, 0.42], [-2.9, 0.46], [-3.3, 0.4]]) pen.limb(skin.fin, [[-0.34, -0.16], polar(l, a, -0.34, -0.16)], [0.09, 0.03]);
  for (const x of [-0.24, 0.0]) {
    pen.limb(skin.back, [[x, -0.42], [x - 0.04, -0.62]], [0.05, 0.045]);
    pen.ball(skin.fin, x - 0.05, -0.68, 0.075);
  }
  pen.blob(skin.back, [[-0.44, 0.28], [-0.5, -0.12], [-0.3, -0.44], [0.02, -0.48], [0.28, -0.28], [0.64, -0.24], [0.86, -0.06], [0.8, 0.18], [0.44, 0.3], [0.06, 0.36], [-0.16, 0.5]]);
  if (mood === 'laugh') {
    pen.blob(skin.line, [[0.8, 0.1], [0.72, 0.34], [0.4, 0.42], [0.14, 0.22], [0.1, 0.06], [0.44, 0.12]], 0);
    pen.blob(skin.cheek, [[0.66, 0.3], [0.46, 0.38], [0.28, 0.28], [0.46, 0.24]], 0);
    pen.blob(skin.belly, [[0.74, 0.32], [0.62, 0.48], [0.24, 0.48], [-0.04, 0.38], [0.08, 0.26], [0.4, 0.42]]);
  } else {
    pen.blob(skin.belly, [[0.82, 0.12], [0.7, 0.29], [0.36, 0.35], [0.0, 0.4], [-0.08, 0.3], [0.32, 0.2]], 0);
    if (mood === 'puzzled') pen.curve(skin.line, 0.045, [[0.82, 0.12], [0.62, 0.17], [0.46, 0.1], [0.3, 0.17]]);
    else pen.curve(skin.line, 0.045, [[0.83, 0.1], [0.52, 0.19], [0.24, 0.16], [0.12, 0.02]]);
  }
  pen.disc(dark, 0.68, -0.1, 0.045, 0.032, 0.4);
  pen.disc(withAlpha(skin.cheek, 0.8), 0.24, 0.02, 0.09, 0.07);
  if (mood === 'sleep') pen.curve(skin.line, 0.045, [[-0.02, -0.22], [0.08, -0.16], [0.2, -0.22]]);
  else {
    pen.ball(skin.eye, 0.08, -0.24, 0.125, 0.145);
    pen.disc(skin.line, mood === 'puzzled' ? 0.03 : 0.11, -0.21, 0.074, 0.09);
    pen.disc(skin.eye, mood === 'puzzled' ? 0.05 : 0.145, -0.26, 0.022);
    pen.form(dark, (c) => {
      c.ellipse(0.08, -0.24, 0.135, 0.15, 0, Math.PI * 1.22, Math.PI * 1.78);
      c.closePath();
    }, 0.03);
  }
  trim(pen, skin, tones);
}

const TRIMS: readonly Trim[] = [
  (pen, skin) => { // Long lashes and a shell
    for (const [x, d] of [[-0.02, -0.07], [0.07, -0.02], [0.16, 0.05]]) pen.line(skin.line, 0.03, [x, -0.37], [x + d, -0.47]);
    pen.at(-0.26, 0.04, 0.17, (p) => {
      p.form(pen.look.pale, (c) => { c.arc(0, 0, 0.8, Math.PI * 0.9, Math.PI * 2.1); c.lineTo(0, 0.6); c.closePath(); });
      for (const a of [-2.3, -1.57, -0.85]) p.line(skin.line, 0.08, [0, 0.5], polar(0.72, a));
    }, 0, false, 0.12);
  },
  (pen, skin, tones) => { // Reads much
    pen.blob(pen.look.pale, [[0.78, 0.04], [0.5, 0.02], [0.24, 0.2], [0.02, 0.18], [0.2, 0.34], [0.52, 0.22]]);
    pen.blob(pen.look.pale, [[0.76, 0.05], [0.94, 0.12], [1.04, 0.28], [0.9, 0.26], [0.78, 0.16]]);
    pen.arc(tones[0], 0.05, 0.1, -0.22, 0.19, 0, TAU);
    pen.line(tones[0], 0.05, [-0.09, -0.24], [-0.36, -0.2]);
    pen.arc(tones[0], 0.05, 0.4, -0.24, 0.12, Math.PI * 0.8, TAU * 0.98);
  },
  (pen, _skin, tones) => { // Goes to bed early
    pen.blob(tones[1 % tones.length], [[0.14, -0.4], [-0.1, -0.86], [-0.62, -0.8], [-0.86, -0.42], [-0.7, -0.5], [-0.5, -0.24], [-0.2, -0.38]]);
    pen.limb(pen.look.pale, [[0.16, -0.38], [-0.16, -0.42], [-0.48, -0.2]], [0.075, 0.075, 0.075]);
    pen.ball(pen.look.pale, -0.86, -0.36, 0.11);
  },
  (pen, skin, tones) => { // Young, with a tongue and a crest
    for (let i = 0; i < 5; i++) pen.limb(tones[(i % 2) * (tones.length - 1)], [[0.1 - i * 0.12, -0.42], [0.06 - i * 0.16, -0.72 + Math.abs(i - 1.5) * 0.05]], [0.07, 0.035]);
    pen.limb(skin.cheek, [[0.56, 0.2], [0.62, 0.36], [0.58, 0.46]], [0.07, 0.075, 0.07]);
  },
  (pen, _skin, tones) => { // Knows everybody in the harbour
    pen.box(pen.look.pale, -0.34, -0.62, 0.5, 0.2, 0.05);
    pen.blob(tones[0], [[-0.42, -0.62], [-0.3, -0.84], [0.1, -0.86], [0.28, -0.66], [-0.06, -0.6]]);
    pen.blob(pen.look.ink, [[0.12, -0.44], [0.36, -0.42], [0.32, -0.34], [0.1, -0.38]]);
  },
];
const MOODS = ['smile', 'smile', 'sleep', 'laugh', 'laugh'] as const;

// ── Who comes along, one unit tall ─────────

interface Cruise {
  pen: Pen;
  look: Look;
  line: string;
  wood: string;
  tones: readonly string[];
  behind: string;
  sea: string;
  own: Rand;
}

const dress = ({ look, behind, tones, own }: Cruise, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, own, behind, tones), ...change });

function gull(pen: Pen, x: number, y: number, s: number, line: string, beak: string, wings: boolean, flip = false) {
  pen.at(x, y, s, (p) => {
    const { pale } = p.look;
    const grey = lerpColor(pale, line, 0.34);
    for (const lx of [-0.04, 0.08]) p.line(beak, 0.05, [lx, -0.2], [lx, 0]);
    if (wings) p.blob(grey, [[-0.1, -0.44], [-0.5, -0.94], [-0.98, -0.98], [-0.5, -0.6], [-0.3, -0.36]]);
    p.blob(pale, [[-0.56, -0.26], [-0.1, -0.52], [0.24, -0.54], [0.36, -0.36], [0.14, -0.16], [-0.24, -0.16]]);
    if (wings) p.blob(grey, [[0, -0.42], [0.14, -0.98], [0.56, -1.2], [0.42, -0.74], [0.22, -0.4]]);
    else p.blob(grey, [[-0.62, -0.3], [-0.12, -0.44], [0.16, -0.38], [0, -0.22], [-0.3, -0.2]]);
    p.ball(pale, 0.34, -0.66, 0.19, 0.17);
    p.poly(beak, [[0.5, -0.72], [0.76, -0.62], [0.5, -0.58]]);
    p.disc(line, 0.4, -0.7, 0.035);
  }, 0, flip, 0.055);
}

/** Someone on a loop; the pen stands on the back of the serpent and turns with it, downhill is to the right */
type Rider = (c: Cruise) => void;

const SLIDERS: readonly Rider[] = [
  (c) => drawPerson(c.pen, dress(c, { legs: 'shorts', cloth: 1 }), { hip: [0, -0.1], neck: [-0.12, -0.42], hands: [[-0.34, -0.72], [0.12, -0.78]], feet: [[0.42, -0.06], [0.4, -0.02]], face: 1, mood: 'laugh', arms: [-1, 1] }),
  (c) => drawPerson(c.pen, dress(c, { child: true, legs: 'shorts' }), { hip: [0, -0.1], neck: [-0.16, -0.36], hands: [[-0.3, -0.64], [0.08, -0.66]], feet: [[0.36, -0.08], [0.34, -0.02]], face: 1, mood: 'laugh', arms: [-1, 1] }),
  (c) => { // Head first, on the belly
    drawPerson(c.pen, dress(c, { legs: 'trousers' }), { hip: [-0.24, -0.08], neck: [0.08, -0.1], hands: [[0.38, -0.12], [0.4, -0.06]], feet: [[-0.66, -0.06], [-0.64, -0.14]], face: 1, mood: 'open', nod: -1.2, point: true });
  },
];

const RIDERS: readonly Rider[] = [
  (c) => { // Picnic at the top
    c.pen.limb(pick(c.tones, 0.9), [[-0.5, 0.02], [0, -0.04], [0.5, 0.02]], [0.045, 0.045, 0.045]);
    drawPerson(c.pen, dress(c, { hat: 'straw' }), { hip: [-0.24, -0.12], neck: [-0.26, -0.44], hands: [[-0.06, -0.4], [-0.02, -0.36]], feet: [[-0.02, -0.02], [0.02, -0.02]], face: 1, mood: 'smile' });
    drawPerson(c.pen, dress(c), { hip: [0.28, -0.12], neck: [0.28, -0.44], hands: [[0.44, -0.72], [0.1, -0.3]], feet: [[0.04, -0.02], [0.08, -0.02]], face: -1, mood: 'laugh', arms: [1, -1] });
    c.pen.line(c.wood, 0.03, [0.56, 0], [0.5, -1.0]);
    c.pen.form(pick(c.tones, 0.3), (t) => { t.moveTo(0.02, -0.86); t.quadraticCurveTo(0.44, -1.36, 0.98, -0.94); t.quadraticCurveTo(0.5, -1.02, 0.02, -0.86); t.closePath(); });
  },
  (c) => { // Fishes and has forgotten where
    drawPerson(c.pen, dress(c, { hat: 'bobble', legs: 'trousers' }), { hip: [0, -0.12], neck: [0, -0.44], hands: [[0.22, -0.4], [0.24, -0.36]], feet: [[0.28, 0.06], [0.24, 0.1]], face: 1, mood: 'shut' });
    c.pen.curve(c.wood, 0.026, [[0.14, -0.32], [0.6, -0.76], [0.92, -0.84]]);
    c.pen.line(c.look.pale, 0.014, [0.92, -0.84], [0.98, 0.5]);
  },
  (c) => { // Brushes the scales
    drawPerson(c.pen, dress(c, { hat: 'scarf', legs: 'skirt' }), { hip: [-0.1, -0.46], neck: [-0.02, -0.77], hands: [[0.14, -0.6], [0.2, -0.42]], feet: [[-0.2, 0], [0.02, 0]], face: 1, mood: 'smile' });
    c.pen.line(c.wood, 0.03, [0.06, -0.78], [0.42, -0.06]);
    c.pen.box(c.tones[0], 0.3, -0.08, 0.26, 0.09, 0.02);
    for (const [x, y] of [[0.6, -0.12], [0.68, -0.24], [0.54, -0.28]]) c.pen.ball(c.look.pale, x, y, 0.045, 0.045, 0, 0.012);
  },
  (c) => { // Has the best photograph of the year behind the back
    drawPerson(c.pen, dress(c, { hat: 'cap', legs: 'shorts' }), { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.12, -0.86], [0.2, -0.86]], feet: [[-0.08, 0], [0.1, 0]], face: 1, mood: 'smile', arms: [1, 1] });
    c.pen.box(c.line, 0.12, -0.96, 0.16, 0.11, 0.02);
  },
  (c) => { // Dances for the gulls
    drawPerson(c.pen, dress(c, { legs: 'skirt', style: 3 }), { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.04], [0.2, -1.02]], feet: [[-0.02, 0], [0.18, -0.24]], face: 0, mood: 'laugh', arms: [-1, 1] });
  },
];

/** Ships and rocks in the gap between two serpents; the water line is y = 0 */
const NEIGHBOURS: readonly Rider[] = [
  (c) => { // The ferry waits until the tail has passed
    const { pen, tones, look, line } = c;
    const red = tones[0];
    pen.box(red, 0.3, -1.42, 0.24, 0.5, 0.02);
    pen.flat(look.pale, 0.3, -1.3, 0.24, 0.12);
    for (const [x, y, r] of [[0.42, -1.56, 0.1], [0.28, -1.7, 0.13], [0.06, -1.8, 0.1]]) pen.disc(lerpColor(look.pale, line, 0.12), x, y, r);
    pen.box(look.pale, -0.62, -1.0, 1.3, 0.5, 0.04);
    for (let i = 0; i < 3; i++) {
      const x = -0.52 + i * 0.4;
      pen.box(lerpColor(c.sea, look.pale, 0.5), x, -0.92, 0.3, 0.3, 0.03);
      pen.clip((t) => t.rect(x, -0.92, 0.3, 0.3), () => pen.at(x + 0.15, -0.36, 0.62, (p) => drawPerson(p, dress(c, i === 2 ? { hat: 'cap' } : {}), { hip: [0, 0.2], neck: [0, -0.4], hands: [[-0.16, -0.2], [0.18, -0.6]], feet: [[-0.1, 0.6], [0.1, 0.6]], face: 0, mood: i === 1 ? 'open' : 'smile' })));
    }
    for (const x of [-0.94, 0.9]) pen.at(x, -0.44, 0.86, (p) => drawPerson(p, dress(c, { hat: x > 0 ? 'cap' : 'none' }), { hip: [0, -0.4], neck: [0, -0.72], hands: [[-0.14, -0.4], [0.2, x > 0 ? -1.0 : -0.4]], feet: [[-0.06, 0.04], [0.08, 0.04]], face: x > 0 ? 1 : 0, mood: 'smile', arms: [1, 1] }));
    pen.poly(lerpColor(red, look.pale, 0.1), [[-1.24, -0.52], [1.36, -0.52], [1.08, 0.2], [-1.02, 0.2]]);
    pen.poly(look.pale, [[-1.24, -0.52], [1.36, -0.52], [1.3, -0.38], [-1.2, -0.38]], 0.02);
    for (let i = 0; i < 4; i++) pen.ball(line, -0.7 + i * 0.46, -0.16, 0.08);
  },
  (c) => { // The keeper has seen it all before and waves
    const { pen, tones, look, line } = c;
    const rock = lerpColor(lerpColor(look.ink, look.pale, 0.5), c.sea, 0.2);
    pen.poly(rock, [[-0.9, 0.2], [-0.7, -0.24], [-0.3, -0.36], [0.1, -0.3], [0.5, -0.4], [0.8, -0.1], [0.98, 0.2]]);
    pen.poly(look.pale, [[-0.32, -0.3], [-0.22, -1.7], [0.26, -1.7], [0.36, -0.3]]);
    for (const [a, b] of [[0.18, 0.42], [0.62, 0.84]]) pen.poly(tones[0], [[mix(-0.22, -0.32, a), mix(-1.7, -0.3, a)], [mix(0.26, 0.36, a), mix(-1.7, -0.3, a)], [mix(0.26, 0.36, b), mix(-1.7, -0.3, b)], [mix(-0.22, -0.32, b), mix(-1.7, -0.3, b)]], 0.02);
    pen.form(line, (t) => { t.arc(0.02, -0.5, 0.09, Math.PI, 0); t.lineTo(0.11, -0.3); t.lineTo(-0.07, -0.3); t.closePath(); }, 0);
    pen.box(near(look, 46, 0.8), -0.14, -2.02, 0.32, 0.32, 0.02);
    pen.line(line, 0.02, [0.02, -2.02], [0.02, -1.7]);
    pen.form(tones[0], (t) => { t.arc(0.02, -2.02, 0.2, Math.PI, 0); t.closePath(); });
    pen.box(line, -0.36, -1.76, 0.76, 0.07, 0.02);
    pen.at(0.38, -1.72, 0.66, (p) => drawPerson(p, dress(c, { hat: 'cap', style: 6 }), { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.14, -0.42], [0.28, -1.12]], feet: [[-0.08, 0], [0.08, 0]], face: 1, mood: 'laugh' }));
    for (const x of [-0.7, 0.72]) gull(pen, x, x < 0 ? -0.2 : -0.12, 0.34, line, near(look, 40, 0.7), false, x < 0);
  },
  (c) => { // Next stop: the first loop
    const { pen, look } = c;
    for (const [x, k] of [[-0.44, 0], [0, 1], [0.44, 2]]) pen.at(x, -0.12, 0.92, (p) => drawPerson(p, dress(c, { child: k === 1, hat: k === 0 ? 'straw' : 'none' }), { hip: [0, -0.22], neck: [0.02, -0.52], hands: k === 2 ? [[0.1, -0.5], [0.3, -0.92]] : [[-0.1, -0.24], [0.2, -0.3]], feet: [[0.1, 0.1], [0.14, 0.1]], face: k === 1 ? 0 : 1, mood: k === 1 ? 'laugh' : 'smile', arms: [1, 1] }));
    pen.limb(c.wood, [[-0.1, -0.3], [-0.9, 0.24]], [0.024, 0.03]);
    pen.blob(c.wood, [[-0.98, -0.42], [-0.7, -0.26], [0, -0.22], [0.7, -0.26], [1.0, -0.44], [0.74, 0.16], [0, 0.24], [-0.72, 0.16]]);
    pen.curve(look.pale, 0.05, [[-0.92, -0.36], [-0.6, -0.17], [0, -0.12], [0.6, -0.17], [0.94, -0.37]]);
  },
];

/** A row of scallops with foam on every crest */
function surf(pen: Pen, y: number, from: number, to: number, first: number, wide: number, high: number, fill: string, inner: string, foam: string, line: string, low: number) {
  const { ctx, pixel } = pen;
  const top = (c: Ctx, shrink: number) => {
    for (let i = from; i <= to; i++) {
      const x = first + i * wide;
      c.moveTo(x - (wide / 2) * shrink, y + (1 - shrink) * 0.02);
      c.bezierCurveTo(x - wide * 0.34 * shrink, y - high * shrink, x + wide * 0.34 * shrink, y - high * shrink, x + (wide / 2) * shrink, y + (1 - shrink) * 0.02);
    }
  };
  pen.form(fill, (c) => {
    c.moveTo(first + (from - 0.5) * wide, y + low);
    c.lineTo(first + (from - 0.5) * wide, y);
    for (let i = from; i <= to; i++) {
      const x = first + i * wide;
      c.bezierCurveTo(x - wide * 0.34, y - high, x + wide * 0.34, y - high, x + wide / 2, y);
    }
    c.lineTo(first + (to + 0.5) * wide, y + low);
    c.closePath();
  }, 0);
  ctx.save();
  ctx.lineCap = 'butt';
  pen.stroke(inner, 0.02, (c) => { for (const k of [0.66, 0.36]) top(c, k); });
  pen.stroke(line, 0.062, (c) => { c.save(); c.translate(0, -0.004); top(c, 1); c.restore(); });
  pen.stroke(foam, 0.042, (c) => top(c, 1));
  if (pixel > 60) pen.form(foam, (c) => {
    for (let i = from; i <= to; i++) {
      const x = first + (i + 0.5) * wide;
      for (const [dx, dy, r] of [[-0.085, -0.03, 0.026], [-0.045, -0.006, 0.034], [0, 0.004, 0.038], [0.045, -0.006, 0.034], [0.085, -0.03, 0.026]]) {
        c.moveTo(x + dx + r, y + dy);
        c.arc(x + dx, y + dy, r, 0, TAU);
      }
    }
  }, 0.02, line);
  ctx.restore();
}

/** Where a body meets the water */
function splash(pen: Pen, x: number, w: number, foam: string, line: string) {
  pen.form(foam, (c) => {
    for (const [dx, dy, r] of [[-1.35, 0.02, 0.3], [-0.8, -0.18, 0.42], [-0.1, -0.06, 0.4], [0.6, -0.16, 0.44], [1.25, 0.02, 0.32]]) {
      c.moveTo(x + (dx + r) * w, dy * w);
      c.arc(x + dx * w, dy * w, r * w, 0, TAU);
    }
  }, 0.016, line);
}

// scheme-mode: semantic — bg tints the sea, foregrounds give serpents, ships and cloth
export const seaSerpentLoops: PatternGenerator = {
  name: 'sea-serpent-loops',
  displayName: 'Sea Serpent Loops',
  description:
    'Friendly sea serpents swim in long loops through scalloped waves: people slide down the humps, a ferry waits for the tail to pass, gulls ride along, a lighthouse keeper waves, and one serpent has made a knot of itself.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loopSize = getParam(options, paramDefs, 'loopSize');
    const waves = getParam(options, paramDefs, 'waves');
    const passengers = getParam(options, paramDefs, 'passengers');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 70);
    const [slideX, slideY, firstSkin, firstTrim, firstRider, seaTone, flip, firstKnot] = rolls(forkRand(rand), 8);
    const swim = flip < 0.5 ? 1 : -1;
    const snakeAt = forkPlaces(rand);
    const riderAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [6.4, 1.2];
    const strips = 4;
    // A head is always somewhere near the middle
    const [offX, offY] = [swim * -1.9 + (slideX - 0.5) * 1.8, 0.5 + (slideY - 0.5) * 0.7];
    const line = lerpColor(ink, single ? brights[0] : near(look, 210, 0.2), 0.2);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const seaHue = 192 + seaTone * 18;
    const sea = (level: number) => (single ? toned(look, brights[0], level) : lerpColor(vivid(look, seaHue, level * 100), bg, 0.08));
    const foam = lerpColor(pale, sea(0.7), 0.06);
    const tones = single ? [0.32, 0.66, 0.2].map((level) => toned(look, brights[0], level)) : brights.map((tone) => toned(look, tone, night ? 0.62 : 0.52));
    const skins: Skin[] = [[140, 46, 12], [12, 44, 200], [300, 340, 46], [44, 12, 170], [170, 44, 330]].map(([back, fin, spot], i) => {
      const base = single ? toned(look, brights[0], [0.52, 0.3, 0.68, 0.42, 0.6][i]) : vivid(look, back, night ? 54 : 50);
      return {
        line,
        back: base,
        scale: lerpColor(base, line, 0.3),
        belly: single ? toned(look, brights[0], 0.88) : lerpColor(color(44, 0.88), pale, 0.45),
        fin: color(fin, night ? 0.72 : 0.66),
        cheek: single ? toned(look, brights[0], 0.66) : color(spot === 12 ? 340 : 8, 0.62),
        eye: lerpColor(pale, color(46, 0.86), 0.24),
      };
    });

    const wide = 0.62;
    const pitch = down / strips;
    const reachX = halfX + wide;
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 2];
    pen.flat(sea(night ? 0.3 : 0.58), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = firstRow; row <= lastRow; row++) {
      const y0 = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5 + wrap(row, 3) * 0.5;
      const face = wrap(row, 2) ? -swim : swim;
      for (let k = 0; k < strips; k++) {
        const y = y0 - (strips - 1 - k) * pitch;
        const level = (night ? [0.3, 0.27, 0.33, 0.29] : [0.6, 0.55, 0.64, 0.57])[k];
        const start = offX + (k % 2) * wide * 0.5 + wrap(row, 2) * 0.13;
        const [a, b] = [Math.floor((-reachX - start) / wide), Math.ceil((reachX - start) / wide)];
        // Serpents stand between the last two strips of their row
        if (k === strips - 1 && y0 - 2 < halfY && y0 + 0.4 > -halfY) {
          const base = y0 - pitch * 0.45;
          const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
          for (let col = from; col <= to; col++) {
            const x0 = shift + col * across;
            if (Math.abs(x0) > halfX + across * 0.75) continue;
            const own = rolls(snakeAt(row, col), 10);
            const skin = skins[wrap(col * 2 + row * 3 + Math.floor(firstSkin * skins.length), skins.length)];
            const character = wrap(col + row * 2 + Math.floor(firstTrim * TRIMS.length), TRIMS.length);
            const knotted = wrap(col + row + Math.floor(firstKnot * 3), 3) === 1;
            pen.at(x0, base, 1, (p) => {
              const cruise = (q: Pen, n: number, behind: string): Cruise => ({ pen: q, look, line, wood: color(26, 0.42), tones, behind, sea: sea(0.5), own: riderAt(row, col, n) });
              const size = loopSize;
              const thick = 0.165 * size;
              const nape: Dot = [1.55, 0];
              // Neck and head
              const neck = sampleLimb([[nape[0] - 0.02, 0.24], [nape[0], -0.2], [nape[0] + 0.02, -0.62 * size], [nape[0] + 0.2, -0.95 * size], [nape[0] + 0.3, -1.0 * size]], [thick * 1.04, thick, thick * 0.92, thick * 0.86, thick * 0.84], 7) as Spine;
              const loops: Loop[] = [];
              if (!knotted) {
                let x = nape[0] - thick - 0.16;
                [1, 0.86, 0.7].forEach((s, i) => {
                  const rx = 0.42 * s * size;
                  x -= rx + 0.02;
                  loops.push({ x, rx, ry: (0.86 - i * 0.05 + (own[i] - 0.5) * 0.14) * s * size, w: thick * (0.98 - i * 0.16) });
                  x -= rx + thick * 2 + 0.12;
                });
                const tail = x + 0.14;
                loops.forEach(({ x: lx, rx, ry, w }, i) => {
                  body(p, loopSpine(lx, rx, ry, w * 0.9, w), skin, (t) => (i === 0 ? t < 0.52 : i === 2 || Math.abs(t - 0.5) > 0.12));
                  for (const s of [-1, 1]) p.at(lx + s * rx, 0.02, 1, (q) => splash(q, 0, w * 0.9, foam, line));
                });
                const end = sampleLimb([[tail, 0.2], [tail - 0.02, -0.12], [tail - 0.08, -0.36 * size], [tail - 0.24, -0.5 * size], [tail - 0.34, -0.42 * size]], [thick * 0.56, thick * 0.5, thick * 0.4, thick * 0.28, thick * 0.2], 6) as Spine;
                body(p, [...end].reverse(), skin, bare);
                p.blob(skin.fin, [[tail - 0.32, -0.42 * size], [tail - 0.5, -0.56 * size], [tail - 0.62, -0.42 * size], [tail - 0.48, -0.38 * size], [tail - 0.5, -0.22 * size], [tail - 0.36, -0.28 * size]]);
                splash(p, tail, thick * 0.6, foam, line);
              } else {
                // A knot: one line that goes over and under itself three times, with both ends under water
                const s = 0.25 * size;
                const spine = (t0: number, t1: number, n: number): Spine => Array.from({ length: n + 1 }, (_, i) => {
                  const t = mix(t0, t1, i / n);
                  return [0.3 + (Math.sin(t) + 2 * Math.sin(2 * t)) * s, -0.36 * size + (Math.cos(t) - 2 * Math.cos(2 * t)) * s, thick * 0.84];
                });
                body(p, spine(-0.12, TAU + 0.12, 114), skin, bare);
                for (const over of [3, 7, 11]) body(p, spine((over / 12) * TAU - 0.46, (over / 12) * TAU + 0.46, 18), skin, bare);
                for (const e of [-1, 1]) for (const k of [2.1, 3.1]) splash(p, 0.3 + e * k * s, thick, foam, line);
                loops.push({ x: -1.12, rx: 0.36 * size, ry: 0.56 * size, w: thick * 0.7 });
                const { x: lx, rx, ry, w } = loops[0];
                body(p, loopSpine(lx, rx, ry, w * 0.86, w), skin);
                for (const e of [-1, 1]) splash(p, lx + e * rx, w * 0.9, foam, line);
              }
              body(p, neck, skin);
              splash(p, nape[0], thick, foam, line);
              p.at(nape[0] + 0.4, -1.08 * size, 0.52 * size, (q) => head(q, skin, TRIMS[character], tones, knotted ? 'puzzled' : MOODS[character]), knotted ? 0.16 : -0.06 + own[4] * 0.12, false, 0.05);

              // Those on board
              const personSize = 0.3;
              const place = (loop: Loop, t: number, n: number, draw: Rider, small = 1, mirror = false) => {
                const [x, y, turn] = seat(loop, t);
                p.at(x, y, personSize * small, (q) => draw(cruise(q, n, skin.back)), turn, mirror, 0.05);
              };
              const many = passengers * 1.05;
              if (own[5] < many) [0.64, 0.79].forEach((t, i) => place(loops[0], t, i, SLIDERS[wrap(col + row + i + Math.floor(own[6] * 3), 3)], 0.92));
              if (!knotted) {
                if (own[6] < many) place(loops[1], 0.5, 5, RIDERS[wrap(col + row * 2 + Math.floor(firstRider * RIDERS.length), RIDERS.length)]);
                if (own[7] < many) [0.36, 0.6].forEach((t, i) => {
                  const [x, y] = seat(loops[2], t);
                  gull(p, x, y, 0.2, line, color(40, 0.72), i === 1, i === 0);
                });
                if (own[8] < many) place(loops[0], 0.36, 9, (c) => drawPerson(c.pen, dress(c, { child: true }), { hip: [0, -0.12], neck: [-0.02, -0.4], hands: [[-0.2, -0.66], [0.18, -0.2]], feet: [[0.24, 0], [0.2, 0.05]], face: 0, mood: 'open', arms: [-1, -1] }));
              } else for (const [x, y] of [[0.3, -1.24], [0.96, -0.16]]) if (own[7] < many) gull(p, x, y * size, 0.2, line, color(40, 0.72), x > 0.5, x < 0.5);
              // The gap in front of the head
              const kind = wrap(col * 2 + row + Math.floor(firstRider * NEIGHBOURS.length), NEIGHBOURS.length);
              if (own[9] < many + 0.15) p.at(nape[0] + 1.52, 0.1, kind === 1 ? 0.52 : 0.44, (q) => NEIGHBOURS[kind](cruise(q, 40, sea(0.6))), 0, own[9] < 0.4 && kind !== 1, 0.035);
            }, 0, face < 0);
          }
        }
        surf(pen, y, a, b, start, wide, 0.2 * waves + 0.05, sea(level), sea(level + 0.1), foam, line, pitch + 0.12);
      }
    }
    ctx.restore();
  },
};
