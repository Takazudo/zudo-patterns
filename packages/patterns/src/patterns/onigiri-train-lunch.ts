import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Lunch Box Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lunch', label: 'Lunch (nearly eaten to full)', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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
// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}
/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}
/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];
/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}
// ── Animals on two legs, one unit tall, standing on y = 0 ─────────

type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';
interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}
const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};
/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
}
/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};
/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}

interface Food {
  look: Look;
  rice: string;
  weed: string;
  red: string;
  egg: string;
  green: string;
  brown: string;
  pink: string;
  /** Colour of the box, inside */
  inside: string;
  full: number;
}
/** Two eyes and a mouth of seaweed */
function weedFace(pen: Pen, food: Food, x: number, y: number, size: number, mood: Mood = 'smile') {
  const line = food.weed;
  for (const s of [-1, 1]) {
    if (mood === 'laugh' || mood === 'sleep') pen.arc(line, size * 0.13, x + s * size * 0.42, y + (mood === 'sleep' ? -size * 0.05 : size * 0.05), size * 0.15, mood === 'sleep' ? 0.2 : Math.PI, mood === 'sleep' ? Math.PI - 0.2 : TAU);
    else pen.disc(line, x + s * size * 0.42, y, size * 0.13, size * 0.17);
    pen.disc(withAlpha(food.red, 0.55), x + s * size * 0.72, y + size * 0.28, size * 0.16, size * 0.11);
  }
  if (mood === 'open') pen.disc(line, x, y + size * 0.36, size * 0.11, size * 0.14);
  else pen.arc(line, size * 0.1, x, y + size * 0.2, size * 0.2, 0.3, Math.PI - 0.3);
}
const riceBall = (pen: Pen, food: Food, x: number, y: number, r: number, mood: Mood) => {
  pen.blob(food.rice, [[x, y - r], [x + r * 0.55, y - r * 0.35], [x + r * 0.98, y + r * 0.55], [x + r * 0.55, y + r * 0.86], [x - r * 0.55, y + r * 0.86], [x - r * 0.98, y + r * 0.55], [x - r * 0.55, y - r * 0.35]]);
  pen.box(food.weed, x - r * 0.42, y + r * 0.42, r * 0.84, r * 0.46, r * 0.06, 0);
  weedFace(pen, food, x, y - r * 0.05, r * 0.62, mood);
};
const tree = (pen: Pen, food: Food, x: number, y: number, r: number) => {
  pen.limb(light(food.look, food.green, 0.45), [[x, y + r * 1.1], [x, y]], [r * 0.35, r * 0.3]);
  for (const [dx, dy] of [[-0.6, 0], [0.6, 0], [0, -0.5], [0, 0.1]]) pen.ball(food.green, x + dx * r, y + dy * r, r * 0.6, undefined, 0, 0.012);
};
const omelette = (pen: Pen, food: Food, x: number, y: number, r: number) => {
  pen.ball(food.egg, x, y, r, r * 0.86);
  pen.stroke(deep(food.look, food.egg, 0.3), r * 0.16, (c) => {
    for (let i = 0; i < 16; i++) c.lineTo(...polar(r * 0.72 * (1 - i / 18), i * 0.7, x, y));
  });
};
const tomato = (pen: Pen, food: Food, x: number, y: number, r: number) => {
  pen.ball(food.red, x, y, r);
  for (let k = 0; k < 5; k++) pen.disc(food.green, ...polar(r * 0.36, (k / 5) * TAU, x, y), r * 0.3, r * 0.14, (k / 5) * TAU);
  pen.disc(food.look.pale, x - r * 0.4, y - r * 0.5, r * 0.16);
};
const halfEgg = (pen: Pen, food: Food, x: number, y: number, r: number) => {
  pen.ball(food.rice, x, y, r * 0.85, r);
  pen.disc(food.egg, x, y + r * 0.12, r * 0.5);
};
/** The large dish, in a field from -0.3 to 0.3 and from -0.23 to 0.23. `n` counts the pieces that are left. */
type Dish = (pen: Pen, food: Food) => void;
const left = (food: Food, count: number) => Math.max(1, Math.round(count * (0.25 + food.full * 0.75)));
const DISHES: readonly Dish[] = [
  (p, f) => { // The rice ball that looks like the conductor
    riceBall(p, f, -0.12, 0.05, 0.175, 'smile');
    const blue = distinct(f.rice, [near(f.look, 220, 0.3), f.look.ink], 90);
    p.box(blue, -0.24, -0.16, 0.24, 0.075, [0.05, 0.05, 0.01, 0.01]);
    p.box(f.look.ink, -0.25, -0.092, 0.26, 0.026, 0.01, 0);
    p.disc(f.egg, -0.12, -0.12, 0.022);
    if (f.full > 0.5) riceBall(p, f, 0.18, 0.07, 0.125, 'laugh');
  },
  (p, f) => { // The octopus of sausage that waves
    for (let k = 0; k < left(f, 3); k++) {
      const [x, y] = [-0.19 + k * 0.19, k % 2 ? 0.06 : -0.04];
      for (let i = 0; i < 5; i++) {
        const wave = k === 0 && i === 4;
        p.limb(f.red, wave ? [[x + 0.04, y + 0.02], [x + 0.1, y - 0.03], [x + 0.11, y - 0.12]] : [[x + (i - 2) * 0.03, y + 0.03], [x + (i - 2) * 0.042, y + 0.1], [x + (i - 2) * 0.056, y + 0.13]], [0.022, 0.018, 0.016]);
      }
      p.ball(f.red, x, y - 0.03, 0.082, 0.095);
      weedFace(p, f, x, y - 0.03, 0.062, k ? 'smile' : 'laugh');
    }
  },
  (p, f) => { // The fish that wants to get off
    p.at(0, 0.02, 1, (q) => {
      const skin = distinct(f.inside, [near(f.look, 205, 0.55), near(f.look, 20, 0.5)], 60);
      q.poly(skin, [[-0.19, 0], [-0.31, -0.11], [-0.28, 0], [-0.31, 0.11]]);
      q.blob(skin, [[-0.21, 0], [-0.05, -0.12], [0.14, -0.11], [0.28, 0], [0.14, 0.11], [-0.05, 0.1]]);
      for (const x of [-0.08, 0, 0.08]) q.line(deep(f.look, skin, 0.5), 0.022, [x - 0.025, -0.07], [x + 0.025, 0.07]);
      q.ball(f.look.pale, 0.18, -0.03, 0.036);
      q.disc(f.look.ink, 0.192, -0.03, 0.018);
      q.arc(f.look.ink, 0.014, 0.25, 0.05, 0.035, Math.PI * 1.1, Math.PI * 1.8);
      // With a suitcase
      q.box(f.brown, 0.0, 0.13, 0.12, 0.075, 0.014);
      q.arc(f.brown, 0.016, 0.06, 0.13, 0.025, Math.PI, TAU);
    }, -0.2);
  },
  (p, f) => { // A cat of rice with a plum
    p.ball(f.rice, 0, 0.03, 0.25, 0.18);
    for (const s of [-1, 1]) p.poly(f.rice, [[s * 0.21, -0.03], [s * 0.2, -0.2], [s * 0.07, -0.12]]);
    weedFace(p, f, 0, 0.0, 0.18, 'smile');
    for (const s of [-1, 1]) for (const y of [0.04, 0.08]) p.line(f.weed, 0.013, [s * 0.15, y], [s * 0.24, y - 0.015]);
    p.ball(f.red, 0, 0.045, 0.028);
  },
  (p, f) => { // Rolls of egg under trees
    for (let k = 0; k < left(f, 5); k++) omelette(p, f, -0.2 + (k % 3) * 0.2 + (k > 2 ? 0.1 : 0), k > 2 ? 0.12 : -0.0, 0.092);
    for (let k = 0; k < left(f, 3); k++) tree(p, f, -0.2 + k * 0.2, -0.15, 0.062);
  },
  (p, f) => { // Eggs with faces
    for (let k = 0; k < left(f, 4); k++) {
      const [x, y] = [-0.15 + (k % 2) * 0.3, -0.1 + Math.floor(k / 2) * 0.2];
      p.ball(f.rice, x, y, 0.125, 0.095, k * 0.3);
      p.ball(f.egg, x, y, 0.066, undefined, 0, 0.01);
      weedFace(p, f, x, y - 0.01, 0.048, k % 2 ? 'laugh' : 'open');
    }
  },
  (p, f) => { // Sandwiches
    for (let k = 0; k < left(f, 3); k++) p.at(-0.19 + k * 0.19, 0.03, 1, (q) => {
      for (const [i, tone] of [f.rice, f.green, f.red, f.egg, f.rice].entries()) q.box(tone, -0.078 + i * 0.032, -0.17, 0.034, 0.34, 0.01, 0.013);
      q.line(f.brown, 0.02, [-0.085, -0.17], [-0.085, 0.17]);
    }, (k - 1) * 0.12);
  },
  (p, f) => { // Noodles as the hair of a rice head
    p.ball(f.rice, 0, 0.05, 0.16, 0.155);
    for (let k = 0; k < 9; k++) p.curve(k % 2 ? f.brown : deep(f.look, f.egg, 0.15), 0.032, [[-0.02, -0.14], [-0.18 + k * 0.045, -0.16], [-0.26 + k * 0.065, -0.02 + Math.abs(k - 4) * 0.02], [-0.27 + k * 0.067, -0.16 + Math.abs(k - 4) * 0.082]]);
    weedFace(p, f, 0, 0.06, 0.12, 'open');
    p.ball(f.pink, 0.13, -0.13, 0.05);
  },
  (p, f) => { // Two pandas of rice
    for (let k = 0; k < left(f, 2); k++) {
      const x = -0.15 + k * 0.3;
      for (const s of [-1, 1]) p.ball(f.weed, x + s * 0.09, -0.1, 0.045);
      p.ball(f.rice, x, 0.02, 0.14, 0.125);
      for (const s of [-1, 1]) {
        p.disc(f.weed, x + s * 0.055, 0.0, 0.034, 0.042, s * 0.5);
        p.disc(f.rice, x + s * 0.05, -0.005, 0.011);
      }
      p.disc(f.weed, x, 0.05, 0.018, 0.013);
      p.arc(f.weed, 0.012, x, 0.06, 0.03, 0.4, Math.PI - 0.4);
    }
  },
  (p, f) => { // Fried prawns
    for (let k = 0; k < left(f, 4); k++) p.at(-0.21 + k * 0.14, 0.03, 1, (q) => {
      for (const s of [-1, 1]) q.poly(f.red, [[0, -0.13], [s * 0.06, -0.22], [s * 0.01, -0.21]]);
      q.limb(near(f.look, 34, 0.64), [[0, -0.12], [0.015, 0], [-0.01, 0.15]], [0.035, 0.05, 0.045]);
      for (let i = 0; i < 5; i++) q.disc(f.brown, (i % 2 ? 0.02 : -0.02), -0.07 + i * 0.05, 0.011);
    }, (k - 1.5) * 0.09);
  },
  (p, f) => { // Rabbits cut from apples
    for (let k = 0; k < left(f, 5); k++) p.at(-0.17 + (k % 3) * 0.17 + (k > 2 ? 0.085 : 0), k > 2 ? 0.12 : -0.05, 1, (q) => {
      for (const s of [-1, 1]) q.blob(f.red, [[s * 0.02, -0.04], [s * 0.055, -0.13], [s * 0.065, -0.05]], 0.012);
      q.ball(f.rice, 0, 0, 0.08, 0.06);
      weedFace(q, f, 0, -0.01, 0.05, 'smile');
    });
  },
  (p, f) => { // Dumplings on their way
    for (let k = 0; k < left(f, 5); k++) p.at(-0.16 + (k % 3) * 0.16 + (k > 2 ? 0.08 : 0), k > 2 ? 0.11 : -0.07, 1, (q) => {
      q.form(light(f.look, f.brown, 0.62), (c) => {
        c.moveTo(-0.1, 0.05);
        c.bezierCurveTo(-0.1, -0.11, 0.1, -0.11, 0.1, 0.05);
        c.quadraticCurveTo(0, 0.09, -0.1, 0.05);
      });
      for (const x of [-0.05, 0, 0.05]) q.line(deep(f.look, f.brown, 0.1), 0.013, [x * 1.1, -0.065 + Math.abs(x) * 0.3], [x, -0.035]);
      weedFace(q, f, 0, 0.005, 0.045, k % 2 ? 'smile' : 'laugh');
    });
  },
  (p, f) => { // A bear of rice asleep under its egg
    const fur = light(f.look, f.brown, 0.3);
    for (const s of [-1, 1]) p.ball(fur, -0.02 + s * 0.09, -0.15, 0.04);
    p.ball(fur, -0.02, -0.08, 0.12, 0.105);
    p.ball(f.rice, -0.02, -0.05, 0.05, 0.036, 0, 0);
    weedFace(p, { ...f, weed: f.look.ink }, -0.02, -0.09, 0.08, 'sleep');
    p.blob(f.egg, [[-0.26, -0.03], [-0.1, -0.01], [0.05, -0.03], [0.24, -0.02], [0.27, 0.18], [0, 0.21], [-0.27, 0.18]]);
    for (const [x, y] of [[-0.16, 0.08], [0.01, 0.12], [0.16, 0.06]]) for (let k = 0; k < 5; k++) p.disc(f.red, ...polar(0.024, (k / 5) * TAU, x, y), 0.015);
  },
  (p, f) => { // Rolls of rice and seaweed
    for (let k = 0; k < left(f, 6); k++) {
      const [x, y] = [-0.19 + (k % 3) * 0.19, -0.1 + Math.floor(k / 3) * 0.2];
      p.ball(f.weed, x, y, 0.09);
      p.disc(f.rice, x, y, 0.068);
      p.disc([f.red, f.egg, f.green][k % 3], x, y, 0.034);
    }
  },
];
/** Seen from above: a box with one large field and two small ones */
function lunchBox(pen: Pen, food: Food, color: string, shape: number, dish: Dish, sides: number) {
  const outline = (grow: number) => (c: Ctx) => {
    if (shape === 1) c.ellipse(0, 0, 0.5 + grow, 0.31 + grow, 0, 0, TAU);
    else c.roundRect(-0.48 - grow, -0.29 - grow, 0.96 + grow * 2, 0.58 + grow * 2, shape === 2 ? 0.2 : 0.07);
  };
  pen.form(deep(food.look, color, 0.35), (c) => {
    c.save();
    c.translate(0, 0.055);
    outline(0.03)(c);
    c.restore();
  });
  pen.form(color, outline(0.03));
  pen.form(food.inside, outline(-0.025), 0.014);
  pen.at(-0.13, 0, 1, (p) => {
    if (dish === DISHES[3] || dish === DISHES[8]) p.box(light(food.look, food.green, 0.35), -0.29, -0.2, 0.58, 0.42, 0.12, 0);
    dish(p, food);
  });
  pen.box(color, 0.185, -0.25, 0.03, 0.5, 0.01, 0.012);
  // The small things
  const small = [
    (p: Pen) => { for (const [x, y] of [[-0.05, 0], [0.055, 0.02]]) tomato(p, food, x, y, 0.052); },
    (p: Pen) => tree(p, food, 0, -0.02, 0.07),
    (p: Pen) => omelette(p, food, 0, 0, 0.08),
    (p: Pen) => halfEgg(p, food, 0, 0, 0.08),
    (p: Pen) => { // A carrot cut as a flower
      for (let k = 0; k < 5; k++) p.ball(near(food.look, 25, 0.62), ...polar(0.048, (k / 5) * TAU), 0.036, undefined, 0, 0.012);
      p.disc(food.egg, 0, 0, 0.026);
    },
    (p: Pen) => { for (const y of [-0.05, 0, 0.05]) p.limb(food.pink, [[-0.07, y], [0, y - 0.02], [0.07, y]], [0.02, 0.022, 0.02], 0.012); },
  ];
  const count = food.full > 0.55 ? 2 : 1;
  for (let k = 0; k < count; k++) pen.at(0.32, -0.12 + k * 0.23, shape === 1 ? 0.85 : 1, small[wrap(sides + k * 2 + 1, small.length)]);
}
function chopsticks(pen: Pen, color: string, from: Dot, to: Dot) {
  for (const s of [-1, 1]) pen.limb(color, [[from[0], from[1] + s * 0.018], [to[0], to[1] + s * 0.008]], [0.014, 0.009], 0.01);
}
/** The same list from another start */
const turned = (list: readonly string[], roll: number) => list.map((_, i) => list[(i + Math.floor(roll * list.length)) % list.length]);
const LANDS = 5;
/** What passes behind a window. The field is one unit wide and 0.72 high. */
function landscape(pen: Pen, look: Look, kind: number, tones: readonly string[]) {
  const [sky, far, middle, close, sun] = tones;
  pen.flat(sky, -0.7, -0.8, 1.4, 0.9);
  const hills = (color: string, y: number, high: number, step: number) => pen.form(color, (c) => {
    c.moveTo(-0.7, 0.1);
    for (let x = -0.7; x <= 0.72; x += 0.05) c.lineTo(x, y - high * (0.5 + 0.5 * Math.sin(x * step + kind)));
    c.lineTo(0.7, 0.1);
    c.closePath();
  }, 0);
  if (kind === 0) {
    pen.disc(sun, 0.26, -0.5, 0.1);
    pen.facet(far, [-0.55, 0], [-0.1, -0.52], [0.4, 0]);
    pen.facet(look.pale, [-0.21, -0.39], [-0.1, -0.52], [0.02, -0.39], [-0.05, -0.35], [-0.1, -0.4], [-0.16, -0.35]);
    hills(middle, -0.1, 0.12, 7);
  } else if (kind === 1) {
    pen.flat(far, -0.7, -0.32, 1.4, 0.5);
    for (let i = 0; i < 4; i++) pen.line(look.pale, 0.018, [-0.4 + i * 0.22, -0.24 + (i % 2) * 0.08], [-0.28 + i * 0.22, -0.24 + (i % 2) * 0.08]);
    pen.poly(look.pale, [[0.12, -0.32], [0.12, -0.52], [0.26, -0.33]], 0);
    pen.poly(sun, [[0.02, -0.31], [0.3, -0.31], [0.25, -0.25], [0.07, -0.25]], 0);
  } else if (kind === 2) {
    hills(far, -0.2, 0.2, 5);
    for (let i = 0; i < 6; i++) pen.flat(i % 2 ? middle : close, -0.7, -0.2 + i * 0.05, 1.4, 0.05);
    pen.box(sun, 0.05, -0.33, 0.2, 0.13, 0, 0);
    pen.facet(close, [0.01, -0.32], [0.15, -0.44], [0.29, -0.32]);
  } else if (kind === 3) {
    for (let i = 0; i < 7; i++) {
      const h = 0.25 + wrap(i * 5, 7) * 0.05;
      pen.flat(i % 2 ? far : middle, -0.56 + i * 0.16, -h, 0.15, h + 0.1);
      for (let k = 0; k < 3; k++) pen.flat(sun, -0.52 + i * 0.16, -h + 0.05 + k * 0.08, 0.04, 0.035);
    }
  } else {
    hills(far, -0.16, 0.16, 6);
    for (let i = 0; i < 5; i++) {
      pen.facet(middle, [-0.5 + i * 0.25, -0.02], [-0.4 + i * 0.25, -0.42 - (i % 2) * 0.08], [-0.3 + i * 0.25, -0.02]);
    }
  }
  hills(close, 0.02, 0.05, 9);
}
// scheme-mode: semantic
export const onigiriTrainLunch: PatternGenerator = {
  name: 'onigiri-train-lunch',
  displayName: 'Onigiri Train Lunch',
  description: 'On the train everyone opens the lunch box at the same moment: a rice ball looks like the conductor, a sparrow steals a plum at the window, a sausage octopus waves, two strangers swap an egg, and the fish has packed and wants to get off.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const size = getParam(options, paramDefs, 'boxSize');
    const lunch = getParam(options, paramDefs, 'lunch');
    const crowd = getParam(options, paramDefs, 'passengers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 64);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);
    const place = forkPlaces(rand);
    const dishes = deckOf(rand, DISHES.length);
    const lands = deckOf(rand, LANDS);
    const [shiftX, shiftY] = rolls(forkRand(rand), 2);
    const night = look.night;

    const grey = (by: number) => lerpColor(look.ink, look.pale, by);
    const wall = look.single ? grey(night ? 0.3 : 0.86) : lerpColor(toned(look, near(look, 45, 0.8), night ? 0.34 : 0.88), night ? look.ink : look.pale, 0.25);
    const frame = look.single ? grey(0.55) : lerpColor(near(look, 170, 0.56), look.pale, 0.1);
    const seat = look.single ? grey(night ? 0.42 : 0.5) : near(look, 145, night ? 0.34 : 0.42);
    const floor = look.single ? grey(night ? 0.2 : 0.68) : lerpColor(near(look, 28, night ? 0.3 : 0.6), look.ink, 0.08);
    const inks = look.single
      ? { rice: look.pale, weed: look.ink, red: grey(0.42), egg: grey(0.78), green: grey(0.5), brown: grey(0.34), pink: grey(0.68) }
      : { rice: light(look, near(look, 45, 0.95), 0.6), weed: deep(look, near(look, 150, 0.12), 0.6), red: near(look, 5, 0.5), egg: near(look, 46, 0.76), green: near(look, 120, 0.52), brown: near(look, 24, 0.42), pink: near(look, 345, 0.7) };
    const lights = night ? [0.24, 0.32, 0.4, 0.3] : [0.84, 0.68, 0.56, 0.46];
    const scenery = look.single
      ? [...lights.map(grey), look.pale]
      : [near(look, 205, lights[0]), near(look, 215, lights[1]), near(look, 120, lights[2]), near(look, 140, lights[3]), near(look, 42, 0.78)];
    ctx.fillStyle = wall;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);

    const [cell, row] = [1.16, 1.86];
    for (let j = Math.floor(-hy / row) - 1; (j + shiftY - 1) * row < hy + 0.4; j++) {
      const y = (j + shiftY) * row;
      const shift = shiftX + wrap(j, 2) * 0.5;
      const land = dealt(lands, j);
      // Windows, one for every two seats, and the rail above them
      for (let i = Math.floor(-hx / (cell * 2)) - 2; i * cell * 2 < hx + 3; i++) {
        const x = (i * 2 + shift + 0.5) * cell;
        if (!see(x, y - 1.1, 1.2)) continue;
        const pane = (c: Ctx) => c.roundRect(x - cell + 0.09, y - 1.62, cell * 2 - 0.18, 0.86, 0.1);
        pen.form(frame, (c) => c.roundRect(x - cell + 0.04, y - 1.67, cell * 2 - 0.08, 0.96, 0.13));
        pen.clip(pane, () => {
          for (const k of [0, 1]) pen.clip((c) => c.rect(x + (k - 1) * cell, y - 1.7, cell, 1), () => pen.at(x + (k - 0.5) * cell, y - 0.78, cell, (p) => landscape(p, look, wrap(land + k * (wrap(i, 2) + 1), LANDS), scenery)));
          pen.flat(withAlpha(look.pale, night ? 0.08 : 0.22), x - 0.7, y - 1.7, 0.1, 1);
          pen.flat(withAlpha(look.pale, night ? 0.08 : 0.22), x - 0.55, y - 1.7, 0.03, 1);
        });
        pen.box(frame, x - 0.02, y - 1.62, 0.04, 0.86, 0, 0.012);
        // The sparrow with the plum
        if (place(i, j, 7)() < 0.4) pen.at(x + 0.02, y - 1.38, 1, (p) => {
          const feather = distinct(scenery[0], [near(look, 26, 0.44), look.ink], 60);
          p.poly(deep(look, feather, 0.3), [[-0.09, 0.02], [-0.24, 0.07], [-0.2, -0.02]]);
          p.ball(feather, 0, 0, 0.12, 0.095, -0.2);
          p.ball(feather, 0.1, -0.07, 0.072);
          p.disc(look.pale, 0.12, -0.045, 0.038);
          p.disc(look.ink, 0.12, -0.09, 0.013);
          p.poly(near(look, 44, 0.7), [[0.16, -0.09], [0.22, -0.06], [0.16, -0.04]], 0.01);
          p.ball(inks.red, 0.25, -0.05, 0.045);
          p.blob(deep(look, feather, 0.35), [[-0.05, -0.04], [-0.02, 0.04], [-0.13, 0.05]], 0.01);
        });
      }
      // Seats and floor
      pen.box(seat, -hx - 1, y - 0.92, hx * 2 + 2, 0.72, 0);
      pen.flat(light(look, seat, 0.14), -hx - 1, y - 0.9, hx * 2 + 2, 0.05);
      for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 2; i++) pen.line(deep(look, seat, 0.35), 0.022, [(i + shift + 0.5) * cell, y - 0.9], [(i + shift + 0.5) * cell, y - 0.22]);
      pen.box(deep(look, seat, 0.35), -hx - 1, y - 0.26, hx * 2 + 2, 0.13, 0);
      pen.flat(floor, -hx - 1, y - 0.1, hx * 2 + 2, 0.29);
      for (let i = Math.floor(-hx / 0.29) - 2; i * 0.29 < hx + 1; i++) pen.facet(deep(look, floor, 0.16), [i * 0.29, y - 0.1], [i * 0.29 + 0.145, y - 0.1], [i * 0.29 + 0.1, y + 0.19], [i * 0.29 - 0.045, y + 0.19]);
      pen.flat(deep(look, frame, 0.3), -hx - 1, y + 0.17, hx * 2 + 2, 0.04);

      const seats: { x: number; i: number; taken: boolean }[] = [];
      for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 2; i++) seats.push({ x: (i + shift) * cell, i, taken: place(i, j, 1)() < crowd });
      const foods = (i: number) => {
        const own = rolls(place(i, j, 2), 3);
        const inside = lerpColor(distinct(wall, [near(look, 40, 0.86), look.pale], 0), look.ink, night ? 0.2 : 0.12);
        const lac = distinct(seat, [...turned(look.brights, own[0]).filter((tone) => distinct(inside, [tone, look.ink], 80) === tone), look.pale, look.ink], 60);
        const food: Food = { look, ...inks, inside: own[1] < 0.5 ? inside : deep(look, lac, 0.6), full: lunch };
        return { food, lac, shape: Math.floor(own[2] * 3), kind: dealt(dishes, i + j * 4) };
      };
      for (const { x, i, taken } of seats) {
        if (!see(x, y - 0.7, 1.2)) continue;
        const stream = place(i, j, 3);
        const own = rolls(stream, 8);
        const { food, lac, shape, kind } = foods(i);
        if (!taken) { // A bag keeps the seat
          pen.arc(lac, 0.035, x, y - 0.56, 0.15, Math.PI, TAU);
          pen.box(lac, x - 0.27, y - 0.56, 0.54, 0.4, 0.06);
          pen.clip((c) => c.roundRect(x - 0.27, y - 0.56, 0.54, 0.4, 0.06), () => ornament(pen, Math.floor(own[0] * 8), light(look, lac, 0.6), food.egg, [x - 0.27, y - 0.56, x + 0.27, y - 0.16], 0.13));
          continue;
        }
        const conductor = kind === 0;
        const beast = !conductor && own[0] < 0.34;
        const child = own[1] < 0.25;
        const wear = wearOf(look, stream, seat);
        const cloth = distinct(seat, conductor ? [near(look, 220, 0.3), look.pale] : [...turned([...look.brights, light(look, look.brights[0], 0.45), light(look, look.brights[look.brights.length - 1], 0.4)], own[4]), look.pale], 75);
        const coat = coatOf(look, pick(['cat', 'bear', 'dog', 'rabbit', 'pig', 'fox', 'mouse', 'raccoon'] as const, own[2]), scenery[1]);
        const skin = beast ? coat.base : wear.skin;
        const low = distinct(floor, [wear.low, look.ink, look.pale], 60);
        const top = child ? 0.16 : 0;
        pen.at(x, y, 1, (p) => {
          // Legs
          for (const s of [-1, 1]) {
            p.limb(low, [[s * 0.15, -0.3], [s * 0.16, child ? -0.1 : 0.03]], [0.085, 0.066]);
            p.ball(beast ? coat.mark : distinct(floor, [wear.shoe, look.ink], 50), s * 0.18, child ? -0.05 : 0.07, 0.105, 0.052);
          }
          // Body
          const body = (c: Ctx) => traceSmooth(c, [[0, -0.98 + top], [0.2, -0.95 + top], [0.29, -0.8 + top], [0.27, -0.3], [0, -0.24], [-0.27, -0.3], [-0.29, -0.8 + top], [-0.2, -0.95 + top]]);
          p.limb(skin, [[0, -0.9 + top], [0, -1.05 + top]], [0.075, 0.075]);
          p.form(cloth, body);
          p.clip(body, () => {
            if (conductor) for (const [bx, by] of [[-0.07, -0.86], [0.07, -0.86], [-0.07, -0.74], [0.07, -0.74]]) p.disc(food.egg, bx, by + top, 0.022);
            else if (own[3] < 0.72) ornament(p, Math.floor(own[4] * 8), light(look, cloth, 0.65), distinct(cloth, [wear.trim, look.pale], 60), [-0.3, -1, 0.3, -0.2], 0.12);
          });
          p.poly(look.pale, [[-0.09, -0.985 + top], [0.09, -0.985 + top], [0, -0.87 + top]], 0.012);
          p.at(0, -1.17 + top, child ? 0.2 : 0.205, (h) => {
            if (beast) beastHead(h, coat, pick(['laugh', 'smile', 'shut', 'open'] as const, own[5]), (own[6] - 0.5) * 0.6);
            else drawHead(h, conductor ? { ...wear, hat: 'cap', hatColor: near(look, 220, 0.3), style: 0 } : wear, 0, pick(['laugh', 'smile', 'shut', 'open'] as const, own[5]));
          }, (own[6] - 0.5) * 0.16, false, 0.1);
          // The box on the knees, held on both sides
          const box = size * 0.96;
          p.at(0, -0.4, box, (q) => lunchBox(q, food, lac, shape, DISHES[kind], Math.floor(own[7] * 6)), (own[4] - 0.5) * 0.08);
          for (const s of [-1, 1]) {
            const eats = s > 0 && own[3] < 0.55;
            const hand: Dot = eats ? [0.27, -0.83] : [s * (0.5 * box), -0.4];
            const joint: Dot = eats ? [0.43, -0.62] : [s * 0.45, -0.66];
            p.limb(cloth, [[s * 0.245, -0.85 + top], joint, between(joint, hand, 0.75)], [0.076, 0.066, 0.056]);
            if (eats) {
              chopsticks(p, inks.brown, [0.34, -0.8], [0.02, -0.9]);
              [halfEgg, omelette, tomato][Math.floor(own[7] * 3)](p, food, 0.02, -0.92, 0.05);
            }
            p.ball(skin, ...hand, 0.06, 0.056);
          }
        });
      }
      // Two strangers swap an egg over the gap
      for (const [k, { x, i, taken }] of seats.entries()) {
        const next = seats[k + 1];
        if (!next?.taken || !taken || wrap(i, 3) !== 0 || !see(x + cell / 2, y - 0.6, 0.5)) continue;
        const { food } = foods(i);
        chopsticks(pen, inks.brown, [x + 0.42, y - 0.5], [x + cell / 2 - 0.05, y - 0.73]);
        chopsticks(pen, inks.brown, [x + cell - 0.42, y - 0.5], [x + cell / 2 + 0.05, y - 0.73]);
        halfEgg(pen, food, x + cell / 2, y - 0.77, 0.085);
      }
    }
    ctx.restore();
  },
};
