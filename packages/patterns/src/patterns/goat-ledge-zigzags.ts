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
  { type: 'slider', key: 'goatSize', label: 'Goat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ledges', label: 'Ledges', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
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

// ── Goats, one unit tall without the horns ─────────

interface Goat {
  coat: string;
  /** Lower legs, stripe on the back, ears */
  dark: string;
  horn: string;
  hoof: string;
  /** 0 is a kid, 1 has seen many winters */
  horns: number;
  patch?: string;
  bell?: string;
}

interface Stand {
  /** How the ground falls to the right */
  slope: number;
  /** Turn of the neck: 0 looks ahead, 1 reaches the ground, -0.5 looks at the sky */
  neck?: number;
  asleep?: boolean;
  mouth?: 'smile' | 'open' | 'tongue';
  /** Feet that do not stand on the slope, from the back to the front */
  feet?: readonly Dot[];
  tilt?: number;
  /** Held in the mouth; the pen stands at the lips */
  bite?: (pen: Pen) => void;
  /** On the head; the pen stands between the horns */
  hat?: (pen: Pen) => void;
}

function drawGoat(pen: Pen, { coat, dark, horn, hoof, horns, patch, bell }: Goat, stand: Stand) {
  const { look } = pen;
  const { slope, neck = 0, asleep = false, mouth = 'smile', feet, bite, hat } = stand;
  const tilt = stand.tilt ?? Math.atan(slope) * 0.72;
  const kid = horns < 0.15;
  const body = (x: number, y: number): Dot => [x * Math.cos(tilt) - (y + 0.5) * Math.sin(tilt), -0.5 + x * Math.sin(tilt) + (y + 0.5) * Math.cos(tilt)];
  const ground = feet ?? [-0.33, -0.2, 0.17, 0.3].map((x): Dot => [x, slope * x]);
  const hips = [body(-0.27, -0.46), body(-0.2, -0.44), body(0.17, -0.44), body(0.23, -0.46)];
  const leg = (i: number, tone: string) => {
    const [from, to] = [hips[i], ground[i]];
    const knee = between(from, to, 0.52);
    const bend = i < 2 ? -0.045 : 0.015;
    pen.limb(tone, [from, [knee[0] + bend, knee[1]], [to[0], to[1] - 0.05]], [i < 2 ? 0.095 : 0.075, 0.048, 0.034]);
    pen.limb(dark, [[(knee[0] + bend + to[0]) / 2, (knee[1] + to[1] - 0.05) / 2], [to[0], to[1] - 0.05]], [0.038, 0.034], 0);
    pen.poly(hoof, [[to[0] - 0.038, to[1] - 0.075], [to[0] + 0.036, to[1] - 0.075], [to[0] + 0.056, to[1] + 0.008], [to[0] - 0.046, to[1] + 0.008]]);
  };
  const far = deep(look, coat, look.night ? 0.22 : 0.18);
  leg(0, far);
  leg(3, far);
  pen.limb(coat, [body(-0.34, -0.62), body(-0.43, -0.74), body(-0.5, -0.73)], [0.045, 0.04, 0.015]);
  // The neck follows the head
  const throat = body(0.25, -0.6);
  const angle = tilt * 0.6 + neck * 1.65 - 0.92;
  const long = kid ? 0.25 : 0.34;
  const crown: Dot = [throat[0] + Math.cos(angle) * long, throat[1] + Math.sin(angle) * long];
  pen.blob(coat, [body(-0.37, -0.6), body(-0.25, -0.7), body(0, -0.67), body(0.24, -0.71), body(0.33, -0.56), body(0.26, -0.38), body(0, -0.33), body(-0.24, -0.38), body(-0.36, -0.44)]);
  if (patch) pen.blob(patch, [body(-0.2, -0.68), body(0.02, -0.66), body(0.05, -0.5), body(-0.08, -0.4), body(-0.22, -0.5)], 0);
  pen.curve(dark, 0.034, [body(-0.33, -0.65), body(-0.22, -0.69), body(0, -0.655), body(0.2, -0.69)]);
  leg(1, coat);
  leg(2, coat);
  pen.limb(coat, [body(0.2, -0.56), between(throat, crown, 0.4), crown], [0.15, 0.105, 0.08]);
  pen.limb(coat, [body(0.17, -0.55), between(throat, crown, 0.4), crown], [0.12, 0.09, 0.07], 0);
  const nod = tilt * 0.4 + neck * 0.95 + 0.22;
  pen.at(crown[0], crown[1], kid ? 1.12 : 1, (p) => {
    const back = 0.05 + horns * 0.34;
    const curl: Dot[] = [[-0.01, -0.06], [-0.04 - horns * 0.03, -0.1 - horns * 0.17], [-0.06 - back * 0.55, -0.12 - horns * 0.25], [-0.06 - back, -0.1 - horns * 0.14]];
    const thick = 0.022 + horns * 0.03;
    p.limb(deep(look, horn, 0.25), curl.map(([x, y]): Dot => [x + 0.05, y - 0.012]), [thick, thick, thick * 0.75, 0.01]);
    p.blob(coat, [[-0.09, -0.02], [-0.03, -0.1], [0.08, -0.085], [0.27, -0.01], [0.3, 0.05], [0.25, 0.1], [0.08, 0.095], [-0.05, 0.08]]);
    if (patch) p.facet(patch, [-0.02, -0.085], [0.07, -0.075], [0.2, -0.025], [0.2, 0.0], [0.06, -0.02]);
    if (horns > 0.3) p.limb(dark, [[0.19, 0.09], [0.17, 0.16], [0.19, 0.24]], [0.04, 0.032, 0.008]);
    p.limb(horn, curl, [thick, thick, thick * 0.75, 0.01]);
    if (horns > 0.5) for (const [k, t] of [[0, 0.5], [1, 0.1], [1, 0.6]]) {
      const [x, y] = between(curl[k], curl[k + 1], t);
      p.line(deep(look, horn, 0.5), 0.014, [x - thick * 0.6, y - thick * 0.5], [x + thick * 0.6, y + thick * 0.4]);
    }
    p.limb(dark, [[-0.03, -0.02], [-0.15, 0.03]], [0.036, 0.022]);
    p.limb(light(look, coat, 0.5), [[0.22, 0.045], [0.265, 0.045]], [0.05, 0.045], 0);
    p.disc(dark, 0.29, 0.015, 0.02, 0.015);
    if (asleep) p.arc(hoof, 0.018, 0.09, -0.012, 0.026, 0.15, Math.PI - 0.15);
    else {
      p.disc(look.pale, 0.095, -0.012, 0.031, 0.028);
      p.disc(hoof, 0.104, -0.01, 0.016, 0.019);
    }
    if (mouth === 'smile') p.curve(hoof, 0.013, [[0.27, 0.07], [0.22, 0.082], [0.17, 0.066]]);
    else p.disc(hoof, 0.245, 0.075, 0.03, 0.02);
    if (mouth === 'tongue') p.limb(look.single ? look.pale : near(look, 350, 0.68), [[0.25, 0.08], [0.31, 0.12]], [0.018, 0.02], 0.01);
    if (bite) p.at(0.27, 0.07, 1, bite);
    if (hat) p.at(0.02, -0.08, 1, hat);
  }, nod);
  if (bell) {
    const collar = between(throat, crown, 0.42);
    const across = angle + Math.PI / 2;
    pen.line(deep(look, bell, 0.45), 0.04, polar(0.1, across, ...collar), polar(-0.1, across, ...collar));
    pen.at(...polar(0.12, across, ...collar), 1, (p) => {
      p.blob(bell, [[-0.03, -0.02], [-0.055, 0.075], [0.055, 0.075], [0.03, -0.02]], 0.014);
      p.disc(hoof, 0, 0.085, 0.014);
    });
  }
}

/** Curled up, two thirds of a unit long */
function sleepingGoat(pen: Pen, { coat, dark, horn, hoof, horns, patch }: Goat) {
  const { look } = pen;
  pen.blob(coat, [[-0.4, 0], [-0.42, -0.2], [-0.24, -0.35], [0.04, -0.34], [0.26, -0.24], [0.34, 0]]);
  if (patch) pen.blob(patch, [[-0.32, -0.26], [-0.16, -0.33], [0, -0.3], [-0.06, -0.14], [-0.24, -0.1]], 0);
  pen.limb(coat, [[-0.4, -0.08], [-0.5, -0.02]], [0.04, 0.015]);
  for (const x of [-0.16, 0.2]) {
    pen.limb(dark, [[x, -0.03], [x + 0.16, -0.025]], [0.036, 0.032]);
    pen.poly(hoof, [[x + 0.14, -0.06], [x + 0.21, -0.055], [x + 0.21, 0.005], [x + 0.14, 0.005]]);
  }
  pen.at(0.18, -0.25, 1, (p) => {
    const curl: Dot[] = [[-0.01, -0.06], [-0.05, -0.1 - horns * 0.16], [-0.1 - horns * 0.17, -0.12 - horns * 0.2], [-0.12 - horns * 0.32, -0.06 - horns * 0.08]];
    const thick = 0.022 + horns * 0.03;
    p.blob(coat, [[-0.1, 0.02], [-0.05, -0.1], [0.08, -0.09], [0.27, 0], [0.3, 0.06], [0.24, 0.11], [0.06, 0.12], [-0.06, 0.1]]);
    p.limb(horn, curl, [thick, thick, thick * 0.75, 0.01]);
    p.limb(dark, [[-0.02, -0.01], [-0.13, 0.05]], [0.036, 0.022]);
    p.limb(light(look, coat, 0.5), [[0.22, 0.05], [0.26, 0.055]], [0.048, 0.044], 0);
    p.disc(dark, 0.29, 0.025, 0.02, 0.015);
    p.arc(hoof, 0.018, 0.09, -0.01, 0.028, 0.15, Math.PI - 0.15);
    p.curve(hoof, 0.013, [[0.27, 0.08], [0.22, 0.09], [0.17, 0.074]]);
  }, 0.5);
}

// ── People with too much equipment ─────────

interface Wall {
  pen: Pen;
  look: Look;
  line: string;
  sky: string;
  tones: readonly string[];
  color: (hue: number, level: number) => string;
  own: Rand;
  goat: (roll: number, horns: number) => Goat;
  slope: number;
  /** From the feet to the ledge above */
  drop: number;
}

const climberOf = ({ look, sky, tones, own, color }: Wall, change: Partial<Wear> = {}): Wear => {
  const wear = wearOf(look, own, sky, tones);
  const helmet = pick([color(46, 0.76), color(4, 0.54), color(180, 0.6)], own());
  return { ...wear, sleeve: 0.95, legs: 'trousers', hat: 'helmet', hatColor: helmet, build: Math.max(1.1, wear.build), ...change };
};

/** Mat, kettle, pan, rope, and a teddy for the evening */
const pack = ({ look, color, line }: Wall) => (p: Pen) => {
  p.box(color(215, 0.42), -0.34, -0.18, 0.28, 0.5, 0.06);
  p.box(color(46, 0.76), -0.31, 0.06, 0.2, 0.17, 0.02);
  p.ball(color(320, 0.56), -0.2, -0.23, 0.17, 0.075);
  p.arc(deep(look, color(320, 0.56), 0.4), 0.02, -0.2, -0.23, 0.035, 0, TAU);
  p.line(line, 0.02, [-0.34, 0.02], [-0.42, 0.1]);
  p.ball(lerpColor(line, look.pale, 0.45), -0.44, 0.17, 0.08, 0.07);
  p.ball(color(30, 0.62), -0.12, -0.36, 0.06, 0.06);
  for (const x of [-0.17, -0.07]) p.ball(color(30, 0.62), x, -0.41, 0.025);
  p.disc(line, -0.1, -0.365, 0.011);
};

const belt = ({ tones, line }: Wall) => (p: Pen) => {
  p.line(line, 0.03, [-0.1, 0.29], [0.1, 0.29]);
  [-0.08, -0.02, 0.04, 0.09].forEach((x, i) => p.arc(tones[i % tones.length], 0.018, x, 0.35, 0.03, 0, TAU));
};

type Folk = (wall: Wall) => void;

const CLIMBERS: readonly Folk[] = [
  (w) => { // Hangs, and enjoys it less than it looks
    const { pen, color, drop } = w;
    pen.at(0.1, -0.12, 0.82, (p) => {
      p.line(color(4, 0.54), 0.03, [0.2, -drop / 0.82], [0.2, -0.5]);
      drawPerson(p, climberOf(w), { hip: [0.02, -0.36], neck: [-0.12, -0.64], hands: [[0.2, -0.86], [0.2, -0.68]], feet: [[0.4, -0.3], [0.38, -0.14]], legs: [-1, -1], mood: 'open' }, { back: pack(w), chest: belt(w) });
      p.line(color(4, 0.54), 0.03, [0.2, -0.5], [0.03, -0.38], [0.06, 0.1]);
    }, 0, false, 0.034);
  },
  (w) => { // Everything one could need, and it is only Tuesday
    const { pen, slope, color } = w;
    pen.at(0, 0, 0.88, (p) => drawPerson(p, climberOf(w), { hip: [-0.04, -0.44], neck: [0.1, -0.72], hands: [[0.26, -0.5], [0.34, -0.56]], feet: [[-0.16, -slope * 0.16], [0.14, slope * 0.14]], mood: 'puff' }, { back: (q) => q.at(0, 0, 1.25, pack(w)), chest: belt(w), held: [null, (q) => { q.line(color(28, 0.44), 0.03, [0, -0.06], [0.04, 0.52]); q.line(w.line, 0.03, [-0.08, -0.07], [0.1, -0.05]); }] }), 0, false, 0.034);
  },
  (w) => { // Tea on the hanging bed
    const { pen, look, color, line, drop } = w;
    pen.at(0, -0.2, 0.8, (p) => {
      for (const x of [-0.46, 0.46]) p.line(line, 0.022, [x, 0], [0, -1.24]);
      p.line(line, 0.022, [0, -1.24], [0, -(drop - 0.2) / 0.8]);
      drawPerson(p, climberOf(w), { hip: [-0.18, -0.08], neck: [-0.2, -0.4], hands: [[-0.02, -0.3], [0.02, -0.42]], feet: [[0.24, -0.04], [0.28, -0.04]], mood: 'smile' }, { held: [null, (q) => { q.box(look.pale, -0.02, -0.07, 0.09, 0.09, 0.015); for (const k of [0, 1]) q.curve(withAlpha(look.pale, 0.95), 0.014, [[k * 0.04, -0.1], [k * 0.04 + 0.02, -0.15], [k * 0.04, -0.2]]); }] });
      p.blob(color(320, 0.56), [[-0.3, -0.02], [-0.22, -0.16], [0.2, -0.14], [0.38, -0.1], [0.38, 0]]);
      p.box(color(46, 0.76), -0.5, -0.03, 1, 0.075, 0.02);
      p.ball(color(180, 0.5), 0.4, -0.1, 0.05, 0.06);
    }, 0, false, 0.034);
  },
  (w) => { // The map says that this is a car park; the goat says that maps are delicious
    const { pen, look, color, slope, goat, own } = w;
    pen.at(-0.24, -slope * 0.24, 0.8, (p) => drawPerson(p, climberOf(w), { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.1, -0.66], [0.2, -0.68]], feet: [[-0.1, -slope * 0.1], [0.12, slope * 0.12]], face: 1, mood: 'open' }, { back: pack(w) }), 0, false, 0.034);
    pen.poly(color(46, 0.86), [[-0.3, -0.62], [-0.18, -0.59], [-0.06, -0.62], [0.06, -0.58], [0.05, -0.41], [-0.06, -0.45], [-0.18, -0.42], [-0.3, -0.45]]);
    pen.curve(color(4, 0.54), 0.018, [[-0.26, -0.49], [-0.18, -0.55], [-0.08, -0.49], [0, -0.54]]);
    pen.at(0.38, slope * 0.38, 0.66, (p) => drawGoat(p, goat(own(), 0.45), { slope: -slope, neck: 0.12, mouth: 'open' }), 0, true, 0.036);
    pen.facet(look.pale, [0.03, -0.55], [0.06, -0.58], [0.06, -0.5]);
  },
  (w) => { // Halfway over the edge
    const { pen, color, drop } = w;
    pen.at(-0.1, -0.05, 0.82, (p) => {
      p.line(color(46, 0.76), 0.03, [0.28, -drop / 0.82], [0.28, -0.6], [0.02, -0.4]);
      drawPerson(p, climberOf(w), { hip: [0, -0.4], neck: [0.06, -0.7], hands: [[0.24, -1.02], [0.3, -0.86]], feet: [[-0.2, -0.12], [0.24, -0.16]], legs: [1, -1], mood: 'laugh' }, { back: pack(w), chest: belt(w) });
    }, 0, false, 0.034);
  },
];

// ── What goats do on a slope, all looking uphill or down ─────────

type Deed = (wall: Wall) => void;

const flower = ({ color }: Wall, hue: number) => (p: Pen) => {
  p.curve(color(130, 0.46), 0.018, [[-0.1, -0.04], [0, 0], [0.08, 0], [0.14, -0.04]]);
  for (let i = 0; i < 5; i++) p.disc(color(hue, 0.62), ...polar(0.036, (i / 5) * TAU, 0.16, -0.06), 0.028);
  p.disc(color(48, 0.84), 0.16, -0.06, 0.02);
};

const GRAZERS: readonly Deed[] = [
  (w) => drawGoat(w.pen, { ...w.goat(w.own(), 0.9), bell: w.color(46, 0.76) }, { slope: w.slope, bite: flower(w, 340) }),
  (w) => { // A salty stone is a holiday
    const { pen, look, color, slope } = w;
    drawGoat(pen, w.goat(w.own(), 0.6), { slope, neck: 0.5, mouth: 'tongue' });
    pen.at(0.74, slope * 0.74, 1, (p) => {
      const stone = lerpColor(color(330, 0.8), look.pale, 0.35);
      p.blob(stone, [[-0.13, 0.02], [-0.14, -0.19], [-0.02, -0.29], [0.12, -0.2], [0.14, 0.03]]);
      p.facet(deep(look, stone, 0.16), [0, -0.27], [0.11, -0.19], [0.13, 0.02], [0.03, 0.01]);
    });
  },
  (w) => { // A kid practises on its mother
    const { pen, slope } = w;
    const mother = w.goat(w.own(), 0.4);
    drawGoat(pen, { ...mother, bell: w.color(46, 0.76) }, { slope, neck: 0.05, asleep: true });
    const lean = Math.atan(slope) * 0.72;
    pen.at(-0.04 + 0.2 * Math.sin(lean), -0.685, 0.52, (p) => drawGoat(p, w.goat(w.own(), 0.05), { slope: Math.tan(lean), feet: [[-0.2, 0], [-0.12, 0.01], [0.1, 0], [0.18, 0]], tilt: lean * 0.3, mouth: 'open' }), 0, false, 0.055);
  },
  (w) => { // Something funny is going on down there
    drawGoat(w.pen, w.goat(w.own(), 0.75), { slope: w.slope, neck: 0.72, mouth: 'open' });
  },
  (w) => { // Two of them, in step
    const { pen, slope } = w;
    pen.at(0.18, slope * 0.18, 1, (p) => drawGoat(p, w.goat(w.own(), 0.5), { slope, neck: -0.12 }));
    pen.at(-0.46, -slope * 0.46, 0.56, (p) => drawGoat(p, w.goat(w.own(), 0.06), { slope, neck: -0.2, mouth: 'open' }), 0, false, 0.052);
  },
  (w) => { // Over and across
    const { pen, slope, look } = w;
    for (const [x, r] of [[-0.44, 0.05], [-0.35, 0.035], [-0.5, 0.03]]) pen.disc(withAlpha(look.pale, 0.9), x, x * slope - 0.03, r * 1.4, r);
    pen.at(0.06, -0.2, 1, (p) => drawGoat(p, w.goat(w.own(), 0.7), { slope: -0.3, feet: [[-0.62, -0.2], [-0.54, -0.1], [0.44, -0.42], [0.54, -0.5]], tilt: -0.32, neck: 0.02, mouth: 'open' }));
  },
  (w) => { // Found a helmet; keeps it
    drawGoat(w.pen, { ...w.goat(w.own(), 0.3), bell: w.color(180, 0.6) }, { slope: w.slope, neck: -0.05, hat: (p) => {
      p.form(w.color(4, 0.54), (c) => { c.arc(0.02, 0.01, 0.12, Math.PI, TAU); c.closePath(); });
      p.line(w.look.pale, 0.02, [0.02, -0.1], [0.02, 0]);
      p.line(w.line, 0.016, [0.1, 0.02], [0.1, 0.16]);
    } });
  },
  (w) => { // The rope tastes of adventure
    const { pen, slope, color, drop } = w;
    const rope = color(4, 0.54);
    pen.curve(rope, 0.034, [[0.72, -drop], [0.74, -drop * 0.72], [0.68, -1.02], [0.5, -0.84]]);
    drawGoat(pen, w.goat(w.own(), 0.55), { slope, neck: 0, bite: (p) => { p.curve(rope, 0.034, [[-0.05, 0], [0.04, 0.02], [0.1, 0.12], [0.05, 0.22], [0.12, 0.3]]); p.ball(rope, 0.12, 0.31, 0.028); } });
  },
];

/** On the points, where nothing should stand */
const BALANCERS: readonly Deed[] = [
  (w) => sleepingGoat(w.pen, w.goat(w.own(), 0.65)),
  (w) => drawGoat(w.pen, { ...w.goat(w.own(), 1), bell: w.color(46, 0.76) }, { slope: 0, neck: -0.15, feet: [[-0.09, 0.03], [-0.03, 0], [0.05, 0], [0.11, 0.04]] }),
  (w) => { drawGoat(w.pen, w.goat(w.own(), 0.35), { slope: 0, neck: -0.3, mouth: 'open', feet: [[-0.1, 0.03], [-0.03, 0], [0.04, 0], [0.34, -0.3]], tilt: -0.12 }); },
  (w) => { sleepingGoat(w.pen, w.goat(w.own(), 0.4)); w.pen.at(-0.14, -0.32, 0.5, (p) => sleepingGoat(p, w.goat(w.own(), 0.05)), 0, true, 0.056); },
];

// scheme-mode: semantic — bg tints the air, foregrounds give rock, coats and ropes
export const goatLedgeZigzags: PatternGenerator = {
  name: 'goat-ledge-zigzags',
  displayName: 'Goat Ledge Zigzags',
  description:
    'Mountain goats live on ledges where nothing should stand: they zigzag up the cliff, sleep on a point, lick a stone, wear a bell and a flower, look down on two climbers with much equipment, and a kid practises on its mother.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const goatSize = getParam(options, paramDefs, 'goatSize');
    const ledges = getParam(options, paramDefs, 'ledges');
    const climbers = getParam(options, paramDefs, 'climbers');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 74);
    const [slideX, slideY, firstDeed, firstPoint, firstClimber, stepRoll] = rolls(forkRand(rand), 6);
    const bendAt = forkPlaces(rand);
    const slotAt = forkPlaces(rand);
    const farAt = forkPlaces(rand);

    const line = night ? lerpColor(bg, single ? brights[0] : near(look, 230, 0.2), 0.25) : lerpColor(ink, single ? brights[0] : near(look, 20, 0.2), 0.2);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const tones = single ? [0.16, 0.5, 0.92].map((level) => toned(look, brights[0], level)) : [color(4, 0.5), color(46, 0.78), color(290, 0.46), color(180, 0.42), color(24, 0.6)];
    const sky = single ? toned(look, brights[0], night ? 0.22 : 0.84) : lerpColor(vivid(look, 206, night ? 30 : 80), bg, 0.08);
    const farTones = [0.14, 0.3].map((t) => lerpColor(sky, single ? toned(look, brights[0], night ? 0.45 : 0.5) : vivid(look, 215, night ? 50 : 56), t * 1.2));
    const cloud = lerpColor(pale, sky, night ? 0.2 : 0.02);
    const meadow = lerpColor(sky, color(150, night ? 0.5 : 0.56), 0.5);
    const roof = lerpColor(sky, color(8, 0.5), 0.62);
    // Folded like paper: one side in the light, one in the shade
    const [lit, shade] = (single ? [0.46, 0.3] : [0.46, 0.33]).map((level) => (single ? toned(look, brights[0], level * (night ? 1.05 : 1)) : color(16, level)));
    const top = single ? toned(look, brights[0], night ? 0.74 : 0.95) : lerpColor(color(40, 0.82), pale, 0.45);
    const coats: readonly Goat[] = [
      { coat: pale, dark: single ? toned(look, brights[0], 0.4) : color(30, 0.5) },
      { coat: color(28, 0.52), dark: color(20, 0.24), patch: undefined },
      { coat: lerpColor(pale, single ? brights[0] : color(230, 0.4), 0.34), dark: color(230, 0.3) },
      { coat: pale, dark: color(20, 0.26), patch: color(20, 0.28) },
      { coat: color(38, 0.7), dark: color(24, 0.4), patch: undefined },
      { coat: color(24, 0.34), dark: color(20, 0.2), patch: pale },
    ].map((coat) => ({ ...coat, horn: lerpColor(color(40, 0.58), pale, 0.15), hoof: night ? lerpColor(bg, ink, 0.04) : ink, horns: 0.6 }));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [bend, rise, pitch, thick] = [1.08 / ledges, 0.24, 1.12, 0.3];
    const [offX, offY] = [slideX * 2 * bend, slideY * pitch];
    // Even corners are up, odd ones down
    const corner = (row: number, k: number): Dot => {
      const [a, b] = rolls(bendAt(row, k), 2);
      return [offX + (k + (a - 0.5) * 0.24) * bend, offY + row * pitch + (wrap(k, 2) ? 1 : -1) * rise + (b - 0.5) * 0.1];
    };
    const teeth = (row: number, k: number) => rolls(bendAt(row, k, 1), 8);
    const edge = (row: number, x: number): [y: number, slope: number] => {
      const k = Math.floor((x - offX) / bend);
      for (const n of [k - 1, k, k + 1]) {
        const [a, b] = [corner(row, n), corner(row, n + 1)];
        if (x >= a[0] && x < b[0]) return [mix(a[1], b[1], (x - a[0]) / (b[0] - a[0])), (b[1] - a[1]) / (b[0] - a[0])];
      }
      return [offY + row * pitch, 0];
    };
    const [firstRow, lastRow] = [Math.floor((-halfY - offY - 0.7) / pitch), Math.ceil((halfY - offY + 1.2) / pitch)];
    const [firstK, lastK] = [Math.floor((-halfX - offX) / bend) - 1, Math.ceil((halfX - offX) / bend) + 1];

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Far below: other mountains, a river, clouds
    for (let row = firstRow; row <= lastRow; row++) {
      const base = offY + row * pitch;
      for (const [layer, tone] of farTones.entries()) {
        const step = 0.62 + layer * 0.16;
        const peaks: Dot[] = [];
        for (let i = Math.floor((-halfX - offX) / step) - 1; i <= Math.ceil((halfX - offX) / step) + 1; i++) {
          const [a, b, c] = rolls(farAt(row, i, layer), 3);
          const x = offX + (i + a * 0.3) * step;
          peaks.push([x, base - 0.42 + layer * 0.2 - b * 0.26], [x + step * (0.4 + c * 0.2), base - 0.1 + layer * 0.16]);
        }
        // The foot of every range is lost in the haze
        const haze = ctx.createLinearGradient(0, base - 0.45 + layer * 0.2, 0, base + 0.3 + layer * 0.12);
        haze.addColorStop(0, tone);
        haze.addColorStop(0.35, tone);
        haze.addColorStop(1, withAlpha(tone, 0));
        pen.facet(haze, [peaks[0][0], base + 0.45], ...peaks, [peaks[peaks.length - 1][0], base + 0.45]);
        if (layer === 0) for (let i = 0; i < peaks.length; i += 2) pen.facet(cloud, peaks[i], between(peaks[i], peaks[i + 1], 0.4), [peaks[i][0] + 0.02, peaks[i][1] + 0.08], [peaks[i][0] - 0.08, peaks[i][1] + 0.1]);
      }
      for (let i = Math.floor((-halfX - offX) / 2.6) - 1; i <= Math.ceil((halfX - offX) / 2.6) + 1; i++) {
        const [a, b, c] = rolls(farAt(row, i, 4), 3);
        pen.at(offX + (i + a) * 2.6, base + 0.08 + b * 0.1, 0.8 + c * 0.3, (p) => { // The village where the goats belong, officially
          p.blob(meadow, [[-0.42, 0.1], [-0.24, 0.0], [0.05, -0.05], [0.3, 0.01], [0.45, 0.1], [0, 0.14]], 0);
          p.curve(cloud, 0.03, [[-0.2, 0.12], [-0.05, 0.07], [0.06, 0.09], [0.24, 0.05]]);
          for (const [x, y, h] of [[-0.16, 0.0, 0.05], [0.02, -0.02, 0.06], [0.14, 0.0, 0.05]]) {
            p.flat(cloud, x - 0.035, y - h, 0.07, h + 0.02);
            p.facet(roof, [x - 0.05, y - h], [x, y - h - 0.05], [x + 0.05, y - h]);
          }
          p.flat(cloud, 0.06, -0.14, 0.035, 0.12);
          p.facet(roof, [0.05, -0.13], [0.0775, -0.22], [0.105, -0.13]);
        });
      }
      for (let i = Math.floor((-halfX - offX) / 1.5) - 1; i <= Math.ceil((halfX - offX) / 1.5) + 1; i++) {
        const [a, b, c, d] = rolls(farAt(row, i, 3), 4);
        if (d < 0.25) continue;
        const [x, y, s] = [offX + (i + a) * 1.5, base - 0.12 + b * 0.25, 0.75 + c * 0.6];
        for (const [dx, dy, r] of [[-0.24, 0, 0.09], [-0.1, -0.06, 0.13], [0.08, -0.04, 0.12], [0.24, 0.01, 0.08]]) pen.disc(cloud, x + dx * s, y + dy * s, r * s * 1.15, r * s);
        pen.flat(cloud, x - 0.33 * s, y - 0.02 * s, 0.65 * s, 0.11 * s, 0.05 * s);
      }
    }

    const stride = pick([1, 3, 5], stepRoll);
    for (let row = firstRow; row <= lastRow; row++) {
      const count = lastK - firstK + 1;
      const spots = Array.from({ length: count + 1 }, (_, i) => corner(row, firstK + i));
      // Faces
      for (let i = 0; i < count; i++) {
        const [a, b] = [spots[i], spots[i + 1]];
        const [r1, r2, r3, r4, r5, r6, r7, r8] = teeth(row, firstK + i);
        const [e1] = teeth(row, firstK + i + 1);
        const up = b[1] < a[1];
        const [main, other] = up ? [lit, shade] : [shade, lit];
        const at = (t: number, dy: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + dy];
        const low = [at(1, thick + 0.12 * e1), at(0.84, thick * 0.92), at(0.7, thick + 0.1 + r2 * 0.16), at(0.5, thick * 0.86 + r3 * 0.06), at(0.33, thick + 0.06 + r4 * 0.18), at(0.17, thick * 0.9), at(0, thick + 0.12 * r1)];
        pen.poly(main, [a, b, ...low], 0.018);
        // Facets and layers
        const soft = lerpColor(main, other, 0.4);
        const bright = light(look, main, 0.16);
        pen.facet(soft, at(0.1 + r5 * 0.2, 0.1), at(0.33, thick + 0.06 + r4 * 0.18), at(0.5, thick * 0.86 + r3 * 0.06), at(0.42 + r6 * 0.1, 0.14));
        pen.facet(soft, at(0.62 + r7 * 0.1, 0.08), at(0.7, thick + 0.1 + r2 * 0.16), at(0.84, thick * 0.92), at(0.9, 0.12));
        pen.facet(bright, at(0, 0.012), at(1, 0.012), at(1, 0.075), at(0.7, 0.055 + r8 * 0.03), at(0.45, 0.09), at(0.2, 0.05), at(0, 0.085));
        for (const [t, dy, w] of [[0.12 + r3 * 0.1, 0.17, 0.16], [0.52 + r8 * 0.15, 0.2, 0.2]]) pen.line(deep(look, main, 0.35), 0.014, at(t, dy), at(t + w * 0.5, dy + 0.015), at(t + w, dy));
      }
      // The top, wide enough for a hoof
      const lip = 0.085;
      pen.poly(top, [...spots, ...spots.map(([x, y]): Dot => [x, y - lip]).reverse()], 0.016);
      for (let i = 0; i < count; i++) pen.facet(light(look, top, 0.4), [spots[i][0], spots[i][1] - lip], [spots[i + 1][0], spots[i + 1][1] - lip], [spots[i + 1][0], spots[i + 1][1] - lip * 0.62], [spots[i][0], spots[i][1] - lip * 0.62]);
      // Grass and flowers hold on as well
      const green = single ? toned(look, brights[0], night ? 0.62 : 0.36) : lerpColor(vivid(look, 135, night ? 52 : 46), color(60, 0.55), 0.2);
      for (let i = 0; i < count; i++) for (const n of [0, 1, 2]) {
        const [t, high, hue, there] = rolls(slotAt(row, firstK + i, 10 + n), 4);
        if (there < 0.3) continue;
        const [x, y] = between(spots[i], spots[i + 1], 0.06 + t * 0.88);
        for (const s of [-1, 0, 1, 2]) pen.line(green, 0.02, [x + s * 0.018, y + 0.012], [x + s * 0.042, y - 0.05 - high * 0.05 + Math.abs(s - 0.5) * 0.018]);
        for (const s of [0, 1, 2]) pen.disc(green, x + s * 0.026 - 0.02, y + 0.03 + (s % 2) * 0.03, 0.022, 0.03);
        if (n < 2) {
          const [fx, fy] = [x + 0.03, y - 0.09 - high * 0.05];
          for (let k = 0; k < 5; k++) pen.disc(pick([color(340, 0.62), cloud, color(46, 0.78), color(270, 0.56)], hue), ...polar(0.02, (k / 5) * TAU, fx, fy), 0.015);
          pen.disc(color(48, 0.84), fx, fy, 0.011);
        }
      }

      // Everybody at home
      const size = 0.53 * goatSize;
      for (let i = 0; i < count; i++) {
        const k = firstK + i;
        const [here, side, place, who, look2] = rolls(slotAt(row, k), 5);
        const [a, b] = [spots[i], spots[i + 1]];
        const t = 0.5 + (place - 0.5) * 0.12;
        const [x, y] = between(a, b, t);
        if (Math.abs(x) > halfX + 1) continue;
        const slope = (b[1] - a[1]) / (b[0] - a[0]);
        const mirror = side < 0.5;
        const [above] = edge(row - 1, x);
        const wall = (p: Pen, tilt: number, scale: number): Wall => ({ pen: p, look, line, sky, tones, color, own: slotAt(row, k, 2), goat: (roll, horns) => ({ ...pick(coats, roll), horns }), slope: tilt, drop: (y - above - thick * 0.4) / scale });
        const climb = who < climbers * 0.42;
        // The one on the point
        if (wrap(k, 2) === 0 && here < 0.62) {
          const n = wrap(row * 2 + k / 2 + Math.floor(firstPoint * BALANCERS.length), BALANCERS.length);
          pen.at(a[0], a[1] - lip * 0.45, size * 0.94, (p) => BALANCERS[n]({ ...wall(p, 0, size), own: slotAt(row, k, 3) }), 0, look2 < 0.5, 0.028);
        }
        if (climb) {
          const n = wrap(row * 2 + k + Math.floor(firstClimber * CLIMBERS.length), CLIMBERS.length);
          const scale = 0.62;
          pen.at(x, y - lip * 0.4, scale, (p) => CLIMBERS[n](wall(p, mirror ? -slope : slope, scale)), 0, mirror, 0.024);
        } else if (here < 0.9 || climbers < 0.3) {
          const n = wrap((row * 3 + k) * stride + Math.floor(firstDeed * GRAZERS.length), GRAZERS.length);
          pen.at(x, y - lip * 0.42, size, (p) => GRAZERS[n](wall(p, mirror ? -slope : slope, size)), 0, mirror, 0.028);
        }
      }
    }
    ctx.restore();
  },
};
