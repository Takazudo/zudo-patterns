import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tramSize', label: 'Tram Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crush', label: 'Crush', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** The palette's strong colours, none of them too dark or too pale for a painted thing */
function paintsOf(look: Look, low = 0.36, high = 0.74): string[] {
  const { ink, pale, brights, single } = look;
  if (single) return [0.36, 0.66, 0.5].map((level) => toned(look, brights[0], level));
  const span = Math.log(lightness(pale) / lightness(ink)) + 0.001;
  return brights.map((color) => toned(look, color, Math.max(low, Math.min(high, Math.log(lightness(color) / lightness(ink)) / span))));
}

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

// ── Coats that press against each other, as cells with round corners ─────────

/** Keeps the part of a shape on this side of a line */
function cut(shape: readonly Dot[], nx: number, ny: number, far: number): Dot[] {
  const result: Dot[] = [];
  shape.forEach((a, i) => {
    const b = shape[(i + 1) % shape.length];
    const [da, db] = [a[0] * nx + a[1] * ny - far, b[0] * nx + b[1] * ny - far];
    if (da <= 0) result.push(a);
    if (da < 0 !== db < 0 && da !== db) result.push(between(a, b, da / (da - db)));
  });
  return result;
}
/** Where one body has room between all the others */
function roomOf(own: Dot, others: readonly Dot[], box: readonly Dot[], gap: number): Dot[] {
  let shape = [...box];
  for (const other of others) {
    const [dx, dy] = [other[0] - own[0], other[1] - own[1]];
    const far = Math.hypot(dx, dy);
    if (far < 0.01) continue;
    const [nx, ny] = [dx / far, dy / far];
    shape = cut(shape, nx, ny, own[0] * nx + own[1] * ny + far / 2 - gap / 2);
  }
  return shape;
}
function traceSoft(ctx: Ctx, shape: readonly Dot[], round: number) {
  const n = shape.length;
  for (let i = 0; i < n; i++) {
    const [a, b, c] = [shape[(i + n - 1) % n], shape[i], shape[(i + 1) % n]];
    const near = (to: Dot): Dot => between(b, to, Math.min(0.5, round / Math.max(0.001, Math.hypot(to[0] - b[0], to[1] - b[1]))));
    ctx.lineTo(...near(a));
    ctx.quadraticCurveTo(...b, ...near(c));
  }
  ctx.closePath();
}

interface Yard {
  look: Look;
  line: string;
  colors: readonly string[];
  a: string;
  b: string;
  gold: string;
  red: string;
  wood: string;
  leaf: string;
  steel: string;
  glow: string;
  skin: (k: number) => string;
}
interface Rider {
  at: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  hat?: Hat;
  style?: number;
  size?: number;
  /** Drawn over the head, with a radius of one */
  crown?: (pen: Pen, yard: Yard) => void;
  /** Stays when others get off */
  stays?: boolean;
}
interface Story {
  riders: readonly Rider[];
  /** Behind the heads, in front of the coats */
  middle?: (pen: Pen, yard: Yard) => void;
  front?: (pen: Pen, yard: Yard) => void;
}

/** Five fingers, pointing up */
function openHand(pen: Pen, skin: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (h) => {
    for (const [i, t] of [-0.5, -0.17, 0.14, 0.44].entries()) h.limb(skin, [[t * 0.9, -0.3], [t * 1.7, [-1.05, -1.25, -1.2, -0.95][i]]], [0.17, 0.14]);
    h.limb(skin, [[0.4, 0.2], [1.0, -0.2]], [0.19, 0.15]);
    h.ball(skin, 0, 0, 0.58, 0.56);
    h.disc(skin, 0, -0.2, 0.46, 0.4);
  }, turn, false, 0.12);
}
const fist = (pen: Pen, skin: string, x: number, y: number) => {
  pen.ball(skin, x, y, 0.062, 0.056, 0, 0.018);
  for (const dx of [-0.02, 0.02]) pen.line(deep(pen.look, skin, 0.35), 0.01, [x + dx, y - 0.04], [x + dx, y + 0.0]);
};
/** An arm in a sleeve, with a closed hand */
const armTo = (pen: Pen, tone: string, skin: string, ...points: Dot[]) => {
  pen.limb(tone, points, points.map((_, i) => 0.075 - i * 0.008), 0.02);
  const [x, y] = points[points.length - 1];
  fist(pen, skin, x, y);
};

const UP = -0.27;
const DOWN = 0.2;
const four = (more: readonly Partial<Rider>[] = []): Rider[] => [-0.82, -0.28, 0.27, 0.83].map((x, i) => ({ at: [x, UP + [0.02, -0.02, 0.03, 0][i]], ...more[i] }));

const STORIES: readonly Story[] = [
  // The cello needs no ticket
  {
    riders: [...four([{ nod: -0.12 }, { nod: -0.22, mood: 'puff', at: [-0.4, UP] }, { nod: 0.22, mood: 'shut', at: [0.4, UP - 0.02] }, {}]), { at: [-0.5, DOWN], nod: 0.16, mood: 'sleep', face: 1, stays: true }, { at: [0.6, DOWN + 0.02], mood: 'smile' }, { at: [-1.02, DOWN + 0.05] }],
    front: (pen, yard) => {
      const { look, wood, line, gold, skin } = yard;
      const body: readonly Dot[] = [[-0.16, -0.02], [0, -0.07], [0.16, -0.02], [0.21, 0.12], [0.14, 0.26], [0.28, 0.46], [0.24, 0.72], [-0.24, 0.72], [-0.28, 0.46], [-0.14, 0.26], [-0.21, 0.12]];
      pen.at(0.04, 0, 1, (c) => {
        c.blob(wood, body, 0.024);
        c.curve(light(look, wood, 0.35), 0.016, body.map(([x, y]): Dot => [x * 0.84, y * 0.92 + 0.02]), true);
        for (const s of [-1, 1]) c.curve(line, 0.018, [[s * 0.12, 0.22], [s * 0.09, 0.3], [s * 0.13, 0.4]]);
        c.box(line, -0.035, -0.46, 0.07, 0.72, 0.02, 0.014);
        c.ball(wood, 0, -0.52, 0.06, 0.055, 0, 0.018);
        for (const [s, y] of [[-1, -0.42], [1, -0.4], [-1, -0.36], [1, -0.34]]) c.line(gold, 0.025, [s * 0.04, y], [s * 0.1, y]);
        for (const x of [-0.018, 0, 0.018]) c.line(look.pale, 0.006, [x, -0.42], [x, 0.5]);
        c.box(line, -0.08, 0.42, 0.16, 0.04, 0.01, 0);
      }, 0.06);
      armTo(pen, yard.a, skin(4), [-0.5, 0.56], [-0.24, 0.62], [0.06, 0.52]);
      armTo(pen, yard.a, skin(4), [-0.38, 0.4], [-0.16, 0.22], [0.02, 0.08]);
    },
  },
  // Four floors of cream, held up high
  {
    riders: [{ at: [-0.98, UP] }, { at: [-0.52, UP + 0.04], face: 1, mood: 'open' }, { at: [0.54, UP + 0.02], face: -1, mood: 'laugh' }, { at: [1.0, UP + 0.04] }, { at: [0.0, DOWN + 0.05], mood: 'puff', stays: true }, { at: [-0.62, DOWN + 0.08], face: 1 }, { at: [0.64, DOWN + 0.1], face: -1, size: 0.86 }],
    middle: (pen, yard) => {
      for (const s of [-1, 1]) armTo(pen, yard.a, yard.skin(4), [s * 0.24, 0.5], [s * 0.36, 0.2], [s * 0.19, -0.08]);
    },
    front: (pen, { look, red, gold, colors, steel }) => {
      pen.ball(steel, 0, -0.13, 0.33, 0.045, 0, 0.018);
      for (const [y, w, tone] of [[-0.3, 0.52, look.pale], [-0.43, 0.38, colors[1 % colors.length]], [-0.54, 0.24, look.pale]] as const) {
        pen.box(tone, -w / 2, y, w, 0.15, 0.03, 0.018);
        for (let i = 0; i * 0.08 < w - 0.05; i++) pen.disc(red, -w / 2 + 0.05 + i * 0.08, y + 0.03, 0.025, 0.036);
      }
      pen.disc(gold, 0, -0.565, 0.04);
    },
  },
  // One of them is calm
  {
    riders: [...four([{ mood: 'open' }, { mood: 'puff', at: [-0.34, UP] }, { mood: 'shut', at: [0.36, UP], face: -1 }, { mood: 'open' }]), { at: [0, DOWN + 0.02], style: 0, size: 0.96, mood: 'smile', hat: 'bow', stays: true }, { at: [-0.6, DOWN + 0.04], mood: 'puff' }, { at: [0.62, DOWN + 0.02], mood: 'open' }],
    front: (pen, yard) => {
      const { look, b, skin } = yard;
      pen.blob(b, [[-0.3, 0.44], [0, 0.4], [0.3, 0.44], [0.32, 0.78], [-0.32, 0.78]], 0.022);
      for (const x of [-0.16, 0, 0.16]) pen.disc(look.pale, x, 0.53, 0.03);
      for (const s of [-1, 1]) {
        pen.limb(skin(4), [[s * 0.18, 0.42], [s * 0.22, 0.36]], [0.05, 0.05], 0.018);
        pen.line(b, 0.05, [s * 0.28, 0.46], [s * 0.4, 0.14]);
      }
    },
  },
  // Your move
  {
    riders: [...four([{ face: 1 }, { nod: 0.2, mood: 'shut', at: [-0.26, UP - 0.03] }, { face: -1, mood: 'open' }, { face: -1 }]), { at: [-0.68, DOWN - 0.02], face: 1, stays: true, mood: 'puff' }, { at: [0.7, DOWN - 0.02], face: -1, stays: true, mood: 'smile' }],
    front: (pen, yard) => {
      const { look, line, a, b, skin } = yard;
      const at = (u: number, v: number): Dot => [(u - 0.5) * (0.62 + v * 0.22), 0.28 + v * 0.19];
      pen.poly(yard.wood, [at(-0.06, -0.12), at(1.06, -0.12), at(1.06, 1.35), at(-0.06, 1.35)], 0.02);
      for (let i = 0; i < 24; i++) {
        const [u, v] = [(i % 6) / 6, Math.floor(i / 6) / 4];
        pen.facet((i + Math.floor(i / 6)) % 2 ? line : look.pale, at(u, v), at(u + 1 / 6, v), at(u + 1 / 6, v + 0.25), at(u, v + 0.25));
      }
      for (const [u, v, tall, tone] of [[0.1, 0.1, 0.14, a], [0.42, 0.2, 0.1, look.pale], [0.72, 0.1, 0.17, look.pale], [0.27, 0.6, 0.17, a], [0.58, 0.66, 0.11, a], [0.9, 0.6, 0.12, look.pale]] as const) {
        const [x, y] = at(u, v);
        pen.limb(tone, [[x, y], [x, y - tall * 0.6]], [0.034, 0.016], 0.016);
        pen.ball(tone, x, y - tall * 0.8, 0.03, 0.03, 0, 0.016);
      }
      armTo(pen, a, skin(4), [-0.72, 0.56], [-0.48, 0.5], [-0.19, 0.16]);
      armTo(pen, b, skin(5), [0.74, 0.6], [0.62, 0.62], [0.46, 0.5]);
    },
  },
  // It was a very good hat
  {
    riders: [{ at: [-0.88, UP] }, { at: [-0.36, UP + 0.06], face: -1, mood: 'shut' }, {
      at: [0.24, UP + 0.13], face: 0, mood: 'puff', hat: 'none', style: 0, stays: true, crown: (h, { line, look, red }) => {
        const felt = lerpColor(line, look.pale, 0.12);
        for (const [i, [x, y, w]] of [[0.12, -0.9, 0.78], [-0.1, -1.12, 0.84], [0.16, -1.34, 0.86], [-0.02, -1.56, 0.8]].entries()) h.box(i === 0 ? red : i % 2 ? felt : lerpColor(felt, look.pale, 0.16), x - w, y - 0.14, w * 2, 0.28, 0.12);
        h.box(felt, -1.35, -0.8, 2.7, 0.2, 0.1);
      },
    }, { at: [0.84, UP + 0.02], face: -1, mood: 'open', stays: true }, { at: [-0.62, DOWN + 0.02], mood: 'laugh' }, { at: [-0.04, DOWN + 0.14], size: 0.86 }, { at: [0.58, DOWN + 0.08] }],
    middle: (pen, yard) => armTo(pen, yard.b, yard.skin(3), [0.9, 0.16], [0.98, -0.3], [0.62, -0.5]),
  },
  // Has a seat, and knows it
  {
    riders: [{ at: [-0.94, UP], nod: 0.12, face: 1 }, { at: [-0.56, UP + 0.16], face: 1, mood: 'puff' }, { at: [0.62, UP + 0.12], face: -1, mood: 'open' }, { at: [0.98, UP - 0.02], nod: -0.12 }, { at: [-0.88, DOWN + 0.06], mood: 'shut' }, { at: [0.92, DOWN + 0.06], face: -1 }],
    middle: (pen, { a, look }) => {
      pen.box(a, -0.4, -0.22, 0.8, 1, 0.16, 0.026);
      pen.box(light(look, a, 0.2), -0.32, -0.14, 0.64, 0.8, 0.1, 0);
      for (const x of [-0.16, 0, 0.16]) pen.line(deep(look, a, 0.16), 0.02, [x, -0.1], [x, 0.6]);
    },
    front: (pen, { look, line, red, b }) => {
      pen.at(-0.08, 0.74, 0.92, (d) => {
        drawDog(d, near(look, 32, 0.66), line, red, true);
        d.box(b, 0.0, -1.2, 0.26, 0.15, [0.1, 0.1, 0, 0], 0.024);
        d.line(b, 0.05, [-0.06, -1.05], [0.36, -1.05]);
      }, 0, false, 0.026);
    },
  },
  // Hello. No reason
  {
    riders: [...four([{ face: 1 }, { at: [-0.36, UP + 0.02], face: 1, mood: 'open' }, { at: [0.42, UP], face: -1, mood: 'laugh' }, { face: -1 }]), { at: [-0.6, DOWN + 0.02], face: 1 }, { at: [0.6, DOWN + 0.04], face: -1, mood: 'shut' }, { at: [-0.02, DOWN + 0.26], size: 0.9 }],
    front: (pen, yard) => {
      const { a, look, line, skin } = yard;
      pen.limb(skin(2), [[0.16, 0.3], [0.05, -0.12]], [0.06, 0.055], 0.02);
      pen.limb(a, [[0.26, 0.74], [0.19, 0.36], [0.1, 0.02]], [0.12, 0.1, 0.085], 0.022);
      pen.line(light(look, a, 0.5), 0.04, [0.03, 0.06], [0.18, 0.03]);
      openHand(pen, skin(2), 0.03, -0.24, 0.18, -0.08);
      for (const s of [-1, 1]) pen.arc(line, 0.02, 0.02, -0.2, 0.31, s > 0 ? -0.75 : -Math.PI + 0.75 - 0.4, s > 0 ? -0.35 : -Math.PI + 0.75);
    },
  },
  // One scarf, three necks, not finished yet
  {
    riders: [...four([{}, { nod: 0.14 }, { mood: 'shut' }, { face: -1 }]), { at: [-0.66, DOWN], nod: 0.12, mood: 'laugh', stays: true }, { at: [-0.06, DOWN + 0.02], nod: -0.1, stays: true }, { at: [0.6, DOWN], face: -1, mood: 'shut', style: 2, stays: true }],
    front: (pen, { look, red, gold, steel, skin }) => {
      const path: readonly Dot[] = [[-0.98, 0.7], [-0.92, 0.46], [-0.66, 0.42], [-0.4, 0.46], [-0.32, 0.56], [-0.06, 0.44], [0.2, 0.46], [0.3, 0.56], [0.36, 0.44], [0.6, 0.42], [0.84, 0.46]];
      pen.limb(red, path, path.map(() => 0.07), 0.022);
      for (const [x, y, z] of sampleLimb(path, path.map((_, i) => i), 3)) if (Math.round(z * 3) % 2) pen.line(gold, 0.034, [x - 0.01, y - 0.055], [x + 0.01, y + 0.055]);
      for (const s of [-1, 1]) pen.line(steel, 0.024, [0.86, 0.5], [0.86 + s * 0.17, 0.28]);
      for (const s of [-1, 1]) fist(pen, skin(6), 0.86 + s * 0.09, 0.46);
      pen.ball(look.pale, 1.0, 0.6, 0.09, 0.09, 0, 0.018);
    },
  },
  // The forest changes trams too
  {
    riders: [...four([{ nod: -0.1 }, { at: [-0.3, UP], mood: 'shut' }, { at: [0.36, UP + 0.06], mood: 'puff' }, {}]), { at: [-0.62, DOWN + 0.02] }, { at: [0.62, DOWN + 0.05], mood: 'laugh', stays: true }],
    front: (pen, yard) => {
      const { leaf, look, a, b, skin } = yard;
      pen.poly(a, [[-0.24, 0.42], [0.26, 0.42], [0.2, 0.8], [-0.18, 0.8]], 0.022);
      pen.box(b, -0.27, 0.38, 0.56, 0.08, 0.02, 0.02);
      for (const [i, [x, y]] of ([[-0.56, -0.12], [0.6, -0.14], [-0.34, -0.42], [0.36, -0.46], [0.02, -0.52], [-0.5, 0.16], [0.54, 0.18], [0.02, 0.0]] as const).entries()) {
        const tone = [leaf, light(look, leaf, 0.24), deep(look, leaf, 0.2)][i % 3];
        pen.curve(deep(look, leaf, 0.4), 0.024, [[0.01, 0.4], [x * 0.3, y * 0.5 + 0.1], [x * 0.7, y * 0.94]]);
        pen.at(x * 0.86, y, 1, (l) => {
          l.blob(tone, [[-0.17, 0], [-0.02, -0.095], [0.18, 0], [-0.02, 0.095]], 0.018);
          l.line(deep(look, tone, 0.3), 0.012, [-0.14, 0], [0.13, 0]);
        }, Math.atan2(y - 0.3, x));
      }
      for (const s of [-1, 1]) fist(pen, skin(5), 0.01 + s * 0.24, 0.56);
    },
  },
  // They have never met before
  {
    riders: [{ at: [-0.86, UP + 0.02], nod: 0.36, mood: 'sleep' }, { at: [-0.4, UP + 0.05], nod: 0.32, mood: 'sleep' }, { at: [0.06, UP + 0.08], nod: 0.3, mood: 'sleep' }, { at: [0.54, UP + 0.04], nod: 0.1, mood: 'open', stays: true }, { at: [1.0, UP], face: -1, mood: 'smile' }, { at: [-0.6, DOWN + 0.07], nod: -0.3, mood: 'sleep' }, { at: [-0.14, DOWN + 0.1], nod: -0.34, mood: 'sleep' }, { at: [0.4, DOWN + 0.12], nod: -0.26, mood: 'sleep', hat: 'bobble' }, { at: [0.88, DOWN + 0.05], mood: 'shut' }],
  },
  // Holding on
  {
    riders: [{ at: [-0.86, UP + 0.12] }, { at: [-0.3, UP + 0.1], mood: 'shut', stays: true }, { at: [0.36, UP - 0.04], nod: 0.62, mood: 'smile', stays: true }, { at: [0.94, UP + 0.12], face: -1 }, { at: [-0.58, DOWN + 0.12], stays: true }, { at: [0.04, DOWN + 0.12], mood: 'laugh' }, { at: [0.62, DOWN + 0.1] }],
    middle: (pen, yard) => {
      for (const [i, x] of [-0.6, -0.06, 0.68].entries()) {
        pen.line(yard.line, 0.03, [x, -0.7], [x, -0.52]);
        pen.arc(yard.gold, 0.04, x, -0.45, 0.075, 0, TAU);
        armTo(pen, yard.colors[(i + 1) % yard.colors.length], yard.skin(i), [x + 0.06, 0.2], [x + 0.03, -0.12], [x, -0.38]);
      }
    },
  },
  // Noses on the glass
  {
    riders: [...four([{ face: 1 }, { mood: 'laugh' }, {}, { mood: 'shut' }]), { at: [-0.3, DOWN + 0.02], mood: 'laugh', style: 5, stays: true }, { at: [0.34, DOWN + 0.05], mood: 'open', style: 4, size: 0.94, stays: true }, { at: [-0.92, DOWN + 0.05] }],
    front: (pen, { look, line, skin }) => {
      openHand(pen, skin(4), -0.6, 0.42, 0.1, -0.2);
      openHand(pen, skin(4), 0.02, 0.44, 0.1, 0.1);
      openHand(pen, skin(5), 0.66, 0.44, 0.095, 0.2);
      pen.disc(withAlpha(look.pale, 0.7), 0.88, 0.26, 0.17, 0.16);
      pen.arc(line, 0.022, 0.88, 0.26, 0.085, 0.4, Math.PI - 0.4);
      for (const s of [-1, 1]) pen.disc(line, 0.88 + s * 0.045, 0.215, 0.016);
    },
  },
  // Water does what it wants in the bends
  {
    riders: [{ at: [-0.92, UP + 0.02] }, { at: [-0.44, UP + 0.08], face: 1, mood: 'open' }, { at: [0.6, UP + 0.06], face: -1, mood: 'laugh' }, { at: [1.04, UP] }, { at: [0.08, DOWN + 0.08], mood: 'laugh', stays: true }, { at: [-0.52, DOWN + 0.1], face: 1 }, { at: [0.68, DOWN + 0.08], mood: 'shut' }],
    middle: (pen, yard) => {
      for (const s of [-1, 1]) armTo(pen, yard.b, yard.skin(4), [0.08 + s * 0.24, 0.5], [0.08 + s * 0.37, 0.16], [0.08 + s * 0.2, -0.14]);
    },
    front: (pen, { look, gold, red }) => {
      const water = light(look, near(look, 200, 0.6), 0.25);
      pen.at(0.08, -0.32, 1, (w) => {
        w.ball(look.pale, 0, 0, 0.27, 0.23, 0, 0.02);
        w.clip((c) => c.ellipse(0, 0, 0.24, 0.2, 0, 0, TAU), () => w.blob(water, [[-0.3, -0.12], [-0.1, -0.02], [0.1, -0.06], [0.3, 0.02], [0.3, 0.3], [-0.3, 0.3]], 0));
        w.blob(red, [[-0.12, 0.07], [0, 0.01], [0.09, 0.06], [0, 0.13]], 0.014);
        w.poly(red, [[-0.1, 0.07], [-0.18, 0.01], [-0.17, 0.13]], 0.014);
        w.disc(look.ink, 0.05, 0.055, 0.012);
        w.ball(gold, 0, -0.215, 0.17, 0.035, 0, 0.018);
        for (const [x, y] of [[-0.24, -0.26], [-0.33, -0.17], [0.27, -0.24]]) w.ball(water, x, y, 0.028, 0.036, 0, 0.012);
      });
    },
  },
];

// ── The tram: rail at y = 0, the front on the right ─────────

const WIDE = 2.42;
const WINDOW = [2.16, 1.24] as const;
const DOOR = 1.5;
const CAB = 1.66;
const LONG = 4 * WIDE + DOOR + CAB + 0.24;
const MIDDLE = -1.5;

interface Load {
  crush: number;
  passengers: number;
}

/** Everybody behind one pane; the pen stands in its middle */
function drawCrowd(pen: Pen, yard: Yard, { riders, middle, front }: Story, [w, h]: readonly [number, number], { crush, passengers }: Load, rand: Rand, wearFor: (k: number) => Wear) {
  const { look, glow, line, gold } = yard;
  const small = pen.pixel < 44;
  pen.flat(glow, -w / 2 - 0.1, -h / 2 - 0.1, w + 0.2, h + 0.2);
  pen.flat(lerpColor(glow, look.pale, 0.55), -w / 2, -h / 2, w, 0.12);
  // Those on the other side
  const far = lerpColor(glow, line, 0.2);
  for (const x of [-0.95, -0.54, 0, 0.55, 1.05]) {
    const [there, dy] = rolls(rand, 2);
    if (there > passengers * 0.9 || Math.abs(x) > w / 2) continue;
    pen.disc(far, x, -0.3 + dy * 0.12, 0.16, 0.18);
    pen.flat(far, x - 0.24, -0.12 + dy * 0.12, 0.48, 1, 0.16);
  }
  for (const x of w > 2 ? [-0.56, 0.56] : [0]) pen.line(gold, 0.045, [x, -h / 2], [x, h / 2]);

  const places = riders.map((rider) => {
    const [there, dx, dy, nod, face, mood] = rolls(rand, 6);
    const loose = 1 - crush;
    return { rider, on: rider.stays || there < passengers, x: rider.at[0] + (dx - 0.5) * 0.05, y: rider.at[1] + (dy - 0.5) * 0.05, nod: (rider.nod ?? (nod - 0.5) * 0.34) * (1 - loose * 0.6), face: rider.face ?? ((face < 0.62 ? 0 : face < 0.81 ? 1 : -1) as -1 | 0 | 1), mood: rider.mood ?? pick(['smile', 'smile', 'shut', 'smile', 'laugh'] as const, mood) };
  });
  const wears = riders.map((_, i) => wearFor(i));
  const bodies = places.map(({ x, y }): Dot => [x, y + 0.36]);
  const half = 0.27 + crush * 0.2;
  // Coats, as wide as the others let them
  places.forEach(({ on, x, y }, i) => {
    if (!on) return;
    const { top, trim, cloth } = wears[i];
    const [low, high] = [h / 2 + 0.14, y + 0.11];
    const box: Dot[] = [[x - half * 0.55, high], [x + half * 0.55, high], [x + half, high + 0.16], [x + half, low], [x - half, low], [x - half, high + 0.16]];
    const shape = roomOf(bodies[i], bodies.filter((_, k) => k !== i && places[k].on), box, 0.012 + (1 - crush) * 0.05);
    if (shape.length < 3) return;
    const trace = (c: Ctx) => traceSoft(c, shape, 0.13);
    pen.form(top, trace, 0.026);
    if (small) return;
    pen.clip(trace, () => {
      const y0 = high + 0.1;
      if (cloth === 1) for (let k = 0; k < 6; k++) pen.line(trim, 0.045, [x - 0.6, y0 + 0.1 + k * 0.13], [x + 0.6, y0 + 0.1 + k * 0.13]);
      else if (cloth === 2) for (let k = 0; k < 28; k++) pen.disc(trim, x - 0.42 + (k % 7) * 0.14 + (Math.floor(k / 7) % 2) * 0.07, y0 + 0.08 + Math.floor(k / 7) * 0.13, 0.026);
      else if (cloth === 3) for (let k = 0; k < 8; k++) {
        pen.line(trim, 0.028, [x - 0.49 + k * 0.14, high], [x - 0.49 + k * 0.14, low]);
        pen.line(trim, 0.028, [x - 0.6, high + k * 0.14], [x + 0.6, high + k * 0.14]);
      } else {
        pen.line(deep(look, top, 0.4), 0.02, [x, y0], [x, low]);
        for (const dy of [0.2, 0.34, 0.48]) pen.disc(trim, x + 0.05, y0 + dy, 0.026);
      }
    });
    // Collar or shawl
    if (cloth === 0 || cloth === 2) pen.limb(trim, [[x - 0.17, y + 0.13], [x, y + 0.25], [x + 0.17, y + 0.13]], [0.06, 0.08, 0.06], 0.02);
    else for (const s of [-1, 1]) pen.poly(top, [[x, y + 0.34], [x + s * 0.2, y + 0.2], [x + s * 0.13, y + 0.08], [x, y + 0.16]], 0.018);
  });
  middle?.(pen, yard);
  const order = places.map((_, i) => i).sort((a, b) => places[a].y - places[b].y);
  for (const i of order) {
    const { rider, on, x, y, nod, face, mood } = places[i];
    if (on) pen.at(x, y, 0.196 * (rider.size ?? 1), (head) => {
      drawHead(head, wears[i], face, mood);
      rider.crown?.(head, yard);
    }, nod, false, 0.12);
  }
  front?.(pen, yard);
}

/** What the street lays on the glass, as flat stripes */
function shine(pen: Pen, { look }: Yard, x: number, w: number, h: number) {
  const tone = withAlpha(look.pale, 0.2);
  for (const [dx, wide] of [[0, 0.17], [0.27, 0.07]]) pen.facet(tone, [x + dx, -h / 2], [x + dx + wide, -h / 2], [x + dx + wide - 0.6, h / 2], [x + dx - 0.6, h / 2]);
}

// scheme-mode: semantic — bg tints the evening street, foregrounds paint trams, coats and lights
export const crowdedTramWindows: PatternGenerator = {
  name: 'crowded-tram-windows',
  displayName: 'Crowded Tram Windows',
  description:
    'Evening trams pass each other, so full that coats and faces fit together like cells behind the round panes: a cello, a cake held high, one calm baby, two chess players, a flattened hat, a dog with a seat and a hand that waves for no reason.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tramSize = getParam(options, paramDefs, 'tramSize');
    const load: Load = { crush: getParam(options, paramDefs, 'crush'), passengers: getParam(options, paramDefs, 'passengers') };

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.168, 46) * tramSize;
    const [slideX, slideY, firstStory, storyStep, firstPaint, side] = rolls(forkRand(rand), 6);
    const tramAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = paintsOf(look, 0.36, 0.72);
    const cool = look.single ? look.brights[0] : nearestHue(look.brights, 220);
    const street = night ? toned(look, lerpColor(bg, cool, 0.3), 0.22) : lerpColor(toned(look, lerpColor(bg, cool, 0.4), 0.66), bg, 0.12);
    const glow = lerpColor(near(look, 46, 0.86), pale, 0.42);
    const steel = lerpColor(ink, pale, 0.68);
    pen.flat(street, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const down = 2.92;
    const period = LONG + 0.9;
    const [offX, offY] = [(slideX - 0.5) * period, (slideY - 0.5) * down];
    const stride = pick([2, 3, 4, 5, 6], storyStep);
    const paints = [...colors, ...colors.map((color) => deep(look, color, 0.3))];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY + 2.9) / down); row++) {
      const base = row * down + offY;
      if (base < -halfY - 0.7 || base - 2.95 > halfY) continue;
      const mirror = wrap(row, 2) === (side < 0.5 ? 0 : 1);
      // Wire above, wet street and rails below
      pen.line(lerpColor(street, line, 0.75), 0.022, [-halfX - 0.1, base - 2.74], [halfX + 0.1, base - 2.74]);
      pen.flat(lerpColor(street, line, 0.3), -halfX - 0.1, base - 0.3, halfX * 2 + 0.2, 0.42);
      for (const y of [-0.02, 0.1]) pen.line(steel, 0.03, [-halfX - 0.1, base + y], [halfX + 0.1, base + y]);
      const shift = offX * (mirror ? -1 : 1) + wrap(row * 0.38, 1) * period;
      for (let k = Math.floor((-halfX - shift) / period) - 1; k * period + shift < halfX + 0.5; k++) {
        const left = k * period + shift;
        if (left + LONG < -halfX - 0.5) continue;
        const [tint, second, sign] = rolls(tramAt(row, k), 3);
        const body = paints[wrap(Math.floor(firstPaint * colors.length) + row * 2 + k * 3 + (tint < 0.3 ? colors.length : 0), paints.length)];
        const lower = distinct(body, [...paints.slice(Math.floor(second * paints.length)), ...paints, pale], 90);
        const band = distinct(body, [pale, line], 60);
        const yard: Yard = {
          look,
          line,
          colors,
          a: lower,
          b: distinct(lower, [...colors, pale], 90),
          gold: near(look, 45, 0.7),
          red: near(look, 5, 0.5),
          wood: lerpColor(near(look, 26, 0.46), near(look, 34, 0.56), 0.4),
          leaf: toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 140), 0.44),
          steel,
          glow,
          skin: (n) => pick(look.skins, tramAt(row, k, 10 + n)()),
        };
        /** Window x, seen from the left end of a tram that drives to the right */
        const seen = (x: number, w: number) => {
          const at = mirror ? left + LONG - x : left + x;
          return at + w / 2 > -halfX - 0.1 && at - w / 2 < halfX + 0.1;
        };
        const pane = (own: Yard, x: number, y: number, w: number, h: number, story: Story, n: number) => {
          if (!seen(x, w)) return;
          pen.box(line, x - w / 2 - 0.05, y - h / 2 - 0.05, w + 0.1, h + 0.1, 0.3, 0);
          // Coats next to each other never share a colour
          const start = Math.floor(crowdAt(row, k, 50 + n)() * colors.length);
          const wearFor = (i: number): Wear => {
            const wear = wearOf(look, wearAt(row * 64 + k, n, i), glow, colors);
            const [, hats] = rolls(wearAt(row * 64 + k, n, 100 + i), 2);
            const tone = colors[(start + i * 2 + (i > 3 ? 1 : 0)) % colors.length];
            const top = distinct(wear.skin, [i % 3 === 1 ? deep(look, tone, 0.3) : i % 3 === 2 ? light(look, tone, 0.24) : tone, wear.top], 70);
            const { hat, style } = story.riders[i];
            return { ...wear, top, trim: distinct(top, [wear.trim, pale, line], 85), hat: hat ?? pick(['none', 'none', 'cap', 'none', 'bobble', 'none', 'band', 'scarf', 'none', 'none', 'straw', 'none', 'none', 'turban'] as const, hats), style: style ?? wear.style };
          };
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(x - w / 2, y - h / 2, w, h, 0.26);
          ctx.clip();
          pen.at(x, y, 1, (p) => {
            drawCrowd(p, { ...own, a: wearFor(4 % story.riders.length).top, b: wearFor(5 % story.riders.length).top, skin: (i) => wearFor(i % story.riders.length).skin }, story, [w, h], load, crowdAt(row, k, n), wearFor);
            shine(p, own, 0.2 + (n % 3) * 0.24, w, h);
          });
          ctx.restore();
          pen.stroke(deep(look, body, 0.45), 0.035, (c) => c.roundRect(x - w / 2 - 0.02, y - h / 2 - 0.02, w + 0.04, h + 0.04, 0.28));
        };
        pen.at(mirror ? left + LONG : left, base, 1, (tram) => {
          // On the wet street
          for (let i = 0; i < 4; i++) tram.flat(withAlpha(glow, 0.34), 1.1 + i * WIDE + (i > 1 ? DOOR : 0) - 0.7, 0.16, 1.4, 0.06, 0.03);
          for (const s of [-1, 1]) tram.line(line, 0.035, [3.3 + s * 0.12, -2.48], [3.3 + s * 0.3, -2.6], [3.3 + s * 0.1, -2.72]);
          tram.line(line, 0.05, [3.08, -2.73], [3.52, -2.73]);
          tram.box(steel, 2.2, -2.5, 2.2, 0.2, 0.06);
          tram.box(steel, 7.6, -2.48, 1.6, 0.18, 0.06);
          for (const x of [1.5, 2.3, 5.7, 6.5, 10.2, 11]) tram.ball(line, x, -0.13, 0.17);
          const shell = (c: Ctx) => {
            c.moveTo(0.16, -0.2);
            c.lineTo(0, -1.1);
            c.quadraticCurveTo(0.02, -2.4, 0.5, -2.42);
            c.lineTo(LONG - 1, -2.42);
            c.quadraticCurveTo(LONG - 0.2, -2.38, LONG - 0.03, -1.2);
            c.quadraticCurveTo(LONG + 0.06, -0.5, LONG - 0.12, -0.2);
            c.closePath();
          };
          tram.form(body, shell, 0.04);
          tram.clip(shell, () => {
            tram.flat(lower, -0.1, -0.76, LONG + 0.2, 0.6);
            tram.flat(band, -0.1, -0.8, LONG + 0.2, 0.075);
            tram.flat(band, -0.1, -0.64, LONG + 0.2, 0.03);
            tram.flat(light(look, body, 0.3), -0.1, -2.36, LONG + 0.2, 0.05);
            tram.flat(deep(look, lower, 0.4), -0.1, -0.3, LONG + 0.2, 0.14);
          });
          tram.box(glow, LONG - 0.42, -0.6, 0.3, 0.2, 0.1);
          tram.box(yard.red, 0.12, -0.62, 0.14, 0.18, 0.05);
        }, 0, mirror);
        // Behind the glass nothing is mirrored
        const place = (x: number) => (mirror ? left + LONG - x : left + x);
        const spot = pen;
        const windowAt = (x: number, n: number, w: number, h: number, story: Story) => {
          if (!seen(x, w)) return;
          ctx.save();
          ctx.translate(place(x) - x, base);
          pane(yard, x, MIDDLE, w, h, story, n);
          ctx.restore();
        };
        for (let i = 0; i < 4; i++) {
          const x = 0.2 + WIDE * (i + 0.5) + (i > 1 ? DOOR : 0);
          const story = STORIES[wrap((k * 4 + i) * stride + row * 5 + Math.floor(firstStory * STORIES.length), STORIES.length)];
          windowAt(x, i, WINDOW[0], WINDOW[1], story);
        }
        // Doors, with a coat that did not make it
        const door = 0.2 + WIDE * 2 + DOOR / 2;
        if (seen(door, DOOR)) spot.at(place(door), base, 1, (d) => {
          d.box(lower, -0.68, -2.24, 1.36, 2, 0.1);
          for (const s of [-1, 1]) {
            ctx.save();
            const x = s * 0.33;
            d.box(line, x - 0.28, -2.14, 0.56, 1.72, 0.18, 0);
            ctx.beginPath();
            ctx.roundRect(x - 0.24, -2.1, 0.48, 1.64, 0.15);
            ctx.clip();
            const story: Story = { riders: [{ at: [0, -0.36] }, { at: [0.05, 0.16], size: 0.96 }, { at: [-0.1, 0.62], size: 0.84 }] };
            d.at(x, -1.3, 1, (p) => {
              drawCrowd(p, yard, story, [0.5, 1.7], load, crowdAt(row, k, 20 + s), (i) => wearOf(look, wearAt(row * 64 + k, 30 + s, i), glow, colors));
              shine(p, yard, 0.1, 0.5, 1.7);
            });
            ctx.restore();
          }
          d.line(line, 0.03, [0, -2.22], [0, -0.28]);
          if (sign < 0.6) d.blob(yard.red, [[-0.02, -0.95], [0.16, -0.9], [0.24, -0.62], [0.1, -0.68], [0.02, -0.6], [-0.04, -0.74]], 0.024);
        });
        // The driver has all the room
        const cab = LONG - CAB / 2 - 0.06;
        if (seen(cab, CAB)) spot.at(place(cab), base, 1, (c) => {
          const glass = (g: Ctx) => {
            g.moveTo(-0.6, -2.1);
            g.lineTo(0.18, -2.1);
            g.quadraticCurveTo(0.52, -2, 0.64, -0.98);
            g.lineTo(-0.6, -0.98);
            g.closePath();
          };
          c.form(glow, glass, 0.09, line);
          const wear = wearOf(look, wearAt(row * 64 + k, 40, 0), glow, colors);
          c.clip(glass, () => {
            c.blob(wear.top, [[-0.42, -0.8], [-0.36, -1.2], [-0.16, -1.34], [0.06, -1.2], [0.1, -0.8]]);
            armTo(c, wear.top, wear.skin, [-0.02, -1.14], [0.14, -1.0], [0.34, -1.12]);
            c.line(line, 0.04, [0.36, -0.95], [0.34, -1.12]);
            c.at(-0.12, -1.52, 0.2, (h) => drawHead(h, { ...wear, hat: 'cap', hatColor: lower }, 1, 'smile'), 0, false, 0.12);
            shine(c, yard, 0.1, 1, 3.4);
          });
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
