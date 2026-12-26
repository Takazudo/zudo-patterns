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
  { type: 'slider', key: 'caveSize', label: 'Cave Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'passages', label: 'Passages', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'explorers', label: 'Explorers', min: 0.1, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── What the explorers have with them ─────────

interface Deep {
  pen: Pen;
  look: Look;
  line: string;
  /** Colour of the wall behind everybody */
  wall: string;
  rock: string;
  water: string;
  glow: string;
  tones: readonly string[];
  color: (hue: number, level: number) => string;
  own: Rand;
  /** From the feet to the roof, in heights of a person */
  roof: number;
}

const gear = ({ look, wall, tones, own, color }: Deep, change: Partial<Wear> = {}): Wear => {
  const wear = wearOf(look, own, wall, tones);
  return { ...wear, sleeve: 0.95, legs: 'trousers', low: wear.top, cloth: 0, hat: 'helmet', hatColor: pick([color(46, 0.78), color(4, 0.54), look.pale], own()), build: Math.max(1.12, wear.build), ...change };
};

/** The light from the forehead goes where the nose points */
const beam = ({ pen, glow }: Deep, x: number, y: number, to: number, long = 0.9, wide = 0.26) => pen.at(x, y, 1, (p) => {
  p.form(withAlpha(glow, 0.34), (c) => { c.moveTo(0, 0); c.lineTo(long, -long * wide); c.quadraticCurveTo(long * 1.16, 0, long, long * wide); c.closePath(); }, 0);
  p.form(withAlpha(glow, 0.4), (c) => { c.moveTo(0, 0); c.lineTo(long * 0.7, -long * wide * 0.42); c.quadraticCurveTo(long * 0.78, 0, long * 0.7, long * wide * 0.42); c.closePath(); }, 0);
}, to);

const lampOn = ({ glow, line }: Deep) => (p: Pen) => {
  p.ball(glow, 0.86, -0.42, 0.24, 0.26, 0, 0.1);
  p.disc(line, 0.62, -0.42, 0.09, 0.2);
};

const lampFront = ({ glow }: Deep) => (p: Pen) => p.ball(glow, 0, -0.62, 0.25, 0.25, 0, 0.1);

/** Belt, rope over the shoulder */
const harness = ({ look, tones }: Deep) => (p: Pen) => {
  p.line(look.pale, 0.034, [-0.08, 0.02], [0.09, 0.26]);
  p.line(tones[1], 0.034, [0.08, 0.02], [-0.09, 0.26]);
  p.line(look.pale, 0.022, [-0.1, 0.3], [0.1, 0.3]);
};

/** A complete explorer, looking to the right unless the pose says otherwise */
function explorer(deep: Deep, x: number, y: number, pose: Partial<Pose> = {}, extra: Extras = {}, change: Partial<Wear> = {}, lamp: number | null = -0.05) {
  const { pen } = deep;
  const full: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.15, -0.46], [0.16, -0.46]], feet: [[-0.07, 0], [0.08, 0]], mood: 'smile', ...pose };
  const face = full.face ?? 1;
  pen.at(x, y, 1, (p) => {
    if (lamp !== null && face !== 0) beam({ ...deep, pen: p }, full.neck[0] + face * 0.13, full.neck[1] - 0.17, face > 0 ? lamp : Math.PI - lamp);
    drawPerson(p, gear(deep, change), full, { chest: harness(deep), head: face === 0 ? lampFront(deep) : lampOn(deep), ...extra });
  });
}

const CRAWL: Partial<Pose> = { hip: [-0.18, -0.32], neck: [0.16, -0.42], hands: [[0.24, 0], [0.34, 0]], feet: [[-0.5, -0.03], [-0.44, 0]], legs: [1, 1], mood: 'puff' };

/** Up to the knees in the lake */
function wader(deep: Deep, x: number, pose: Partial<Pose>, change: Partial<Wear> = {}, lamp: number | null = -0.05) {
  deep.pen.clip((c) => c.rect(x - 1.4, -2.4, 2.8, 2.42), () => explorer(deep, x, 0.25, pose, {}, change, lamp));
  deep.pen.line(lerpColor(deep.water, deep.look.pale, 0.55), 0.03, [x - 0.24, 0.02], [x + 0.24, 0.02]);
}

type Scene = (deep: Deep, s: number) => void;

/** Three units of a person wide; the lake is at zero, the bank on the left */
const HALLS: readonly Scene[] = [
  (d) => { // By boat, to see where it goes
    const { pen, color, look, line, glow } = d;
    explorer(d, -1.15, -0.14, { hands: [[-0.15, -0.46], [0.18, -1.02]], face: 1, mood: 'open' });
    pen.at(0.35, 0.02, 1, (p) => {
      explorer({ ...d, pen: p }, 0.38, -0.1, { hip: [0, -0.1], neck: [0.04, -0.42], hands: [[0.18, -0.2], [0.22, -0.18]], feet: [[-0.2, 0.02], [-0.16, 0.02]], legs: [-1, -1] });
      explorer({ ...d, pen: p }, -0.3, -0.1, { hip: [0, -0.1], neck: [-0.05, -0.42], hands: [[0.16, -0.26], [0.22, -0.3]], feet: [[0.24, 0.02], [0.28, 0.02]], mood: 'puff' }, {}, {}, null);
      p.line(color(30, 0.6), 0.04, [-0.12, -0.44], [0.26, 0.22]);
      p.poly(color(4, 0.5), [[-0.76, -0.24], [-0.54, 0.1], [0.56, 0.1], [0.8, -0.26], [0.5, -0.14], [-0.5, -0.14]]);
      p.line(look.pale, 0.03, [-0.56, -0.03], [0.58, -0.03]);
      p.line(line, 0.024, [0.72, -0.2], [0.72, -0.52]);
      p.disc(withAlpha(glow, 0.45), 0.72, -0.58, 0.2);
      p.ball(glow, 0.72, -0.58, 0.06, 0.075);
    });
  },
  (d) => { // Down the rope; the other one gives advice
    const { pen, color, roof } = d;
    explorer(d, -1.05, -0.14, { hands: [[-0.15, -0.46], [0.3, -0.84]], mood: 'open' }, {}, {}, -0.35);
    pen.line(color(46, 0.8), 0.034, [0.42, -roof], [0.42, -0.2]);
    explorer(d, 0.34, -0.42, { hip: [-0.04, -0.4], neck: [-0.16, -0.68], hands: [[0.08, -0.92], [0.08, -0.62]], feet: [[0.26, -0.3], [0.22, -0.12]], legs: [-1, -1], mood: 'puff' }, {}, {}, 0.5);
    pen.curve(color(46, 0.8), 0.034, [[0.42, -0.3], [0.44, -0.04], [0.6, 0.02], [0.7, -0.03]]);
  },
  (d) => { // Who carries a piano down here? And who tunes it?
    const { pen, color, look, line, tones } = d;
    const black = look.night ? color(270, 0.36) : line;
    pen.blob(black, [[-0.52, -0.94], [-0.2, -1.32], [0.1, -1.4], [0.24, -1.2], [0.14, -0.9]]);
    pen.line(line, 0.024, [-0.06, -0.8], [0, -1.24]);
    pen.box(black, -0.72, -0.86, 0.92, 0.22, 0.06);
    pen.flat(look.pale, -0.78, -0.76, 0.14, 0.05, 0.01);
    for (const x of [-0.6, 0.08]) pen.limb(black, [[x, -0.64], [x, -0.16]], [0.045, 0.028]);
    pen.box(tones[0], -1.24, -0.46, 0.34, 0.07, 0.02);
    for (const x of [-1.18, -0.96]) pen.line(line, 0.03, [x, -0.4], [x, -0.15]);
    explorer(d, -1.06, -0.14, { hip: [0, -0.34], neck: [0.04, -0.66], hands: [[0.32, -0.58], [0.36, -0.62]], feet: [[0.26, 0], [0.3, 0]], mood: 'shut' });
    wader(d, 0.72, { hands: [[-0.28, -0.98], [0.28, -0.98]], arms: [-1, 1], face: 0, mood: 'laugh' });
    const music = look.single ? look.pale : light(look, color(46, 0.8), 0.2);
    for (const [x, y] of [[-0.6, -1.12], [0.42, -1.34], [-0.84, -1.3]]) { pen.disc(music, x, y, 0.045, 0.034, -0.3); pen.line(music, 0.02, [x + 0.04, y], [x + 0.04, y - 0.16], [x + 0.1, y - 0.11]); }
  },
  (d) => { // Old drawings. One of them wears a helmet
    const { pen, color, look, wall } = d;
    const ochre = look.single ? deep(look, wall, look.night ? -0.4 : 0.6) : color(14, look.night ? 0.62 : 0.4);
    pen.at(0.38, -0.78, 1.06, (p) => {
      p.blob(ochre, [[-0.4, 0.06], [-0.44, -0.16], [-0.24, -0.32], [0, -0.22], [0.26, -0.24], [0.32, 0], [0.2, 0.1], [-0.2, 0.12]], 0);
      for (const [x, x2] of [[-0.3, -0.36], [-0.18, -0.16], [0.14, 0.12], [0.24, 0.32]]) p.line(ochre, 0.045, [x, 0.04], [x2, 0.28]);
      p.curve(ochre, 0.035, [[-0.4, -0.12], [-0.54, -0.2], [-0.5, -0.32]]);
      p.curve(ochre, 0.026, [[0.3, -0.18], [0.42, -0.1], [0.42, 0.06]]);
      p.disc(wall, -0.34, -0.1, 0.022);
      for (const [x, y] of [[0.6, 0.12], [0.78, 0.06]]) {
        p.line(ochre, 0.03, [x, y], [x, y - 0.18]);
        p.line(ochre, 0.03, [x - 0.07, y + 0.13], [x, y], [x + 0.07, y + 0.13]);
        p.line(ochre, 0.03, [x - 0.12, y - 0.08], [x + 0.1, y - 0.16]);
        p.disc(ochre, x, y - 0.24, 0.045);
        if (y > 0.1) p.arc(ochre, 0.03, x, y - 0.25, 0.075, Math.PI, TAU);
        p.line(ochre, 0.018, [x - 0.14, y - 0.3], [x - 0.12, y + 0.06]);
      }
      p.disc(ochre, 0.58, -0.4, 0.06, 0.07);
      for (let i = 0; i < 5; i++) p.line(ochre, 0.03, [0.58, -0.4], polar(0.15, -2.5 + i * 0.42, 0.58, -0.4));
    });
    explorer(d, -1.12, -0.14, { hands: [[-0.15, -0.46], [0.2, -0.88]], mood: 'open' }, {}, {}, 0.02);
    explorer(d, -0.62, -0.14, { hands: [[0.12, -0.6], [0.24, -0.6]], mood: 'smile' }, { held: [null, (p) => { p.box(look.pale, -0.02, -0.12, 0.17, 0.2, 0.01); p.curve(ochre, 0.018, [[0.02, 0.02], [0.06, -0.05], [0.11, 0.01]]); }] }, {}, 0.04);
  },
  (d) => { // They cannot see us. They have heard about us
    const { pen, look, line, color } = d;
    explorer(d, -0.72, -0.14, { hip: [-0.18, -0.3], neck: [0.06, -0.56], hands: [[0.24, 0.02], [0.32, -0.32]], feet: [[-0.42, 0], [-0.24, 0]], legs: [1, 1], mood: 'open' }, {}, {}, 0.36);
    explorer(d, -1.3, -0.14, { hands: [[-0.15, -0.46], [0.18, -0.6]] }, { held: [null, (p) => { p.line(color(30, 0.6), 0.03, [0, 0.1], [0.3, -0.5]); p.arc(look.pale, 0.03, 0.36, -0.6, 0.12, 0, TAU); }] }, {}, null);
    const skin = look.single ? look.pale : light(look, color(350, 0.8), 0.45);
    for (const [x, s, m] of [[0.12, 1, -1], [0.55, 0.8, -1], [0.98, 1.1, -1]]) pen.at(x, 0.05, s, (p) => {
      p.blob(skin, [[-0.17, 0.14], [-0.18, -0.24], [0, -0.42], [0.18, -0.24], [0.17, 0.14]]);
      p.arc(line, 0.022, 0.05, -0.16, 0.07, 0.3, Math.PI - 0.1);
      p.disc(light(look, color(350, 0.68), 0.2), -0.08, -0.17, 0.035, 0.025);
      p.poly(skin, [[0.16, -0.08], [0.32, -0.18], [0.3, 0.04]]);
      for (const k of [0, 1]) p.curve(line, 0.016, [[0.02 + k * 0.08, -0.08], [-0.02 + k * 0.14, 0.02]]);
    }, 0, m > 0);
  },
  (d) => { // Breakfast, or possibly supper
    const { pen, color, look, line, glow, tones } = d;
    pen.poly(tones[2 % tones.length], [[-1.5, -0.14], [-1.08, -0.86], [-0.66, -0.14]]);
    pen.poly(line, [[-1.2, -0.14], [-1.08, -0.66], [-0.96, -0.14]], 0);
    pen.disc(withAlpha(glow, 0.45), -0.32, -0.3, 0.34, 0.28);
    pen.box(line, -0.42, -0.26, 0.2, 0.12, 0.02);
    pen.facet(color(24, 0.66), [-0.4, -0.26], [-0.32, -0.38], [-0.24, -0.26]);
    pen.box(color(4, 0.5), -0.44, -0.56, 0.24, 0.19, 0.05);
    pen.limb(color(4, 0.5), [[-0.22, -0.46], [-0.1, -0.54]], [0.025, 0.02]);
    explorer(d, 0.02, -0.1, { hip: [0.04, -0.12], neck: [0, -0.44], hands: [[-0.14, -0.3], [-0.12, -0.44]], feet: [[-0.26, 0], [-0.2, 0]], face: -1, legs: [-1, -1], mood: 'smile' }, { held: [null, (p) => p.box(look.pale, -0.09, -0.06, 0.1, 0.09, 0.015)] }, {}, null);
    pen.line(line, 0.018, [-0.52, -d.roof + 0.1], [0.98, -d.roof + 0.14]);
    for (const [x, tone] of [[-0.2, 0], [0.18, 1], [0.6, 0]]) pen.blob(tones[tone], [[x, -d.roof + 0.12], [x + 0.13, -d.roof + 0.12], [x + 0.13, -d.roof + 0.34], [x + 0.24, -d.roof + 0.42], [x + 0.1, -d.roof + 0.46], [x + 0.01, -d.roof + 0.38]], 0.014);
    wader(d, 0.86, { hands: [[-0.2, -0.76], [0.2, -0.76]], face: 0, arms: [1, -1], mood: 'laugh' });
  },
  (d) => { // In a line, on rings, singing quietly
    const { pen, tones, color } = d;
    explorer(d, -1.12, -0.14, { hands: [[0.14, -0.62], [0.28, -0.6]], mood: 'puff' }, {}, {}, 0.1);
    pen.curve(color(46, 0.8), 0.03, [[-0.86, -0.76], [-0.6, -0.4], [-0.28, -0.06]]);
    for (const [i, x] of [-0.08, 0.5, 1.06].entries()) {
      if (i < 2) pen.curve(color(46, 0.8), 0.03, [[x + 0.2, -0.02], [x + 0.32, 0.04], [x + 0.42, -0.02]]);
      pen.ball(deep(pen.look, tones[i % tones.length], 0.2), x, -0.02, 0.25, 0.09);
      pen.clip((c) => c.rect(x - 0.6, -1.6, 1.2, 1.64), () => explorer(d, x, 0.28, { hip: [0, -0.36], neck: [0, -0.68], hands: i === 1 ? [[-0.24, -0.84], [0.24, -0.84]] : [[-0.2, -0.46], [0.2, -0.46]], arms: [-1, 1], face: 0, mood: i === 1 ? 'laugh' : 'shut' }));
      pen.form(tones[i % tones.length], (c) => { c.ellipse(x, 0, 0.27, 0.11, 0, 0, Math.PI); c.ellipse(x, -0.02, 0.16, 0.04, 0, Math.PI, 0, true); c.closePath(); });
    }
  },
  (d) => { // For the map: one dripstone, very large
    const { pen, color, look, wall } = d;
    const stone = lerpColor(color(30, 0.72), wall, 0.3);
    pen.blob(stone, [[-0.24, 0.02], [-0.16, -0.5], [-0.06, -1.0], [0.04, -1.1], [0.14, -0.96], [0.24, -0.5], [0.36, 0.02]]);
    for (const [y, w] of [[-0.24, 0.24], [-0.5, 0.17], [-0.76, 0.12]]) pen.curve(deep(look, stone, 0.3), 0.02, [[0.05 - w, y], [0.05, y + 0.06], [0.05 + w, y]]);
    explorer(d, -0.86, -0.14, { hands: [[0.26, -0.62], [0.36, -0.7]], mood: 'shut' });
    pen.line(color(46, 0.8), 0.036, [-0.5, -0.86], [0.62, -0.7]);
    wader(d, 0.92, { hands: [[-0.28, -0.96], [-0.16, -0.5]], face: -1, mood: 'open' });
    pen.box(look.pale, -1.42, -0.42, 0.22, 0.28, 0.01);
    pen.curve(color(4, 0.5), 0.022, [[-1.38, -0.2], [-1.32, -0.3], [-1.28, -0.24], [-1.24, -0.36]]);
  },
];

/** A hole in the rock, 1.7 wide and 1.2 high, floor at zero */
const NOOKS: readonly Scene[] = [
  (d) => { // Stuck. Luckily there is a sandwich
    const { pen, color, look } = d;
    const { rock } = d;
    beam(d, 0.02, -0.72, -0.2, 0.7);
    const wear = gear(d);
    pen.limb(wear.top, [[-0.01, -0.1], [0, -0.3]], [0.22, 0.17]);
    pen.limb(wear.top, [[-0.15, -0.26], [-0.34, -0.12], [-0.16, -0.02]], [0.06, 0.05, 0.045]);
    pen.at(0, -0.56, 0.2, (p) => { drawHead(p, wear, 0, 'smile'); lampFront({ ...d, pen: p })(p); }, 0.06, false, 0.12);
    pen.limb(wear.top, [[0.15, -0.26], [0.34, -0.2], [0.22, -0.4]], [0.06, 0.05, 0.042]);
    pen.disc(wear.skin, 0.21, -0.42, 0.05);
    pen.poly(color(36, 0.72), [[0.1, -0.44], [0.36, -0.52], [0.36, -0.42], [0.12, -0.36]], 0.014);
    pen.line(color(130, 0.5), 0.026, [0.12, -0.4], [0.35, -0.47]);
    const ledge: readonly Dot[] = [[-0.92, -0.06], [-0.78, -0.14], [-0.6, -0.2], [-0.34, -0.15], [-0.2, -0.2], [-0.14, -0.04], [0, 0], [0.14, -0.04], [0.2, -0.2], [0.4, -0.13], [0.62, -0.18], [0.8, -0.12], [0.92, -0.05]];
    pen.poly(rock, [...ledge, [0.86, 0.12], [-0.86, 0.12]], 0);
    pen.curve(d.line, 0.05, ledge);
    for (const [x, y] of [[-0.66, -0.13], [-0.52, -0.1], [-0.38, -0.08], [-0.24, -0.1], [0.24, -0.1], [0.4, -0.06], [0.54, -0.09], [0.7, -0.08]]) pen.line(lerpColor(rock, look.pale, 0.42), 0.024, [x, y], [x + 0.03, y + 0.12]);
  },
  (d) => { explorer(d, -0.12, 0, CRAWL, {}, {}, 0.05); d.pen.curve(d.color(46, 0.8), 0.03, [[-0.4, -0.3], [-0.62, -0.06], [-0.84, -0.04]]); },
  (d) => { // This map is very exact, but of somewhere else
    const { pen, look, color } = d;
    explorer(d, 0.02, 0, { hip: [0, -0.12], neck: [0, -0.44], hands: [[-0.2, -0.3], [0.2, -0.3]], feet: [[-0.34, 0], [0.34, 0]], legs: [1, -1], face: 0, arms: [1, -1], mood: 'open' });
    pen.poly(look.pale, [[-0.27, -0.4], [-0.09, -0.36], [0.09, -0.4], [0.27, -0.36], [0.27, -0.08], [0.09, -0.12], [-0.09, -0.08], [-0.27, -0.12]]);
    pen.curve(color(4, 0.5), 0.026, [[-0.2, -0.18], [-0.1, -0.28], [0.02, -0.2], [0.18, -0.29]]);
  },
  (d) => { // Bats, before work
    const { pen, color, look } = d;
    const fur = look.single ? lerpColor(d.line, look.pale, 0.2) : lerpColor(color(280, 0.34), d.line, 0.2);
    for (const [x, y, s] of [[-0.42, -1.02, 0.9], [-0.06, -1.1, 1.1], [0.32, -1.04, 0.95]]) pen.at(x, y, s, (p) => {
      p.blob(fur, [[-0.07, 0.02], [-0.16, 0.26], [0, 0.46], [0.16, 0.26], [0.07, 0.02]]);
      p.ball(fur, 0, 0.48, 0.11, 0.1);
      for (const k of [-1, 1]) { p.poly(fur, [[k * 0.03, 0.55], [k * 0.1, 0.68], [k * 0.105, 0.5]]); p.disc(look.pale, k * 0.042, 0.485, 0.03); p.disc(d.line, k * 0.042, 0.495, 0.014); }
    });
    pen.ball(look.pale, 0.05, -0.05, 0.13, 0.05);
  },
  (d) => { // A mole, who lives here and was not asked
    const { pen, color, look, line } = d;
    const fur = look.single ? lerpColor(line, look.pale, 0.24) : lerpColor(color(270, 0.4), line, 0.25);
    pen.box(color(4, 0.5), -0.3, -0.5, 0.56, 0.46, 0.08);
    pen.blob(fur, [[-0.17, -0.12], [-0.18, -0.46], [-0.1, -0.74], [0.02, -0.8], [0.14, -0.74], [0.2, -0.46], [0.18, -0.12]]);
    pen.disc(color(350, 0.72), 0.02, -0.56, 0.05, 0.04);
    for (const x of [-0.05, 0.09]) pen.arc(look.pale, 0.02, x, -0.63, 0.028, 0.15, Math.PI - 0.15);
    pen.poly(look.pale, [[-0.27, -0.46], [0.02, -0.42], [0.3, -0.46], [0.3, -0.14], [0.02, -0.1], [-0.27, -0.14]]);
    for (const y of [-0.36, -0.28, -0.2]) for (const x of [-0.21, 0.08]) pen.line(lerpColor(line, look.pale, 0.45), 0.02, [x, y], [x + 0.15, y + (x < 0 ? 0.01 : -0.01)]);
    for (const x of [-0.27, 0.3]) pen.ball(color(350, 0.72), x, -0.28, 0.05, 0.045);
    for (const s of [-1, 1]) pen.box(deep(look, color(4, 0.5), 0.2), s * 0.3 - 0.06, -0.3, 0.13, 0.28, 0.04);
    pen.line(line, 0.026, [0.62, 0], [0.62, -0.7]);
    pen.poly(color(46, 0.8), [[0.46, -0.66], [0.54, -0.86], [0.7, -0.86], [0.78, -0.66]]);
    pen.facet(withAlpha(d.glow, 0.35), [0.46, -0.64], [0.78, -0.64], [1.0, -0.05], [0.2, -0.05]);
  },
  (d) => { // Crystals of the size that one does not mention at home
    const { pen, color, look } = d;
    explorer(d, -0.36, 0, { hands: [[-0.15, -0.46], [0.22, -0.7]], mood: 'open' });
    for (const [x, h, lean, hue] of [[0.18, 0.5, -0.2, 320], [0.36, 0.72, 0.02, 180], [0.56, 0.46, 0.24, 320]]) pen.at(x, 0.02, 1, (p) => {
      const gem = look.single ? look.pale : light(look, color(hue, 0.7), 0.25);
      p.poly(gem, [[-0.08, 0], [-0.09, -h * 0.78], [0, -h], [0.09, -h * 0.78], [0.08, 0]]);
      p.facet(light(look, gem, 0.5), [-0.08, 0], [-0.09, -h * 0.78], [0, -h], [-0.02, 0]);
    }, lean);
  },
];

// scheme-mode: semantic — bg tints the light of the lamps, foregrounds give rock, river and overalls
export const caveRiverExplorers: PatternGenerator = {
  name: 'cave-river-explorers',
  displayName: 'Cave River Explorers',
  description:
    'A river under the earth, drawn as a cave map: halls, narrow places, waterfalls and lakes, with explorers who crawl, row, hang on ropes, find a piano, meet blind fish and old drawings, and one who is just stuck and eats a sandwich.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const caveSize = getParam(options, paramDefs, 'caveSize');
    const passages = getParam(options, paramDefs, 'passages');
    const explorers = getParam(options, paramDefs, 'explorers');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335 * caveSize, 84);
    const [slideX, firstHall, firstNook, hallStep, nookStep] = rolls(forkRand(rand), 5);
    const hallAt = forkPlaces(rand);
    const sideAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);

    const line = night ? lerpColor(bg, single ? brights[0] : near(look, 230, 0.2), 0.2) : lerpColor(ink, single ? brights[0] : near(look, 230, 0.2), 0.25);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const tones = single ? [0.94, 0.3, 0.7].map((level) => toned(look, brights[0], level)) : [color(4, 0.45), color(46, 0.82), color(24, 0.78), color(330, 0.84), color(150, 0.3), pale];
    const rock = single ? toned(look, brights[0], night ? 0.13 : 0.22) : lerpColor(color(285, night ? 0.16 : 0.24), line, 0.25);
    const wall = single ? toned(look, brights[0], night ? 0.38 : 0.66) : lerpColor(vivid(look, 215, night ? 42 : 68), color(285, night ? 0.4 : 0.62), 0.3);
    const water = single ? toned(look, brights[0], night ? 0.6 : 0.46) : lerpColor(vivid(look, 188, night ? 46 : 50), color(200, 0.5), 0.2);
    const foam = lerpColor(pale, water, night ? 0.2 : 0.08);
    const glow = single ? lerpColor(pale, brights[0], 0.04) : lerpColor(color(48, 0.9), pale, 0.15);
    const scratch = lerpColor(rock, pale, night ? 0.36 : 0.42);
    const bankTone = single ? toned(look, brights[0], night ? 0.27 : 0.5) : lerpColor(color(270, night ? 0.32 : 0.42), color(30, 0.5), 0.22);
    const skyTone = single ? toned(look, brights[0], night ? 0.5 : 0.9) : lerpColor(vivid(look, 205, night ? 46 : 84), pale, 0.15);
    const grass = single ? toned(look, brights[0], night ? 0.4 : 0.56) : lerpColor(vivid(look, 135, night ? 44 : 52), color(56, 0.6), 0.25);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // The meadow hangs on the picture, not on an enlarged canvas
    const top = -halfY / getOversampleScale(options);
    // People keep their size when the halls grow
    const tall = 0.4 / Math.sqrt(caveSize);
    const [span, pitch, meadow] = [1.94, 1.36, 0.36];
    const [low, high, bed] = [0.27, 0.74, 0.2];
    const rows = Math.ceil((halfY - top - meadow) / pitch) + 1;
    const baseOf = (row: number) => top + meadow + 0.98 + row * pitch;
    const hallX = (row: number, k: number) => (slideX + wrap(row, 2) / 2 + k + (rolls(hallAt(row, k), 1)[0] - 0.5) * 0.08) * span;
    const range = (row: number) => {
      const from = Math.floor(-halfX / span - slideX - wrap(row, 2) / 2) - 1;
      return Array.from({ length: Math.ceil((halfX * 2) / span) + 3 }, (_, i) => from + i);
    };
    const waves = (row: number) => rolls(wallAt(row, 0), 6).map((roll) => roll * TAU);

    // Places on a fixed grid, so that a larger canvas gets the same lines
    const across = (step: number) => {
      const from = Math.floor((-halfX - 0.1) / step);
      return Array.from({ length: Math.ceil((halfX + 0.1) / step) - from + 1 }, (_, i) => (from + i) * step);
    };
    const cut = 0.045;
    const roofOver = (roof: readonly Dot[], x: number) => roof[Math.max(0, Math.min(roof.length - 1, Math.round((x - roof[0][0]) / cut)))][1];

    interface Strip { roof: Dot[]; floor: Dot[] }
    const strips = Array.from({ length: rows }, (_, row): Strip => {
      const base = baseOf(row);
      const wave = waves(row);
      const halls = range(row).map((k) => [hallX(row, k), ...rolls(hallAt(row, k, 1), 2)]);
      const [roof, floor]: [Dot[], Dot[]] = [[], []];
      for (const x of across(cut)) {
        let open = 0;
        for (const [at, grow, wide] of halls) {
          const u = Math.abs(x - at) / (0.6 + wide * 0.08);
          if (u < 2) open = Math.max(open, (0.92 + grow * 0.12) / (1 + u ** 7));
        }
        const rough = 0.022 * Math.sin(x * 11 + wave[0]) + 0.018 * Math.sin(x * 23 + wave[1]);
        roof.push([x, base - low - (high - low) * open - rough]);
        floor.push([x, base + bed - 0.05 * open + 0.03 * Math.sin(x * 7 + wave[2]) + 0.014 * Math.sin(x * 19 + wave[3])]);
      }
      return { roof, floor };
    });
    const strip = ({ roof, floor }: Strip) => (c: Ctx) => {
      for (const spot of roof) c.lineTo(...spot);
      for (let i = floor.length - 1; i >= 0; i--) c.lineTo(...floor[i]);
      c.closePath();
    };

    // Shafts go from a narrow place down into the hall below, nooks hang between a hall and the narrow place below
    interface Shaft { x: number; from: number; to: number; kind: number; row: number }
    interface Nook { x: number; y: number; row: number; k: number; side: number }
    const shafts: Shaft[] = [];
    const nooks: Nook[] = [];
    for (let row = 0; row < rows; row++) for (const k of range(row)) {
      const [kindRoll, side, there, shift, there2] = rolls(sideAt(row, k), 5);
      const x = hallX(row, k);
      if (Math.abs(x) > halfX + 1.2) continue;
      const s = side < 0.5 ? -1 : 1;
      if (row > 0 && (there < 0.35 + passages * 0.65)) shafts.push({ x: x + s * (0.4 + shift * 0.08), from: baseOf(row - 1) + bed - 0.06, to: baseOf(row) - low - 0.3, kind: kindRoll < 0.6 ? 0 : 1, row });
      if (there2 < 0.15 + passages * 0.85) nooks.push({ x: x + (shift - 0.5) * 0.14, y: baseOf(row) + 0.8, row, k, side: s });
    }
    const nookPath = ({ x, y }: Nook, grow = 0) => (c: Ctx) => traceSmooth(c, [[-0.36, -0.16], [-0.28, -0.4], [-0.08, -0.47], [0.14, -0.45], [0.31, -0.36], [0.37, -0.14], [0.31, 0.02], [0, 0.035], [-0.3, 0.02]].map(([px, py]): Dot => [x + px * (1 + grow * 2.6), y + py * (1 + grow * 2) + grow * 0.3]));
    const crawl = ({ x, y, side }: Nook): Dot[] => [[x + side * 0.2, y - 0.12], [x + side * 0.46, y - 0.16], [x + side * 0.66, y - 0.08]];
    const crawlDown = ({ x, y, side }: Nook): Dot[] => [[x - side * 0.18, y - 0.08], [x - side * 0.34, y + 0.04], [x - side * 0.32, y + 0.34]];

    pen.flat(rock, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Layers of the mountain, and what fell into them long ago
    const layerTone = lerpColor(rock, wall, 0.16);
    for (let row = -1; row <= rows; row++) {
      const wave = waves(row + 1);
      const y = baseOf(row) + 0.42;
      const band = (dy: number) => across(0.1).map((x): Dot => [x, y + dy + 0.1 * Math.sin(x * 0.9 + wave[4]) + 0.03 * Math.sin(x * 3.1 + wave[5] + dy)]);
      pen.facet(layerTone, ...band(0), ...band(0.22).reverse());
      pen.facet(layerTone, ...band(0.4), ...band(0.46).reverse());
    }

    // Hatching, as on an old map
    const hatch = (points: readonly Dot[], outward: number) => pen.stroke(scratch, 0.011, (c) => {
      let walked = 0;
      let n = 0;
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
        walked += long;
        while (walked >= 0.042) {
          walked -= 0.042;
          n++;
          const [x, y] = between(b, a, walked / (long || 1));
          const [nx, ny] = [((b[1] - a[1]) / (long || 1)) * outward, (-(b[0] - a[0]) / (long || 1)) * outward];
          const reach = [0.07, 0.11, 0.055, 0.09, 0.13][n % 5];
          c.moveTo(x, y);
          c.lineTo(x + (nx + ny * 0.3) * reach, y + (ny - nx * 0.3) * reach);
          if (n % 5 === 1) { c.moveTo(x + nx * 0.15, y + ny * 0.15); c.lineTo(x + nx * 0.18, y + ny * 0.18); }
        }
      }
    });
    // From the middle outwards, for the same reason
    const middle = -Math.floor((-halfX - 0.1) / cut);
    for (const { roof, floor } of strips) for (const [edge, outward] of [[roof, 1], [floor, -1]] as const) {
      hatch(edge.slice(middle), outward);
      hatch(edge.slice(0, middle + 1).reverse(), -outward);
    }
    const around = (nook: Nook) => Array.from({ length: 41 }, (_, i): Dot => {
      const angle = (i / 40) * TAU;
      return [nook.x + Math.cos(angle) * 0.37, nook.y - 0.21 + Math.sin(angle) * 0.255];
    });
    for (const nook of nooks) hatch(around(nook), 1);
    for (const { x, from, to } of shafts) for (const s of [-1, 1]) hatch(Array.from({ length: 12 }, (_, i): Dot => [x + s * 0.105, mix(from, to, i / 11)]), s);

    // One connected hole: first its edge, then the hole
    for (const pass of [0, 1]) {
      const [tone, more] = pass ? [wall, 0] : [line, 0.02];
      for (const one of strips) {
        if (!pass) pen.stroke(tone, more * 2, strip(one));
        pen.form(tone, strip(one), 0);
      }
      for (const { x, from, to } of shafts) pen.flat(tone, x - 0.105 - more, from - 0.05, 0.21 + more * 2, to - from + 0.4);
      for (const nook of nooks) {
        for (const way of [crawl(nook), crawlDown(nook)]) pen.curve(tone, 0.15 + more * 2, way);
        if (!pass) pen.stroke(tone, more * 2, nookPath(nook));
        pen.form(tone, nookPath(nook), 0);
      }
    }

    // The sunny side
    const ground = top + meadow;
    const doors = range(0).map((k) => hallX(0, k) + (rolls(sideAt(0, k, 1), 1)[0] - 0.5) * 0.5);
    pen.flat(skyTone, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, ground + halfY + 0.1);
    for (const x of doors) {
      const down = roofOver(strips[0].roof, x) + 0.03;
      pen.poly(line, [[x - 0.19, ground - 0.02], [x + 0.19, ground - 0.02], [x + 0.14, down], [x - 0.14, down]], 0.02);
      pen.facet(wall, [x - 0.17, ground - 0.03], [x + 0.17, ground - 0.03], [x + 0.12, down + 0.02], [x - 0.12, down + 0.02]);
    }
    const turf = across(0.045).map((x): Dot => [x, ground + 0.02 * Math.sin(x * 2.3 + slideX * 9)]);
    for (let i = 0; i < doors.length + 1; i++) {
      const [a, b] = [i ? doors[i - 1] + 0.18 : -halfX - 0.4, i < doors.length ? doors[i] - 0.18 : halfX + 0.4];
      const piece = turf.filter(([x]) => x > a && x < b);
      if (piece.length < 2) continue;
      const yAt = (x: number) => ground + 0.02 * Math.sin(x * 2.3 + slideX * 9);
      pen.poly(grass, [[a, yAt(a)], ...piece, [b, yAt(b)], [b - 0.02, yAt(b) + 0.1], ...piece.map(([x, y]): Dot => [x, y + 0.075 + 0.03 * Math.abs(Math.sin(x * 9))]).reverse(), [a + 0.02, yAt(a) + 0.1]], 0.014);
    }

    const everybody = (p: Pen, row: number, k: number, n: number, room: number): Deep => ({ pen: p, look, line, wall, rock, water, glow, tones, color, own: hallAt(row, k, n), roof: room });
    // River, falls, stones, and those who came to see them
    const [strideHall, strideNook] = [pick([1, 3, 5], hallStep), pick([1, 5], nookStep)];
    strips.forEach(({ roof, floor }, row) => {
      const base = baseOf(row);
      const wave = waves(row);
      const level = (x: number) => base + 0.012 * Math.sin(x * 6 + wave[4]);
      const stones = lerpColor(wall, rock, 0.34);
      const roofAt = (x: number) => roofOver(roof, x);
      for (const k of range(row)) for (let i = 0; i < 9; i++) {
        const [a, b, c] = rolls(wallAt(row, k * 9 + i, 2), 3);
        const x = hallX(row, k) + ((i + a) / 9 - 0.5) * span;
        if (Math.abs(x) > halfX) continue;
        const y = roofAt(x) - 0.03;
        const long = 0.06 + b * 0.13;
        pen.facet(stones, [x - 0.028, y], [x + (c - 0.5) * 0.02, y + long], [x + 0.032, y]);
      }
      for (const { x, to, kind } of shafts.filter((shaft) => shaft.row === row)) {
        const top = baseOf(row - 1) + bed - 0.05;
        if (kind === 0) {
          pen.facet(water, [x - 0.085, top], [x + 0.085, top], [x + 0.1, to + 0.2], [x + 0.12, base], [x - 0.12, base], [x - 0.1, to + 0.2]);
          for (const dx of [-0.055, 0.0, 0.05]) pen.line(foam, 0.02, [x + dx, top + 0.06 + Math.abs(dx) * 3], [x + dx * 1.3, base - 0.1]);
        } else {
          for (const s of [-0.055, 0.055]) pen.line(tones[1], 0.018, [x + s, top], [x + s, base - 0.03]);
          for (let y = top + 0.04; y < base - 0.05; y += 0.075) pen.line(tones[1], 0.015, [x - 0.055, y], [x + 0.055, y]);
        }
      }
      if (row === 0) for (const x of doors) { // Light comes down as far as it can
        pen.facet(withAlpha(glow, 0.5), [x - 0.14, ground], [x + 0.14, ground], [x + 0.34, base], [x - 0.1, base]);
        for (const s of [-0.055, 0.055]) pen.line(tones[1], 0.018, [x + s, ground - 0.1], [x + s, base - 0.03]);
        for (let y = ground - 0.05; y < base - 0.05; y += 0.075) pen.line(tones[1], 0.015, [x - 0.055, y], [x + 0.055, y]);
      }
      // Banks: one in every hall and a ledge in every narrow place
      const shore = floor.map(([x]): Dot => [x, level(x)]);
      pen.facet(water, ...shore, ...floor.slice().reverse());
      pen.line(lerpColor(water, pale, 0.55), 0.016, ...shore);
      for (const k of range(row)) for (let i = 0; i < 4; i++) {
        const [a, b, c] = rolls(wallAt(row, k * 4 + i, 3), 3);
        const x = hallX(row, k) + ((i + a) / 4 - 0.5) * span;
        const y = base + 0.05 + b * 0.09;
        pen.line(lerpColor(water, pale, 0.4), 0.012, [x, y], [x + 0.08 + c * 0.12, y]);
      }
      for (const { x, kind } of shafts.filter((shaft) => shaft.row === row)) if (kind === 0) for (const [dx, r] of [[-0.13, 0.045], [-0.05, 0.06], [0.05, 0.055], [0.14, 0.04]]) pen.disc(foam, x + dx, base + 0.01, r, r * 0.8);

      for (const k of range(row)) {
        const x = hallX(row, k);
        const m = rolls(hallAt(row, k, 2), 6);
        const next = x + span / 2;
        if (Math.abs(next) < halfX + 0.9) {
          pen.blob(bankTone, [[next - 0.4, base + 0.1], [next - 0.28, base - 0.035], [next + 0.22, base - 0.045], [next + 0.36, base + 0.1]], 0.012);
          if (m[3] < explorers) pen.at(next + (m[4] - 0.5) * 0.1, base - 0.035, tall * 0.92, (p) => explorer(everybody(p, row, k, 5, 1), 0, 0, m[5] < 0.7 ? { ...CRAWL, hip: [-0.18, -0.26], neck: [0.16, -0.32] } : { hip: [-0.1, -0.1], neck: [-0.12, -0.42], hands: [[0.1, -0.24], [0.16, -0.16]], feet: [[0.26, 0], [0.3, 0]], mood: 'sleep' }, {}, {}, m[5] < 0.7 ? 0 : null), 0, m[2] < 0.5, 0.03);
        }
        if (Math.abs(x) > halfX + 1.1) continue;
        const s = m[0] < 0.5 ? -1 : 1;
        const [w0, w1] = [-0.72, -0.13];
        pen.blob(bankTone, ([[w0, 0.12], [w0, -0.05], [w0 + 0.14, -0.06], [w1 - 0.1, -0.052], [w1, 0.0], [w1 + 0.03, 0.12]] as const).map(([dx, dy]): Dot => [x + dx * s, base + dy]), 0.012);
        for (const dx of [-0.66, -0.2]) pen.facet(stones, [x + (dx - 0.035) * s, base - 0.03], [x + dx * s, base - 0.03 - 0.1 - m[1] * 0.08], [x + (dx + 0.035) * s, base - 0.03]);
        const n = wrap((row * 3 + k) * strideHall + Math.floor(firstHall * HALLS.length), HALLS.length);
        if (m[1] < explorers + 0.12) pen.at(x, base, tall, (p) => HALLS[n](everybody(p, row, k, 3, (base - roofAt(x)) / tall), s), 0, s < 0, 0.028);
      }
    });
    for (const nook of nooks) {
      const n = wrap((nook.row * 2 + nook.k) * strideNook + Math.floor(firstNook * NOOKS.length), NOOKS.length);
      const { x, y, row, k, side } = nook;
      if (rolls(hallAt(row, k, 6), 1)[0] < explorers + 0.15) pen.at(x, y + 0.01, tall * 0.96, (p) => NOOKS[n](everybody(p, row, k, 7, 1.1), side), 0, side < 0, 0.028);
    }

    // Upstairs it is a nice day, and somebody has to stay with the sandwiches
    pen.disc(single ? pale : color(48, 0.86), ((slideX - 0.5) * halfX * 1.5) / getOversampleScale(options), top + 0.13, 0.095);
    for (let i = Math.floor(-halfX / 0.62 - slideX); i <= Math.ceil(halfX / 0.62 - slideX); i++) {
      const [a, sort, size, there] = rolls(sideAt(0, i, 2), 4);
      const x = (i + slideX + a * 0.6) * 0.62;
      if (doors.some((door) => Math.abs(door - x) < 0.3)) continue;
      if (there < 0.3) for (const [dx, w] of [[-0.09, 0.05], [0, 0.07], [0.1, 0.05]]) pen.disc(pale, x + dx, top + 0.1 + size * 0.06, w * 1.4, w * 0.7);
      if (sort < 0.5) pen.at(x, ground + 0.02, 0.3 + size * 0.1, (p) => {
        p.box(color(28, 0.4), -0.045, -0.26, 0.09, 0.3);
        if (sort < 0.25) p.ball(light(look, grass, 0.12), 0, -0.52, 0.27, 0.32);
        else for (const [w, y] of [[0.28, -0.14], [0.21, -0.42]]) p.poly(deep(look, grass, 0.3), [[-w, y], [0, y - 0.46], [w, y]]);
      }, 0, false, 0.035);
      else if (sort < 0.76) pen.at(x, ground + 0.02, 0.32, (p) => explorer(everybody(p, 0, i, 9, 1), 0, 0, sort < 0.62 ? { hands: [[-0.15, -0.46], [0.2, -0.9]], mood: 'laugh' } : { hip: [0, -0.1], neck: [-0.04, -0.42], hands: [[0.12, -0.2], [0.16, -0.38]], feet: [[0.3, 0], [0.34, 0]], mood: 'smile' }, {}, {}, null), 0, size < 0.5, 0.034);
      else if (sort < 0.9) pen.at(x, ground + 0.02, 0.36, (p) => {
        p.poly(tones[single ? 1 : 0], [[-0.42, 0], [0, -0.62], [0.42, 0]]);
        p.poly(line, [[-0.12, 0], [0, -0.42], [0.12, 0]], 0);
      }, 0, false, 0.034);
    }
    ctx.restore();
  },
};
