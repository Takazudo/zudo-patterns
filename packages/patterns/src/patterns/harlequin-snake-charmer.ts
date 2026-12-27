import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'diamondSize', label: 'Diamond Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'snakes', label: 'Snakes', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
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

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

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

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

type Mien = Mood | 'angry' | 'worried';

/** A small face around (x, y) for things that have come alive */
function smallFace(pen: Pen, on: string, x: number, y: number, gap: number, mood: Mien, size = 1) {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  const closed = mood === 'shut' || mood === 'laugh' || mood === 'sleep';
  for (const s of [-1, 1]) {
    const ex = x + s * gap;
    if (closed) pen.arc(line, 0.024 * size, ex, y + (mood === 'sleep' ? -0.02 : 0.02) * size, 0.036 * size, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
    else pen.disc(line, ex, y, 0.027 * size, 0.037 * size);
    if (mood === 'angry') pen.line(line, 0.026 * size, [ex - s * 0.045 * size, y - 0.05 * size], [ex + s * 0.05 * size, y - 0.095 * size]);
    if (mood === 'worried') pen.line(line, 0.022 * size, [ex - s * 0.035 * size, y - 0.1 * size], [ex + s * 0.05 * size, y - 0.07 * size]);
    pen.disc(withAlpha(look.single ? line : near(look, 5, 0.58), look.single ? 0.2 : 0.5), ex + s * 0.055 * size, y + 0.07 * size, 0.034 * size, 0.022 * size);
  }
  const my = y + 0.085 * size;
  if (mood === 'open') pen.disc(line, x, my + 0.02 * size, 0.032 * size, 0.042 * size);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.arc(x, my - 0.012 * size, 0.055 * size, 0, Math.PI);
    c.closePath();
  }, 0);
  else if (mood === 'angry' || mood === 'worried') pen.arc(line, 0.022 * size, x, my + 0.045 * size, 0.045 * size, Math.PI + 0.35, TAU - 0.35);
  else if (mood === 'puff' || mood === 'sleep') pen.line(line, 0.022 * size, [x - 0.025 * size, my], [x + 0.025 * size, my]);
  else pen.arc(line, 0.022 * size, x, my - 0.03 * size, 0.05 * size, 0.3, Math.PI - 0.3);
}

/** A closed outline with straight edges */
const outline = (points: readonly Dot[]) => (c: Ctx) => {
  c.moveTo(...points[0]);
  for (const point of points.slice(1)) c.lineTo(...point);
  c.closePath();
};

/** The outline of a limb, to clip its ornament */
function tube(points: readonly Dot[], widths: readonly number[], steps = 6): (c: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const sides = spots.map(([x, y, w], i): readonly [Dot, Dot] => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [[x + Math.sin(turn) * w, y - Math.cos(turn) * w], [x - Math.sin(turn) * w, y + Math.cos(turn) * w]];
  });
  return outline([...sides.map(([a]) => a), ...sides.map(([, b]) => b).reverse()]);
}

// ── This pattern ─────────

type Suit = readonly [string, string, string];

interface Stage {
  look: Look;
  white: string;
  ground: string;
  gold: string;
  paints: readonly string[];
  /** Width of a diamond on a suit */
  size: number;
}

/** A piece of a suit: its outline, and diamonds in three colours that run through all pieces */
function piece(pen: Pen, { size }: Stage, suit: Suit, points: readonly Dot[], widths: readonly number[]) {
  pen.limb(suit[0], points, widths, 0.045);
  const reach = Math.max(...widths);
  const [x0, x1] = [Math.min(...points.map(([x]) => x)) - reach, Math.max(...points.map(([x]) => x)) + reach];
  const [y0, y1] = [Math.min(...points.map(([, y]) => y)) - reach, Math.max(...points.map(([, y]) => y)) + reach];
  const w = Math.max(size, 2.2 / pen.pixel);
  const h = w * 1.5;
  pen.clip(tube(points, widths), () => {
    for (let j = Math.floor(y0 / h); j <= y1 / h + 1; j++) for (let i = Math.floor(x0 / w); i <= x1 / w + 1; i++) {
      const [x, y] = [i * w, j * h];
      pen.facet(suit[1 + wrap(i + j, 2)], [x, y - h / 2], [x + w / 2, y], [x, y + h / 2], [x - w / 2, y]);
    }
  });
}

/** A snake with diamonds down its back and its head at the last point */
function snake(pen: Pen, { look, white }: Stage, suit: Suit, points: readonly Dot[], thick: number, mood: Mien, glasses: string | null) {
  const last = points.length - 1;
  const widths = points.map((_, i) => (i === 0 ? 0.02 : i === 1 ? thick * 0.75 : thick));
  pen.limb(suit[0], points, widths, 0.045);
  const spots = sampleLimb(points, widths, 9);
  let gone = 0;
  let count = 0;
  for (let i = 1; i < spots.length - 3; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    gone += Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (gone < (count + 1) * thick * 2.1) continue;
    count++;
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    pen.at(b[0], b[1], b[2], (p) => p.facet(suit[1 + (count % 2)], [-1.0, 0], [0, -0.82], [1.0, 0], [0, 0.82]), turn);
  }
  const [hx, hy] = points[last];
  const way = hx < points[last - 1][0] ? -1 : 1;
  pen.at(hx, hy, thick / 0.13, (p) => {
    const red = look.single ? look.ink : near(look, 5, 0.42);
    p.curve(red, 0.03, [[0.24, 0.05], [0.36, 0.06], [0.44, 0.02]]);
    p.line(red, 0.026, [0.38, 0.06], [0.45, 0.11]);
    p.blob(suit[0], [[-0.18, -0.02], [-0.06, -0.2], [0.16, -0.18], [0.29, -0.02], [0.2, 0.13], [-0.04, 0.17]], 0.034);
    smallFace(p, suit[0], 0.05, -0.05, 0.085, mood, 1.15);
    if (glasses) {
      for (const s of [-1, 1]) p.arc(glasses, 0.026, 0.05 + s * 0.09, -0.05, 0.075, 0, TAU);
      p.line(glasses, 0.026, [0.03, -0.05], [0.07, -0.05]);
    }
    p.disc(withAlpha(white, 0.5), -0.05, -0.14, 0.03, 0.018);
  }, 0, way < 0);
}

/** The white sweet the music comes from */
function flute(pen: Pen, { look, white }: Stage, from: Dot, to: Dot) {
  const red = look.single ? lerpColor(look.ink, look.pale, 0.3) : near(look, 5, 0.42);
  pen.limb(white, [from, to], [0.045, 0.06], 0.03);
  for (let k = 0; k < 6; k++) {
    const [x, y] = between(from, to, (k + 0.6) / 6);
    pen.line(red, 0.045, [x - 0.02, y - 0.04], [x + 0.03, y + 0.05]);
  }
}

/** One loose diamond with arms and legs of its own */
function patch(pen: Pen, { look }: Stage, color: string, mood: Mien, limbs: boolean, lift: number) {
  const line = deep(look, color, 0.6);
  if (limbs) {
    for (const s of [-1, 1]) {
      pen.curve(line, 0.045, [[s * 0.16, 0.06], [s * 0.36, -0.1 - s * lift], [s * 0.5, -0.3 + s * lift]]);
      pen.curve(line, 0.045, [[s * 0.07, 0.34], [s * (0.2 + lift * 0.4), 0.52], [s * 0.12, 0.7 - (s > 0 ? 0.12 : 0)]]);
      pen.ball(line, s * 0.16, 0.72 - (s > 0 ? 0.12 : 0), 0.07, 0.04);
    }
  }
  pen.poly(color, [[0, -0.5], [0.33, 0], [0, 0.5], [-0.33, 0]], 0.04);
  smallFace(pen, color, 0, -0.04, 0.1, mood, 1.5);
}

const PITCH = 3.8;
const ROW = 2.94;

// scheme-mode: semantic
export const harlequinSnakeCharmer: PatternGenerator = {
  name: 'harlequin-snake-charmer',
  displayName: 'Harlequin Snake Charmer',
  description:
    'The harlequin plays and his own trousers rise: a diamond has come loose and dances, a real snake is the audience, two patches quarrel over the knee, and the flute is a sugar stick.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const diamondSize = getParam(options, paramDefs, 'diamondSize');
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const snakes = getParam(options, paramDefs, 'snakes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.128, 27);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);
    const place = forkPlaces(rand);
    const scenes = deckOf(rand, 4);
    const [shiftX, shiftY, hue, start] = rolls(forkRand(rand), 4);

    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.35);
    const calm = single ? lerpColor(ink, pale, night ? 0.1 : 0.94) : lerpColor(near(look, 44, night ? 0.24 : 0.9), bg, 0.4);
    const calmer = lerpColor(calm, single ? (night ? pale : ink) : near(look, 40, night ? 0.4 : 0.72), single ? 0.1 : 0.42);
    const stage: Stage = {
      look, white, ground: calm,
      gold: single ? lerpColor(ink, pale, 0.8) : near(look, 44, 0.66),
      paints: single ? [0.24, 0.62, 0.42].map((by) => lerpColor(ink, pale, night ? by + 0.2 : by)) : turned(look.brights.map((color) => toned(look, color, night ? 0.56 : 0.45)), hue * 8),
      size: 0.25 * diamondSize,
    };
    const { paints, gold } = stage;
    const suitOf = (at: number): Suit => {
      const first = distinct(calmer, [...turned(paints, at), ink, pale], 90);
      const second = distinct(first, [wrap(at, 2) ? white : ink, ...turned(paints, at + 1), white], 110);
      const third = distinct(first, [...turned(paints, at + 2), white, ink].filter((color) => color !== second), 80);
      return [first, second, third];
    };

    // The quiet floor of diamonds
    const [sx, sy] = [shiftX * PITCH, shiftY * ROW * 2];
    pen.flat(calm, -hx, -hy, hx * 2, hy * 2);
    const [w, h] = [PITCH / 4, ROW / 2];
    for (const j of span(-hy, hy, h, sy, 1)) for (const i of span(-hx, hx, w, sx, 1)) pen.facet(calmer, [sx + i * w, sy + (j - 0.5) * h], [sx + (i + 0.5) * w, sy + j * h], [sx + i * w, sy + (j + 0.5) * h], [sx + (i - 0.5) * w, sy + j * h]);

    for (const row of span(-hy, hy, ROW, sy, 1)) {
      const foot = sy + row * ROW;
      const lean = sx + wrap(row, 2) * PITCH * 0.5;
      const cols = span(-hx, hx, PITCH, lean, 1);
      const info = (col: number) => {
        const own = rolls(place(col, row), 8);
        return { own, x: lean + col * PITCH, at: col * 3 + row * 5 + Math.floor(start * 40), deed: dealt(scenes, col + row * 2), charmed: (own[7] * 0.2 + start + (col * 5 + row * 3 + 900) * 0.618) % 1 < snakes };
      };
      // The first bends of every snake lie behind the figures
      for (const col of cols) {
        const { x, at, charmed } = info(col);
        if (!charmed || !see(x + 0.9, foot - 1.2, 2.8)) continue;
        const suit = suitOf(at + 3);
        snake(pen, stage, suit, [[x - 1.4, foot - 0.62], [x - 0.95, foot - 0.2], [x - 0.2, foot - 0.44], [x + 0.6, foot - 0.12], [x + 1.44, foot - 0.3], [x + 1.98, foot - 0.76], [x + 1.6, foot - 1.24], [x + 1.98, foot - 1.72], [x + 1.74, foot - 2.14]], 0.17, at % 3 ? 'smile' : 'shut', wrap(at, 3) === 1 ? distinct(suit[0], [gold, white, ink], 80) : null);
      }
      for (const col of cols) {
        const { own, x, at, deed } = info(col);
        if (!see(x, foot - 1.2, 2.2)) continue;
        const suit = suitOf(at);
        const cast = wearOf(look, place(col, row, 1), calm);
        const s = own[0] < 0.5 ? -1 : 1;
        const shoe = distinct(calmer, [suit[2], ink, pale], 60);
        pen.at(x, foot, figureSize, (p) => {
          const boot = (at2: Dot, turn: number) => p.at(at2[0], at2[1], 1, (q) => {
            q.limb(shoe, [[-0.06, 0], [0.14, 0.02], [0.32, -0.12]], [0.09, 0.085, 0.02], 0.04);
            q.ball(gold, 0.34, -0.16, 0.05);
          }, turn);
          const knee = (from: Dot, mid: Dot, to: Dot) => piece(p, stage, suit, [from, mid, to], [0.2, 0.17, 0.12]);
          const hip: Dot = deed === 0 || deed === 3 ? [0, -0.78] : [0, -1.08];
          const neck: Dot = [hip[0] + 0.03, hip[1] - 0.72];
          const seated = deed === 0 || deed === 3;
          if (seated) {
            // Sits on a drum
            const drum = distinct(calmer, [paints[wrap(at + 1, paints.length)], ink, white], 80);
            p.box(drum, -0.42, -0.56, 0.84, 0.58, 0.05);
            for (let k = 0; k < 4; k++) p.line(distinct(drum, [white, ink], 90), 0.035, [-0.4 + k * 0.2, k % 2 ? -0.08 : -0.48], [-0.2 + k * 0.2, k % 2 ? -0.48 : -0.08]);
            p.box(gold, -0.46, -0.62, 0.92, 0.13, 0.05);
            p.box(gold, -0.46, -0.07, 0.92, 0.11, 0.05);
          }
          // The arm behind
          const mouth: Dot = [neck[0] + 0.3, neck[1] - 0.16];
          const end: Dot = [neck[0] + 0.86, neck[1] + 0.2];
          const [handA, handB] = [between(mouth, end, 0.42), between(mouth, end, 0.72)];
          piece(p, stage, suit, [[neck[0] + 0.02, neck[1] + 0.14], [neck[0] + 0.36, neck[1] + 0.46], handB], [0.12, 0.1, 0.08]);
          if (deed === 0) {
            // Both legs of the trousers rise to the music
            for (const d of [-1, 1]) {
              const leg: Dot[] = [[d * 0.1, hip[1] + 0.02], [d * 0.62, hip[1] + 0.3], [d * 0.98, hip[1] - 0.26], [d * 0.72, hip[1] - 0.72], [d * 1.02, hip[1] - 1.18]];
              piece(p, stage, suit, leg, [0.2, 0.19, 0.17, 0.15, 0.13]);
              if (d < 0) p.at(leg[4][0], leg[4][1], 1, (q) => q.limb(shoe, [[0, 0.06], [-0.04, -0.1], [-0.28, -0.12]], [0.13, 0.12, 0.02], 0.04));
              else p.at(leg[4][0], leg[4][1], 1, (q) => q.limb(shoe, [[0, 0.06], [0.04, -0.1], [0.28, -0.12]], [0.13, 0.12, 0.02], 0.04));
              p.ball(gold, leg[4][0] + d * 0.3, leg[4][1] - 0.14, 0.05);
            }
          } else if (deed === 3) {
            // One leg stays, the other one has gone up
            knee([-0.08, hip[1]], [-0.52, -0.62], [-0.46, -0.12]);
            boot([-0.46, -0.06], 0);
            const leg: Dot[] = [[0.1, hip[1] + 0.02], [0.6, hip[1] + 0.26], [0.92, hip[1] - 0.3], [0.62, hip[1] - 0.86], [0.94, hip[1] - 1.3]];
            piece(p, stage, suit, leg, [0.2, 0.19, 0.17, 0.15, 0.13]);
            p.limb(shoe, [[0.94, hip[1] - 1.26], [1.0, hip[1] - 1.44], [1.24, hip[1] - 1.44]], [0.13, 0.12, 0.02], 0.04);
            p.ball(gold, 1.26, hip[1] - 1.47, 0.05);
          } else {
            knee([-0.1, hip[1]], [-0.26, -0.58], [-0.34, -0.12]);
            boot([-0.34, -0.06], 0);
            if (deed === 1) {
              knee([0.12, hip[1]], [0.5, -0.92], [0.42, -0.46]);
              boot([0.44, -0.4], 0.5);
            } else {
              knee([0.12, hip[1]], [0.3, -0.58], [0.28, -0.12]);
              boot([0.28, -0.06], 0);
            }
          }
          // Jacket, collar, head and hat
          piece(p, stage, suit, [[hip[0], hip[1] + 0.02], [mix(hip[0], neck[0], 0.55), mix(hip[1], neck[1], 0.55)], [neck[0], neck[1] + 0.14]], [0.25, 0.23, 0.21]);
          for (const y of [0.24, 0.44]) p.ball(gold, neck[0] + 0.1, neck[1] + y, 0.04);
          for (const k of [0, 6, 1, 5, 2, 4, 3]) p.ball(white, neck[0] - 0.27 + k * 0.09, neck[1] + 0.02 + Math.sin((k / 6) * Math.PI) * 0.06, 0.09, 0.1);
          p.at(neck[0] + 0.02, neck[1] - 0.27, 0.27, (q) => {
            drawHead(q, { skin: cast.skin, hair: cast.hair, style: cast.style === 1 || cast.style === 6 ? 0 : cast.style, hat: 'none', hatColor: ink }, 1, own[2] < 0.5 ? 'puff' : 'shut');
            // The cap with two horns and bells
            for (const [d, tone] of [[-1, suit[0]], [1, suit[2]]] as const) {
              q.limb(tone, [[d * 0.42, -0.72], [d * 1.0, -1.42], [d * 1.62, -1.0]], [0.52, 0.36, 0.04], 0.13);
              q.ball(gold, d * 1.64, -0.86, 0.17);
            }
            q.limb(distinct(suit[0], [white, gold], 80), [[-0.94, -0.5], [0, -0.68], [0.9, -0.56]], [0.13, 0.14, 0.13], 0.13);
          }, 0.05, false, 0.13);
          flute(p, stage, mouth, end);
          piece(p, stage, suit, [[neck[0] - 0.06, neck[1] + 0.16], [neck[0] + 0.06, neck[1] + 0.52], handA], [0.125, 0.105, 0.08]);
          for (const hand of [handA, handB]) p.ball(cast.skin, ...hand, 0.075);
          const note = distinct(calmer, [ink, pale], 90);
          for (const [dx, dy] of [[0.72, -0.42], [0.98, -0.1]]) {
            p.disc(note, neck[0] + dx, neck[1] + dy, 0.06, 0.045, -0.3);
            p.line(note, 0.028, [neck[0] + dx + 0.05, neck[1] + dy], [neck[0] + dx + 0.05, neck[1] + dy - 0.24], [neck[0] + dx + 0.15, neck[1] + dy - 0.18]);
          }
          if (deed === 2) {
            // Two patches on one knee, and only one can stay
            const [one, two] = [distinct(suit[0], [white, gold], 80), distinct(suit[0], [...turned(paints, at + 1), gold, ink].filter((color) => color !== white), 70)];
            p.at(0.12, -0.66, 0.62, (q) => patch(q, stage, two, 'angry', false, 0), 0.24);
            p.at(0.5, -0.66, 0.62, (q) => patch(q, stage, one, 'angry', false, 0), -0.24);
          }
          if (deed === 1 || deed === 3) p.at(-0.92, deed === 1 ? -1.36 : -1.5, 0.82, (q) => patch(q, stage, distinct(calmer, [suit[1], suit[0], suit[2]], 80), 'laugh', true, 0.12), 0.2);
        }, 0, s < 0);
      }
      // The audience in front: a small snake that has coiled up
      for (const col of cols) {
        const { own, x, at, deed, charmed } = info(col);
        if (deed !== 1 || !charmed) continue;
        const s = own[0] < 0.5 ? -1 : 1;
        const suit = suitOf(at + 1);
        pen.at(x + s * 0.86, foot + 0.1, 1, (p) => {
          for (const [dy, r] of [[0, 0.36], [-0.17, 0.27]]) {
            p.ball(suit[0], 0, dy, r, 0.13);
            for (const k of [-1, 0, 1]) p.facet(suit[1 + ((k + 3) % 2)], [k * r * 0.6 - 0.1, dy + 0.03], [k * r * 0.6, dy - 0.06], [k * r * 0.6 + 0.1, dy + 0.03], [k * r * 0.6, dy + 0.11]);
          }
          snake(p, stage, suit, [[0.2, -0.2], [0.05, -0.26], [0.16, -0.5], [-0.02, -0.74]], 0.11, 'laugh', null);
        }, 0, s < 0);
      }
    }
    ctx.restore();
  },
};
