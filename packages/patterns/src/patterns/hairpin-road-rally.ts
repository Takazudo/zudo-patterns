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
  { type: 'slider', key: 'roadWidth', label: 'Road Width', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hairpins', label: 'Hairpins', min: 3, max: 8, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── The road ─────────

interface Mark {
  x: number;
  y: number;
  /** Heading of the road */
  turn: number;
  /** Width of the road */
  w: number;
}

interface Pass {
  marks: Mark[];
  /** From where to where in `marks` a straight leg runs */
  legs: [number, number][];
  /** The outermost place of every bend, and on which side it lies */
  bends: (Mark & { side: number; r: number })[];
}

/** Half the room that the road has at a height, the foot being 0 and the pass -1.5 */
const reachAt = (y: number) => mix(1.06, 0.2, Math.min(1, Math.max(0, -y / 1.5)));

function foldRoad(hairpins: number, width: number, first: number): Pass {
  const q = 0.86;
  const powers = Array.from({ length: hairpins + 1 }, (_, i) => q ** i);
  const share = powers.slice(0, -1).reduce((sum, p) => sum + 2 * p, 0) + powers.reduce((sum, p) => sum + 0.9 * p, 0);
  const r0 = 1.5 / share;
  const marks: Mark[] = [];
  const legs: [number, number][] = [];
  const bends: Pass['bends'] = [];
  const widthAt = (r: number) => Math.min(1.5, 1.12 * width) * r;
  let [x, y, side] = [-first * 1.5, 0.1, first];
  const run = (toX: number, toY: number, wide: number) => {
    const from = marks.length;
    const before = marks[from - 1]?.w ?? wide * 1.1;
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      marks.push({ x: mix(x, toX, t), y: mix(y, toY, t), turn: Math.atan2(toY - y, toX - x), w: mix(before, wide, t) });
    }
    legs.push([from, marks.length - 1]);
    [x, y] = [toX, toY];
  };
  for (let j = 0; j < hairpins; j++) {
    const r = r0 * q ** j;
    const centre = y - 0.9 * r - r;
    const cx = side * (reachAt(centre) - r);
    run(cx, centre + r, widthAt(r));
    const w = marks[marks.length - 1].w;
    for (let i = 1; i < 12; i++) {
      const a = Math.PI / 2 - (i / 12) * Math.PI;
      marks.push({ x: cx + side * Math.cos(a) * r, y: centre + Math.sin(a) * r, turn: Math.atan2(-Math.cos(a), side * Math.sin(a)), w });
    }
    bends.push({ x: cx + side * r, y: centre, turn: -Math.PI / 2, w, side, r });
    [x, y] = [cx, centre - r];
    side = -side;
  }
  const last = r0 * q ** hairpins;
  run(side * 0.06, y - 0.9 * last, widthAt(last) * 0.9);
  return { marks, legs, bends };
}

interface Land {
  line: string;
  road: string;
  edge: string;
  wall: string;
  meadow: string;
  dark: string;
  bright: string;
  rock: string;
  snow: string;
  fir: string;
  firLight: string;
  wood: string;
  roof: string;
  kerb: string;
  haze: string;
}

function drawRoad(pen: Pen, { marks, bends }: Pass, land: Land) {
  /** A ribbon of the road, `a` and `b` in half widths across it, moved down by `drop` widths */
  const ribbon = (color: string, a: number, b: number, drop: number, rim = 0) => pen.form(color, (c) => {
    const edge = (k: number) => marks.map(({ x, y, turn, w }): Dot => [x - (Math.sin(turn) * k * w) / 2, y + (Math.cos(turn) * k * w) / 2 + drop * w]);
    for (const point of edge(a)) c.lineTo(...point);
    for (const point of edge(b).reverse()) c.lineTo(...point);
    c.closePath();
  }, rim, land.line);
  ribbon(withAlpha(land.line, 0.22), -1.1, 1.1, 0.62);
  ribbon(land.wall, -1.12, 1.12, 0.34, 0.012);
  // Stones of the wall
  if (pen.pixel > 90) pen.stroke(lerpColor(land.wall, land.line, 0.45), 0.006, (c) => {
    marks.forEach(({ x, y, w }, i) => {
      if (i % 2 === 0) for (const s of [-1, 1]) {
        c.moveTo(x, y + s * w * 0.5 + w * 0.12);
        c.lineTo(x, y + s * w * 0.5 + w * 0.4);
      }
    });
  });
  ribbon(land.edge, -1.12, 1.12, 0, 0.012);
  ribbon(land.road, -0.9, 0.9, 0);
  ribbon(lerpColor(land.road, land.line, 0.1), 0.35, 0.9, 0);
  // Kerb stones around the bends
  for (const { x, y, side, r, w } of bends) {
    const count = 9;
    for (let i = 0; i < count; i++) {
      const [a, b] = [i, i + 1].map((k) => (k / count - 0.5) * Math.PI);
      const [inner, outer] = [r + w * 0.4, r + w * 0.62];
      const cx = x - side * r;
      pen.poly(i % 2 ? land.kerb : land.snow, [[cx + side * Math.cos(a) * inner, y + Math.sin(a) * inner], [cx + side * Math.cos(a) * outer, y + Math.sin(a) * outer], [cx + side * Math.cos(b) * outer, y + Math.sin(b) * outer], [cx + side * Math.cos(b) * inner, y + Math.sin(b) * inner]], 0.006);
    }
  }
}

// ── Vehicles, about two units long, wheels at y = 0, on the way to the right ─────────

interface Garage {
  look: Look;
  line: string;
  /** Paint of the car, and a second colour */
  paint: string;
  trim: string;
  glass: string;
  tyre: string;
  hay: string;
  wood: string;
  shell: string;
  leaf: string;
  crowd: () => Wear;
}

type Vehicle = (pen: Pen, garage: Garage) => void;

function wheel(pen: Pen, { tyre, look }: Garage, x: number, r: number) {
  pen.ball(tyre, x, -r, r);
  pen.disc(lerpColor(look.pale, tyre, 0.15), x, -r, r * 0.52);
  pen.disc(tyre, x, -r, r * 0.16);
}

/** Head and shoulders in a window or behind a wheel */
function rider(pen: Pen, wear: Wear, x: number, y: number, size: number, mood: Mood = 'smile', face: -1 | 0 | 1 = 1) {
  pen.at(x, y, size, (p) => {
    p.blob(wear.top, [[0, -0.1], [0.7, 0.1], [0.95, 0.9], [-0.95, 0.9], [-0.7, 0.1]]);
    p.at(0.08 * face, -0.86, 0.82, (h) => drawHead(h, wear, face, mood), 0, false, 0.15);
  }, 0, false, 0.13);
}

const goggles = (color: string) => (p: Pen) => {
  p.line(p.look.ink, 0.18, [-0.9, -0.12], [0.6, -0.14]);
  p.ball(color, 0.5, -0.1, 0.32, 0.28);
};

function streamer(pen: Pen, color: string, x: number, y: number, s: number) {
  pen.limb(color, [[x, y], [x - 0.3 * s, y - 0.08 * s], [x - 0.6 * s, y + 0.05 * s], [x - 0.92 * s, y - 0.06 * s]], [0.05 * s, 0.07 * s, 0.075 * s, 0.05 * s]);
}

const puffs = (pen: Pen, x: number, y: number) => {
  for (const [dx, r] of [[0, 0.09], [-0.17, 0.12], [-0.38, 0.09]]) pen.disc(lerpColor(pen.look.pale, pen.look.ink, 0.12), x + dx, y - r * 0.6, r);
};

function bicycle(pen: Pen, g: Garage, x: number, wear: Wear) {
  pen.at(x, 0, 1, (p) => {
    for (const w of [-0.3, 0.3]) {
      p.stroke(g.tyre, 0.05, (c) => c.arc(w, -0.24, 0.22, 0, TAU));
      p.disc(g.tyre, w, -0.24, 0.04);
    }
    p.line(g.paint, 0.055, [-0.3, -0.24], [-0.06, -0.24], [0.22, -0.52], [-0.14, -0.52], [-0.06, -0.24]);
    p.line(g.paint, 0.055, [0.3, -0.24], [0.2, -0.62], [0.3, -0.64]);
    p.line(g.line, 0.06, [-0.24, -0.56], [-0.06, -0.56]);
    drawPersonAt(p, wear, { hip: [-0.13, -0.6], neck: [0.05, -0.86], hands: [[0.26, -0.64], [0.29, -0.64]], feet: [[-0.1, -0.15], [0.02, -0.3]], face: 1, mood: 'puff' }, 1);
  });
}

function drawPersonAt(pen: Pen, wear: Wear, pose: Pose, size: number, extra: Extras = {}) {
  pen.at(0, 0, size, (p) => drawPerson(p, wear, pose, extra), 0, false, 0.034);
}

const VEHICLES: readonly Vehicle[] = [
  (pen, g) => { // The round one
    puffs(pen, -1.02, -0.12);
    pen.blob(g.paint, [[-0.92, -0.2], [-0.84, -0.5], [-0.5, -0.66], [-0.36, -1.0], [0.1, -1.08], [0.44, -0.72], [0.82, -0.6], [0.94, -0.3], [0.86, -0.14], [-0.86, -0.12]]);
    const window = (c: Ctx) => {
      c.moveTo(-0.34, -0.62);
      c.quadraticCurveTo(-0.3, -0.96, 0.04, -0.98);
      c.quadraticCurveTo(0.26, -0.9, 0.36, -0.62);
      c.closePath();
    };
    pen.form(g.glass, window);
    pen.clip(window, () => rider(pen, { ...g.crowd(), hat: 'cap' }, 0.06, -0.6, 0.2));
    pen.line(g.line, 0.03, [0.0, -0.6], [-0.02, -0.18]);
    pen.flat(g.trim, -0.9, -0.36, 1.78, 0.07);
    for (const x of [-0.5, 0.54]) {
      pen.disc(g.line, x, -0.22, 0.27);
      wheel(pen, g, x, 0.2);
    }
    pen.ball(g.look.pale, 0.87, -0.42, 0.07, 0.09);
  },
  (pen, g) => { // Open, with goggles and a dog that has goggles too
    const wear = { ...g.crowd(), hat: 'helmet' as const };
    streamer(pen, g.trim, 0.0, -0.76, 0.9);
    pen.at(0.02, -0.52, 0.24, (p) => {
      p.blob(wear.top, [[0, -0.1], [0.7, 0.1], [0.95, 0.9], [-0.95, 0.9], [-0.7, 0.1]]);
      p.at(0.08, -0.86, 0.86, (h) => { drawHead(h, wear, 1, 'laugh'); goggles(g.glass)(h); }, 0, false, 0.15);
    }, 0, false, 0.12);
    pen.at(-0.46, -0.6, 0.23, (p) => {
      const coat = lerpColor(g.wood, g.look.pale, 0.3);
      p.limb(g.wood, [[-0.3, -0.7], [-0.9, -0.6], [-1.2, -0.9]], [0.24, 0.28, 0.12]);
      p.blob(coat, [[0, -1.1], [0.4, -0.9], [1.05, -0.5], [1.0, -0.2], [0.4, -0.1], [0.4, 0.7], [-0.5, 0.7], [-0.6, -0.5]]);
      p.ball(g.line, 1.02, -0.45, 0.14);
      goggles(g.glass)(p);
      p.ball(g.glass, 0.24, -0.6, 0.28, 0.26);
    }, 0, false, 0.12);
    pen.blob(g.paint, [[-1.0, -0.36], [-0.8, -0.6], [-0.3, -0.58], [0.26, -0.56], [0.9, -0.52], [1.02, -0.3], [0.9, -0.14], [-0.9, -0.14]]);
    pen.poly(g.glass, [[0.28, -0.56], [0.4, -0.84], [0.46, -0.84], [0.36, -0.55]]);
    pen.flat(g.trim, -0.4, -0.42, 1.3, 0.09);
    for (const x of [-0.58, 0.62]) wheel(pen, g, x, 0.23);
    pen.ball(g.look.pale, 0.98, -0.38, 0.07, 0.08);
  },
  (pen, g) => { // Hay, and a hen that has not asked for a ride
    pen.blob(g.hay, [[-1.3, -0.4], [-1.36, -0.9], [-1.0, -1.24], [-0.5, -1.2], [-0.2, -0.9], [-0.24, -0.4]]);
    for (let i = 0; i < 9; i++) pen.line(lerpColor(g.hay, g.line, 0.32), 0.03, [-1.22 + (i % 5) * 0.2, -0.56 - (i % 3) * 0.2], [-1.1 + (i % 5) * 0.2, -0.64 - (i % 3) * 0.2]);
    pen.box(g.wood, -1.32, -0.46, 1.12, 0.16, 0.02);
    pen.line(g.line, 0.05, [-0.2, -0.36], [0.06, -0.36]);
    wheel(pen, g, -0.86, 0.22);
    pen.at(-0.8, -1.18, 0.3, (p) => {
      p.blob(g.look.pale, [[-0.7, -0.7], [-0.3, -0.4], [0.2, -0.6], [0.3, -1.0], [0.6, -0.9], [0.5, -0.3], [0.1, 0], [-0.4, -0.05]]);
      p.blob(g.trim, [[0.3, -0.98], [0.32, -1.2], [0.5, -1.1], [0.62, -1.16], [0.6, -0.92]]);
      p.poly(g.hay, [[0.58, -0.88], [0.8, -0.8], [0.58, -0.74]]);
      p.disc(g.line, 0.46, -0.86, 0.05);
    }, 0, false, 0.1);
    rider(pen, { ...g.crowd(), hat: 'straw' }, 0.22, -0.72, 0.2);
    pen.box(g.paint, 0.36, -0.7, 0.6, 0.36, [0.04, 0.12, 0.04, 0.04]);
    pen.box(g.paint, 0.04, -0.62, 0.36, 0.3, 0.03);
    for (const x of [0.52, 0.66, 0.8]) pen.line(g.line, 0.03, [x, -0.62], [x, -0.44]);
    pen.box(g.line, 0.62, -1.04, 0.07, 0.34);
    puffs(pen, 0.62, -1.12);
    wheel(pen, g, 0.2, 0.34);
    wheel(pen, g, 0.82, 0.2);
  },
  (pen, g) => { // Two on bicycles
    bicycle(pen, g, -0.5, { ...g.crowd(), hat: 'cap', legs: 'shorts', sleeve: 0.4 });
    bicycle(pen, { ...g, paint: g.trim }, 0.5, { ...g.crowd(), hat: 'cap', legs: 'shorts', sleeve: 0.4 });
  },
  (pen, g) => { // The tortoise has trained all winter
    for (const x of [-0.46, 0.4]) pen.limb(g.leaf, [[x, -0.3], [x + 0.08, -0.04]], [0.13, 0.1]);
    pen.limb(g.leaf, [[-0.6, -0.26], [-0.86, -0.16]], [0.08, 0.03]);
    pen.limb(g.leaf, [[0.5, -0.36], [0.74, -0.6], [0.8, -0.78]], [0.13, 0.11, 0.1]);
    pen.ball(g.leaf, 0.86, -0.86, 0.2, 0.17);
    pen.blob(g.shell, [[-0.72, -0.28], [-0.6, -0.66], [-0.1, -0.94], [0.36, -0.72], [0.58, -0.3], [0, -0.2]]);
    for (const [x, y] of [[-0.36, -0.56], [0, -0.7], [0.26, -0.5], [-0.06, -0.42]]) pen.poly(lerpColor(g.shell, g.look.pale, 0.35), [0, 1, 2, 3, 4, 5].map((i) => polar(0.13, (i / 6) * TAU, x, y)));
    pen.line(g.look.pale, 0.08, [-0.7, -0.28], [0, -0.2], [0.56, -0.29]);
    pen.disc(g.line, 0.93, -0.9, 0.03);
    pen.curve(g.line, 0.03, [[0.88, -0.78], [0.95, -0.76], [1.02, -0.8]]);
    pen.blob(g.paint, [[0.66, -0.94], [0.72, -1.06], [0.9, -1.1], [1.04, -0.98], [0.86, -0.97]]);
    streamer(pen, g.trim, 0.66, -0.62, 0.6);
  },
  (pen, g) => { // Melons on three wheels
    for (const [x, y] of [[-0.88, -0.62], [-0.58, -0.62], [-0.28, -0.62], [-0.72, -0.84], [-0.42, -0.84], [-0.56, -1.04]]) {
      pen.ball(g.leaf, x, y, 0.17, 0.16);
      for (const k of [-0.07, 0.03]) pen.curve(lerpColor(g.leaf, g.look.pale, 0.55), 0.035, [[x + k, y - 0.13], [x + k * 2, y], [x + k, y + 0.13]]);
    }
    pen.box(g.trim, -1.08, -0.56, 1.02, 0.32, 0.03);
    pen.blob(g.paint, [[-0.02, -0.2], [-0.02, -1.0], [0.36, -1.02], [0.62, -0.6], [0.86, -0.46], [0.86, -0.2]]);
    pen.poly(g.glass, [[0.12, -0.6], [0.12, -0.88], [0.34, -0.9], [0.5, -0.6]]);
    pen.clip((c) => c.rect(0.1, -0.9, 0.42, 0.3), () => rider(pen, g.crowd(), 0.24, -0.56, 0.16));
    wheel(pen, g, -0.66, 0.19);
    wheel(pen, g, 0.62, 0.19);
  },
  (pen, g) => { // Grandmother sits in the sidecar
    streamer(pen, g.trim, -0.02, -0.98, 0.8);
    pen.blob(g.paint, [[-0.3, -0.3], [-0.2, -0.54], [0.2, -0.56], [0.4, -0.4], [0.3, -0.24]]);
    pen.line(g.line, 0.07, [0.36, -0.24], [0.62, -0.24], [0.34, -0.7], [0.48, -0.78]);
    drawPersonAt(pen, { ...g.crowd(), hat: 'helmet' }, { hip: [-0.02, -0.6], neck: [0.06, -0.92], hands: [[0.44, -0.74], [0.48, -0.74]], feet: [[0.16, -0.2], [0.22, -0.2]], face: 1, mood: 'laugh' }, 1);
    wheel(pen, g, 0.64, 0.24);
    rider(pen, { ...g.crowd(), hat: 'scarf' }, -0.56, -0.62, 0.21, 'open');
    pen.blob(g.trim, [[-1.0, -0.34], [-0.9, -0.62], [-0.4, -0.6], [-0.02, -0.4], [-0.1, -0.2], [-0.84, -0.18]]);
    wheel(pen, g, -0.52, 0.2);
  },
  (pen, g) => { // Built at home, with a cushion
    const [a, b] = [{ ...g.crowd(), child: true }, { ...g.crowd(), child: true, hat: 'bobble' as const }];
    drawPersonAt(pen, a, { hip: [-0.86, -0.42], neck: [-0.62, -0.72], hands: [[-0.42, -0.6], [-0.4, -0.56]], feet: [[-1.18, -0.06], [-0.84, 0]], face: 1, mood: 'puff' }, 0.94);
    rider(pen, b, 0.04, -0.5, 0.2, 'open');
    pen.poly(g.wood, [[-0.5, -0.16], [-0.44, -0.58], [-0.24, -0.6], [-0.2, -0.42], [0.62, -0.36], [0.86, -0.16]]);
    for (const x of [-0.2, 0.2]) pen.line(lerpColor(g.wood, g.line, 0.4), 0.025, [x, -0.38], [x + 0.02, -0.18]);
    pen.line(g.line, 0.045, [0.3, -0.38], [0.24, -0.6]);
    for (const x of [-0.3, 0.58]) wheel(pen, g, x, 0.17);
  },
  (pen, g) => { // Ice cream comes last and arrives first
    pen.box(g.look.pale, -0.92, -0.96, 1.3, 0.76, 0.1);
    pen.blob(g.paint, [[0.3, -0.18], [0.3, -0.92], [0.56, -0.88], [0.74, -0.54], [0.94, -0.42], [0.92, -0.18]]);
    pen.flat(g.paint, -0.92, -0.44, 1.3, 0.24);
    pen.box(g.glass, -0.66, -0.8, 0.7, 0.3, 0.02);
    pen.clip((c) => c.rect(-0.66, -0.8, 0.7, 0.3), () => rider(pen, { ...g.crowd(), hat: 'baker' }, -0.3, -0.5, 0.17, 'smile', 0));
    for (let i = 0; i < 5; i++) pen.poly(i % 2 ? g.look.pale : g.trim, [[-0.7 + i * 0.156, -0.84], [-0.54 + i * 0.156, -0.84], [-0.54 + i * 0.156, -0.7], [-0.7 + i * 0.156, -0.7]], 0.02);
    pen.poly(g.glass, [[0.42, -0.56], [0.42, -0.8], [0.54, -0.8], [0.66, -0.56]]);
    pen.poly(g.hay, [[-0.5, -1.3], [-0.1, -1.3], [-0.3, -0.94]]);
    pen.ball(g.trim, -0.3, -1.38, 0.2, 0.17);
    for (const x of [-0.5, 0.56]) wheel(pen, g, x, 0.2);
  },
  (pen, g) => { // Runs beside the wheel that has gone its own way
    const wear = { ...g.crowd(), hat: 'cap' as const };
    drawPersonAt(pen, wear, { hip: [-0.3, -0.5], neck: [-0.18, -0.82], hands: [[-0.48, -0.66], [0.14, -0.78]], feet: [[-0.62, -0.18], [-0.1, 0]], face: 1, mood: 'open' }, 1.05);
    wheel(pen, g, 0.62, 0.23);
    for (const y of [-0.12, -0.26, -0.4]) pen.line(g.look.pale, 0.03, [0.1, y], [0.3, y]);
  },
];

/** Needs three tries for every bend */
function bus(pen: Pen, g: Garage) {
  pen.box(g.paint, -1.42, -1.16, 2.7, 0.94, [0.2, 0.3, 0.08, 0.08]);
  pen.flat(g.look.pale, -1.42, -0.6, 2.7, 0.1);
  for (let i = 0; i < 5; i++) {
    const x = -1.28 + i * 0.42;
    pen.box(g.glass, x, -1.02, 0.34, 0.36, 0.05);
    pen.clip((c) => c.rect(x, -1.02, 0.34, 0.36), () => rider(pen, g.crowd(), x + 0.17, -0.7, 0.16, i % 2 ? 'open' : 'smile', i % 3 ? 1 : 0));
  }
  pen.box(g.glass, 0.86, -1.02, 0.36, 0.44, [0.04, 0.16, 0.04, 0.04]);
  pen.clip((c) => c.rect(0.86, -1.02, 0.36, 0.44), () => rider(pen, { ...g.crowd(), hat: 'cap' }, 1.0, -0.64, 0.18, 'puff'));
  for (const [x, w, color] of [[-1.1, 0.4, g.trim], [-0.62, 0.5, g.wood], [-0.02, 0.34, g.hay]] as const) pen.box(color, x, -1.4, w, 0.24, 0.04);
  pen.line(g.line, 0.03, [-1.2, -1.17], [0.44, -1.17]);
  for (const x of [-0.92, 0.82]) wheel(pen, g, x, 0.24);
  pen.ball(g.look.pale, 1.26, -0.4, 0.06, 0.08);
}

// ── Beside the road, one unit tall, feet at y = 0 ─────────

type Place = (pen: Pen, land: Land, garage: Garage) => void;

const PLACES: readonly Place[] = [
  (pen, land) => { // A chapel
    pen.box(land.snow, -0.36, -0.5, 0.56, 0.5);
    pen.poly(land.roof, [[-0.46, -0.48], [-0.08, -0.82], [0.3, -0.48]]);
    pen.box(land.snow, 0.1, -0.86, 0.28, 0.86);
    pen.poly(land.roof, [[0.04, -0.84], [0.24, -1.36], [0.44, -0.84]]);
    pen.form(land.line, (c) => { c.arc(0.24, -0.62, 0.07, Math.PI, 0); c.lineTo(0.31, -0.5); c.lineTo(0.17, -0.5); c.closePath(); }, 0);
    pen.form(land.wood, (c) => { c.arc(-0.12, -0.2, 0.09, Math.PI, 0); c.lineTo(-0.03, 0); c.lineTo(-0.21, 0); c.closePath(); });
  },
  (pen, land, g) => { // Cake first, race later
    pen.poly(land.kerb, [[-0.66, 0.06], [0.5, 0.06], [0.72, -0.12], [-0.46, -0.12]], 0.02);
    for (const t of [0.25, 0.5, 0.75]) pen.line(land.snow, 0.04, [mix(-0.66, 0.5, t), 0.06], [mix(-0.46, 0.72, t), -0.12]);
    drawPersonAt(pen, g.crowd(), { hip: [-0.32, -0.14], neck: [-0.3, -0.44], hands: [[-0.12, -0.5], [-0.06, -0.46]], feet: [[-0.06, -0.06], [0.0, -0.02]], face: 1, mood: 'smile' }, 1.0);
    drawPersonAt(pen, { ...g.crowd(), hat: 'straw' }, { hip: [0.42, -0.14], neck: [0.42, -0.44], hands: [[0.5, -0.82], [0.24, -0.3]], feet: [[0.14, -0.04], [0.08, -0.02]], face: -1, mood: 'laugh', arms: [1, -1] }, 1.0);
    pen.box(land.wood, -0.02, -0.18, 0.2, 0.14, 0.03);
  },
  (pen, land) => { // Firs
    for (const [x, h] of [[-0.34, 0.8], [0.3, 0.9], [0, 1.12]]) fir(pen, land, x, 0, h);
  },
  (pen, land, g) => { // Waves with everything there is
    drawPersonAt(pen, g.crowd(), { hip: [-0.2, -0.46], neck: [-0.2, -0.78], hands: [[-0.44, -1.06], [0.02, -1.08]], feet: [[-0.28, 0], [-0.12, 0]], face: 0, mood: 'laugh', arms: [-1, 1] }, 1);
    drawPersonAt(pen, { ...g.crowd(), child: true }, { hip: [0.24, -0.34], neck: [0.24, -0.6], hands: [[0.06, -0.84], [0.44, -0.82]], feet: [[0.16, 0], [0.32, 0]], face: 0, mood: 'laugh', arms: [-1, 1] }, 1);
    for (const [x, y, c] of [[0.02, -1.12, land.kerb], [0.46, -0.86, g.trim]] as const) {
      pen.line(land.wood, 0.03, [x, y], [x + 0.04, y - 0.24]);
      pen.blob(c, [[x + 0.04, y - 0.24], [x + 0.26, y - 0.3], [x + 0.4, y - 0.2], [x + 0.24, y - 0.12], [x + 0.02, y - 0.08]]);
    }
  },
  (pen, land) => { // Cows have seen faster things
    pen.at(0, 0, 0.9, (p) => {
      for (const x of [-0.32, 0.22]) p.limb(land.snow, [[x, -0.3], [x, 0]], [0.06, 0.05]);
      p.blob(land.snow, [[-0.5, -0.6], [0.3, -0.62], [0.42, -0.4], [0.3, -0.22], [-0.42, -0.22], [-0.54, -0.4]]);
      p.disc(land.wood, -0.24, -0.46, 0.14, 0.11);
      p.disc(land.wood, 0.14, -0.52, 0.1, 0.07);
      for (const x of [-0.42, 0.3]) p.limb(land.snow, [[x, -0.3], [x, 0]], [0.065, 0.05]);
      p.limb(land.snow, [[0.3, -0.5], [0.48, -0.66]], [0.12, 0.1]);
      for (const s of [-1, 1]) p.curve(land.line, 0.04, [[0.5 + s * 0.08, -0.82], [0.5 + s * 0.18, -0.9], [0.5 + s * 0.16, -1.0]]);
      p.blob(land.snow, [[0.38, -0.8], [0.62, -0.8], [0.66, -0.6], [0.56, -0.44], [0.46, -0.44], [0.36, -0.6]]);
      p.blob(lerpColor(land.kerb, land.snow, 0.5), [[0.43, -0.52], [0.6, -0.52], [0.6, -0.42], [0.43, -0.42]]);
      for (const x of [0.45, 0.57]) p.disc(land.line, x, -0.66, 0.026);
    });
  },
  (pen, land) => { // Milk and cheese
    pen.box(land.wood, -0.44, -0.42, 0.88, 0.42);
    for (const y of [-0.3, -0.18, -0.06]) pen.line(lerpColor(land.wood, land.line, 0.4), 0.02, [-0.42, y], [0.42, y]);
    pen.poly(land.roof, [[-0.6, -0.38], [-0.4, -0.76], [0.4, -0.76], [0.6, -0.38]]);
    pen.box(land.edge, 0.06, -0.3, 0.2, 0.3);
    pen.box(land.haze, -0.3, -0.32, 0.2, 0.16);
    for (const x of [-0.32, -0.2, -0.08]) pen.disc(land.kerb, x, -0.13, 0.05);
  },
];

function fir(pen: Pen, { fir: dark, firLight, wood }: Land, x: number, y: number, h: number) {
  pen.flat(wood, x - h * 0.05, y - h * 0.16, h * 0.1, h * 0.17);
  pen.form(dark, (c) => {
    c.moveTo(x, y - h);
    for (const [dx, dy] of [[0.17, 0.64], [0.1, 0.64], [0.25, 0.38], [0.15, 0.38], [0.32, 0.12], [-0.32, 0.12], [-0.15, 0.38], [-0.25, 0.38], [-0.1, 0.64], [-0.17, 0.64]]) c.lineTo(x + dx * h, y - dy * h);
    c.closePath();
  });
  pen.facet(firLight, [x - 0.02 * h, y - h * 0.9], [x - 0.04 * h, y - h * 0.16], [x - 0.26 * h, y - h * 0.15]);
}

/** The mountain, foot at y = 0 and the pass at -1.62 */
function mountain(pen: Pen, land: Land, r: readonly number[]) {
  const top = r[0] * 0.14;
  const body: Dot[] = [[-1.9, 0.95], [-1.62, 0.4], [-1.36, -0.12], [-1.2, -0.3], [-1.12, -0.52], [-0.9, -0.72], [-0.78, -0.98], [-0.6, -1.14], [-0.52, -1.34], [-0.34, -1.5], [-0.16, -1.72], [0.02, -1.7], [0.2, -1.84 - top], [0.36, -1.62], [0.44, -1.4], [0.68, -1.16], [0.76, -0.94], [1.0, -0.74], [1.14, -0.44], [1.34, -0.2], [1.44, 0.02], [1.62, 0.4], [1.9, 0.95]];
  const trace = (c: Ctx) => {
    for (const point of body) c.lineTo(...point);
    c.closePath();
  };
  pen.form(land.meadow, trace, 0.02, land.line);
  pen.clip(trace, () => {
    // Sun from the left; the other side lies in the shade
    pen.facet(land.dark, [0.2, -2.1], [0.12, -1.66], [0.3, -1.4], [0.16, -1.1], [0.42, -0.78], [0.3, -0.4], [0.62, 0], [0.56, 1], [2, 1], [2, -2]);
    pen.facet(land.bright, [-0.5, -1.4], [-0.3, -1.1], [-0.62, -0.8], [-0.5, -0.5], [-1.0, -0.2], [-0.9, 1], [-2, 1], [-2, -1.4]);
    // Rock and snow around the pass
    pen.poly(land.rock, [[-0.8, -1.02], [-0.5, -1.12], [-0.34, -1.02], [-0.16, -1.2], [0.06, -1.08], [0.28, -1.22], [0.44, -1.06], [0.8, -1.1], [0.6, -2.2], [-0.6, -2.2]], 0.01);
    pen.facet(lerpColor(land.rock, land.line, 0.24), [0.2, -2.1], [0.12, -1.66], [0.3, -1.4], [0.2, -1.17], [0.28, -1.22], [0.44, -1.06], [0.8, -1.1], [0.6, -2.2]);
    pen.poly(land.snow, [[-0.5, -1.38], [-0.36, -1.4], [-0.24, -1.5], [-0.12, -1.42], [0.04, -1.54], [0.18, -1.46], [0.32, -1.56], [0.5, -1.44], [0.6, -2.2], [-0.6, -2.2]], 0.01);
    pen.facet(lerpColor(land.snow, land.line, 0.16), [0.2, -2.1], [0.13, -1.66], [0.2, -1.47], [0.32, -1.56], [0.5, -1.44], [0.6, -2.2]);
    // Grass
    if (pen.pixel > 90) for (let i = 0; i < 90; i++) {
      const y = 0.3 - ((i * 0.6180339) % 1) * 1.3;
      const x = (((i * 0.7548777) % 1) - 0.5) * 2.7;
      pen.line(lerpColor(land.meadow, land.line, 0.28), 0.007, [x, y], [x + 0.01, y - 0.03], [x + 0.022, y]);
      if (i % 4 === 0) pen.disc(i % 8 ? land.snow : land.kerb, x + 0.05, y - 0.01, 0.012);
    }
  });
}

/** Rock over a piece of road, with a dark mouth at both ends */
function tunnel(pen: Pen, land: Land, { x, y, w, turn }: Mark, long: number) {
  pen.at(x, y, w, (p) => {
    const half = long / 2 - 0.2;
    const mouth = (s: number) => {
      p.form(land.edge, (c) => c.ellipse(s * (half + 0.06), -0.34, 0.5, 1.16, 0, 0, TAU), 0.05);
      p.form(land.line, (c) => c.ellipse(s * (half + 0.1), -0.26, 0.36, 0.94, 0, 0, TAU), 0);
    };
    mouth(-1);
    mouth(1);
    p.poly(land.rock, [[-half - 0.1, 0.86], [-half + 0.06, -0.3], [-half - 0.04, -1.2], [-half * 0.72, -1.86], [-half * 0.3, -2.4], [half * 0.16, -2.12], [half * 0.5, -2.5], [half * 0.84, -1.76], [half + 0.06, -1.1], [half - 0.06, -0.2], [half + 0.12, 0.86], [half * 0.3, 0.72], [-half * 0.4, 0.94]], 0.06);
    for (const [a, b, c] of [[[-0.9, -1.3], [-0.6, -0.8], [-0.7, -0.4]], [[-0.3, -0.2], [0.0, 0.1], [-0.1, 0.5]], [[-1.1, 0.1], [-0.8, 0.3], [-0.84, 0.6]]] as [Dot, Dot, Dot][]) p.line(lerpColor(land.rock, land.line, 0.35), 0.06, a, b, c);
    p.facet(lerpColor(land.rock, land.line, 0.2), [half * 0.16, -2.08], [half * 0.5, -2.44], [half * 0.82, -1.74], [half + 0.02, -1.1], [half - 0.1, -0.2], [half + 0.06, 0.82], [half * 0.3, 0.7], [0.7, -0.4], [0.3, -1.0]);
    p.poly(land.meadow, [[-half * 0.72, -1.86], [-half * 0.3, -2.4], [half * 0.16, -2.12], [half * 0.5, -2.5], [half * 0.84, -1.76], [half * 0.6, -1.9], [half * 0.4, -1.66], [half * 0.1, -1.8], [-half * 0.3, -1.6]], 0.05);
    fir(p, land, -0.5, -2.1, 1.4);
    fir(p, land, 0.62, -2.16, 1.0);
  }, turn > Math.PI / 2 || turn < -Math.PI / 2 ? turn + Math.PI : turn, false, 0.06);
}

// scheme-mode: semantic — bg tints the sky and the haze, foregrounds give slopes, road, cars and cloth
export const hairpinRoadRally: PatternGenerator = {
  name: 'hairpin-road-rally',
  displayName: 'Hairpin Road Rally',
  description:
    'Mountain roads that fold up the slope in tight hairpins, with a rally of small round cars, a bus that needs three tries for every bend, cyclists, a tractor with hay and one tortoise, past chapels, tunnels and picnic places.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roadWidth = getParam(options, paramDefs, 'roadWidth');
    const hairpins = getParam(options, paramDefs, 'hairpins');
    const traffic = getParam(options, paramDefs, 'traffic');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 76);
    const [slideX, slideY, firstTone, firstCar, carStep] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 7, 9], carStep);
    const hillAt = forkPlaces(rand);
    const carAt = forkPlaces(rand);
    const sideAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.75, 1.5];
    const [offX, offY] = [(slideX - 0.5) * across, 0.7 + (slideY - 0.5) * 0.6];
    const line = lerpColor(ink, single ? brights[0] : near(look, 220, 0.2), 0.16);
    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const lush = (hue: number, level: number) => (single ? toned(look, brights[0], level) : vivid(look, hue, level * 100));
    const tones = single ? [0.34, 0.62, 0.22].map((level) => toned(look, brights[0], level)) : brights.map((tone) => toned(look, tone, night ? 0.6 : 0.52));
    const skyOf = (row: number) => {
      return single ? toned(look, brights[0], night ? 0.2 : 0.88) : lerpColor(vivid(look, [205, 38, 330][wrap(row + Math.floor(firstTone * 3), 3)], night ? 20 : 82), bg, 0.34);
    };
    const landOf = (k: number, haze: string): Land => {
      const [hue, shift] = ([[128, 0], [96, 0.08], [158, -0.03], [74, 0.1]] as const)[wrap(k, 4)];
      const meadow = lush(hue, (night ? 0.36 : 0.56) + shift);
      return {
        line,
        haze,
        meadow,
        dark: lerpColor(meadow, line, 0.24),
        bright: lerpColor(meadow, pale, night ? 0.12 : 0.24),
        road: lerpColor(lerpColor(ink, pale, night ? 0.56 : 0.78), color(30, 0.7), 0.16),
        edge: lerpColor(pale, line, 0.06),
        wall: lerpColor(color(28, night ? 0.4 : 0.5), line, 0.12),
        rock: lerpColor(color(250, night ? 0.44 : 0.62), lerpColor(ink, pale, 0.6), 0.5),
        snow: pale,
        fir: lush(150, night ? 0.26 : 0.3),
        firLight: lush(140, night ? 0.38 : 0.44),
        wood: color(26, 0.4),
        roof: color(12, night ? 0.54 : 0.5),
        kerb: color(8, night ? 0.58 : 0.54),
      };
    };
    const glass = single ? toned(look, brights[0], 0.8) : lerpColor(vivid(look, 200, 78), pale, 0.2);
    const tyre = lerpColor(ink, line, 0.4);

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 2];
    pen.flat(skyOf(firstRow), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = firstRow; row <= lastRow; row++) {
      const y0 = offY + row * down;
      const haze = skyOf(row);
      const shift = offX + wrap(row, 2) * across * 0.5;
      // Air in front of the row behind
      const [veilTop, veilLow] = [y0 - 1.56, y0 - 0.86];
      if (veilLow > -halfY - 0.1 && veilTop < halfY + 0.1) {
        const veil = ctx.createLinearGradient(0, veilTop, 0, veilLow);
        veil.addColorStop(0, withAlpha(haze, 0));
        veil.addColorStop(1, haze);
        pen.flat(veil, -halfX - 0.1, veilTop, halfX * 2 + 0.2, veilLow - veilTop + 0.01);
      }
      pen.flat(haze, -halfX - 0.1, veilLow, halfX * 2 + 0.2, 1.8);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Far ranges, and those who go by air
      for (let col = from; col <= to; col++) {
        const [a, b, c, d] = rolls(sideAt(row, col, 800), 4);
        const x = shift + (col + 0.5) * across;
        for (const [dx, h, k] of [[-0.5, 0.95, 0.12], [0.46, 1.08, 0.12], [-0.02, 0.74 + a * 0.16, 0.22]]) pen.poly(lerpColor(haze, lerpColor(line, color(220, 0.5), 0.6), k), [[x + dx - 0.95, y0 + 0.1], [x + dx - 0.3, y0 - h * 0.7], [x + dx - 0.16, y0 - h * 0.64], [x + dx, y0 - h], [x + dx + 0.2, y0 - h * 0.62], [x + dx + 0.34, y0 - h * 0.68], [x + dx + 0.95, y0 + 0.1]], 0);
        const [bx, by] = [x + (b - 0.5) * 0.3, y0 - 1.24 + c * 0.24];
        const [first, second] = [tones[wrap(col + row, tones.length)], tones[wrap(col + row + 1, tones.length)]];
        if (wrap(col + row, 2)) pen.at(bx, by, 0.34, (p) => { // A balloon
          for (const s of [-1, 1]) p.line(line, 0.02, [s * 0.2, 0.3], [s * 0.1, 0.62]);
          const skin = (c2: Ctx) => { c2.moveTo(-0.16, 0.42); c2.bezierCurveTo(-0.5, 0.1, -0.56, -0.62, 0, -0.62); c2.bezierCurveTo(0.56, -0.62, 0.5, 0.1, 0.16, 0.42); c2.closePath(); };
          p.form(first, skin);
          p.clip(skin, () => { for (const s of [-0.4, 0, 0.4]) p.disc(s ? second : pale, s, -0.1, 0.12, 0.62); });
          p.stroke(line, 0.035, skin);
          rider(p, wearOf(look, carAt(row, col, 500), haze, tones), 0, 0.62, 0.1, 'laugh', 0);
          p.box(color(28, 0.44), -0.12, 0.62, 0.24, 0.18, 0.03);
        }, 0, false, 0.035);
        else pen.at(bx, by, 0.36, (p) => { // Somebody has left the road
          p.form(first, (c2) => { c2.moveTo(-0.62, 0.02); c2.quadraticCurveTo(0, -0.5, 0.62, 0.02); c2.quadraticCurveTo(0.3, -0.08, 0.2, -0.02); c2.quadraticCurveTo(0, -0.14, -0.2, -0.02); c2.quadraticCurveTo(-0.3, -0.08, -0.62, 0.02); c2.closePath(); });
          p.form(second, (c2) => { c2.moveTo(-0.2, -0.02); c2.quadraticCurveTo(-0.16, -0.24, 0, -0.24); c2.quadraticCurveTo(0.16, -0.24, 0.2, -0.02); c2.quadraticCurveTo(0, -0.14, -0.2, -0.02); c2.closePath(); });
          for (const s of [-0.6, -0.2, 0.2, 0.6]) p.line(line, 0.014, [s, 0.01], [0, 0.52]);
          p.at(0, 0.96, 0.52, (q) => drawPerson(q, { ...wearOf(look, carAt(row, col, 501), haze, tones), hat: 'helmet' }, { hip: [0, -0.36], neck: [0.02, -0.68], hands: [[-0.16, -0.94], [0.18, -0.94]], feet: [[0.2, -0.2], [0.24, -0.16]], face: 1, mood: 'laugh', arms: [-1, 1] }), 0, false, 0.05);
        }, (d - 0.5) * 0.3, d < 0.5, 0.035);
      }
      for (let col = from; col <= to; col++) {
        const own = rolls(hillAt(row, col), 8);
        const x0 = shift + col * across + (own[1] - 0.5) * 0.12;
        if (Math.abs(x0) > halfX + 1.8 || y0 - 2.1 > halfY + 0.1 || y0 + 0.5 < -halfY) continue;
        const land = landOf(col + row * 2 + Math.floor(firstTone * 4), haze);
        const first = own[2] < 0.5 ? 1 : -1;
        const pass = foldRoad(hairpins, roadWidth, first);
        const garageOf = (k: number, behind: string): Garage => {
          const rolled = rolls(carAt(row, col, 300 + k), 2);
          const paint = tones[wrap(k * 2 + col + row + Math.floor(rolled[0] * 2), tones.length)];
          return { look, line, paint, trim: distinct(paint, [pick(tones, rolled[1]), pale, ...tones], 90), glass, tyre, hay: color(46, 0.76), wood: land.wood, shell: color(36, 0.48), leaf: land.firLight, crowd: ((places) => () => wearOf(look, places, behind, tones))(carAt(row, col, 400 + k)) };
        };
        pen.at(x0, y0, 1, (p) => {
          mountain(p, land, own);
          drawRoad(p, pass, land);
          // The pass: whoever arrives rings the bell
          const goal = pass.marks[pass.marks.length - 1];
          const on = Math.sign(goal.x - pass.marks[pass.marks.length - 2].x);
          p.at(goal.x + on * goal.w * 1.2, goal.y + goal.w * 0.5, 0.3, (h) => PLACES[0](h, { ...land, snow: lerpColor(land.edge, land.roof, 0.14) }, garageOf(90, land.rock)), 0, on < 0, 0.05);
          p.at(goal.x - on * goal.w * 0.7, goal.y, goal.w, (h) => {
            for (const y of [-0.56, 0.5]) h.line(line, 0.12, [0, y], [0, y - 1.7]);
            for (let i = 0; i < 5; i++) h.poly(tones[wrap(i, tones.length)], [[-0.02, mix(-2.2, -1.24, i / 5)], [0.06, mix(-2.2, -1.24, (i + 1) / 5)], [-0.44 * on, mix(-2.2, -1.24, (i + 0.5) / 5) + 0.12]], 0.05);
          });

          const things: [number, () => void][] = [];
          // Between the legs and outside the bends
          pass.bends.forEach(({ x, y, side, r, w }, i) => {
            const roll = rolls(sideAt(row, col, i), 4);
            const size = w * 1.5;
            const kind = wrap(i * 5 + col + row * 3 + Math.floor(roll[0] * 2), PLACES.length);
            const outside = x + side * (w * 0.6 + size * 0.62);
            if (Math.abs(outside) < reachAt(y) + 0.4) things.push([y + r * 0.7, () => p.at(outside, y + r * 0.55, size, (h) => PLACES[kind](h, land, garageOf(60 + i, land.meadow)), 0, side < 0, 0.05)]);
            // On the open end of the gap that this bend closes, the neighbour bend stands outside
            const gap = -side * (reachAt(y) + w * 0.3);
            const other = wrap(kind + 2 + Math.floor(roll[1] * 3), PLACES.length);
            things.push([y + r * 0.2, () => p.at(gap, y - r * 0.1, size * 0.9, (h) => PLACES[i % 2 ? 2 : other](h, land, garageOf(75 + i, land.meadow)), 0, side > 0, 0.05)]);
          });
          // One leg goes through the rock
          const dig = 1 + Math.floor(own[3] * Math.max(1, pass.legs.length - 2));
          const [a, b] = pass.legs[dig];
          const at = Math.round(mix(a, b, 0.34 + own[4] * 0.32));
          const hole = pass.marks[at];
          const long = 3.8;
          things.push([hole.y + hole.w * 0.5, () => tunnel(p, land, hole, long)]);
          // The bus works on a bend
          const stuck = Math.floor(own[5] * Math.min(3, hairpins));
          const tight = pass.bends[stuck];
          things.push([tight.y + tight.r * 0.4, () => p.at(tight.x - tight.side * tight.r * 0.7, tight.y + tight.r * 0.5, tight.w * 0.68, (v) => bus(v, garageOf(50, land.road)), tight.side * -0.42, tight.side < 0, 0.06)]);

          pass.legs.forEach(([start, end], leg) => {
            const [s, e] = [pass.marks[start], pass.marks[end]];
            const length = Math.hypot(e.x - s.x, e.y - s.y);
            const way = e.x > s.x ? 1 : -1;
            const room = (s.w + e.w) * 0.5 * 2.2;
            const slots = Math.max(1, Math.floor(length / room));
            for (let i = 0; i < 9; i++) {
              const [here, wobble] = rolls(carAt(row, col, leg * 10 + i), 2);
              if (i >= slots || here > traffic) continue;
              const t = (i + 0.5 + (wobble - 0.5) * 0.24) / slots;
              const [x, y, w] = [mix(s.x, e.x, t), mix(s.y, e.y, t), mix(s.w, e.w, t)];
              if (leg === dig && Math.abs(x - hole.x) < hole.w * (long / 2 + 1)) continue;
              if ((leg === stuck || leg === stuck + 1) && Math.hypot(x - tight.x, y - tight.y) < tight.w * 2.6) continue;
              const slope = Math.atan2(e.y - s.y, (e.x - s.x) * way);
              const k = wrap((leg * 5 + i + col * 3 + row * 4) * stride + Math.floor(firstCar * VEHICLES.length), VEHICLES.length);
              things.push([y + w * 0.24, () => {
                p.disc(withAlpha(line, 0.3), x, y + w * 0.26, w * 0.96, w * 0.14, slope * way);
                p.at(x, y + w * 0.24, w * 0.94, (v) => VEHICLES[k](v, garageOf(leg * 10 + i, land.road)), slope * way, way < 0, 0.055);
              }]);
            }
          });
          things.sort((m, n) => m[0] - n[0]);
          for (const [, draw] of things) draw();
        });
      }
      // Clouds lie in the valleys
      for (let col = from; col <= to; col++) {
        const [dx, dy, size] = rolls(sideAt(row, col, 900), 3);
        const [x, y, s] = [shift + (col + 0.5) * across + (dx - 0.5) * 0.3, y0 - 0.1 + dy * 0.16, 0.2 + size * 0.06];
        for (const [lx, ly, r] of [[-1.7, 0.1, 0.7], [-0.8, -0.3, 1], [0.3, -0.5, 1.15], [1.3, -0.1, 0.8], [2.1, 0.2, 0.55]]) pen.disc(lerpColor(haze, pale, night ? 0.3 : 0.75), x + lx * s, y + ly * s, r * s, r * s * 0.8);
      }
    }
    ctx.restore();
  },
};
