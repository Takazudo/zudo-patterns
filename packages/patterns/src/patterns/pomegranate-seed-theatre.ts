import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fruitSize', label: 'Fruit Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'seedSize', label: 'Seed Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'audience', label: 'Audience', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Paints ─────────

/** Named tones. A palette with one colour gets steps between dark and light instead. */
interface Paints {
  red: string;
  orange: string;
  gold: string;
  lime: string;
  green: string;
  teal: string;
  blue: string;
  plum: string;
  pink: string;
  brown: string;
  wood: string;
  cream: string;
  white: string;
  grey: string;
  line: string;
  /** Strong tones for clothes and paint, next to each other always different */
  gay: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, level));
  const white = single ? pale : lerpColor(pale, '#ffffff', 0.45);
  const [red, gold, blue, green, plum, coral, teal] = [tone(4, 0.5, 0.42), tone(44, 0.72, 0.82), tone(212, 0.4, 0.3), tone(140, 0.46, 0.55), tone(300, 0.42, 0.36), tone(18, 0.66, 0.7), tone(180, 0.56, 0.62)];
  return {
    red,
    orange: tone(28, 0.62, 0.66),
    gold,
    lime: tone(80, 0.7, 0.78),
    green,
    teal,
    blue,
    plum,
    pink: tone(350, 0.72, 0.74),
    brown: tone(22, 0.34, 0.3),
    wood: tone(32, 0.56, 0.58),
    cream: single ? lerpColor(ink, pale, 0.92) : lerpColor(near(look, 42, 0.88), pale, 0.5),
    white,
    grey: lerpColor(ink, pale, 0.52),
    line: single ? ink : lerpColor(ink, near(look, 20, 0.2), 0.3),
    gay: [red, gold, blue, coral, green, white, plum, teal],
  };
}

// ── Animals ─────────

type Beast = 'dog' | 'fox' | 'hare' | 'bear' | 'mouse' | 'owl' | 'squirrel' | 'deer' | 'bird' | 'frog' | 'sheep' | 'goat' | 'pig' | 'cat' | 'otter';
type Feel = 'awake' | 'happy' | 'sleep' | 'open' | 'sad' | 'cross';

interface Fur {
  kind: Beast;
  fur: string;
  /** Muzzle, belly and cheeks */
  soft: string;
  /** Ears, marks, horns */
  dark: string;
}

/** The head of an animal from the front, radius one */
function beastHead(pen: Pen, { kind, fur, soft, dark }: Fur, feel: Feel, { pink, gold, line }: Paints) {
  const { look } = pen;
  const both = (draw: (s: number) => void) => [-1, 1].forEach(draw);
  if (kind === 'hare') both((s) => pen.at(s * 0.36, -0.7, 1, (p) => {
    p.ball(fur, 0, -0.7, 0.26, 0.85);
    p.disc(pink, 0, -0.64, 0.12, 0.6);
  }, s * 0.16));
  else if (kind === 'bear' || kind === 'otter') both((s) => {
    const r = kind === 'bear' ? 0.34 : 0.22;
    pen.ball(fur, s * 0.74, -0.68, r);
    pen.disc(dark, s * 0.74, -0.66, r * 0.55);
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.84, -0.72, 0.56);
    pen.disc(pink, s * 0.84, -0.7, 0.36);
  });
  else if (kind === 'fox' || kind === 'cat') both((s) => {
    pen.poly(fur, [[s * 0.18, -0.72], [s * 0.84, -1.44], [s * 1, -0.2]]);
    pen.facet(kind === 'fox' ? dark : pink, [s * 0.46, -0.84], [s * 0.78, -1.2], [s * 0.84, -0.6]);
  });
  else if (kind === 'squirrel') both((s) => {
    pen.blob(fur, [[s * 0.3, -0.7], [s * 0.62, -1.62], [s * 0.88, -0.5]]);
    pen.limb(dark, [[s * 0.6, -1.3], [s * 0.7, -1.68]], [0.09, 0.02], 0);
  });
  else if (kind === 'deer' || kind === 'goat' || kind === 'sheep') both((s) => {
    pen.at(s * 0.8, -0.34, 1, (p) => {
      p.ball(kind === 'sheep' ? dark : fur, s * 0.4, 0, 0.46, 0.2);
      p.disc(pink, s * 0.42, 0.02, 0.28, 0.09);
    }, s * (kind === 'deer' ? -0.35 : 0.25));
    if (kind === 'goat') pen.limb(dark, [[s * 0.3, -0.8], [s * 0.5, -1.4], [s * 0.86, -1.6]], [0.17, 0.12, 0.03]);
  });
  else if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.3], [s * 0.96, -0.3]]));
  else if (kind === 'pig') both((s) => pen.poly(dark, [[s * 0.3, -0.8], [s * 0.96, -1.1], [s * 0.86, -0.4]]));
  else if (kind === 'frog') both((s) => pen.ball(fur, s * 0.52, -0.7, 0.36));
  else if (kind === 'bird') for (const [x, y] of [[-0.24, -1.4], [0.04, -1.5], [0.3, -1.36]]) pen.limb(dark, [[0, -0.8], [x, y]], [0.12, 0.05]);

  const narrow = kind === 'deer' || kind === 'goat';
  const skull: Dot[] = narrow
    ? [[0, -0.94], [0.66, -0.74], [0.76, -0.1], [0.56, 0.6], [0.44, 1.08], [0, 1.24], [-0.44, 1.08], [-0.56, 0.6], [-0.76, -0.1], [-0.66, -0.74]]
    : kind === 'fox' || kind === 'mouse'
      ? [[0, -0.86], [0.66, -0.74], [1.02, -0.14], [0.74, 0.46], [0.2, 0.96], [-0.2, 0.96], [-0.74, 0.46], [-1.02, -0.14], [-0.66, -0.74]]
      : kind === 'frog'
        ? [[0, -0.6], [0.8, -0.56], [1.16, 0.1], [0.8, 0.72], [0, 0.88], [-0.8, 0.72], [-1.16, 0.1], [-0.8, -0.56]]
        : [[0, -0.94], [0.66, -0.78], [1, -0.16], [0.94, 0.42], [0.58, 0.84], [0, 0.96], [-0.58, 0.84], [-0.94, 0.42], [-1, -0.16], [-0.66, -0.78]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  const face = kind === 'sheep' ? dark : fur;
  pen.form(face, trace);
  pen.clip(trace, () => {
    if (kind === 'fox') both((s) => pen.blob(soft, [[0, 0.3], [s * 0.5, 0.06], [s * 1.2, 0.2], [s * 0.6, 1.2], [0, 1.2]], 0));
    else if (kind === 'owl') both((s) => pen.disc(soft, s * 0.42, -0.06, 0.52, 0.56));
    else if (kind === 'bird') pen.disc(soft, 0, 0.8, 0.8, 0.6);
    else if (kind === 'frog') pen.disc(soft, 0, 0.9, 0.9, 0.44);
    else if (kind === 'dog') {
      pen.disc(dark, 0.5, -0.24, 0.44, 0.48);
      pen.disc(soft, 0, 0.5, 0.5, 0.5);
      pen.facet(soft, [-0.12, -1], [0.12, -1], [0.24, 0.4], [-0.24, 0.4]);
    } else if (kind === 'squirrel') both((s) => pen.disc(soft, s * 0.34, 0.46, 0.46, 0.38));
    else if (narrow) pen.disc(soft, 0, 0.96, 0.5, 0.42);
    else if (kind !== 'sheep' && kind !== 'pig') pen.disc(soft, 0, 0.44, 0.5, 0.42);
  });
  if (kind === 'sheep') for (const [x, y, r] of [[-0.6, -0.66, 0.34], [-0.22, -0.9, 0.38], [0.24, -0.9, 0.38], [0.62, -0.66, 0.34], [0, -0.62, 0.3]]) pen.ball(fur, x, y, r);
  if (kind === 'dog') both((s) => pen.limb(dark, [[s * 0.66, -0.74], [s * 1.12, -0.42], [s * 1.16, 0.3]], [0.18, 0.28, 0.2]));

  // Eyes
  const mark = distinct(face, [look.ink, look.pale], 90);
  const [ex, ey] = kind === 'frog' ? [0.52, -0.74] : narrow ? [0.4, -0.12] : [0.42, -0.1];
  both((s) => {
    const x = s * ex;
    if (kind === 'owl' && feel !== 'sleep' && feel !== 'happy') {
      pen.ball(gold, x, ey, 0.3, 0.3, 0, 0.06);
      pen.disc(look.ink, x, ey, 0.16);
      pen.disc(look.pale, x - 0.06, ey - 0.07, 0.06);
    } else if (feel === 'happy' || feel === 'sleep') pen.arc(kind === 'owl' ? distinct(soft, [look.ink, look.pale]) : mark, 0.12, x, ey + (feel === 'happy' ? 0.08 : -0.08), 0.19, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(mark, x, ey, 0.14, 0.18);
      pen.disc(face, x - 0.05, ey - 0.07, 0.05);
    }
    if (feel === 'sad' || feel === 'cross') pen.line(mark, 0.1, [s * (ex - 0.22), ey - (feel === 'sad' ? 0.42 : 0.24)], [s * (ex + 0.2), ey - (feel === 'sad' ? 0.26 : 0.42)]);
    if (kind !== 'owl' && kind !== 'sheep' && !narrow) pen.disc(lerpColor(face, pink, 0.6), s * 0.72, 0.28, 0.16, 0.11);
  });
  // Nose and mouth
  if (kind === 'owl' || kind === 'bird') {
    pen.poly(gold, [[-0.2, 0.08], [0, -0.04], [0.2, 0.08], [0, 0.48]]);
    if (feel === 'open') pen.poly(gold, [[-0.14, 0.5], [0.14, 0.5], [0, 0.72]]);
    return;
  }
  const low = narrow ? 0.86 : kind === 'fox' || kind === 'mouse' ? 0.62 : kind === 'frog' ? 0.1 : 0.3;
  const under = kind === 'sheep' || kind === 'pig' ? face : soft;
  const lip = distinct(under, [line, look.ink, look.pale], 90);
  if (kind === 'pig') {
    pen.ball(pink, 0, 0.3, 0.38, 0.28);
    both((s) => pen.disc(lip, s * 0.13, 0.3, 0.06, 0.09));
  } else if (kind !== 'frog') pen.disc(kind === 'hare' ? pink : lip, 0, low, kind === 'dog' || kind === 'bear' || kind === 'deer' ? 0.23 : 0.16, 0.13);
  const my = kind === 'frog' ? 0.3 : low + (kind === 'pig' ? 0.38 : 0.14);
  if (feel === 'open') {
    pen.disc(look.ink, 0, my + 0.16, 0.2, 0.2);
    pen.disc(pink, 0, my + 0.26, 0.12, 0.09);
  } else if (feel === 'sad' || feel === 'cross') pen.arc(lip, 0.08, 0, my + 0.28, 0.2, Math.PI * 1.15, Math.PI * 1.85);
  else if (kind === 'frog') pen.arc(mark, 0.09, 0, -0.16, 0.72, 0.18 * Math.PI, 0.82 * Math.PI);
  else pen.curve(lip, 0.08, [[-0.26, my + 0.08], [-0.13, my + 0.16], [0, my], [0.13, my + 0.16], [0.26, my + 0.08]]);
  if (kind === 'hare' || kind === 'squirrel' || kind === 'mouse') pen.box(look.pale, -0.1, my + 0.14, 0.2, 0.18, 0.04, 0.04);
  if (kind === 'goat') pen.limb(soft, [[0, 1.16], [0.04, 1.66]], [0.2, 0.03]);
  if (kind === 'cat' || kind === 'mouse' || kind === 'otter') both((s) => {
    for (const k of [-1, 1]) pen.line(lip, 0.035, [s * 0.46, 0.5 + k * 0.07], [s * 1.12, 0.46 + k * 0.17]);
  });
}

/** Fur colours for an animal, taken from the palette */
function furOfKind(look: Look, paints: Paints, kind: Beast, roll: number): Fur {
  const { orange, grey, brown, cream, white, green, blue, wood, pink, line, gold, red, teal } = paints;
  const k = Math.floor(roll * 3);
  const choose = (...list: string[]) => list[k % list.length];
  if (kind === 'fox') return { kind, fur: orange, soft: white, dark: line };
  if (kind === 'frog') return { kind, fur: choose(green, teal), soft: lerpColor(green, white, 0.6), dark: line };
  if (kind === 'sheep') return { kind, fur: white, soft: cream, dark: lerpColor(look.ink, look.pale, 0.24) };
  if (kind === 'pig') return { kind, fur: pink, soft: pink, dark: lerpColor(pink, line, 0.2) };
  if (kind === 'bird') return { kind, fur: choose(blue, red, gold), soft: cream, dark: choose(teal, orange, brown) };
  if (kind === 'owl') return { kind, fur: choose(brown, grey, wood), soft: cream, dark: line };
  if (kind === 'mouse') return { kind, fur: choose(lerpColor(grey, white, 0.2), wood), soft: white, dark: grey };
  if (kind === 'squirrel') return { kind, fur: choose(orange, lerpColor(orange, brown, 0.55), lerpColor(orange, red, 0.4)), soft: cream, dark: brown };
  if (kind === 'dog') return { kind, fur: choose(cream, wood, white), soft: white, dark: choose(brown, brown, line) };
  if (kind === 'hare') return { kind, fur: choose(cream, wood, lerpColor(grey, white, 0.4)), soft: white, dark: brown };
  if (kind === 'goat') return { kind, fur: choose(white, wood, cream), soft: cream, dark: brown };
  return { kind, fur: choose(wood, brown, lerpColor(brown, wood, 0.5)), soft: cream, dark: brown };
}

/** Cuts a polygon along a line and keeps the side where x·nx + y·ny <= limit */
function cutPolygon(points: readonly Dot[], nx: number, ny: number, limit: number): Dot[] {
  const kept: Dot[] = [];
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    const [da, db] = [a[0] * nx + a[1] * ny - limit, b[0] * nx + b[1] * ny - limit];
    if (da <= 0) kept.push(a);
    if (da * db < 0) kept.push(between(a, b, da / (da - db)));
  });
  return kept;
}

/** A polygon with soft corners, as a seed has them */
function traceSoft(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  const start = between(points[n - 1], points[0], 0.5);
  ctx.moveTo(...start);
  points.forEach((corner, i) => {
    const next = points[(i + 1) % n];
    const [a, b] = [between(points[(i + n - 1) % n], corner, 0.5), between(corner, next, 0.5)];
    ctx.lineTo(...between(a, corner, 0.4));
    ctx.quadraticCurveTo(corner[0], corner[1], ...between(b, corner, 0.4));
    ctx.lineTo(...b);
  });
  ctx.closePath();
}

const SKIN = 0.92;
const STAGE = 0.3;
const GROUPS = 6;

interface Seed {
  at: Dot;
  outline: Dot[];
  /** Distance from the middle to the nearest wall */
  size: number;
  front: boolean;
}

/** Packs seeds around the stage, in groups between pale skins */
function packSeeds(rand: Rand, size: number, turn: number): Seed[] {
  const spots: (Dot & readonly [number, number])[] = [];
  const front: boolean[] = [];
  [[0.47, 7.4], [0.745, 13]].forEach(([r, many], ring) => {
    const n = Math.round(many / size);
    const [skew, ...wobble] = rolls(rand, 1 + 2 * 20);
    for (let i = 0; i < n; i++) {
      spots.push(polar(r + (wobble[i * 2] - 0.5) * 0.06, turn + ((i + skew + (wobble[i * 2 + 1] - 0.5) * 0.3) * TAU) / n));
      front.push(ring === 0);
    }
  });
  const rim = Array.from({ length: 40 }, (_, i) => polar(SKIN - 0.035, (i * TAU) / 40));
  return spots.map((at, i) => {
    let outline: Dot[] = rim;
    for (const [j, other] of spots.entries()) {
      const [dx, dy] = [other[0] - at[0], other[1] - at[1]];
      const far = Math.hypot(dx, dy);
      if (j === i || far > 0.8) continue;
      outline = cutPolygon(outline, dx / far, dy / far, (at[0] * dx + at[1] * dy) / far + far / 2 - 0.009);
    }
    const [nx, ny] = [-at[0] / Math.hypot(...at), -at[1] / Math.hypot(...at)];
    outline = cutPolygon(outline, nx, ny, -(STAGE + 0.025));
    // The pale skins
    const angle = Math.atan2(at[1], at[0]) - turn;
    const group = Math.floor((angle / TAU) * GROUPS);
    for (const [k, side] of [[group, -1], [group + 1, 1]] as const) {
      const wall = turn + (k * TAU) / GROUPS;
      const [wx, wy] = [-Math.sin(wall) * side, Math.cos(wall) * side];
      if (at[0] * wx + at[1] * wy < -0.045) outline = cutPolygon(outline, wx, wy, -0.016);
    }
    const n = outline.length;
    const heart: Dot = [outline.reduce((sum, p) => sum + p[0], 0) / n, outline.reduce((sum, p) => sum + p[1], 0) / n];
    const [xs, ys] = [outline.map((p) => p[0]), outline.map((p) => p[1])];
    const middle: Dot = [(Math.min(...xs) + Math.max(...xs)) / 4 + heart[0] / 2, (Math.min(...ys) + Math.max(...ys)) / 4 + heart[1] / 2];
    return { at: middle, outline, size: Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2, front: front[i] };
  });
}

type Act = 'glasses' | 'harp' | 'snore' | 'fan' | 'lean' | 'clap' | 'cry' | 'plain';
const ACTS: readonly Act[] = ['glasses', 'plain', 'harp', 'fan', 'snore', 'clap', 'glasses', 'cry', 'plain'];
const KINDS: readonly Beast[] = ['mouse', 'owl', 'cat', 'hare', 'fox', 'bird', 'frog', 'bear', 'pig'];

/** Head and shoulders behind a parapet at y = 0.55 */
function visitor(pen: Pen, paints: Paints, rand: Rand, feel: Feel, kind: Beast | 'person', dress: string, behind: string) {
  const { look } = pen;
  const wear = wearOf(look, rand, behind);
  pen.blob(dress, [[-0.2, 0.02], [0.2, 0.02], [0.44, 0.24], [0.5, 0.9], [-0.5, 0.9], [-0.44, 0.24]]);
  const trim = distinct(dress, [paints.white, paints.gold, paints.line], 100);
  if (kind === 'person') {
    pen.limb(wear.skin, [[0, 0.1], [0, -0.1]], [0.11, 0.1]);
    pen.poly(trim, [[-0.2, 0.06], [0, 0.34], [0.2, 0.06], [0, 0.16]], 0);
    pen.at(0, -0.28, 0.32, (p) => drawHead(p, { ...wear, hat: wear.style === 6 ? 'top' : 'none' }, 0, feel === 'sleep' ? 'sleep' : feel === 'happy' ? 'shut' : feel === 'open' ? 'open' : 'smile'), 0, false, 0.1);
    return;
  }
  pen.at(0, -0.24, 0.34, (p) => beastHead(p, furOfKind(look, paints, kind, rand()), feel, paints), 0, false, 0.1);
  for (const s of [-1, 1]) pen.poly(trim, [[0, 0.16], [s * 0.2, 0.06], [s * 0.2, 0.28]]);
}

function soprano(pen: Pen, { gold, line, white, red, pink, blue, plum }: Paints) {
  const { look } = pen;
  const wing = lerpColor(white, blue, 0.18);
  for (const s of [-1, 1]) {
    pen.ball(wing, s * 0.46, -0.22, 0.4, 0.17, s * -0.5);
    pen.ball(wing, s * 0.42, 0.06, 0.3, 0.12, s * 0.2);
  }
  // A dress in stripes ends in a long sting
  const dress = (c: Ctx) => {
    c.moveTo(-0.13, -0.1);
    c.bezierCurveTo(-0.5, 0.3, -0.34, 0.74, 0, 0.98);
    c.bezierCurveTo(0.34, 0.74, 0.5, 0.3, 0.13, -0.1);
    c.closePath();
  };
  pen.form(gold, dress);
  pen.clip(dress, () => {
    for (const y of [0.12, 0.38, 0.64]) pen.flat(line, -0.6, y, 1.2, 0.13);
  });
  pen.ball(gold, 0, -0.16, 0.2, 0.2);
  for (const s of [-1, 1]) pen.limb(line, [[s * 0.16, -0.14], [s * 0.42, -0.26], [s * 0.56, -0.54]], [0.045, 0.04, 0.045], 0);
  for (const s of [-1, 1]) pen.curve(line, 0.045, [[s * 0.1, -0.72], [s * 0.2, -1], [s * 0.36, -1.02]]);
  pen.ball(gold, 0, -0.54, 0.29, 0.27);
  for (const s of [-1, 1]) {
    pen.arc(line, 0.05, s * 0.13, -0.56, 0.07, Math.PI, TAU);
    pen.disc(pink, s * 0.21, -0.44, 0.05, 0.035);
  }
  pen.disc(look.ink, 0, -0.41, 0.075, 0.1);
  pen.disc(red, 0, -0.36, 0.045, 0.04);
  pen.poly(plum, [[-0.16, -0.76], [-0.18, -0.96], [-0.07, -0.86], [0, -1], [0.07, -0.86], [0.18, -0.96], [0.16, -0.76]]);
}

function drawBox(pen: Pen, paints: Paints, seed: Seed, rand: Rand, serial: number, audience: number, rubies: readonly string[], room: string) {
  const { look } = pen;
  const { white, cream, gold, line, gay, plum, red } = paints;
  const [here, tone, who, wide, cloth, second] = rolls(rand, 6);
  const guests = [forkRand(rand), forkRand(rand)] as const;
  const { at, outline, size: s, front } = seed;
  const ruby = pick(rubies, tone);
  const box = outline.map((point) => between(point, at, 0.15));
  const shape = (c: Ctx) => traceSoft(c, box);
  // The red flesh of the seed is the frame of the box
  pen.form(ruby, (c) => traceSoft(c, outline));
  pen.form(room, shape, 0.008);
  pen.clip(shape, () => pen.at(at[0], at[1], s, (p) => {
    // Lamp light on the back wall
    p.disc(lerpColor(room, pick(rubies, 0.9), 0.6), 0, -0.1, 1.1, 0.95);
    const wall = lerpColor(pick(rubies, 0.9), gold, 0.5);
    p.disc(wall, 0, -0.1, 0.8, 0.7);
    const act: Act = front ? 'lean' : ACTS[wrap(serial, ACTS.length)];
    if (here > audience) {
      // Nobody yet: the curtain stays shut
      p.flat(ruby, -2, -2, 4, 4);
      for (let i = -4; i <= 4; i++) p.limb(deep(look, ruby, 0.3), [[i * 0.3, -1.4], [i * 0.3 + 0.03, 1.4]], [0.02, 0.07], 0);
      p.line(gold, 0.09, [-1.6, 0.16], [1.6, 0.16]);
    } else {
      const kind = (k: number): Beast | 'person' => (wrap(serial + k, 3) === 0 ? 'person' : KINDS[wrap(serial * 2 + k * 3 + Math.floor(who * 9), KINDS.length)]);
      const feel: Feel = act === 'snore' ? 'sleep' : act === 'lean' ? 'open' : act === 'clap' ? 'happy' : act === 'cry' ? 'sad' : 'awake';
      const dress = (k: number) => distinct(wall, [gay[wrap(serial + k * 3 + Math.floor(cloth * 8), gay.length)], ...gay, line], 60);
      const couple = act === 'glasses' || (act === 'plain' && wide < 0.6) || act === 'cry';
      const spots: readonly number[] = couple ? [-0.38, 0.38] : [act === 'harp' ? -0.3 : 0];
      spots.forEach((x, k) => {
        const color = dress(k);
        const leaning = act === 'lean' ? (at[0] < 0 ? -0.3 : 0.3) : act === 'snore' ? 0.3 : couple ? -x * 0.24 : 0;
        const big = couple ? 0.86 : 1.12;
        p.at(x, 0.12, big, (q) => visitor(q, paints, guests[k], act === 'cry' && k ? 'happy' : feel, kind(k), color, wall), leaning);
        const paw = lerpColor(white, color, 0.1);
        if (act === 'glasses' && k === 0) {
          // One pair of opera glasses for two
          p.line(gold, 0.07, [0.02, 0.44], [0.02, -0.02]);
          for (const e of [-0.13, 0.15]) {
            p.ball(gold, e + 0.01, -0.06, 0.15, 0.14);
            p.disc(plum, e + 0.01, -0.06, 0.085);
          }
        } else if (act === 'fan') p.at(0.62, 0.36, 1, (q) => {
          q.form(distinct(wall, [red, plum, line], 90), (c) => {
            c.moveTo(0, 0.12);
            c.arc(0, 0.12, 0.62, -Math.PI * 0.86, -Math.PI * 0.2);
            c.closePath();
          });
          for (let i = 0; i < 5; i++) q.line(gold, 0.035, [0, 0.12], polar(0.58, -Math.PI * (0.8 - i * 0.135), 0, 0.12));
        });
        else if (act === 'clap') for (const e of [-1, 1]) p.ball(paw, e * 0.13, 0.46, 0.13, 0.2, e * 0.3);
        else if (act === 'cry' && k === 0) p.at(-0.3, 0.3, 1, (q) => q.poly(white, [[-0.2, -0.16], [0.16, -0.24], [0.24, 0.2], [0.02, 0.1], [-0.16, 0.26]]));
        else if (act === 'lean') for (const e of [-1, 1]) p.ball(paw, e * 0.5, 0.52, 0.12, 0.12);
      });
      if (act === 'harp') {
        // A tooth of a comb gives a small harp
        p.at(0.46, 0.16, 1, (q) => {
          for (let i = 0; i < 6; i++) q.line(white, 0.035, [-0.26 + i * 0.1, -0.5 + i * 0.03], [-0.26 + i * 0.1, 0.62]);
          q.limb(gold, [[-0.42, 0.62], [-0.36, -0.4], [-0.14, -0.62], [0.36, -0.36]], [0.07, 0.07, 0.09, 0.09]);
          q.limb(gold, [[0.36, -0.36], [0.2, 0.62]], [0.06, 0.06]);
        });
        p.limb(dress(0), [[0.02, 0.34], [0.26, 0.2]], [0.1, 0.07]);
      }
      if (act === 'snore') for (const [x, y, r] of [[0.52, -0.5, 0.11], [0.74, -0.74, 0.15]]) {
        p.ball(lerpColor(wall, white, 0.7), x, y, r, r, 0, 0.03);
      }
      // Curtains to the sides
      for (const e of [-1, 1]) {
        p.form(ruby, (c) => {
          c.moveTo(e * 0.62, -1.4);
          c.bezierCurveTo(e * 0.72, -0.5, e * 0.9, -0.1, e * 1.06, 0.1);
          c.quadraticCurveTo(e * 0.92, 0.3, e * 1, 0.8);
          c.lineTo(e * 1.8, 0.8);
          c.lineTo(e * 1.8, -1.4);
          c.closePath();
        });
        p.line(gold, 0.07, [e * 0.94, 0.12], [e * 1.4, 0.02]);
      }
      p.form(light(look, ruby, 0.16), (c) => {
        c.moveTo(-1.6, -1.5);
        c.lineTo(-1.6, -0.74);
        for (let i = 0; i < 6; i++) c.quadraticCurveTo(-1.33 + i * 0.53, -0.48, -1.06 + i * 0.53, -0.74);
        c.lineTo(1.6, -1.5);
        c.closePath();
      });
    }
    // Parapet
    const front2 = second < 0.5 ? cream : light(look, ruby, 0.5);
    p.box(front2, -1.8, 0.56, 3.6, 1.6);
    p.flat(gold, -1.8, 0.56, 3.6, 0.11);
    for (let i = -3; i <= 3; i++) p.ball(wrap(serial, 2) ? ruby : gold, i * 0.36, 0.86, 0.085, 0.1, 0, 0.02);
    p.disc(line, 0, 2.6, 0.1);
  }));
  // The gloss of a seed
  const inner = outline.map((point) => between(point, at, 0.075));
  pen.clip((c) => traceSoft(c, outline), () => pen.stroke(withAlpha(white, 0.75), 0.014, (c) => {
    c.beginPath();
    const i = inner.reduce((best, point, k) => (point[0] + point[1] < inner[best][0] + inner[best][1] ? k : best), 0);
    const n = inner.length;
    c.moveTo(...between(inner[wrap(i - 1, n)], inner[i], 0.5));
    c.quadraticCurveTo(inner[i][0], inner[i][1], ...between(inner[i], inner[wrap(i + 1, n)], 0.4));
  }));
}

const [ACROSS, DOWN] = [2.34, 2.16];

// scheme-mode: semantic — bg tints the ground, the warm tones become fruit and curtains, the rest the clothes
export const pomegranateSeedTheatre: PatternGenerator = {
  name: 'pomegranate-seed-theatre',
  displayName: 'Pomegranate Seed Theatre',
  description:
    'Inside the pomegranate every seed is a box at the opera: a couple shares the glasses, the tooth of a comb is a harp, one seed snores, the soprano is a wasp, and the front row leans back a little.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fruitSize = getParam(options, paramDefs, 'fruitSize');
    const seedSize = getParam(options, paramDefs, 'seedSize');
    const audience = getParam(options, paramDefs, 'audience');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { green, gold, cream, line, orange, white, wood } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 112) * fruitSize;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const fruitAt = forkPlaces(rand);
    const seedAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const ground = night ? lerpColor(bg, single ? pale : near(look, 170, 0.34), 0.22) : single ? lerpColor(bg, ink, 0.12) : lerpColor(near(look, 160, 0.72), bg, 0.42);
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const print = lerpColor(ground, night ? pale : ink, 0.09);
    for (let r = Math.floor(-halfY / 0.2); r * 0.2 < halfY + 0.2; r++) for (let c = Math.floor(-halfX / 0.36); c * 0.36 < halfX + 0.36; c++) {
      const [px, py] = [c * 0.36 + wrap(r, 2) * 0.18, r * 0.2];
      for (const s of [-1, 1]) pen.disc(print, px + s * 0.032, py, 0.036, 0.016, s * 0.6);
    }

    const ruby = single ? lerpColor(ink, pale, 0.42) : near(look, 355, 0.44);
    const rubies = [ruby, toned(look, ruby, 0.3), toned(look, ruby, 0.56)];
    const room = toned(look, ruby, 0.16);
    const leaf = distinct(ground, [toned(look, green, night ? 0.5 : 0.38), line], 50);
    const [offX, offY] = [(slideX - 0.5) * 1.2, (slideY - 0.5) * 0.7];

    for (let row = Math.floor((-halfY - offY - 1.2) / DOWN); row * DOWN + offY - 1.3 < halfY; row++) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift - 1.4) / ACROSS); shift + col * ACROSS - 1.4 < halfX; col++) {
        const [turn, tilt, small, flip] = rolls(fruitAt(row, col), 4);
        const [x, y] = [shift + col * ACROSS, row * DOWN + offY];
        // Leaves and a young fruit between the large ones
        pen.at(x + ACROSS / 2, y - 0.42, 1, (p) => {
          for (const [angle, far] of [[-2.5, 0.44], [-0.6, 0.44], [1.1, 0.36], [2.2, 0.36]]) p.at(0, 0, 1, (q) => {
            q.form(leaf, (c) => {
              c.moveTo(0.08, 0);
              c.quadraticCurveTo(far * 0.6, -0.17, far, 0);
              c.quadraticCurveTo(far * 0.6, 0.17, 0.08, 0);
            });
            q.line(lerpColor(leaf, pale, 0.4), 0.012, [0.12, 0], [far * 0.84, 0]);
          }, angle + (small - 0.5) * 0.5);
          const young = small < 0.5 ? light(look, ruby, 0.2) : lerpColor(orange, ruby, 0.3);
          p.at(0, 0, 0.2 + small * 0.04, (q) => {
            q.poly(young, [[-0.2, -0.8], [-0.46, -1.4], [-0.14, -1.14], [0, -1.5], [0.14, -1.14], [0.46, -1.4], [0.2, -0.8]]);
            q.ball(young, 0, 0, 1, 0.96);
            q.disc(light(look, young, 0.4), -0.42, -0.4, 0.2, 0.3, 0.7);
          }, (tilt - 0.5) * 1.4, false, 0.07);
        });
        if (x + 1.05 < -halfX || x - 1.05 > halfX || y + 1.05 < -halfY || y - 1.4 > halfY) continue;
        pen.at(x, y, 1, (p) => {
          p.disc(lerpColor(ground, ink, 0.22), 0.06, 0.09, 1.02, 1);
          // The crown of the fruit, then skin, rind and boxes
          const skin = light(look, ruby, 0.08);
          p.at(0, 0, 1, (q) => q.poly(skin, [[-0.16, -0.94], [-0.3, -1.24], [-0.12, -1.1], [-0.02, -1.3], [0.1, -1.1], [0.28, -1.26], [0.17, -0.94]]), (tilt - 0.5) * 0.7);
          p.form(skin, (c) => traceSmooth(c, Array.from({ length: 12 }, (_, i) => polar(1.015 + (i % 2) * 0.016 - 0.01, (i * TAU) / 12))));
          p.disc(lerpColor(cream, gold, 0.16), 0, 0, 0.955);
          p.disc(lerpColor(cream, ruby, 0.14), 0, 0, 0.9);
          const seeds = packSeeds(fruitAt(row, col, 1), seedSize, turn * TAU);
          seeds.forEach((seed, i) => {
            const [sx, sy] = [x + seed.at[0], y + seed.at[1]];
            if (Math.abs(sx) > halfX + 0.3 || Math.abs(sy) > halfY + 0.3) return;
            drawBox(p, paints, seed, seedAt(row, col, i), i + col * 5 + row * 3 + Math.floor(first * 40), audience, rubies, room);
          });
          // The stage
          p.ball(gold, 0, 0, STAGE);
          p.disc(room, 0, 0, STAGE - 0.022);
          const boards = (c: Ctx) => c.arc(0, 0, STAGE - 0.022, 0, TAU);
          p.clip(boards, () => {
            p.disc(lerpColor(room, gold, 0.36), 0, 0.03, 0.22, 0.28);
            p.disc(lerpColor(room, gold, 0.7), 0, 0.05, 0.15, 0.22);
            p.box(wood, -0.4, 0.17, 0.8, 0.2);
            for (const k of [-0.16, -0.08, 0, 0.08, 0.16]) p.line(deep(look, wood, 0.3), 0.007, [k, 0.18], [k * 1.4, 0.3]);
            for (const e of [-1, 1]) p.blob(rubies[2], [[e * 0.3, -0.3], [e * 0.13, -0.24], [e * 0.2, 0], [e * 0.24, 0.22], [e * 0.4, 0.2]]);
            for (const k of [-2, -1, 0, 1, 2]) p.ball(white, k * 0.075, 0.232, 0.022, 0.022, 0, 0.008);
          });
          p.at(0, 0.03, 0.185, (q) => soprano(q, paints), 0, flip < 0.5, 0.05);
          for (const [nx, ny] of [[-0.19, -0.13], [0.2, -0.16]]) {
            p.disc(cream, nx, ny, 0.02, 0.016, -0.3);
            p.line(cream, 0.009, [nx + 0.017, ny], [nx + 0.017, ny - 0.07], [nx + 0.045, ny - 0.055]);
          }
        });
      }
    }
    ctx.restore();
  },
};
