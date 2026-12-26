import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'harpSize', label: 'Harp Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'starStrings', label: 'Star Strings', min: 6, max: 15, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'listeners', label: 'Listeners', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

interface Tones {
  /** A colour near a hue at a brightness from ink (0) to pale (1) */
  tone: (hue: number, level: number) => string;
  /** Grey steps between ink and pale */
  by: (level: number) => string;
  line: string;
  white: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  return {
    tone: (hue, level) => (single ? by(level) : near(look, hue, level)),
    by,
    line: single ? ink : lerpColor(ink, near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
  };
}

type Trace = (ctx: Ctx) => void;
type Box = readonly [number, number, number, number];

/** Bold cloth inside an outline. `step` is the size of one figure; ten plans. */
function ornament(pen: Pen, trace: Trace, [x0, y0, x1, y1]: Box, ground: string, mark: string, second: string, plan: number, size: number, rim?: number) {
  pen.form(ground, trace, rim);
  const step = Math.max(size, 5 / pen.pixel);
  const { ctx } = pen;
  const [cols, rows] = [Math.ceil((x1 - x0) / step), Math.ceil((y1 - y0) / step)];
  const kind = wrap(plan, 10);
  const spots = (draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) draw(x0 + (i + (j % 2) / 2) * step, y0 + (j + 0.5) * step, i, j);
  };
  pen.clip(trace, () => {
    if (kind === 0) for (let j = 0; j < rows; j += 2) pen.flat(j % 4 ? second : mark, x0, y0 + (j + 0.5) * step, x1 - x0, step * 0.9);
    else if (kind === 1) for (let i = 0; i < cols; i += 2) pen.flat(i % 4 ? second : mark, x0 + (i + 0.5) * step, y0, step * 0.9, y1 - y0);
    else if (kind === 2) spots((x, y, i, j) => pen.disc((i + j) % 3 ? mark : second, x, y, step * 0.28));
    else if (kind === 3) for (let j = 0; j <= rows; j += 2) {
      pen.stroke(j % 4 ? second : mark, step * 0.42, () => {
        for (let i = -1; i <= cols + 1; i++) ctx.lineTo(x0 + i * step, y0 + (j + (i % 2 ? 0.1 : 1)) * step);
      });
    }
    else if (kind === 4) spots((x, y, i) => pen.facet(i % 2 ? mark : second, [x, y - step * 0.62], [x + step * 0.36, y], [x, y + step * 0.62], [x - step * 0.36, y]));
    else if (kind === 5) for (let j = 0; j <= rows; j++) for (let i = j % 2; i <= cols; i += 2) pen.flat(mark, x0 + i * step, y0 + j * step, step, step);
    else if (kind === 6) spots((x, y, i, j) => {
      if ((i + j) % 2) return;
      pen.disc(mark, x, y, step * 0.62);
      pen.disc(second, x, y, step * 0.34);
    });
    else if (kind === 7) for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const [x, y] = [x0 + i * step, y0 + j * step];
      pen.facet(j % 2 ? second : mark, [x, y + step * 0.86], [x + step / 2, y + step * 0.1], [x + step, y + step * 0.86]);
    }
    else if (kind === 8) for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) pen.arc(j % 2 ? second : mark, step * 0.22, x0 + (i + (j % 2) / 2) * step, y0 + j * step, step * 0.4, Math.PI, TAU);
    else for (let j = 0; j < rows; j += 3) {
      pen.flat(mark, x0, y0 + j * step, x1 - x0, step * 1.1);
      for (let i = 0; i <= cols; i++) pen.facet(second, [x0 + i * step, y0 + (j + 0.55) * step], [x0 + (i + 0.5) * step, y0 + (j + 0.15) * step], [x0 + (i + 1) * step, y0 + (j + 0.55) * step], [x0 + (i + 0.5) * step, y0 + (j + 0.95) * step]);
    }
  });
}

type Beast = 'cat' | 'lion' | 'tiger' | 'bear' | 'mouse' | 'rabbit' | 'dog' | 'fox' | 'pig' | 'goat' | 'sheep' | 'monkey' | 'giraffe' | 'yak' | 'zebra' | 'donkey';

interface Hide {
  base: string;
  mark: string;
  belly: string;
  pink: string;
}

type Feel = 'awake' | 'happy' | 'sleep' | 'cross' | 'gape';

interface Build {
  ear: 'point' | 'round' | 'long' | 'side' | 'flop';
  big?: number;
  face?: 'long';
  nose?: 'snout';
}

const BUILDS: Record<Beast, Build> = {
  cat: { ear: 'point' },
  lion: { ear: 'round' },
  tiger: { ear: 'round' },
  bear: { ear: 'round' },
  mouse: { ear: 'round', big: 1.7 },
  rabbit: { ear: 'long' },
  dog: { ear: 'flop' },
  fox: { ear: 'point', big: 1.15 },
  pig: { ear: 'point', big: 0.8, nose: 'snout' },
  goat: { ear: 'side', face: 'long' },
  sheep: { ear: 'side', face: 'long' },
  monkey: { ear: 'round' },
  giraffe: { ear: 'side', face: 'long' },
  yak: { ear: 'side', face: 'long' },
  zebra: { ear: 'point', big: 0.9, face: 'long' },
  donkey: { ear: 'long', big: 0.85, face: 'long' },
};

/** Seen from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, { base, mark, belly, pink }: Hide, feel: Feel) {
  const { look } = pen;
  const { ear, big = 1, face, nose } = BUILDS[kind];
  const long = face === 'long';
  const wide = long ? 0.74 : 1;
  if (kind === 'lion') for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, 0, 0.04), 0.42);
  if (kind === 'sheep') for (let i = 0; i < 9; i++) pen.ball(belly, ...polar(0.82, Math.PI * (0.9 + i * 0.15), 0, -0.2), 0.36);
  for (const s of [-1, 1]) {
    if (kind === 'goat') pen.limb(belly, [[s * 0.28, -0.7], [s * 0.5, -1.35], [s * 1.02, -1.6]], [0.2, 0.15, 0.05]);
    if (kind === 'yak') pen.limb(belly, [[s * 0.5, -0.72], [s * 1.25, -0.8], [s * 1.5, -1.4], [s * 1.25, -1.75]], [0.2, 0.18, 0.12, 0.04]);
    if (kind === 'giraffe') {
      pen.limb(base, [[s * 0.28, -0.7], [s * 0.34, -1.4]], [0.12, 0.1]);
      pen.ball(mark, s * 0.34, -1.45, 0.17);
    }
    if (ear === 'point') {
      pen.poly(kind === 'pig' ? pink : base, [[s * 0.16 * wide, -0.7], [s * 0.8 * wide * big, -0.95 - 0.5 * big], [s * 1 * wide, -0.2]]);
      pen.facet(kind === 'pig' ? base : pink, [s * 0.42 * wide, -0.76], [s * 0.74 * wide * big, -0.75 - 0.4 * big], [s * 0.82 * wide, -0.5]);
    } else if (ear === 'round') {
      pen.ball(base, s * 0.76 * (big > 1 ? 1.15 : 1), -0.72, 0.38 * big);
      pen.disc(pink, s * 0.76 * (big > 1 ? 1.15 : 1), -0.7, 0.22 * big);
    } else if (ear === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.46, -1.4 * big], [s * 0.62, -2.1 * big]], [0.2, 0.28, 0.12]);
      pen.limb(pink, [[s * 0.4, -0.8], [s * 0.47, -1.4 * big], [s * 0.6, -1.95 * big]], [0.08, 0.14, 0.05], 0);
    } else if (ear === 'side') {
      pen.limb(base, [[s * 0.6, -0.46], [s * 1.02, -0.42], [s * 1.36, -0.2]], [0.13, 0.22, 0.07]);
      pen.limb(pink, [[s * 0.8, -0.42], [s * 1.2, -0.28]], [0.09, 0.05], 0);
    }
  }
  const skull: Dot[] = long
    ? [[0, -0.92], [0.5, -0.8], [0.74, -0.3], [0.56, 0.3], [0.5, 0.86], [0, 1.08], [-0.5, 0.86], [-0.56, 0.3], [-0.74, -0.3], [-0.5, -0.8]]
    : [[0, -0.9], [0.62, -0.76], [1.02, -0.18], [1.02, 0.28], [0.68, 0.76], [0, 0.92], [-0.68, 0.76], [-1.02, 0.28], [-1.02, -0.18], [-0.62, -0.76]];
  const trace: Trace = (c) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tiger') {
      for (const x of [-0.34, 0, 0.34]) pen.limb(mark, [[x * 1.2, -1], [x * 0.7, -0.36]], [0.13, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.02, 0.36]) pen.limb(mark, [[s * 1.12, y - 0.06], [s * 0.66, y + 0.06]], [0.12, 0.03], 0);
    }
    if (kind === 'zebra') for (const y of [-0.8, -0.46, -0.12]) for (const s of [-1, 1]) pen.limb(mark, [[s * 0.9, y - 0.16], [s * 0.12, y + 0.08]], [0.11, 0.03], 0);
    if (kind === 'giraffe') for (const [x, y] of [[-0.5, -0.5], [0.46, -0.6], [0, -0.7], [-0.6, 0.02], [0.6, 0]]) pen.disc(mark, x, y, 0.19, 0.16);
    if (kind === 'monkey') {
      for (const s of [-1, 1]) pen.disc(belly, s * 0.32, -0.1, 0.42, 0.44);
      pen.disc(belly, 0, 0.42, 0.7, 0.48);
    }
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(belly, s * 0.7, 0.6, 0.62, 0.52, s * -0.5);
    if (kind === 'dog') pen.disc(mark, 0.5, -0.26, 0.5, 0.62);
    if (long) pen.disc(kind === 'zebra' ? mark : belly, 0, 0.86, 0.62, 0.42);
  });
  if (ear === 'flop') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.56, -0.8], [s * 1.02, -0.62], [s * 1.26, 0.24], [s * 1, 0.5], [s * 0.78, 0]]);
  if (kind === 'yak') for (const x of [-0.36, 0, 0.36]) pen.limb(mark, [[x * 0.5, -0.95], [x, -0.5], [x * 1.15, -0.12]], [0.18, 0.2, 0.05], 0.04);
  if (kind === 'sheep') for (const x of [-0.34, 0.02, 0.36]) pen.ball(belly, x, -0.78, 0.3);
  // Eyes
  const under = kind === 'monkey' ? belly : base;
  const dark = distinct(under, [look.ink, look.pale], 95);
  const [ex, ey] = long ? [0.36, -0.08] : [0.42, -0.06];
  for (const s of [-1, 1]) {
    const [x, y] = [s * ex, ey];
    if (feel === 'sleep' || feel === 'happy') pen.arc(dark, 0.11, x, y + (feel === 'happy' ? 0.1 : -0.08), 0.18, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(dark, x, y, 0.135, 0.18);
      pen.disc(distinct(dark, [look.pale, look.ink], 95), x - 0.04, y - 0.07, 0.045);
      if (feel === 'cross') pen.line(dark, 0.1, [s * (ex - 0.2), ey - 0.2], [s * (ex + 0.2), ey - 0.36]);
    }
  }
  // Nose and mouth
  if (nose === 'snout') {
    pen.ball(pink, 0, 0.34, 0.42, 0.3, 0, 0.06);
    const hole = distinct(pink, [look.ink, look.pale], 95);
    for (const s of [-1, 1]) pen.disc(hole, s * 0.15, 0.34, 0.06, 0.1);
    pen.arc(dark, 0.08, 0, 0.48, 0.32, 0.25 * Math.PI, 0.75 * Math.PI);
    return;
  }
  if (long) {
    const hole = distinct(kind === 'zebra' ? mark : belly, [look.ink, look.pale], 95);
    for (const s of [-1, 1]) pen.disc(hole, s * 0.18, 0.7, 0.06, 0.08);
    if (feel === 'gape') pen.disc(hole, 0, 0.96, 0.16, 0.12);
    else pen.arc(hole, 0.07, 0, 0.72, 0.24, 0.25 * Math.PI, 0.75 * Math.PI);
    return;
  }
  const lips = kind === 'monkey' || kind === 'fox' ? belly : kind === 'rabbit' || kind === 'mouse' ? base : belly;
  if (kind !== 'monkey') for (const s of [-1, 1]) pen.disc(lips, s * 0.2, 0.4, 0.31, 0.27);
  const lip = distinct(lips, [look.ink, look.pale], 95);
  if (feel === 'gape') pen.disc(lip, 0, 0.6, 0.2, 0.2);
  else pen.curve(lip, 0.075, [[-0.28, 0.46], [-0.13, 0.56], [0, 0.4], [0.13, 0.56], [0.28, 0.46]]);
  pen.disc(kind === 'bear' || kind === 'dog' || kind === 'fox' ? lip : pink, 0, 0.24, 0.18, 0.13);
  if (kind === 'cat' || kind === 'tiger' || kind === 'lion' || kind === 'mouse') for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.52, 0.42 + k * 0.07], [s * 1.12, 0.4 + k * 0.17]);
}

/** Marks of the coat inside the outline of a body */
function coatMarks(pen: Pen, kind: Beast, { mark, belly }: Hide, trace: Trace, [x0, y0, x1, y1]: Box) {
  const [w, h] = [x1 - x0, y1 - y0];
  pen.clip(trace, () => {
    if (kind === 'tiger' || kind === 'zebra') for (let i = 0; i < 6; i++) {
      const x = x0 + (i + 0.5) * (w / 6);
      pen.limb(mark, [[x, y0 - h * 0.1], [x + w * 0.02, y0 + h * 0.3], [x - w * 0.02, y0 + h * 0.62]], [w * 0.045, w * 0.032, w * 0.006], 0);
      pen.limb(mark, [[x + w * 0.08, y1 + h * 0.06], [x + w * 0.09, y0 + h * 0.62]], [w * 0.035, w * 0.006], 0);
    }
    if (kind === 'giraffe') for (let i = 0; i < 12; i++) pen.disc(mark, x0 + w * (0.08 + (i % 4) * 0.28 + (Math.floor(i / 4) % 2) * 0.13), y0 + h * (0.14 + Math.floor(i / 4) * 0.34), w * 0.095, h * 0.13, i);
    if (kind === 'dog') pen.disc(mark, x0 + w * 0.7, y0 + h * 0.2, w * 0.24, h * 0.36);
    if (kind === 'goat') pen.disc(belly, x0 + w * 0.3, y1, w * 0.3, h * 0.3);
  });
}

/** Sits on y = 0 and looks at us; about one unit high */
function beastSits(pen: Pen, kind: Beast, hide: Hide, feel: Feel, paws?: readonly [Dot, Dot], tilt = 0) {
  const { base, mark, belly } = hide;
  if (kind === 'sheep') for (const [x, y, r] of [[-0.2, -0.2, 0.2], [0.2, -0.2, 0.2], [0, -0.14, 0.2], [-0.16, -0.44, 0.17], [0.16, -0.44, 0.17], [0, -0.5, 0.16]]) pen.ball(belly, x, y, r);
  else if (kind !== 'rabbit' && kind !== 'bear' && kind !== 'goat' && kind !== 'pig') {
    const tip = kind === 'lion' || kind === 'fox' ? (kind === 'fox' ? belly : mark) : base;
    const fat = kind === 'fox' ? 1.8 : kind === 'mouse' ? 0.5 : 1;
    pen.limb(base, [[0.18, -0.07], [0.42, -0.06], [0.52, -0.24], [0.46, -0.44]], [0.05 * fat, 0.055 * fat, 0.05 * fat, 0.036 * fat]);
    if (tip !== base) pen.ball(tip, 0.46, -0.45, 0.07);
  }
  for (const s of [-1, 1]) pen.ball(base, s * 0.21, -0.08, 0.13, 0.09);
  const body: Dot[] = [[-0.14, -0.62], [0.14, -0.62], [0.27, -0.26], [0.26, -0.02], [0, 0.02], [-0.26, -0.02], [-0.27, -0.26]];
  const trace: Trace = (c) => traceSmooth(c, body);
  if (kind !== 'sheep') {
    pen.form(base, trace);
    pen.clip(trace, () => pen.disc(lerpColor(base, belly, 0.7), 0, -0.2, 0.15, 0.24));
    if (kind !== 'goat') coatMarks(pen, kind, hide, trace, [-0.28, -0.6, 0.28, 0]);
  }
  for (const [i, s] of [-1, 1].entries()) {
    const to = paws?.[i] ?? [s * 0.09, -0.03];
    const from: Dot = [s * 0.15, -0.5];
    pen.limb(base, paws ? [from, elbow(from, to, 0.2, 0.2, -s), to] : [[s * 0.13, -0.42], to], paws ? [0.07, 0.055, 0.05] : [0.07, 0.055]);
    pen.ball(kind === 'goat' || kind === 'pig' ? mark : base, to[0], to[1], 0.062, 0.05);
  }
  pen.at(Math.sin(tilt) * 0.2, -0.76, kind === 'mouse' ? 0.24 : 0.265, (p) => beastHead(p, kind, hide, feel), tilt, false, 0.095);
}

/** Lies asleep on y = 0 with the head on the left */
function beastLies(pen: Pen, kind: Beast, hide: Hide, feel: Feel = 'sleep') {
  const { base, mark, belly } = hide;
  const body: Dot[] = [[-0.4, -0.22], [-0.1, -0.4], [0.28, -0.38], [0.48, -0.16], [0.36, 0.01], [-0.2, 0.02], [-0.46, -0.04]];
  const trace: Trace = (c) => traceSmooth(c, body);
  if (kind === 'sheep') for (let i = 0; i < 8; i++) pen.ball(belly, -0.3 + (i % 4) * 0.2, i < 4 ? -0.24 : -0.1, 0.15);
  else {
    pen.form(base, trace);
    coatMarks(pen, kind, hide, trace, [-0.3, -0.4, 0.46, 0]);
    if (kind !== 'goat' && kind !== 'bear' && kind !== 'rabbit' && kind !== 'pig') {
      pen.limb(base, [[0.44, -0.1], [0.26, 0.01], [0, 0.02], [-0.12, 0.01]], [0.05, 0.055, 0.05, 0.036]);
      if (kind === 'lion') pen.ball(mark, -0.14, 0.01, 0.06);
    }
  }
  for (const x of [-0.5, -0.32]) pen.ball(base, x, -0.02, 0.09, 0.05);
  pen.at(-0.32, -0.2, 0.24, (p) => beastHead(p, kind, hide, feel), -0.12, false, 0.1);
}

/** The usual colours of an animal, as far as the palette has them */
function hideOf(kind: Beast, { tone, by, white }: Tones, look: Look, roll = 0): Hide {
  const pink = look.single ? by(0.6) : tone(355, 0.68);
  const cream = lerpColor(white, tone(40, 0.82), look.single ? 0 : 0.35);
  const dark = lerpColor(look.ink, tone(25, 0.3), 0.3);
  const plain = (base: string, mark: string, belly = cream): Hide => ({ base, mark, belly, pink });
  switch (kind) {
    case 'lion': return plain(tone(40, 0.7), tone(22, 0.4));
    case 'tiger': return plain(tone(28, 0.62), dark);
    case 'bear': return plain(tone(24, roll < 0.5 ? 0.36 : 0.5), dark);
    case 'mouse': return plain(by(roll < 0.5 ? 0.6 : 0.74), dark);
    case 'rabbit': return plain(roll < 0.5 ? cream : by(0.6), dark, white);
    case 'dog': return plain(roll < 0.5 ? cream : tone(32, 0.62), tone(22, 0.32), white);
    case 'fox': return plain(tone(20, 0.54), dark, white);
    case 'pig': return plain(tone(355, 0.74), tone(350, 0.5), pink);
    case 'goat': return plain(roll < 0.5 ? white : by(0.68), dark, tone(40, 0.6));
    case 'sheep': return plain(dark, dark, white);
    case 'monkey': return plain(tone(24, 0.36), dark, lerpColor(tone(30, 0.76), white, 0.2));
    case 'giraffe': return plain(tone(44, 0.74), tone(24, 0.42));
    case 'yak': return plain(roll < 0.6 ? tone(22, 0.26) : by(0.72), roll < 0.6 ? tone(22, 0.4) : white, cream);
    case 'zebra': return plain(white, look.ink, white);
    case 'donkey': return plain(by(0.52), by(0.3), white);
    default: return plain(roll < 0.35 ? tone(28, 0.6) : roll < 0.7 ? dark : by(0.62), dark, white);
  }
}

interface Gown {
  /** Height of the neck above the ground: 0.78 stands, 0.5 sits */
  neck: number;
  /** Half width of the hem */
  wide: number;
  plan: number;
  second: string;
  hands: readonly [Dot, Dot];
  face: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Size of one figure of the cloth */
  step?: number;
  arms?: readonly [number, number];
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** A person in wide patterned cloth, on y = 0. A standing one is one unit tall. */
function gowned(pen: Pen, wear: Wear, gown: Gown) {
  const { neck, wide, plan, second, hands, face, mood, nod = 0, step = 0.07, arms, head, held } = gown;
  const { skin, top, trim, shoe } = wear;
  const front = face === 0;
  const lean = face * 0.03;
  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start: Dot = [lean + side * (front ? 0.09 : 0.055), -neck + 0.075];
    const bend = arms?.[i] ?? (front ? -side * (hands[i][1] < start[1] ? -1 : 1) : face || 1);
    const joint = elbow(start, hands[i], 0.18, 0.17, bend);
    pen.limb(skin, [start, joint, hands[i]], [0.036, 0.031, 0.024]);
    pen.limb(top, [start, between(start, joint, 1), between(joint, hands[i], 0.35)], [0.05, 0.056, 0.062]);
    pen.line(trim, 0.02, between(joint, hands[i], 0.24), between(joint, hands[i], 0.4));
    pen.ball(skin, hands[i][0], hands[i][1], 0.034);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, thing);
  };
  if (neck > 0.6) for (const s of [-1, 1]) pen.ball(shoe, s * 0.07 + face * 0.03, -0.015, 0.06, 0.03);
  if (!front) arm(0);
  pen.limb(skin, [[lean, -neck + 0.06], [lean * 1.2, -neck - 0.05]], [0.036, 0.034]);
  const hem = neck > 0.6 ? -0.03 : 0;
  const body: Trace = (c) => {
    c.moveTo(lean - 0.05, -neck);
    c.bezierCurveTo(lean - 0.16, -neck + 0.02, lean - 0.13, -neck * 0.62, -wide * 0.86, -neck * 0.34);
    c.quadraticCurveTo(-wide * 1.06, -neck * 0.1, -wide, hem);
    c.quadraticCurveTo(0, hem + 0.05, wide, hem);
    c.quadraticCurveTo(wide * 1.06, -neck * 0.1, wide * 0.86, -neck * 0.34);
    c.bezierCurveTo(lean + 0.13, -neck * 0.62, lean + 0.16, -neck + 0.02, lean + 0.05, -neck);
    c.quadraticCurveTo(lean, -neck + 0.05, lean - 0.05, -neck);
  };
  if (plan >= 0) ornament(pen, body, [-wide * 1.08, -neck, wide * 1.08, 0.04], top, trim, second, plan, step);
  else {
    // Plain cloth in bold folds, with a hem and a second cloth over the shoulder
    const fold = lerpColor(top, pen.look.ink, 0.2);
    pen.form(top, body);
    pen.clip(body, () => {
      for (const [a, b, w] of [[-0.05, -0.72, 0.2], [0.01, -0.12, 0.18], [0.06, 0.5, 0.2]]) pen.facet(fold, [lean + a, -neck * 0.7], [b * wide, 0.06], [(b + w) * wide, 0.06]);
      pen.stroke(trim, 0.04, (c) => {
        c.moveTo(-wide * 1.05, hem - 0.035);
        c.quadraticCurveTo(0, hem + 0.015, wide * 1.05, hem - 0.035);
      });
      pen.poly(second, [[lean - 0.13, -neck], [lean + 0.02, -neck], [wide * 0.95, -neck * 0.46], [wide * 0.98, -neck * 0.2], [lean, -neck * 0.5], [-wide, -neck * 0.62]], 0.01);
      for (const t of [0.35, 0.7]) pen.line(lerpColor(second, pen.look.ink, 0.25), 0.012, [lean - 0.12 + t * 0.12, -neck + 0.02], [wide * (0.2 + t * 0.6), -neck * 0.42]);
    });
  }
  const size = wear.child ? 0.128 : 0.112;
  pen.at(lean * 1.4 + Math.sin(nod) * size, -neck - size * 0.96, size, (p) => {
    drawHead(p, wear.child && wear.style === 6 ? { ...wear, style: 0 } : wear, face, mood);
    head?.(p);
  }, nod, false, 0.12);
  if (front) arm(0);
  arm(1);
}

/** A soft star with a radius of one */
function star(pen: Pen, color: string, points: number, rim?: number) {
  pen.poly(color, Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? 0.5 : 1, (i / points) * Math.PI - Math.PI / 2)), rim);
}

/** Sits on the upper end of a string; the wings are about one unit wide */
function moth(pen: Pen, wing: string, spot: string, body: string) {
  for (const s of [-1, 1]) {
    pen.blob(wing, [[s * 0.05, -0.05], [s * 0.3, -0.4], [s * 0.6, -0.36], [s * 0.5, 0], [s * 0.15, 0.1]]);
    pen.blob(wing, [[s * 0.05, 0.05], [s * 0.36, 0.05], [s * 0.4, 0.3], [s * 0.18, 0.34]]);
    pen.disc(spot, s * 0.4, -0.2, 0.09);
    pen.curve(body, 0.03, [[s * 0.03, -0.2], [s * 0.1, -0.36], [s * 0.2, -0.4]]);
  }
  pen.ball(body, 0, 0.04, 0.08, 0.24);
  pen.ball(body, 0, -0.18, 0.1);
}

// scheme-mode: semantic — the sky is always dark, foregrounds for cloth and gourds, warm tones for lamp light and stars
export const koraHarpNight: PatternGenerator = {
  name: 'kora-harp-night',
  displayName: 'Kora Harp Night',
  description:
    'At night the harp player begins, and the strings reach up to the stars. A moth sits on the high note, two lions pretend that they only came by, a child falls asleep on the drum, and the moon has asked for the song twice.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const harpSize = getParam(options, paramDefs, 'harpSize');
    const starStrings = Math.round(getParam(options, paramDefs, 'starStrings'));
    const listeners = getParam(options, paramDefs, 'listeners');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const tones = tonesOf(look);
    const { tone, by, line, white } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 94);
    const [slideX, slideY, firstCloth, firstPlan, firstSlot] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const stringAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [4.1, 1.86];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5 + 0.62];

    const sky = single ? by(0.2) : night ? lerpColor(bg, tone(235, 0.3), 0.55) : tone(225, 0.17);
    const glow = single ? by(0.3) : lerpColor(sky, tone(265, 0.4), 0.45);
    const gold = single ? by(0.92) : tone(46, 0.82);
    const lamp = single ? by(0.76) : tone(34, 0.7);
    const bright = single ? [by(0.86), by(0.42), by(0.66), by(0.3)] : look.brights;
    const wood = single ? by(0.42) : tone(24, 0.36);
    const grounds = single ? [by(0.48), by(0.56)] : [tone(22, 0.42), tone(8, 0.42), tone(36, 0.48)];
    const curve = (x: number, row: number) => Math.sin(x * 1.1 + row * 2.3 + slideX * 6) * 0.1;

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.8 < halfY; row++) {
      const y0 = row * down + offY;
      if (y0 + 0.6 < -halfY) continue;
      const mirror = wrap(row, 2) === 1;
      const m = mirror ? -1 : 1;
      const shift = offX * m + row * 1.9 + firstSlot * across;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const slot = (seg: number, at: number, reach: number, draw: (p: Pen) => void, dy = 0) => {
        const x = (shift + seg * across + at) * m;
        if (Math.abs(x) > halfX + reach) return;
        pen.at(x, y0 + dy + curve(x, row), 1, draw, 0, mirror);
      };

      // ── Sky ─────────
      for (let i = Math.floor(-halfX / 0.3) - 1; i * 0.3 < halfX + 0.3; i++) {
        const [a, b, k] = rolls(skyAt(row, i), 3);
        pen.disc(k < 0.5 ? glow : lerpColor(sky, gold, 0.6), (i + a) * 0.3, y0 - 1.45 + b * 1.2, 0.012 + k * 0.014);
      }
      for (let seg = from; seg <= to; seg++) slot(seg, 2.62, 1, (p) => {
        // The moon asks for the song a second time
        p.disc(glow, 0, -1.12, 0.46);
        const face = lerpColor(gold, white, 0.55);
        const skin = lerpColor(face, ink, 0.1);
        p.limb(face, [[-0.24, -1.02], [-0.42, -0.96], [-0.44, -1.12]], [0.035, 0.032, 0.03]);
        for (const a of [-0.32, 0.22]) p.limb(face, [[-0.44, -1.13], polar(0.13, a - Math.PI / 2, -0.44, -1.13)], [0.024, 0.02]);
        p.ball(face, 0, -1.12, 0.3);
        for (const [x, y, r] of [[0.17, -1.26, 0.05], [0.2, -1.02, 0.036], [-0.16, -1.31, 0.03]]) p.disc(skin, x, y, r);
        for (const s of [-1, 1]) {
          p.disc(line, -0.04 + s * 0.09, -1.15, 0.022, 0.03);
          p.disc(single ? skin : lerpColor(face, tone(10, 0.6), 0.5), -0.04 + s * 0.16, -1.07, 0.038, 0.026);
        }
        p.arc(line, 0.02, -0.04, -1.08, 0.06, 0.2, Math.PI - 0.2);
      });

      // ── Strings, behind everything that stands on the hill ─────────
      for (let seg = from; seg <= to; seg++) slot(seg, 0.1, 1.7, (p) => {
        const order = rolls(stringAt(row, seg), 2);
        const highest = 1 + Math.floor(order[0] * (starStrings - 3));
        for (let i = 0; i < starStrings; i++) {
          const [far, sort, shade] = rolls(stringAt(row, seg, i + 1), 3);
          const angle = mix(-2.62, -0.52, (i + 0.5) / starStrings);
          const steep = Math.abs(Math.sin(angle));
          const top = i === highest ? 1.02 : 0.62 + (i % 2) * 0.2 + far * 0.16;
          const reach = Math.min(1.3, top / steep);
          const [x, y] = polar(reach, angle, 0.1, -0.36);
          p.line(sky, 0.036, [0.1, -0.36], [x, y]);
          p.line(shade < 0.5 ? gold : lerpColor(gold, lamp, 0.6), 0.015, [0.1, -0.36], [x, y]);
          p.disc(glow, x, y, 0.13);
          p.at(x, y, 0.075 + sort * 0.03, (q) => star(q, i % 3 === 1 ? white : gold, 5 + Math.floor(sort * 3)), shade - 0.5, false, 0.12);
          if (i === highest) p.at(x + 0.02, y - 0.04, 0.42, (q) => moth(q, single ? white : tone(330, 0.7), single ? by(0.4) : tone(285, 0.44), line), 0.12, false, 0.03);
        }
      });

      // ── The hill, a band with a woven edge ─────────
      const ground = grounds[wrap(row, grounds.length)];
      const steps = Math.ceil((halfX * 2 + 0.8) / 0.16);
      const ridge = Array.from({ length: steps + 1 }, (_, i) => {
        const x = (i - Math.ceil(steps / 2)) * 0.16;
        return [x, y0 + curve(x, row)] as const;
      });
      pen.form(ground, (c) => {
        ridge.forEach(([x, y]) => c.lineTo(x, y - 0.1));
        [...ridge].reverse().forEach(([x, y]) => c.lineTo(x, y + 0.3));
        c.closePath();
      });
      const trim = distinct(ground, [bright[wrap(row * 2 + Math.floor(firstCloth * 5), bright.length)], gold, ink], 90);
      pen.stroke(line, 0.17, (c) => ridge.forEach(([x, y]) => c.lineTo(x, y + 0.27)));
      pen.stroke(trim, 0.146, (c) => ridge.forEach(([x, y]) => c.lineTo(x, y + 0.27)));
      const tooth = distinct(trim, [sky, gold, white], 95);
      for (const [x, y] of ridge) pen.facet(tooth, [x - 0.07, y + 0.33], [x, y + 0.215], [x + 0.07, y + 0.33]);
      const lit = lerpColor(ground, lamp, 0.42);

      for (let seg = from; seg <= to; seg++) {
        const own = rolls(cellAt(row, seg), 14);
        const person = (k: number, change: Partial<Wear> = {}) => {
          const wear = wearOf(look, cellAt(row, seg, 20 + k), sky, bright);
          const n = seg * 3 + k + row + Math.floor(firstCloth * 7);
          const top = distinct(wear.skin, [distinct(ground, [bright[wrap(n, bright.length)], bright[wrap(n + 1, bright.length)], white], 60), white, ink], 70);
          const cloth = distinct(top, [bright[wrap(k * 3 + 1 + seg, bright.length)], bright[wrap(k + 2, bright.length)], white, ink], 95);
          const second = distinct(top, [bright[wrap(k + 4 + row, bright.length)], white, ink], 95);
          const hair = distinct(sky, [wear.hair, single ? by(0.7) : tone(24, 0.42)], 28);
          return { wear: { ...wear, top, trim: cloth, hair, hat: 'none' as Hat, hatColor: distinct(sky, [second, cloth, white], 80), ...change }, second, plan: wrap(k * 7 + seg * 3 + row + Math.floor(firstPlan * 10), 10) };
        };
        const sits = (p: Pen, k: number, face: -1 | 0 | 1, size: number, more: Partial<Gown> = {}, change: Partial<Wear> = {}) => {
          const { wear, second, plan } = person(k, change);
          p.at(0, 0, size, (q) => gowned(q, wear, { neck: 0.5, wide: 0.3, plan, second, step: 0.075, hands: face === 0 ? [[-0.07, -0.2], [0.07, -0.2]] : [[face * 0.2, -0.16], [face * 0.25, -0.12]], face, ...more }), 0, false, 0.015);
        };
        const lantern = (p: Pen) => {
          p.disc(lit, 0, 0.02, 0.36, 0.075);
          p.box(wood, -0.07, -0.02, 0.14, 0.045, 0.01);
          p.box(lamp, -0.055, -0.17, 0.11, 0.15, 0.02);
          p.blob(white, [[0, -0.15], [0.03, -0.07], [0, -0.03], [-0.03, -0.07]], 0);
          p.poly(wood, [[-0.08, -0.17], [0.08, -0.17], [0.04, -0.23], [-0.04, -0.23]]);
          p.arc(wood, 0.018, 0, -0.24, 0.04, Math.PI, TAU);
        };

        // ── The harp player ─────────
        slot(seg, 0, 0.9, (p) => {
          p.disc(lit, 0.1, 0.02, 0.62, 0.09);
          sits(p, 0, 1, 1.12, { hands: [[0.12, -0.5], [0.22, -0.34]], mood: own[0] < 0.5 ? 'shut' : 'open' }, { hat: own[1] < 0.5 ? 'cap' : 'turban', child: false });
          p.at(0.36, -0.3, harpSize, (h) => {
            h.limb(line, [[0.02, 0.24], [0.16, -0.9]], [0.036, 0.03]);
            h.limb(wood, [[0.02, 0.24], [0.16, -0.9]], [0.026, 0.02], 0);
            for (let i = 0; i < 6; i++) h.line(i % 2 ? gold : lamp, 0.024, [0.06 + i * 0.016, -0.42 - i * 0.075], [0.115 + i * 0.016, -0.415 - i * 0.075]);
            for (let i = 0; i < 7; i++) h.line(gold, 0.011, [-0.1 + i * 0.014, -0.02 + i * 0.012], [0.09 + i * 0.012, -0.42 - i * 0.07]);
            const gourd = single ? by(0.72) : tone(32, 0.64);
            const shell: Trace = (c) => c.ellipse(0, 0, 0.31, 0.3, 0, 0, TAU);
            h.form(gourd, shell);
            const dark = distinct(gourd, [wood, ink], 80);
            const spot = bright[wrap(seg + row * 2 + Math.floor(firstCloth * 5), bright.length)];
            h.clip(shell, () => {
              h.disc(lerpColor(gourd, white, 0.25), -0.08, -0.1, 0.17, 0.14);
              const plan = wrap(seg + row, 3);
              if (plan === 0) for (let i = 0; i < 12; i++) h.facet(dark, polar(0.31, (i / 12) * TAU - 0.13), polar(0.31, (i / 12) * TAU + 0.13), polar(0.2, (i / 12) * TAU));
              else if (plan === 1) for (let i = 0; i < 14; i++) h.disc(dark, ...polar(0.25, (i / 14) * TAU), 0.026);
              else h.stroke(dark, 0.035, (c) => {
                for (let i = 0; i <= 24; i++) c.lineTo(...polar(i % 2 ? 0.28 : 0.21, (i / 24) * TAU));
              });
            });
            h.stroke(dark, 0.018, (c) => c.arc(0, 0, 0.165, 0, TAU));
            h.at(0, 0, 0.12, (q) => star(q, distinct(gourd, [spot, dark, white], 80), 8, 0.1));
          }, 0.06, false, 0.015);
          // The near hand on the strings
          const { wear } = person(0);
          p.ball(wear.skin, 0.42, -0.66, 0.042);
        });

        // ── Listeners ─────────
        if (own[2] < listeners) slot(seg, 0.98, 0.6, (p) => sits(p, 1, -1, 0.98, { mood: 'smile', hands: [[-0.16, -0.34], [-0.1, -0.33]] }, { hat: 'scarf', child: false }));
        slot(seg, 1.62, 1.1, (p) => {
          // Two lions who only came by, and look the other way
          const hide = hideOf('lion', tones, look);
          p.at(0.3, -0.05, 0.84, (q) => beastLies(q, 'lion', hide, 'happy'), 0, true, 0.018);
          p.at(-0.06, 0.03, 0.8, (q) => beastSits(q, 'lion', hide, 'awake', undefined, -0.1), 0, false, 0.018);
          // It whistles
          for (const [x, y, r] of [[-0.3, -0.72, 0.022], [-0.37, -0.8, 0.03]]) p.arc(gold, 0.014, x, y, r, 0, TAU);
        });
        slot(seg, 2.52, 0.6, (p) => {
          // Asleep on the drum
          const { wear, second } = person(4, { child: true });
          const drum: Trace = (c) => {
            c.moveTo(-0.23, -0.42);
            c.lineTo(0.23, -0.42);
            c.quadraticCurveTo(0.2, -0.16, 0.12, 0);
            c.lineTo(-0.12, 0);
            c.quadraticCurveTo(-0.2, -0.16, -0.23, -0.42);
          };
          ornament(p, drum, [-0.23, -0.42, 0.23, 0], wear.trim, second, white, 3, 0.09);
          p.ball(white, 0, -0.42, 0.235, 0.055);
          p.limb(wear.top, [[0.4, -0.3], [0.3, -0.48], [0.1, -0.47]], [0.1, 0.1, 0.07]);
          p.limb(wear.low, [[0.4, -0.3], [0.44, -0.12], [0.36, -0.02]], [0.09, 0.06, 0.04]);
          p.limb(wear.top, [[0.18, -0.5], [0.02, -0.45], [-0.12, -0.46]], [0.04, 0.036, 0.03]);
          p.ball(wear.skin, -0.14, -0.46, 0.035);
          p.at(-0.02, -0.57, 0.135, (h) => drawHead(h, { ...wear, style: 4 }, 0, 'sleep'), -1.15, false, 0.12);
          for (const [i, r] of [0.018, 0.028, 0.04].entries()) p.ball(white, -0.2 - i * 0.05, -0.7 - i * 0.08, r, r, 0, 0.007);
        });
        if (own[3] < listeners) slot(seg, 3.02, 0.6, (p) => sits(p, 5, 1, 0.94, { mood: 'shut', nod: -0.12 }, { hat: 'turban', style: 6, child: false }));
        if (own[4] < listeners) slot(seg, 3.4, 0.5, (p) => p.at(0, 0, 0.62, (q) => beastSits(q, own[5] < 0.5 ? 'monkey' : 'goat', hideOf(own[5] < 0.5 ? 'monkey' : 'goat', tones, look, own[6]), 'happy'), 0, false, 0.02));

        // ── The front row, a little lower ─────────
        if (own[7] < listeners) slot(seg, 0.72, 0.5, (p) => sits(p, 6, -1, 0.66, { mood: 'laugh', hands: [[-0.1, -0.44], [-0.16, -0.4]] }, { child: true, style: 5 }), 0.13);
        slot(seg, 1.24, 0.5, lantern, 0.13);
        if (own[8] < listeners) slot(seg, 1.8, 0.5, (p) => sits(p, 7, -1, 0.64, { mood: 'open' }, { child: true, style: 4 }), 0.13);
        if (own[9] < listeners) slot(seg, 2.86, 0.5, (p) => p.at(0, 0, 0.42, (q) => beastSits(q, 'mouse', hideOf('mouse', tones, look, own[10]), 'happy', [[-0.16, -0.36], [0.16, -0.36]]), 0, false, 0.026), 0.12);
        if (own[11] < listeners) slot(seg, 3.7, 0.6, (p) => sits(p, 8, 1, 0.86, { mood: 'smile', hands: [[0.12, -0.36], [0.18, -0.32]] }, { hat: 'band', style: 4, child: false }), 0.08);
        slot(seg, 3.24, 0.5, lantern, 0.13);
      }
    }
    ctx.restore();
  },
};
