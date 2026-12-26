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
  { type: 'slider', key: 'mountainSize', label: 'Mountain Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tunnels', label: 'Tunnels', min: 1, max: 3, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'trains', label: 'Trains', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── What everybody inside the rock needs ─────────

interface Cave {
  pen: Pen;
  look: Look;
  line: string;
  /** Colour of the air in the cave */
  air: string;
  tones: readonly string[];
  color: (hue: number, level: number) => string;
  own: Rand;
}

const wearIn = ({ look, air, tones, own }: Cave, change: Partial<Wear> = {}): Wear => {
  const wear = wearOf(look, own, air, tones);
  return { ...wear, sleeve: 0.95, legs: wear.legs === 'skirt' ? 'skirt' : 'trousers', build: Math.max(1.1, wear.build), ...change };
};

const STAND: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.15, -0.46], [0.16, -0.46]], feet: [[-0.07, 0], [0.08, 0]] };

function lantern({ pen, look, line, color }: Cave, x: number, y: number, r = 0.05) {
  pen.disc(withAlpha(color(48, 0.9), look.night ? 0.3 : 0.55), x, y, r * 2.6);
  pen.box(color(48, 0.84), x - r * 0.7, y - r, r * 1.4, r * 2, r * 0.3);
  pen.line(line, 0.012, [x, y - r], [x, y - r * 1.9]);
}

type Scene = (cave: Cave) => void;

/** One unit wide, floor at zero, 0.62 high */
const NARROW: readonly (readonly [air: number, scene: Scene])[] = [
  [1, (c) => { // The cheese is taking its time
    const { pen, look, color, line } = c;
    const wood = color(28, 0.42);
    for (const y of [-0.02, -0.2, -0.38]) {
      for (let i = 0; i < 4; i++) {
        const x = -0.43 + i * 0.145;
        pen.box(color(42, 0.7 + (i % 2) * 0.08), x, y - 0.12, 0.13, 0.11, 0.035);
        if (i % 2) pen.disc(color(36, 0.54), x + 0.045, y - 0.06, 0.017);
        pen.disc(color(36, 0.54), x + 0.09, y - 0.08, 0.012);
      }
      pen.box(wood, -0.46, y - 0.012, 0.6, 0.028, 0.005);
    }
    pen.at(0.31, 0, 0.5, (p) => drawPerson(p, wearIn(c, { hat: 'baker', hatColor: look.pale, top: look.pale, trim: color(210, 0.4) }), { ...STAND, hands: [[-0.2, -0.62], [-0.3, -0.72]], face: -1, mood: 'smile' }, { held: [null, (q) => { q.line(wood, 0.03, [0, 0.04], [-0.05, -0.16]); q.box(line, -0.12, -0.2, 0.13, 0.05, 0.01); }] }), 0, false, 0.028);
    pen.ball(color(220, 0.5), 0.12, -0.04, 0.045, 0.03, 0, 0.012);
    pen.disc(color(340, 0.66), 0.075, -0.035, 0.012);
  }],
  [3, (c) => { // Crystals, and somebody who has just seen them
    const { pen, look, color } = c;
    const gems = look.single ? [look.pale, light(look, look.brights[0], 0.4)] : [color(200, 0.74), color(320, 0.66), light(look, color(180, 0.7), 0.2)];
    [[-0.4, 0.34, -0.12], [-0.27, 0.46, 0.05], [-0.14, 0.26, 0.2], [0.42, 0.3, 0.16], [0.3, 0.2, -0.1]].forEach(([x, high, lean], i) => pen.at(x, 0.01, 1, (p) => {
      p.poly(gems[i % gems.length], [[-0.055, 0], [-0.06, -high * 0.75], [0, -high], [0.06, -high * 0.75], [0.055, 0]], 0.012);
      p.facet(light(look, gems[i % gems.length], 0.5), [-0.055, 0], [-0.06, -high * 0.75], [0, -high], [-0.015, 0]);
    }, lean));
    for (const x of [-0.3, 0.05, 0.36]) pen.at(x, -0.6, 1, (p) => p.poly(gems[1], [[-0.04, 0], [0, 0.14], [0.04, 0]], 0.01));
    pen.at(0.1, 0, 0.5, (p) => drawPerson(p, wearIn(c, { hat: 'helmet', hatColor: color(46, 0.76) }), { ...STAND, hands: [[-0.26, -0.84], [0.26, -0.84]], face: 0, arms: [-1, 1], mood: 'open' }), 0, false, 0.028);
  }],
  [2, (c) => { // Do not wake before spring
    const { pen, look, color } = c;
    const fur = color(26, 0.44);
    pen.blob(color(4, 0.5), [[-0.42, 0], [-0.36, -0.07], [0.36, -0.07], [0.42, 0]], 0.014);
    pen.blob(fur, [[-0.18, -0.05], [-0.14, -0.28], [0.08, -0.36], [0.3, -0.27], [0.37, -0.05]], 0.016);
    pen.ball(fur, 0.32, -0.08, 0.075, 0.05, 0, 0.014);
    for (const x of [-0.33, -0.16]) pen.ball(fur, x, -0.27, 0.04, 0.04, 0, 0.014);
    pen.ball(fur, -0.24, -0.17, 0.13, 0.115, 0, 0.016);
    pen.disc(light(look, fur, 0.5), -0.29, -0.13, 0.06, 0.045);
    pen.disc(look.night ? look.bg : look.ink, -0.32, -0.16, 0.02, 0.014);
    for (const x of [-0.3, -0.2]) pen.arc(look.night ? look.bg : look.ink, 0.013, x, -0.2, 0.022, 0.2, Math.PI - 0.2);
    pen.blob(color(150, 0.44), [[-0.33, -0.26], [-0.25, -0.38], [-0.04, -0.36], [0.02, -0.22], [-0.1, -0.3], [-0.16, -0.25]], 0.014);
    pen.ball(look.pale, 0.03, -0.2, 0.03, 0.03, 0, 0.01);
    pen.blob(color(290, 0.5), [[-0.06, -0.05], [0.02, -0.3], [0.2, -0.35], [0.33, -0.2], [0.35, -0.05]], 0.014);
    for (const [x, y] of [[0.08, -0.22], [0.2, -0.26], [0.16, -0.12], [0.28, -0.14]]) pen.disc(light(look, color(46, 0.8), 0.1), x, y, 0.022);
  }],
  [1, (c) => { // Fondue, 800 metres below the snow
    const { pen, look, color, line } = c;
    for (const s of [-1, 1]) pen.at(s * 0.31, 0, 0.5, (p) => {
      p.box(color(28, 0.42), -0.14, -0.3, 0.28, 0.06, 0.01);
      for (const x of [-0.1, 0.1]) p.line(color(28, 0.42), 0.04, [x, -0.24], [x, 0]);
      drawPerson(p, wearIn(c, { legs: 'trousers' }), { hip: [0, -0.32], neck: [0.02 * -s, -0.64], hands: [[-s * 0.16, -0.38], [-s * 0.4, -0.72]], feet: [[-s * 0.24, 0], [-s * 0.18, 0]], face: s < 0 ? 1 : -1, mood: s < 0 ? 'open' : 'laugh' }, { held: [null, (q) => { q.line(line, 0.018, [0.02, 0.04], [-s * 0.14, -0.14]); q.box(color(40, 0.76), -s * 0.14 - 0.03, -0.19, 0.06, 0.06, 0.01); }] });
    }, 0, false, 0.028);
    pen.box(color(28, 0.52), -0.17, -0.2, 0.34, 0.03, 0.01, 0.012);
    pen.line(color(28, 0.42), 0.03, [0, -0.17], [0, 0]);
    pen.blob(color(6, 0.5), [[-0.09, -0.3], [-0.085, -0.22], [0, -0.2], [0.085, -0.22], [0.09, -0.3]], 0.012);
    pen.ball(color(46, 0.82), 0, -0.3, 0.09, 0.022, 0, 0.01);
    for (const k of [0, 1]) pen.curve(withAlpha(look.pale, 0.9), 0.014, [[-0.03 + k * 0.06, -0.35], [-0.01 + k * 0.06, -0.41], [-0.03 + k * 0.06, -0.48]]);
  }],
  [3, (c) => { // The night shift hangs around
    const { pen, look, color } = c;
    const fur = lerpColor(color(280, 0.4), look.pale, 0.12);
    [-0.32, -0.02, 0.28].forEach((x, i) => pen.at(x, -0.58 + (i % 2) * 0.03, 1, (p) => {
      for (const s of [-1, 1]) p.line(look.pale, 0.012, [s * 0.025, -0.02], [s * 0.02, 0.06]);
      p.blob(fur, [[-0.05, 0.04], [-0.11, 0.18], [0, 0.31], [0.11, 0.18], [0.05, 0.04]], 0.012);
      p.ball(fur, 0, 0.32, 0.075, 0.068, 0, 0.012);
      for (const s of [-1, 1]) {
        p.poly(fur, [[s * 0.02, 0.37], [s * 0.065, 0.46], [s * 0.07, 0.34]], 0.01);
        if (i === 1) p.disc(look.pale, s * 0.03, 0.325, 0.02);
        else p.arc(look.pale, 0.012, s * 0.03, 0.32, 0.018, Math.PI, TAU);
      }
      if (i === 1) { for (const s of [-1, 1]) p.disc(look.night ? look.bg : look.ink, s * 0.03, 0.33, 0.009); p.limb(color(4, 0.54), [[-0.06, 0.25], [0, 0.265], [0.06, 0.25]], [0.02, 0.02, 0.02], 0.01); }
    }));
    pen.box(color(24, 0.46), -0.1, -0.14, 0.22, 0.14, 0.02, 0.012);
    pen.arc(color(24, 0.46), 0.02, 0.01, -0.15, 0.035, Math.PI, TAU);
    pen.flat(color(46, 0.76), -0.06, -0.14, 0.025, 0.14);
    pen.flat(color(46, 0.76), 0.055, -0.14, 0.025, 0.14);
  }],
  [2, (c) => { // Someone very old is being brushed
    const { pen, look, color } = c;
    const bone = look.pale;
    const spine: Dot[] = [[-0.18, -0.36], [-0.06, -0.33], [0.1, -0.3], [0.26, -0.2], [0.42, -0.1]];
    pen.curve(bone, 0.03, spine);
    for (let i = 0; i < 5; i++) pen.curve(bone, 0.018, [[-0.1 + i * 0.075, -0.33 + i * 0.012], [-0.14 + i * 0.075, -0.22], [-0.09 + i * 0.072, -0.14 + i * 0.012]]);
    pen.blob(bone, [[-0.16, -0.43], [-0.29, -0.47], [-0.43, -0.38], [-0.4, -0.31], [-0.28, -0.33], [-0.18, -0.3]], 0.012);
    pen.disc(c.air, -0.25, -0.4, 0.028);
    for (let i = 0; i < 4; i++) pen.facet(bone, [-0.41 + i * 0.04, -0.32], [-0.39 + i * 0.04, -0.27], [-0.375 + i * 0.04, -0.325]);
    for (const x of [-0.06, 0.2]) pen.curve(bone, 0.024, [[x, -0.2], [x + 0.03, -0.1], [x - 0.02, -0.01], [x - 0.08, -0.01]]);
    pen.at(0.33, 0, 0.46, (p) => drawPerson(p, wearIn(c, { hat: 'straw', hatColor: color(42, 0.76), low: color(36, 0.6) }), { hip: [0.06, -0.34], neck: [-0.06, -0.62], hands: [[0.04, -0.34], [-0.3, -0.54]], feet: [[0.14, 0], [-0.06, 0]], legs: [-1, -1], face: -1, mood: 'shut' }, { held: [null, (q) => { q.line(color(28, 0.44), 0.03, [0.03, 0], [-0.08, -0.03]); q.box(color(6, 0.5), -0.15, -0.07, 0.07, 0.09, 0.01); }] }), 0, false, 0.03);
  }],
  [1, (c) => { // A room with a stove, a bed and no view
    const { pen, look, color, line } = c;
    pen.box(line, 0.24, -0.26, 0.17, 0.26, 0.02, 0.012);
    pen.box(color(24, 0.66), 0.28, -0.17, 0.09, 0.08, 0.015, 0);
    pen.line(line, 0.035, [0.32, -0.26], [0.32, -0.62]);
    pen.box(color(28, 0.42), -0.44, -0.16, 0.6, 0.07, 0.01, 0.012);
    pen.box(color(28, 0.42), -0.46, -0.32, 0.045, 0.32, 0.01, 0.012);
    pen.box(color(28, 0.42), 0.13, -0.24, 0.04, 0.24, 0.01, 0.012);
    pen.ball(look.pale, -0.32, -0.2, 0.1, 0.05, 0, 0.012);
    pen.at(-0.3, -0.27, 0.085, (p) => drawHead(p, { ...wearIn(c), hat: 'bobble', hatColor: color(4, 0.5) }, 0, 'sleep'), -0.5, false, 0.15);
    pen.blob(color(215, 0.42), [[-0.22, -0.14], [-0.2, -0.26], [-0.02, -0.3], [0.13, -0.22], [0.13, -0.14]], 0.014);
    for (const x of [-0.13, -0.03, 0.07]) pen.line(color(46, 0.76), 0.018, [x, -0.26], [x, -0.15]);
    pen.box(color(46, 0.76), -0.16, -0.54, 0.22, 0.15, 0.01, 0.012);
    pen.poly(color(150, 0.4), [[-0.14, -0.41], [-0.07, -0.5], [-0.02, -0.45], [0.01, -0.48], [0.04, -0.41]], 0);
  }],
  [2, (c) => { // Drips
    const { pen, look, color } = c;
    const water = look.night ? light(look, color(200, 0.7), 0.2) : color(210, 0.52);
    [-0.4, -0.24, 0.02, 0.2, 0.4].forEach((x, i) => {
      pen.poly(deep(look, c.air, 0.3), [[x - 0.045, -0.64], [x, -0.44 + (i % 2) * 0.06], [x + 0.045, -0.64]], 0);
      if (i !== 2) pen.disc(water, x, -0.3 + (i % 3) * 0.07, 0.013, 0.022);
    });
    for (const [x, tone] of [[-0.35, 0], [0.2, 1], [0.38, 2]]) {
      pen.poly(pick(c.tones, tone / 3), [[x - 0.075, -0.13], [x - 0.055, 0], [x + 0.055, 0], [x + 0.075, -0.13]], 0.012);
      pen.ball(water, x, -0.13, 0.073, 0.016, 0, 0.008);
    }
    pen.at(-0.05, 0, 0.44, (p) => {
      drawPerson(p, wearIn(c), { ...STAND, hands: [[-0.15, -0.46], [0.16, -0.76]], mood: 'puff' }, {});
      p.line(color(28, 0.42), 0.03, [0.16, -0.68], [0.12, -1.2]);
      p.blob(color(4, 0.52), [[-0.3, -1.1], [-0.16, -1.28], [0.12, -1.36], [0.4, -1.28], [0.54, -1.1], [0.32, -1.13], [0.12, -1.09], [-0.1, -1.13]]);
    }, 0, false, 0.032);
  }],
  [1, (c) => { // She took the wrong door
    const { pen, look, color, line } = c;
    const patch = look.night ? color(24, 0.34) : line;
    pen.at(0.04, 0, 1, (p) => {
      for (const x of [-0.18, -0.1, 0.16, 0.24]) p.limb(look.pale, [[x, -0.16], [x, -0.01]], [0.03, 0.024], 0.012);
      p.limb(look.pale, [[0.28, -0.32], [0.35, -0.2], [0.33, -0.1]], [0.013, 0.011, 0.02], 0.012);
      p.blob(look.pale, [[-0.24, -0.36], [0, -0.38], [0.26, -0.38], [0.31, -0.24], [0.24, -0.12], [-0.02, -0.11], [-0.22, -0.14]], 0.015);
      p.blob(patch, [[-0.06, -0.36], [0.1, -0.37], [0.12, -0.25], [0.02, -0.2], [-0.08, -0.26]], 0);
      p.blob(patch, [[0.2, -0.24], [0.29, -0.28], [0.29, -0.18], [0.22, -0.15]], 0);
      p.disc(color(350, 0.7), 0.12, -0.12, 0.05, 0.035);
      for (const s of [-1, 1]) {
        p.limb(color(40, 0.7), [[-0.29 + s * 0.055, -0.46], [-0.29 + s * 0.1, -0.52]], [0.014, 0.008], 0.01);
        p.ball(patch, -0.29 + s * 0.11, -0.41, 0.045, 0.024, s * 0.3, 0.01);
      }
      p.blob(look.pale, [[-0.36, -0.44], [-0.29, -0.48], [-0.22, -0.44], [-0.23, -0.3], [-0.29, -0.26], [-0.35, -0.3]], 0.014);
      p.disc(color(350, 0.7), -0.29, -0.3, 0.06, 0.04);
      for (const s of [-1, 1]) { p.disc(line, -0.29 + s * 0.032, -0.4, 0.011); p.disc(line, -0.29 + s * 0.022, -0.3, 0.008); }
      p.ball(color(46, 0.74), -0.24, -0.16, 0.035, 0.04, 0, 0.012);
    });
    lantern(c, -0.44, -0.46, 0.036);
  }],
  [2, (c) => { // Moles, with luggage, asking for the platform
    const { pen, look, color, line } = c;
    const fur = look.single ? toned(look, look.brights[0], 0.3) : lerpColor(color(280, 0.3), look.ink, look.night ? 0 : 0.2);
    for (const [x, size, tone] of [[-0.24, 1, 4], [0.05, 1.15, 13], [0.3, 0.72, 46]]) pen.at(x, 0, size, (p) => {
      p.blob(fur, [[-0.09, 0], [-0.105, -0.18], [-0.07, -0.34], [0, -0.38], [0.07, -0.34], [0.105, -0.18], [0.09, 0]], 0.014);
      p.limb(color(tone, 0.6), [[-0.08, -0.19], [0, -0.17], [0.08, -0.19]], [0.022, 0.022, 0.022], 0.01);
      p.disc(color(350, 0.7), 0, -0.26, 0.028, 0.022);
      for (const s of [-1, 1]) {
        p.arc(look.pale, 0.01, s * 0.04, -0.295, 0.014, Math.PI, TAU);
        p.ball(color(350, 0.7), s * 0.1, -0.12, 0.03, 0.022, 0, 0.01);
        p.ball(color(350, 0.7), s * 0.05, -0.005, 0.036, 0.016, 0, 0.01);
      }
      p.box(color(24, 0.5), 0.09, -0.1, 0.11, 0.1, 0.015, 0.01);
      p.arc(line, 0.012, 0.145, -0.1, 0.022, Math.PI, TAU);
    });
  }],
  [3, (c) => { // Mushrooms like it here
    const { pen, look, color } = c;
    [[-0.42, 0.12, 4], [-0.3, 0.2, 40], [-0.17, 0.11, 320], [0.3, 0.17, 4], [0.42, 0.1, 40]].forEach(([x, high, hue]) => {
      pen.limb(look.pale, [[x, 0], [x, -high]], [0.022, 0.018], 0.01);
      pen.blob(color(hue, 0.56), [[x - 0.075, -high + 0.01], [x - 0.045, -high - 0.075], [x + 0.045, -high - 0.075], [x + 0.075, -high + 0.01]], 0.012);
      for (const k of [-1, 1]) pen.disc(look.pale, x + k * 0.028, -high - 0.032, 0.012);
    });
    pen.at(0.07, 0, 0.5, (p) => drawPerson(p, wearIn(c, { hat: 'scarf' }), { ...STAND, hands: [[0.12, -0.44], [0.2, -0.54]], mood: 'smile' }, { held: [null, (q) => {
      q.box(color(200, 0.6), -0.02, -0.06, 0.18, 0.17, 0.03);
      q.limb(color(200, 0.6), [[0.15, 0.06], [0.28, -0.05]], [0.025, 0.02]);
      for (const k of [0, 1, 2]) q.disc(light(look, color(200, 0.8), 0.2), 0.31 + k * 0.02, 0.02 + k * 0.1, 0.018, 0.03);
    }] }), 0, false, 0.028);
  }],
];

/** Two units wide */
const WIDE: readonly (readonly [air: number, scene: Scene])[] = [
  [4, (c) => { // A lake nobody has told the map about
    const { pen, look, color } = c;
    const water = color(205, look.night ? 0.36 : 0.52);
    pen.blob(water, [[-1.02, 0.03], [-0.98, -0.12], [-0.5, -0.13], [0.5, -0.12], [0.98, -0.13], [1.02, 0.03]], 0);
    for (const [x, y, w] of [[-0.8, -0.07, 0.2], [0.55, -0.08, 0.24], [-0.1, -0.02, 0.3], [0.8, -0.02, 0.14]]) pen.line(light(look, water, 0.4), 0.014, [x, y], [x + w, y]);
    pen.at(0.06, -0.1, 0.56, (p) => {
      p.line(color(28, 0.42), 0.035, [0.02, -0.46], [0.44, 0.1]);
      p.at(-0.32, -0.1, 1, (q) => drawPerson(q, wearIn(c, { hat: 'straw' }), { hip: [0, 0], neck: [-0.03, -0.32], hands: [[0.12, -0.12], [0.18, -0.16]], feet: [[0.2, 0.02], [0.24, 0.02]], mood: 'laugh' }));
      drawPerson(p, wearIn(c), { hip: [0.18, -0.12], neck: [0.12, -0.44], hands: [[0.02, -0.4], [0.05, -0.44]], feet: [[-0.06, -0.06], [-0.02, -0.06]], face: -1, mood: 'smile' });
      p.poly(color(4, 0.5), [[-0.66, -0.22], [-0.5, 0.06], [0.46, 0.06], [0.64, -0.22], [0.4, -0.14], [-0.44, -0.14]]);
      p.line(look.pale, 0.03, [-0.52, -0.06], [0.52, -0.06]);
      lantern({ ...c, pen: p }, 0.64, -0.38, 0.07);
      p.line(c.line, 0.02, [0.62, -0.2], [0.64, -0.5]);
    }, 0, false, 0.026);
    for (const [x, turn] of [[-0.64, 0.2], [-0.76, -0.1]]) pen.at(x, -0.18, 1, (p) => { p.blob(light(look, color(30, 0.72), 0.1), [[-0.09, 0.05], [-0.04, -0.05], [0.05, -0.05], [0.07, 0.05]], 0.01); p.disc(c.line, 0.03, -0.015, 0.009); }, turn);
    for (const x of [-0.86, -0.5, 0.42, 0.8]) pen.poly(deep(look, c.air, 0.3), [[x - 0.05, -0.64], [x, -0.42], [x + 0.05, -0.64]], 0);
  }],
  [2, (c) => { // The signalman's scarf was finished last week
    const { pen, look, color, line } = c;
    const red = color(4, 0.5);
    pen.box(line, 0.62, -0.56, 0.026, 0.56, 0);
    pen.box(line, 0.555, -0.6, 0.155, 0.22, 0.03, 0.012);
    pen.disc(color(4, 0.56), 0.633, -0.54, 0.036);
    pen.disc(color(140, 0.6), 0.633, -0.45, 0.036);
    pen.limb(red, [[-0.62, -0.38], [-0.4, -0.3], [-0.24, -0.08], [-0.02, -0.03], [0.16, -0.2], [0.4, -0.24], [0.62, -0.32], [0.76, -0.14], [0.92, -0.04]], [0.03, 0.034, 0.036, 0.036, 0.036, 0.036, 0.036, 0.036, 0.034], 0.012);
    for (const [x, y, turn] of [[-0.44, -0.32, 0.6], [-0.3, -0.18, 1.1], [-0.12, -0.045, 0.2], [0.08, -0.12, -0.9], [0.27, -0.23, -0.2], [0.5, -0.27, -0.3], [0.7, -0.21, 1.1], [0.84, -0.075, 0.5]]) pen.at(x, y, 1, (p) => p.flat(look.pale, -0.012, -0.036, 0.024, 0.072), turn);
    pen.at(-0.66, 0, 0.54, (p) => drawPerson(p, wearIn(c, { hat: 'cap', hatColor: color(215, 0.4), top: color(215, 0.4), low: color(215, 0.32), cloth: 0, trim: color(46, 0.76), legs: 'trousers' }), { ...STAND, hands: [[-0.3, -0.62], [0.22, -0.84]], face: 0, arms: [1, -1], mood: 'smile' }, {
      chest: (q) => q.limb(red, [[-0.09, 0], [0, 0.03], [0.1, 0]], [0.05, 0.055, 0.05]),
      held: [(q) => lantern({ ...c, pen: q }, 0, 0.12, 0.06), (q) => { q.line(look.pale, 0.03, [0, 0.05], [0, -0.16]); q.ball(color(140, 0.5), 0, -0.24, 0.1); }],
    }), 0, false, 0.026);
    pen.at(0.9, 0, 0.42, (p) => { // A marmot tries the other end
      p.blob(color(30, 0.5), [[-0.14, 0], [-0.17, -0.24], [-0.1, -0.46], [0.02, -0.52], [0.12, -0.42], [0.18, -0.2], [0.16, 0]]);
      p.disc(light(look, color(30, 0.5), 0.45), -0.03, -0.18, 0.09, 0.14);
      p.disc(line, -0.06, -0.4, 0.02);
      p.disc(line, -0.13, -0.33, 0.022, 0.016);
      p.limb(red, [[-0.3, -0.12], [-0.12, -0.22], [0.1, -0.2]], [0.08, 0.07, 0.05]);
    }, 0, false, 0.034);
  }],
  [1, (c) => { // An alphorn needs length, and gets it
    const { pen, look, color, line } = c;
    const wood = color(32, 0.6);
    pen.limb(wood, [[-0.42, -0.4], [0.1, -0.16], [0.42, -0.05], [0.62, -0.08], [0.76, -0.2]], [0.014, 0.022, 0.032, 0.05, 0.085], 0.014);
    pen.ball(deep(look, wood, 0.5), 0.785, -0.225, 0.03, 0.085, 0.8, 0.012);
    for (const [x, y] of [[-0.1, -0.255], [0.2, -0.125]]) pen.line(color(4, 0.5), 0.03, [x, y - 0.03], [x - 0.02, y + 0.03]);
    pen.at(-0.56, 0, 0.54, (p) => drawPerson(p, wearIn(c, { hat: 'straw', hatColor: color(150, 0.36), top: color(4, 0.5), cloth: 0 }), { ...STAND, hands: [[0.3, -0.68], [0.24, -0.76]], mood: 'puff' }), 0, false, 0.026);
    for (const [x, y, s] of [[0.62, -0.42, 1], [0.84, -0.46, 0.8], [0.44, -0.36, 0.7]]) pen.at(x, y, s, (p) => { p.ball(line, 0, 0, 0.032, 0.024, -0.3, 0); p.line(line, 0.014, [0.03, -0.01], [0.03, -0.12], [0.07, -0.09]); });
    pen.at(0.12, 0, 0.5, (p) => { // An audience of one, moved
      p.ball(look.pale, 0, -0.24, 0.22, 0.17);
      for (const x of [-0.1, 0.1]) p.line(line, 0.045, [x, -0.1], [x, 0]);
      p.ball(line, -0.24, -0.36, 0.09, 0.11, 0.3);
      for (const x of [-0.13, 0.02, 0.15]) p.ball(look.pale, x, -0.38, 0.09, 0.07, 0, 0);
      p.arc(look.pale, 0.02, -0.26, -0.38, 0.025, 0.2, Math.PI - 0.2);
    }, 0, false, 0.03);
  }],
  [1, (c) => { // The small railway inside the big one
    const { pen, look, color, line } = c;
    pen.box(color(150, 0.42), -0.5, -0.27, 1, 0.05, 0.01, 0.014);
    for (const x of [-0.42, 0.4]) pen.box(color(28, 0.42), x, -0.22, 0.03, 0.22, 0, 0.012);
    pen.poly(color(290, 0.5), [[-0.36, -0.27], [-0.22, -0.46], [-0.08, -0.27]], 0.012);
    pen.poly(look.pale, [[-0.27, -0.39], [-0.22, -0.46], [-0.17, -0.39]], 0);
    pen.ball(line, -0.22, -0.27, 0.05, 0.05, 0, 0);
    pen.flat(color(150, 0.42), -0.3, -0.27, 0.16, 0.05);
    for (const [x, tone] of [[0.0, 0], [0.1, 1], [0.2, 1]]) pen.box(pick(c.tones, tone / 3), x, -0.33, 0.085, 0.05, 0.01, 0.01);
    pen.line(line, 0.012, [-0.15, -0.274], [0.46, -0.274]);
    for (const s of [-1, 1]) pen.at(s * 0.68, 0, 0.52, (p) => drawPerson(p, wearIn(c, { child: s > 0, hat: s > 0 ? 'cap' : 'none' }), { ...STAND, hands: [[-s * 0.2, -0.58], [-s * 0.26, -0.7]], face: s < 0 ? 1 : -1, arms: [-s, -s], mood: s > 0 ? 'laugh' : 'smile' }), 0, false, 0.028);
    lantern(c, 0.02, -0.52, 0.045);
  }],
];

// ── Rolling stock, one car is one unit long ─────────

function drawCar({ pen, look, line, color, tones, own }: Cave, kind: number, livery: string, first: boolean) {
  const glass = look.single ? look.pale : light(look, color(200, 0.84), 0.3);
  const trim = distinct(livery, [look.pale, color(46, 0.78)], 60);
  for (const x of first && kind === 0 ? [-0.3, 0.02, 0.28] : [-0.28, 0.28]) {
    pen.ball(line, x, -0.09, 0.1);
    pen.disc(trim, x, -0.09, 0.035);
  }
  if (first && kind === 0) {
    pen.box(livery, -0.46, -0.66, 0.38, 0.52, [0.02, 0.02, 0, 0]);
    pen.box(line, -0.52, -0.71, 0.5, 0.07, 0.02);
    pen.box(glass, -0.37, -0.58, 0.2, 0.18, 0.02);
    pen.box(livery, -0.1, -0.46, 0.52, 0.3, [0, 0.12, 0.05, 0]);
    pen.line(trim, 0.04, [0.12, -0.46], [0.12, -0.16]);
    pen.poly(line, [[0.22, -0.46], [0.19, -0.68], [0.39, -0.68], [0.36, -0.46]]);
    pen.ball(trim, 0.03, -0.48, 0.07, 0.06);
    pen.ball(color(48, 0.84), 0.45, -0.32, 0.05);
    pen.poly(line, [[0.4, -0.14], [0.56, -0.02], [0.4, -0.02]]);
    return;
  }
  if (first) {
    pen.poly(livery, kind === 1 ? [[-0.48, -0.14], [-0.48, -0.58], [0.28, -0.58], [0.48, -0.36], [0.5, -0.14]] : [[-0.48, -0.14], [-0.48, -0.6], [0.36, -0.6], [0.46, -0.44], [0.48, -0.14]]);
    pen.poly(glass, [[0.1, -0.5], [0.27, -0.5], [0.38, -0.36], [0.1, -0.36]]);
    for (const x of [-0.38, -0.16]) pen.box(glass, x, -0.5, 0.16, 0.15, 0.02);
    pen.flat(trim, -0.47, -0.28, 0.95, 0.055);
    pen.line(line, 0.03, [-0.24, -0.6], [-0.1, -0.7], [-0.24, -0.8]);
    pen.line(line, 0.03, [-0.34, -0.8], [-0.12, -0.8]);
    pen.ball(color(48, 0.84), 0.46, -0.2, 0.04);
    return;
  }
  if (kind === 3) { // The cheese travels first class
    pen.box(livery, -0.48, -0.3, 0.96, 0.18, 0.02);
    for (const [x, y] of [[-0.3, -0.38], [0, -0.38], [0.3, -0.38], [-0.15, -0.54], [0.15, -0.54]]) {
      pen.ball(color(42, 0.76), x, y, 0.15, 0.09);
      pen.disc(color(36, 0.55), x + 0.04, y, 0.03, 0.025);
    }
    return;
  }
  if (kind === 4) { // The cow travels second
    pen.box(livery, -0.48, -0.36, 0.96, 0.24, 0.02);
    pen.ball(look.pale, 0.1, -0.52, 0.14, 0.17);
    for (const s of [-1, 1]) {
      pen.ball(line, 0.1 + s * 0.18, -0.6, 0.08, 0.045, s * 0.3);
      pen.disc(line, 0.1 + s * 0.055, -0.57, 0.022);
    }
    pen.disc(color(350, 0.7), 0.1, -0.44, 0.1, 0.065);
    pen.box(livery, -0.48, -0.36, 0.96, 0.24, 0.02);
    pen.line(trim, 0.04, [-0.46, -0.24], [0.46, -0.24]);
    return;
  }
  pen.box(livery, -0.48, -0.58, 0.96, 0.46, 0.04);
  pen.box(line, -0.5, -0.64, 1, 0.08, 0.03);
  for (const x of [-0.4, -0.12, 0.16]) {
    pen.box(glass, x, -0.51, 0.23, 0.21, 0.02);
    if (own() < 0.75) {
      const { skin, hair } = wearOf(look, own, glass, tones);
      pen.disc(hair, x + 0.115, -0.4, 0.085, 0.09);
      pen.disc(skin, x + 0.125, -0.37, 0.07, 0.07);
    }
  }
  pen.flat(trim, -0.47, -0.25, 0.94, 0.05);
}

// scheme-mode: semantic — bg tints the snow, foregrounds give rock, meadows and trains
export const mountainRailwayTunnels: PatternGenerator = {
  name: 'mountain-railway-tunnels',
  displayName: 'Mountain Railway Tunnels',
  description:
    'Mountains cut open to show the railway inside: spiral tunnels, a station deep in the rock, small red and green trains that come out where nobody expects them, a cheese cave, a lake with a boat, and a signalman with a very long scarf.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mountainSize = getParam(options, paramDefs, 'mountainSize');
    const tunnels = getParam(options, paramDefs, 'tunnels');
    const trains = getParam(options, paramDefs, 'trains');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345 * mountainSize, 90);
    const [slideX, slideY, firstKind, firstNarrow, firstWide, firstRock, firstTop] = rolls(forkRand(rand), 7);
    const at = forkPlaces(rand);

    const line = night ? lerpColor(bg, single ? brights[0] : near(look, 230, 0.2), 0.3) : lerpColor(ink, single ? brights[0] : near(look, 230, 0.2), 0.2);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const tones = single ? [0.2, 0.5, 0.86].map((level) => toned(look, brights[0], level)) : [color(4, 0.5), color(46, 0.78), color(150, 0.42), color(215, 0.44), color(320, 0.56)];
    const snow = lerpColor(pale, color(215, 0.7), night ? 0.14 : 0.02);
    const sky = single ? toned(look, brights[0], night ? 0.36 : 0.82) : lerpColor(vivid(look, 210, night ? 40 : 76), bg, 0.08);
    const meadow = single ? toned(look, brights[0], night ? 0.46 : 0.62) : lerpColor(vivid(look, 140, night ? 42 : 58), color(60, 0.6), 0.25);
    const rockTone = (hue: number, level: number) => (single ? toned(look, brights[0], level) : lerpColor(near(look, hue, level), near(look, 30, level), 0.25));
    const depth = night ? 0.72 : 1;
    const rocks = [[14, 0.36], [36, 0.42], [285, 0.36]].map(([hue, level]) => [0, 0.09, -0.07, 0.04, 0.13].map((more) => rockTone(hue, (level + more) * depth)));
    const tube = color(46, night ? 0.74 : 0.86);
    const tubeFar = lerpColor(tube, line, 0.4);
    const airs = [tube, color(42, night ? 0.66 : 0.84), color(200, night ? 0.44 : 0.76), color(270, 0.2), color(215, night ? 0.24 : 0.32)];
    const liveries = single ? [0.16, 0.56].map((level) => toned(look, brights[0], level)) : [color(4, 0.48), color(150, 0.38)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [span, pitch] = [2.3, 1.78];
    // Trains keep their size when the mountains grow
    const small = 1 / Math.sqrt(mountainSize);
    const bore = 0.158 * (tunnels === 3 ? 0.88 : 1) * small;
    const car = bore * 1.12;
    const drop = [0.74, 0.86, 1.02][tunnels - 1];
    const [high, low] = [0.1 - drop / 2, 0.1 + drop / 2];
    const [glen, meadowFloor] = [0.34, low + bore / 2 + 0.03];

    const [firstRow, lastRow] = [Math.floor((-halfY - slideY * pitch - 0.8) / pitch) - 1, Math.ceil((halfY - slideY * pitch + 1.2) / pitch)];
    for (let row = firstRow; row <= lastRow; row++) {
      const y0 = (row + slideY) * pitch;
      const x0 = (slideX + wrap(row, 2) / 2) * span;
      if (y0 - 1.5 > halfY || y0 + pitch + 0.8 < -halfY) continue;
      const cols = Array.from({ length: Math.ceil((halfX * 2) / span) + 3 }, (_, i) => Math.floor((-halfX - x0) / span) + i);
      // In its own frame every mountain is entered on the left, high up, and left on the right, far down
      const mountains = cols.map((col) => {
        const [a, b, c, d, e, f] = rolls(at(row, col), 6);
        const mirror = wrap(col, 2) === 1;
        const top = -1 + a * 0.2;
        const jags = [b, c, d, e].map((roll) => (roll - 0.5) * 0.11);
        const knots = [0, 0.13, 0.27, 0.42, 0.58, 0.72];
        const offsets = [0, ...jags, 0];
        const ridge = (x: number) => {
          const u = Math.min(1, Math.abs(x) / (span / 2));
          const i = knots.findIndex((knot, k) => u >= knot && u < (knots[k + 1] ?? 0));
          const jag = i < 0 ? 0 : mix(offsets[i], offsets[i + 1], (u - knots[i]) / (knots[i + 1] - knots[i])) * (x < 0 ? 1 : -1);
          return top + ((x < 0 ? glen : meadowFloor) - top) * u ** 1.2 + jag;
        };
        const portal = (y: number, side: number) => {
          let x = 0;
          while (x < span / 2 && ridge(side * x) < y) x += 0.01;
          return x;
        };
        return { col, mirror, top, ridge, portal, f, x: x0 + col * span };
      });
      const steps = Array.from({ length: 47 }, (_, i) => -span / 2 + (span * i) / 46);
      const real = ({ mirror }: { mirror: boolean }, x: number) => (mirror ? -x : x);

      // Air behind the peaks, with clouds along its edge
      const rim: Dot[] = [];
      for (const m of mountains) for (const s of steps.slice(0, -1)) {
        const u = Math.abs(s) / (span / 2);
        const bump = Math.abs(Math.sin((s / span) * Math.PI * 9)) * 0.055;
        rim.push([m.x + s, y0 + m.ridge(real(m, s)) - 0.1 - 0.24 * u ** 3 - bump]);
      }
      const air = (dy: number) => (c: Ctx) => {
        for (const [x, y] of rim) c.lineTo(x, y + dy);
        c.lineTo(rim[rim.length - 1][0], y0 + pitch + 1);
        c.lineTo(rim[0][0], y0 + pitch + 1);
        c.closePath();
      };
      pen.form(snow, air(0), 0.012);
      pen.form(sky, air(0.055), 0);

      for (const m of mountains) {
        if (Math.abs(m.x) > halfX + span / 2 + 0.2) continue;
        pen.at(m.x, y0, 1, (p) => {
          const own = rolls(at(row, m.col, 1), 24);
          const cave = (q: Pen, air: string, k: number): Cave => ({ pen: q, look, line, air, tones, color, own: at(row, m.col, k) });
          const rock = pick(rocks, wrap(m.col + row * 2 + Math.floor(firstRock * 3), 3) / 3);
          const crest = steps.map((s): Dot => [s, m.ridge(s)]);
          const floor = pitch + 1.1;
          p.poly(rock[0], [...crest, [span / 2, floor], [-span / 2, floor]], 0);
          // Layers, folded a little
          let deepness = 0;
          for (let j = 1; j < 9; j++) {
            deepness += 0.2 + own[j] * 0.14;
            const fold = own[9] * TAU;
            p.facet(rock[j % rock.length], ...crest.map(([s, y]): Dot => [s, y * (1 - j * 0.11) + deepness + 0.05 * Math.sin(s * 4 + fold + j * 0.5)]), [span / 2, floor], [-span / 2, floor]);
          }
          for (let i = 0; i < 9; i++) {
            const [u, v] = [own[10 + i], own[23 - i]];
            const [x, y] = [(u - 0.5) * 1.9, -0.3 + v * 1.7];
            if (y > m.ridge(x) + 0.2) p.line(withAlpha(line, 0.35), 0.014, [x, y], [x + 0.05 + u * 0.05, y - 0.01]);
          }
          // Meadows, then snow
          for (const side of [-1, 1]) {
            const slope = steps.filter((s) => s * side >= span * 0.24).map((s): Dot => [s, m.ridge(s)]);
            p.facet(meadow, ...slope, ...slope.map(([s, y]): Dot => [s, y + 0.035 + 0.05 * Math.abs(Math.sin(s * 5))]).reverse());
          }
          const cap = steps.filter((s) => Math.abs(s) <= span * 0.215).map((s): Dot => [s, m.ridge(s)]);
          const under = cap.map(([s, y], i): Dot => [s, y + (i === 0 || i === cap.length - 1 ? 0 : 0.05 + 0.15 * (1 - Math.abs(s) / (span * 0.215)) + (i % 2) * 0.07)]).reverse();
          p.facet(lerpColor(snow, sky, 0.5), ...cap, ...under.map(([s, y]): Dot => [s, y + 0.022]));
          p.facet(snow, ...cap, ...under);
          p.line(deep(look, rock[0], 0.72), 0.014, ...crest);

          // The line, from the upper to the lower portal
          const kind = wrap(m.col + row + Math.floor(firstKind * 3), 3);
          const [xIn, xOut] = [m.portal(high, -1), m.portal(low, 1)];
          const reach = (y: number) => Math.min(m.portal(y, -1), m.portal(y, 1), 0.98) - 0.12 - bore / 2;
          const track: Dot[] = [[-xIn - 0.1, high]];
          const passes: number[] = [];
          const turn = (x: number, y1: number, y2: number, side: number) => {
            const r = (y2 - y1) / 2;
            for (let i = 0; i <= 8; i++) track.push([x + side * Math.sin((i / 8) * Math.PI) * Math.min(r, 0.17), (y1 + y2) / 2 - Math.cos((i / 8) * Math.PI) * r]);
          };
          const farParts: Dot[][] = [];
          const nearParts: Dot[][] = [];
          if (kind === 1) { // A spiral, wider with every round
            const rounds = tunnels + 1;
            const fall = drop / rounds;
            const spot = (t: number): Dot => {
              const r = mix(Math.min(0.24, reach(high) - 0.02), 0.56, t / rounds);
              return [r * Math.sin(t * TAU), high + t * fall - ((1 - Math.cos(t * TAU)) / 2) * fall];
            };
            nearParts.push([[-xIn - 0.1, high]]);
            for (let i = 0; i <= rounds * 32; i++) {
              const t = i / 32;
              const far = Math.cos(t * TAU) < -0.05;
              const here = spot(t);
              if (far) {
                if (Math.cos((t - 1 / 32) * TAU) >= -0.05) farParts.push([spot(t - 1 / 32)]);
                farParts[farParts.length - 1].push(here);
              } else {
                if (i > 0 && Math.cos((t - 1 / 32) * TAU) < -0.05) { farParts[farParts.length - 1].push(here); nearParts.push([]); }
                nearParts[nearParts.length - 1].push(here);
              }
              track.push(here);
            }
            nearParts[nearParts.length - 1].push([xOut + 0.1, low]);
          } else {
            const bends = kind === 2 ? 1 : tunnels;
            const fall = drop / (bends * 2);
            for (let k = 0; k < bends; k++) {
              const [y1, y2, y3] = [0, 1, 2].map((n) => high + (k * 2 + n) * fall);
              turn(Math.min(reach(y1), reach(y2)) - 0.03, y1, y2, 1);
              turn(-Math.min(reach(y2), reach(y3)) + 0.03, y2, y3, -1);
            }
            nearParts.push(track);
          }
          track.push([xOut + 0.1, low]);

          // A station where the mountain is thickest
          const middle = (high + low) / 2;
          const hall = 0.3 * small;
          if (kind === 2) p.form(tube, (c) => {
            c.moveTo(-0.46, middle + 0.13 * small);
            c.lineTo(-0.46, middle - hall * 0.4);
            c.bezierCurveTo(-0.4, middle - hall * 1.05, 0.4, middle - hall * 1.05, 0.46, middle - hall * 0.4);
            c.lineTo(0.46, middle + 0.13 * small);
            c.closePath();
          }, 0.034, line);
          const bed = (parts: readonly Dot[][], air: string) => {
            for (const part of parts) {
              p.stroke(line, bore + 0.036, (c) => { for (const spot of part) c.lineTo(...spot); });
              p.stroke(air, bore, (c) => { for (const spot of part) c.lineTo(...spot); });
              p.stroke(lerpColor(air, line, 0.62), 0.017, (c) => {
                for (let i = 1; i < part.length; i++) {
                  const [a, b] = [part[i - 1], part[i]];
                  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
                  if (Math.abs(b[0] - a[0]) < long * 0.55) continue;
                  const count = Math.max(1, Math.round(long / 0.06));
                  for (let k = 0; k < count; k++) {
                    const [x, y] = between(a, b, k / count);
                    c.moveTo(x, y + bore * 0.35);
                    c.lineTo(x, y + bore * 0.42);
                  }
                }
              });
              p.stroke(line, 0.013, (c) => { for (const [x, y] of part) c.lineTo(x, y + bore * 0.35); });
            }
          };
          p.clip((c) => {
            for (const spot of crest) c.lineTo(...spot);
            c.lineTo(span / 2, floor);
            c.lineTo(-span / 2, floor);
          }, () => {
            bed(farParts, tubeFar);
            bed(nearParts, tube);
          });
          if (kind === 2) p.flat(tube, -0.44, middle - bore / 2 - 0.022, 0.88, 0.05);

          // Trains
          const lengths = [0];
          for (let i = 1; i < track.length; i++) lengths.push(lengths[i - 1] + Math.hypot(track[i][0] - track[i - 1][0], track[i][1] - track[i - 1][1]));
          const total = lengths[lengths.length - 1];
          const spotAt = (s: number): [number, number, number] => {
            const i = Math.max(1, Math.min(track.length - 1, lengths.findIndex((l) => l >= s)));
            const [a, b] = [track[i - 1], track[i]];
            const [x, y] = between(a, b, (s - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1));
            return [x, y, Math.atan2(b[1] - a[1], b[0] - a[0])];
          };
          // Level pieces are long enough for a train
          const stops: number[] = [];
          if (kind === 1) for (let t = 0; t <= tunnels + 1; t++) stops.push(lengths[1 + t * 32] + (t === 0 ? -0.05 : t === tunnels + 1 ? 0.12 : 0));
          else for (let i = 1; i < track.length; i++) if (lengths[i] - lengths[i - 1] > 0.3) stops.push((lengths[i] + lengths[i - 1]) / 2 + (i === 1 ? -0.02 : 0));
          stops.forEach((stop, i) => {
            const [chance, sort, style, direction, load] = rolls(at(row, m.col, 20 + i), 5);
            const inStation = kind === 2 && i === 1;
            if (!inStation && chance > trains * (i % 2 ? 0.62 : 0.95)) return;
            const free = kind === 1 ? 0.5 : i === 0 || i === stops.length - 1 ? 0.75 : 0.9;
            const count = Math.max(2, Math.min(4, Math.floor(free / car)));
            const livery = pick(liveries, wrap(i + m.col + row + (sort < 0.25 ? 1 : 0), 2) / 2);
            const onward = direction < 0.5 ? 1 : -1;
            for (let k = 0; k < count; k++) {
              const [x, y, angle] = spotAt(Math.max(0, Math.min(total, stop + onward * ((count - 1) / 2 - k) * car * 1.05)));
              const left = Math.cos(angle) * onward < 0;
              const tilt = Math.cos(angle) < 0 ? angle - Math.PI : angle;
              const freight = k > 1 && load < 0.5 ? (load < 0.25 ? 3 : 4) : 2;
              p.at(x, y + bore * 0.34, car, (q) => drawCar(cave(q, tube, 40 + i * 6 + k), k === 0 ? Math.floor(style * 3) : freight, livery, k === 0), tilt, left, 0.045);
              if (k === 0 && style < 1 / 3) for (const n of [0, 1, 2]) p.disc(withAlpha(pale, 0.92), x + (left ? -1 : 1) * car * (0.26 - n * 0.42), y - bore * 0.42 + n * 0.004, 0.02 + n * 0.009);
            }
          });

          // People on the platform, in front of the train
          if (kind === 2) {
            const edge = middle + 0.125 * small;
            p.box(lerpColor(rock[1], pale, 0.35), -0.45, edge - 0.03, 0.9, 0.055, 0.01, 0.012);
            p.line(color(46, 0.8), 0.012, [-0.43, edge - 0.02], [0.43, edge - 0.02]);
            [-0.32, -0.12, 0.13, 0.33].forEach((x, i) => p.at(x, edge, 0.2 * small, (q) => {
              const c = cave(q, tube, 60 + i);
              if (i === 1) q.box(color(24, 0.48), 0.2, -0.26, 0.3, 0.26, 0.03);
              drawPerson(q, wearIn(c, i === 3 ? { hat: 'cap', hatColor: color(4, 0.5), top: color(215, 0.38), low: color(215, 0.3) } : {}), i === 3 ? { ...STAND, hands: [[-0.16, -0.46], [0.24, -0.94]], face: 0, arms: [1, -1], mood: 'open' } : { ...STAND, hands: [[-0.15, -0.46], i === 0 ? [0.3, -0.92] : [0.17, -0.5]], face: i === 2 ? -1 : 1, mood: i === 0 ? 'laugh' : 'smile' }, { held: [null, i === 3 ? (h) => { h.line(pale, 0.04, [0, 0.05], [0, -0.14]); h.ball(color(140, 0.5), 0, -0.22, 0.1); } : null] });
            }, 0, false, 0.05));
            for (const x of [-0.24, 0.24]) {
              p.line(line, 0.01, [x, middle - hall * 0.84], [x, middle - hall * 0.66]);
              p.ball(color(48, 0.9), x, middle - hall * 0.62, 0.024, 0.018, 0, 0.01);
            }
            p.ball(pale, 0, middle - hall * 0.68, 0.04, 0.04, 0, 0.012);
            p.line(line, 0.009, [0, middle - hall * 0.68 - 0.026], [0, middle - hall * 0.68], [0.018, middle - hall * 0.68 + 0.01]);
          }

          // Portals of cut stone
          for (const [x, y, side] of [[-xIn, high, -1], [xOut, low, 1]] as const) {
            const stone = lerpColor(rock[1], pale, 0.55);
            p.at(x, y, bore, (q) => {
              q.box(stone, side * 0.05 - 0.13, -0.6, 0.26, 1.14, 0.05, 0.07);
              q.box(stone, side * 0.05 - 0.2, -0.72, 0.4, 0.2, 0.05, 0.07);
              q.box(lerpColor(stone, line, 0.3), side * 0.05 - 0.13, 0.3, 0.26, 0.24, 0.05, 0.07);
            });
          }

          // Caves below, as far as the next mountains leave room
          const room = low + bore / 2 + 0.07;
          const drawCave = (x: number, y: number, w: number, size: number, [airIndex, scene]: readonly [number, Scene], k: number) => p.at(x, y, size, (q) => {
            const bumps = Math.round(w * 4);
            const roof = Array.from({ length: bumps + 1 }, (_, i): Dot => [(-0.5 + i / bumps) * w * 0.94, -0.64 - (i % 2) * 0.05 + (i === 0 || i === bumps ? 0.14 : 0)]);
            const hollow = (c: Ctx) => traceSmooth(c, [[-w * 0.53, -0.26], ...roof, [w * 0.53, -0.26], [w * 0.5, 0.02], [w * 0.25, 0.035], [-w * 0.25, 0.035], [-w * 0.5, 0.02]]);
            q.form(airs[airIndex], hollow, 0.06, line);
            scene(cave(q, airs[airIndex], k));
          }, 0, m.mirror, 0.016);
          const size = Math.min(0.56, (1.2 - room) / 0.72);
          const y1 = room + 0.68 * size;
          if (own[0] < 0.3) drawCave(0, y1, 2, size, pick(WIDE, wrap(m.col + row * 3 + Math.floor(firstWide * WIDE.length), WIDE.length) / WIDE.length), 80);
          else for (const s of [0, 1]) drawCave((s - 0.5) * 1.12 * size, y1, 1, size, NARROW[wrap((m.col * 3 + row * 5 + s) * 2 + Math.floor(firstNarrow * NARROW.length), NARROW.length)], 81 + s);
          const y2 = Math.min(1.66, y1 + 0.1 + size * 0.7);
          // The next range has a high bridge under every other mountain
          if (wrap(m.col + row, 2) === 1) {
            drawCave(0, y2, 1, Math.min(size, (y2 - y1 - 0.08) / 0.68), NARROW[wrap((m.col * 3 + row * 5 + 2) * 2 + Math.floor(firstNarrow * NARROW.length), NARROW.length)], 84);
            // Ladders down to them
            for (const [x, from, to] of [[own[7] < 0.5 ? -0.02 : 0.02, y1 + 0.02, y2 - size * 0.62]]) if (to - from > 0.02) p.line(line, 0.03, [x, from], [x, to]);
          }

          // Somebody is always on the top
          const top = wrap(m.col + row * 2 + Math.floor(firstTop * 3), 3);
          if (top === 0) p.at(0.02, m.top + 0.02, 0.2, (q) => {
            q.box(color(20, 0.42), -0.42, -0.5, 0.84, 0.54, 0.02);
            for (const x of [-0.26, 0.06]) q.box(color(48, 0.84), x, -0.34, 0.2, 0.18, 0.02);
            q.blob(snow, [[-0.6, -0.42], [-0.3, -0.74], [0, -0.96], [0.3, -0.74], [0.6, -0.42], [0, -0.56]]);
            for (const k of [0, 1]) q.disc(withAlpha(pale, 0.9), 0.32 + k * 0.14, -0.96 - k * 0.2, 0.09 + k * 0.03);
          }, 0, false, 0.05);
          else if (top === 1) p.at(0, m.top + 0.02, 0.24, (q) => { // A chamois, unimpressed
            const coat = color(28, 0.44);
            for (const [x, x2] of [[-0.24, -0.1], [-0.16, -0.04], [0.16, 0.04], [0.24, 0.1]]) q.limb(coat, [[x, -0.36], [x2, 0]], [0.045, 0.03]);
            q.blob(coat, [[-0.34, -0.52], [0, -0.6], [0.28, -0.62], [0.32, -0.42], [0, -0.34], [-0.3, -0.36]]);
            q.limb(coat, [[0.24, -0.54], [0.36, -0.8]], [0.09, 0.06]);
            q.limb(coat, [[0.34, -0.84], [0.54, -0.76]], [0.075, 0.04]);
            q.limb(line, [[0.34, -0.9], [0.32, -1.08], [0.22, -1.1]], [0.025, 0.02, 0.012]);
            q.disc(line, 0.41, -0.85, 0.018);
          }, 0, false, 0.045);
          else p.at(0, m.top + 0.02, 0.24, (q) => drawPerson(q, wearIn(cave(q, sky, 90), { hat: 'bobble' }), { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.28, -1.04], [0.28, -1.04]], feet: [[-0.12, 0], [0.12, 0]], face: 0, arms: [-1, 1], mood: 'laugh' }), 0, false, 0.045);

          // Firs and huts on the meadows
          for (const [n, s] of [-0.92, -0.8, 0.66, 0.8, 0.94].entries()) {
            const x = (s + (own[n + 10] - 0.5) * 0.08) * (span / 2);
            const y = m.ridge(x);
            if (Math.abs(x - xOut) < 0.1 || Math.abs(x + xIn) < 0.1) continue;
            if (x > xOut || (x < 0 && y > glen)) continue;
            if (n === 3) p.at(x, y + 0.02, 0.19, (q) => {
              q.box(color(24, 0.44), -0.4, -0.5, 0.8, 0.6, 0.02);
              q.box(color(48, 0.84), -0.24, -0.36, 0.22, 0.2, 0.02);
              q.box(color(150, 0.36), 0.08, -0.36, 0.2, 0.4, 0.02);
              q.poly(color(6, 0.46), [[-0.56, -0.44], [0, -0.88], [0.56, -0.44]]);
            }, 0, false, 0.05);
            else p.at(x, y + 0.02, 0.2 + own[n + 15] * 0.07, (q) => {
              q.box(color(28, 0.36), -0.06, -0.16, 0.12, 0.2, 0, 0.03);
              for (const [w, t] of [[0.32, 0.12], [0.24, 0.42]]) q.poly(color(155, night ? 0.3 : 0.34), [[-w, -t], [0, -t - 0.62], [w, -t]], 0.045);
            });
          }
        }, 0, m.mirror);
      }

      // Bridges between the mountains; every other one is high
      for (const [i, m] of mountains.entries()) {
        const next = mountains[i + 1];
        if (!next || Math.abs(m.x + span / 2) > halfX + 1.2) continue;
        const up = m.mirror;
        const [level, side] = up ? [high, -1] : [low, 1];
        const [from, to] = [m.x + m.portal(level, side), next.x - next.portal(level, side)];
        const ground = y0 + (up ? glen : meadowFloor);
        const deck = y0 + level + bore * 0.35;
        const [chance, sort, style, direction, extra] = rolls(at(row, m.col, 3), 5);
        const stone = lerpColor(rockTone(36, 0.6), pale, night ? 0.1 : 0.35);
        const middle = (from + to) / 2;
        if (up) {
          const count = Math.max(3, Math.round((to - from) / 0.2));
          const wide = (to - from) / count;
          pen.form(stone, (c) => {
            c.moveTo(from - 0.03, deck);
            c.lineTo(to + 0.03, deck);
            for (let k = count; k > 0; k--) {
              const [xa, xb] = [from + k * wide - wide * 0.17, from + (k - 1) * wide + wide * 0.17];
              const base = (x: number) => {
                const owner = x < m.x + span / 2 ? m : next;
                return y0 + owner.ridge(real(owner, x - owner.x)) + 0.02;
              };
              if (k === count) c.lineTo(to + 0.03, base(xa));
              c.lineTo(xa, Math.max(deck + 0.06, base(xa)));
              c.lineTo(xa, deck + 0.05 + wide * 0.33);
              c.bezierCurveTo(xa, deck + 0.035, xb, deck + 0.035, xb, deck + 0.05 + wide * 0.33);
              c.lineTo(xb, Math.max(deck + 0.06, base(xb)));
            }
            c.lineTo(from - 0.03, deck + 0.05);
            c.closePath();
          }, 0.014);
          pen.at(middle, ground, 0.2, (p) => {
            const c: Cave = { pen: p, look, line, air: sky, tones, color, own: at(row, m.col, 4) };
            if (extra < 0.5) drawPerson(p, wearIn(c, { hat: 'straw' }), { ...STAND, hands: [[-0.15, -0.46], [0.28, -1.0]], face: 0, arms: [1, -1], mood: 'laugh' });
          }, 0, false, 0.05);
        } else {
          pen.box(stone, from - 0.03, deck, to - from + 0.06, 0.05, 0, 0.012);
        }
        pen.line(line, 0.014, [from - 0.02, deck], [to + 0.02, deck]);
        if (chance < trains + 0.12) {
          const count = Math.max(2, Math.min(4, Math.floor((to - from) / car)));
          const livery = pick(liveries, wrap(i + row + (up ? 1 : 0) + (sort < 0.3 ? 1 : 0), 2) / 2);
          const left = direction < 0.5;
          for (let k = 0; k < count; k++) {
            const x = middle + (left ? -1 : 1) * ((count - 1) / 2 - k) * car * 1.05;
            pen.at(x, deck, car, (q) => drawCar({ pen: q, look, line, air: sky, tones, color, own: at(row, m.col, 5 + k) }, k === 0 ? Math.floor(style * 3) : k > 1 && extra < 0.4 ? (extra < 0.2 ? 3 : 4) : 2, livery, k === 0), 0, left, 0.045);
            if (k === 0 && style < 1 / 3) for (const n of [0, 1, 2]) pen.disc(withAlpha(pale, 0.92), x + (left ? -1 : 1) * car * (0.26 - n * 0.45), deck - car * (0.84 + n * 0.12), 0.024 + n * 0.012);
          }
        }
      }
    }
    ctx.restore();
  },
};
