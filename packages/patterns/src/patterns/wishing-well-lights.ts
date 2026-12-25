import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wellSize', label: 'Well Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depth', label: 'Depth', min: 0.3, max: 1.2, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'wishes', label: 'Wishes', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

interface Glow {
  /** The water at the bottom */
  light: string;
  bright: string;
  accent: string;
  other: string;
  line: string;
}

// ── Wishes. They float on the water, with a radius of one. ─────────

const starDots = (r: number, x = 0, y = 0, turn = -Math.PI / 2, inner = 0.46): Dot[] => Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i / 10) * TAU, x, y));

type Wish = (pen: Pen, glow: Glow) => void;
const WISHES: readonly Wish[] = [
  (pen, { bright, accent, line }) => { // Paper boats
    for (const [x, y, s, turn] of [[-0.24, 0.14, 1, -0.08], [0.42, -0.34, 0.62, 0.12]]) pen.at(x, y, s, (p) => {
      p.disc(withAlpha(line, 0.25), 0, 0.42, 0.72, 0.1);
      p.poly(bright, [[-0.36, 0.06], [0, -0.7], [0.36, 0.06]]);
      p.facet(accent, [0.02, -0.6], [0.32, 0.04], [0.02, 0.04]);
      p.poly(bright, [[-0.78, -0.08], [-0.36, 0.06], [0.36, 0.06], [0.78, -0.08], [0.48, 0.42], [-0.48, 0.42]]);
      p.line(line, 0.03, [-0.36, 0.06], [-0.1, 0.4]);
      p.line(line, 0.03, [0.36, 0.06], [0.1, 0.4]);
    }, turn, false, 0.05);
  },
  (pen, { bright, accent, other, line }) => { // A star with its small ones
    pen.poly(bright, starDots(0.78), 0.06);
    pen.facet(accent, ...starDots(0.42));
    for (const s of [-1, 1]) pen.arc(line, 0.05, s * 0.13, 0.02, 0.06, Math.PI, TAU);
    for (const [x, y, r] of [[-0.7, -0.5, 0.2], [0.72, 0.42, 0.24], [0.62, -0.62, 0.14], [-0.6, 0.62, 0.15]]) pen.poly(other, starDots(r, x, y), 0.035);
  },
  (pen, { bright, accent, other, line }) => { // A tiny town
    for (const [x, y, w, h, i] of [[-0.62, 0.1, 0.36, 0.42, 0], [0.62, 0.14, 0.36, 0.38, 1], [-0.24, 0.02, 0.36, 0.68, 1], [0.22, -0.02, 0.34, 0.56, 0], [-0.44, 0.46, 0.38, 0.4, 1], [0.04, 0.5, 0.4, 0.44, 0], [0.5, 0.5, 0.36, 0.36, 1]]) {
      pen.box(bright, x - w / 2, y - h, w, h, 0, 0.035);
      pen.poly(i ? accent : other, [[x - w * 0.62, y - h], [x, y - h - 0.24], [x + w * 0.62, y - h]], 0.035);
      for (const k of [-1, 1]) pen.flat(line, x + k * w * 0.22 - 0.04, y - h + 0.1, 0.08, 0.1);
    }
  },
  (pen, { bright, accent, other, line }) => { // Coins
    for (const [x, y, i] of [[-0.5, -0.3, 0], [0.34, -0.5, 1], [0.6, 0.12, 0], [-0.62, 0.32, 1], [0.24, 0.58, 0], [-0.12, 0.46, 1], [-0.04, -0.02, 2]]) {
      pen.ball(line, x + 0.03, y + 0.06, 0.3, 0.26, 0, 0);
      pen.ball(i === 1 ? accent : i ? bright : other, x, y, 0.3, 0.26, 0, 0.045);
      pen.stroke(line, 0.03, (c) => c.ellipse(x, y, 0.21, 0.18, 0, 0, TAU));
      pen.facet(line, ...starDots(0.12, x, y));
    }
  },
  (pen, { bright, accent, other, line }) => { // A cat
    for (const s of [-1, 1]) pen.poly(accent, [[s * 0.66, -0.16], [s * 0.66, -0.84], [s * 0.16, -0.52]], 0.05);
    pen.ball(accent, 0, 0.08, 0.76, 0.62, 0, 0.05);
    pen.ball(bright, 0, 0.34, 0.36, 0.24, 0, 0);
    for (const s of [-1, 1]) {
      pen.arc(line, 0.07, s * 0.32, 0.06, 0.13, Math.PI, TAU);
      for (const k of [-1, 1]) pen.line(line, 0.03, [s * 0.44, 0.3 + k * 0.04], [s * 0.94, 0.26 + k * 0.12]);
      pen.arc(line, 0.05, s * 0.09, 0.33, 0.09, 0.1, Math.PI - 0.1);
    }
    pen.disc(other, 0, 0.24, 0.09, 0.07);
  },
  (pen, { bright, accent, other, line }) => { // A cake for a hundred birthdays
    pen.ball(bright, 0, 0.6, 0.86, 0.2, 0, 0.04);
    pen.box(accent, -0.62, 0.1, 1.24, 0.5, 0.06, 0.045);
    pen.box(other, -0.42, -0.28, 0.84, 0.4, 0.06, 0.045);
    for (const [w, y] of [[0.62, 0.12], [0.42, -0.26]]) pen.form(bright, (c) => {
      c.moveTo(-w, y - 0.03);
      c.lineTo(w, y - 0.03);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(w - (i + 0.5) * w * 0.4, y + 0.24, w - (i + 1) * w * 0.4, y + 0.04);
      c.closePath();
    }, 0.035);
    for (const x of [-0.27, 0, 0.27]) {
      pen.box(bright, x - 0.045, -0.58, 0.09, 0.3, 0, 0.03);
      pen.form(other, (c) => {
        c.moveTo(x, -0.92);
        c.quadraticCurveTo(x + 0.15, -0.66, x, -0.6);
        c.quadraticCurveTo(x - 0.15, -0.66, x, -0.92);
      }, 0.03);
    }
    void line;
  },
  (pen, { bright, accent, other, line }) => { // A balloon to fly away
    const ball = (c: Ctx) => {
      c.moveTo(-0.2, 0.34);
      c.bezierCurveTo(-1.02, -0.3, -0.62, -0.98, 0, -0.98);
      c.bezierCurveTo(0.62, -0.98, 1.02, -0.3, 0.2, 0.34);
      c.closePath();
    };
    pen.form(accent, ball, 0.05);
    pen.clip(ball, () => {
      pen.disc(bright, 0, -0.34, 0.36, 0.78);
      pen.disc(other, 0, -0.34, 0.13, 0.78);
    });
    pen.stroke(line, 0.05, ball);
    for (const s of [-1, 1]) pen.line(line, 0.03, [s * 0.18, 0.34], [s * 0.15, 0.6]);
    pen.box(other, -0.19, 0.6, 0.38, 0.28, 0.05, 0.045);
  },
  (pen, { bright, accent, other, line }) => { // A tree full of lanterns
    pen.limb(line, [[0, 0.88], [0.04, 0.4], [-0.02, 0]], [0.13, 0.09, 0.07], 0);
    for (const s of [-1, 1]) pen.limb(line, [[0, 0.32], [s * 0.3, 0.02]], [0.06, 0.04], 0);
    pen.form(accent, (c) => {
      for (let i = 0; i < 9; i++) c.arc(...polar(0.5, (i / 9) * TAU, 0, -0.3), 0.27, (i / 9) * TAU - 1.1, (i / 9) * TAU + 1.1);
      c.closePath();
    }, 0.05);
    for (const [x, y, i] of [[-0.4, -0.4, 0], [0, -0.7, 1], [0.42, -0.42, 0], [-0.14, -0.2, 1], [0.24, -0.06, 0], [-0.5, -0.02, 1], [0.1, -0.44, 0]]) pen.ball(i ? other : bright, x, y, 0.1, 0.125, 0, 0.03);
  },
  (pen, { bright, accent, line }) => { // A letter from far away
    pen.at(0, 0, 1, (p) => {
      p.box(bright, -0.78, -0.5, 1.56, 1.04, 0.05, 0.05);
      p.line(line, 0.05, [-0.76, 0.5], [-0.14, 0], [0.14, 0], [0.76, 0.5]);
      p.poly(bright, [[-0.78, -0.5], [0, 0.16], [0.78, -0.5]], 0.05);
      p.form(accent, (c) => {
        c.moveTo(0, 0.36);
        c.bezierCurveTo(-0.54, 0, -0.26, -0.34, 0, -0.08);
        c.bezierCurveTo(0.26, -0.34, 0.54, 0, 0, 0.36);
      }, 0.04);
    }, -0.14);
  },
  (pen, { bright, accent, other, line }) => { // A castle on a cloud
    for (const [x, w, h] of [[-0.42, 0.28, 0.72], [0.42, 0.28, 0.72], [0, 0.44, 0.94]]) {
      pen.box(accent, x - w / 2, 0.34 - h, w, h, 0, 0.04);
      pen.poly(other, [[x - w * 0.68, 0.34 - h], [x, 0 - h - 0.02], [x + w * 0.68, 0.34 - h]], 0.04);
    }
    pen.box(accent, -0.42, -0.08, 0.84, 0.42, 0, 0.04);
    pen.form(line, (c) => {
      c.moveTo(-0.13, 0.36);
      c.lineTo(-0.13, 0.14);
      c.arc(0, 0.14, 0.13, Math.PI, TAU);
      c.lineTo(0.13, 0.36);
    }, 0);
    pen.blob(bright, [[-0.8, 0.44], [-0.5, 0.26], [-0.2, 0.36], [0.14, 0.24], [0.46, 0.34], [0.82, 0.42], [0.6, 0.66], [0.1, 0.62], [-0.4, 0.7]], 0.05);
  },
  (pen, { bright, accent, other, line }) => { // A rocket
    pen.at(0, 0, 1, (p) => {
      p.blob(other, [[-0.16, 0.44], [0, 1.04], [0.16, 0.44]], 0.04);
      for (const s of [-1, 1]) p.blob(accent, [[s * 0.26, 0.02], [s * 0.62, 0.4], [s * 0.56, 0.68], [s * 0.2, 0.44]], 0.045);
      p.form(bright, (c) => {
        c.moveTo(0, -0.98);
        c.bezierCurveTo(0.5, -0.5, 0.4, 0.2, 0.22, 0.5);
        c.lineTo(-0.22, 0.5);
        c.bezierCurveTo(-0.4, 0.2, -0.5, -0.5, 0, -0.98);
      }, 0.05);
      p.ball(accent, 0, -0.24, 0.17, undefined, 0, 0.05);
    }, 0.55);
    for (const [x, y] of [[-0.66, -0.5], [0.72, 0.4], [-0.3, -0.84]]) pen.facet(line, ...starDots(0.1, x, y));
  },
  (pen, { bright, accent, other, line }) => { // A whale
    pen.blob(accent, [[-0.76, 0.1], [-0.5, -0.36], [0.06, -0.42], [0.46, -0.06], [0.7, -0.16], [0.74, 0.2], [0.3, 0.46], [-0.4, 0.5]], 0.05);
    pen.blob(accent, [[0.68, 0.02], [0.62, -0.42], [0.8, -0.32], [0.98, -0.46], [0.86, 0.0]], 0.05);
    pen.form(bright, (c) => {
      c.moveTo(-0.75, 0.16);
      c.quadraticCurveTo(-0.2, 0.26, 0.16, 0.44);
      c.quadraticCurveTo(-0.5, 0.62, -0.75, 0.16);
    }, 0.03);
    pen.arc(line, 0.05, -0.38, 0.02, 0.07, Math.PI, TAU);
    for (const s of [-1, 1]) pen.curve(other, 0.08, [[-0.2, -0.44], [-0.2 + s * 0.06, -0.74], [-0.2 + s * 0.26, -0.72]]);
  },
];

// ── Those who live here ─────────

function frog(pen: Pen, x: number, y: number, size: number, sings: boolean, color: string) {
  const { look } = pen;
  const line = look.ink;
  const throat = lerpColor(color, look.pale, 0.62);
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.blob(deep(look, color, 0.16), [[s * 0.4, -0.5], [s * 0.98, -0.42], [s * 1.0, -0.06], [s * 0.5, 0]]);
      for (const k of [0, 1, 2]) p.limb(color, [[s * 0.62, -0.06], [s * (0.72 + k * 0.17), 0.06 - k * 0.03]], [0.07, 0.05], 0.05);
    }
    p.blob(color, [[0, -1.2], [0.54, -1.02], [0.62, -0.46], [0.42, 0], [-0.42, 0], [-0.62, -0.46], [-0.54, -1.02]]);
    p.disc(throat, 0, -0.3, 0.36, 0.28);
    for (const s of [-1, 1]) {
      p.ball(color, s * 0.4, -1.2, 0.23);
      p.arc(line, 0.08, s * 0.4, -1.18, 0.12, Math.PI, TAU);
      p.limb(color, [[s * 0.42, -0.42], [s * 0.32, -0.04]], [0.12, 0.09]);
    }
    if (sings) {
      p.disc(line, 0, -0.88, 0.2, 0.13);
      p.ball(throat, 0, -0.5, 0.4, 0.33);
      p.disc(withAlpha(look.pale, 0.8), -0.14, -0.62, 0.1, 0.06, -0.5);
    } else p.arc(line, 0.07, 0, -1.02, 0.36, 0.2 * Math.PI, 0.8 * Math.PI);
  }, 0, false, 0.085);
}
function note(pen: Pen, x: number, y: number, size: number, color: string) {
  pen.at(x, y, size, (p) => {
    p.ball(color, 0, 0, 0.4, 0.28, -0.4, 0.12);
    p.line(color, 0.16, [0.34, -0.1], [0.34, -1.1]);
    p.curve(color, 0.2, [[0.34, -1.1], [0.7, -0.86], [0.76, -0.5]]);
  });
}

/** A child on the stomach, seen from above. The head is at the origin, the feet point to the right. */
function lyingChild(pen: Pen, wear: Wear, plaits: boolean, rod?: (tip: Pen) => void) {
  const { look } = pen;
  const shade = (color: string) => deep(look, color, 0.16);
  // Lower legs in the air
  for (const s of [-1, 1]) {
    pen.limb(wear.legs === 'trousers' ? wear.low : wear.skin, [[0.66, s * 0.07], [0.9, s * 0.09], [1.12, s * 0.1]], [0.075, 0.062, 0.05]);
    if (wear.legs !== 'trousers') pen.limb(wear.low, [[0.62, s * 0.07], [0.82, s * 0.085]], [0.085, 0.078]);
    pen.form(wear.shoe, (c) => c.ellipse(s < 0 ? 1.0 : 1.2, s * 0.115, 0.1, 0.062, s * 0.2, 0, TAU));
  }
  if (wear.legs === 'skirt') pen.blob(wear.low, [[0.5, -0.12], [0.86, -0.24], [0.9, 0], [0.86, 0.24], [0.5, 0.12]]);
  for (const s of [-1, 1]) {
    pen.limb(wear.top, [[0.2, s * 0.14], [0.06, s * 0.27], [-0.05, s * 0.24]], [0.06, 0.054, 0.046]);
    pen.ball(wear.skin, -0.09, s * 0.22, 0.047, 0.04);
    for (const k of [-1, 0, 1]) pen.limb(wear.skin, [[-0.1, s * 0.22 + k * 0.024], [-0.155, s * 0.215 + k * 0.03]], [0.015, 0.012], 0.01);
  }
  const back = (c: Ctx) => traceSmooth(c, [[0.1, -0.12], [0.24, -0.18], [0.5, -0.13], [0.68, -0.15], [0.74, 0], [0.68, 0.15], [0.5, 0.13], [0.24, 0.18], [0.1, 0.12]]);
  pen.form(wear.top, back);
  pen.clip(back, () => {
    if (wear.legs !== 'skirt') pen.flat(wear.low, 0.6, -0.3, 0.3, 0.6);
    if (wear.cloth === 1) for (let i = 0; i < 4; i++) pen.flat(wear.trim, 0.2 + i * 0.105, -0.3, 0.05, 0.6);
    else if (wear.cloth > 1) for (let i = 0; i < 12; i++) pen.disc(wear.trim, 0.2 + (i % 4) * 0.11, -0.12 + Math.floor(i / 4) * 0.12 + (i % 2) * 0.05, 0.022);
    else pen.line(shade(wear.top), 0.02, [0.14, 0], [0.7, 0]);
  });
  if (plaits) for (const s of [-1, 1]) {
    pen.limb(wear.hair, [[0.08, s * 0.13], [0.24, s * 0.2], [0.4, s * 0.19]], [0.06, 0.055, 0.02]);
    pen.ball(wear.trim, 0.33, s * 0.2, 0.034, undefined, 0, 0.014);
  }
  for (const s of [-1, 1]) pen.ball(wear.skin, 0.02, s * 0.165, 0.036, 0.03);
  pen.ball(wear.hair, 0, 0, 0.17, 0.165);
  if (wear.hat === 'straw') {
    pen.ball(wear.hatColor, 0, 0, 0.27);
    pen.ball(light(look, wear.hatColor, 0.2), 0, 0, 0.145);
    pen.stroke(wear.trim, 0.03, (c) => c.arc(0, 0, 0.15, 0, TAU));
  } else if (wear.hat === 'bobble') {
    pen.ball(wear.hatColor, 0.01, 0, 0.172);
    for (let i = 0; i < 6; i++) pen.line(shade(wear.hatColor), 0.014, polar(0.05, (i / 6) * TAU), polar(0.16, (i / 6) * TAU));
    pen.ball(wear.trim, 0, 0, 0.06);
  } else {
    pen.line(shade(wear.hair), 0.018, [-0.14, 0], [0.12, 0.01]);
    for (const s of [-1, 1]) pen.curve(shade(wear.hair), 0.014, [[-0.04, s * 0.02], [0.03, s * 0.1], [0.1, s * 0.13]]);
  }
  rod?.(pen);
}

function hedgehog(pen: Pen, fur: string, face: string) {
  const { look } = pen;
  const spikes: Dot[] = Array.from({ length: 34 }, (_, i) => {
    const a = 0.5 + (i / 33) * (TAU - 1);
    const [x, y] = polar(i % 2 ? 1.16 : 0.92, a + Math.PI);
    return [0.36 + x * 0.32, y * 0.24];
  });
  pen.blob(face, [[-0.16, 0], [0.02, -0.12], [0.2, -0.16], [0.2, 0.16], [0.02, 0.12]]);
  pen.disc(look.ink, -0.16, 0, 0.034);
  for (const s of [-1, 1]) {
    pen.disc(look.ink, 0, s * 0.062, 0.017);
    pen.ball(face, 0.09, s * 0.14, 0.045);
  }
  pen.poly(fur, spikes);
  for (let i = 0; i < 12; i++) pen.line(lerpColor(fur, look.pale, 0.45), 0.013, [0.2 + (i % 4) * 0.12, -0.12 + Math.floor(i / 4) * 0.12], [0.27 + (i % 4) * 0.12, -0.13 + Math.floor(i / 4) * 0.13]);
}

function fern(pen: Pen, x: number, y: number, long: number, angle: number, bend: number, color: string) {
  pen.at(x, y, long, (p) => {
    const spine = sampleLimb([[0, 0], [0.5, -0.05 * bend], [1, 0.32 * bend]], [0.17, 0.16, 0.02], 5);
    for (let i = 1; i < spine.length - 1; i++) {
      const [px, py, r] = spine[i];
      const a = Math.atan2(spine[i + 1][1] - py, spine[i + 1][0] - px);
      for (const s of [-1, 1]) p.form(s < 0 ? color : deep(p.look, color, 0.16), (c) => {
        const tip = polar(r * 1.5, a + s * 1.05, px, py);
        c.moveTo(px, py);
        c.quadraticCurveTo(...polar(r * 0.95, a + s * 0.6, px, py), ...tip);
        c.quadraticCurveTo(...polar(r * 0.9, a + s * 1.65, px, py), px, py);
      }, 0.02);
    }
    p.curve(deep(p.look, color, 0.45), 0.024, spine.map(([a, b]): Dot => [a, b]));
  }, angle);
}

function mushroom(pen: Pen, x: number, y: number, size: number, cap: string) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    p.form(look.pale, (c) => c.roundRect(-0.16, -0.5, 0.32, 0.55, 0.12), 0.08);
    p.form(cap, (c) => {
      c.moveTo(-0.62, -0.42);
      c.bezierCurveTo(-0.6, -1.2, 0.6, -1.2, 0.62, -0.42);
      c.quadraticCurveTo(0, -0.24, -0.62, -0.42);
    }, 0.08);
    for (const [dx, dy, r] of [[-0.28, -0.66, 0.1], [0.08, -0.84, 0.11], [0.32, -0.58, 0.08]]) p.disc(look.pale, dx, dy, r);
  });
}

// ── Wells ─────────

interface Stone {
  rim: string;
  /** Wall just below the rim, and at its darkest */
  wall: string;
  dark: string;
  joint: string;
  moss: string;
}

/** Rings of stone that get smaller and darker, until the light from the water reaches them */
function drawWell(pen: Pen, r: number, lean: Dot, deepness: number, glow: Glow, stone: Stone, tints: Rand, wish: Wish | null, faces: () => void) {
  const { ctx } = pen;
  const outer = r * 1.2;
  const rings = Math.round(3.4 + deepness * 4.4);
  const bottom = 0.68 - deepness * 0.3;
  const radius = (k: number) => r * bottom ** (k / rings);
  const middle = (k: number): Dot => {
    const share = (1 - bottom ** (k / rings)) / (1 - bottom);
    return [lean[0] * r * share * (0.5 + deepness * 0.5), lean[1] * r * share * (0.5 + deepness * 0.5)];
  };
  const stones = 15;
  pen.disc(withAlpha(pen.look.ink, 0.28), outer * 0.05, outer * 0.09, outer * 1.04);
  pen.ball(stone.rim, 0, 0, outer, undefined, 0, 0.02);
  const joint = (k: number, i: number) => ((i + (k % 2) * 0.5) / stones) * TAU + k * 0.13;
  const block = (k: number, i: number, inner: Dot, outerAt: Dot, r0: number, r1: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(...outerAt, r1, joint(k, i), joint(k, i + 1));
    ctx.arc(...inner, r0, joint(k, i + 1), joint(k, i), true);
    ctx.closePath();
    ctx.fill();
  };
  const rolled = rolls(tints, 48);
  for (let i = 0; i < stones; i++) block(0, i, [0, 0], [0, 0], r, outer, rolled[i] < 0.24 ? lerpColor(stone.rim, stone.moss, 0.6) : lerpColor(stone.rim, rolled[i] < 0.6 ? stone.wall : pen.look.pale, rolled[i] * 0.3));
  for (let i = 0; i < stones; i++) pen.line(stone.joint, 0.016, polar(r, joint(0, i)), polar(outer * 0.995, joint(0, i)));
  pen.stroke(stone.joint, 0.02, (c) => c.arc(0, 0, outer, 0, TAU));

  for (let k = 0; k < rings; k++) {
    const t = k / (rings - 1);
    const shade = lerpColor(lerpColor(stone.wall, stone.dark, Math.min(1, t * 1.9)), glow.light, Math.max(0, t - 0.55) * 1.15);
    const [here, next, r1, r0] = [middle(k), middle(k + 1), radius(k), radius(k + 1)];
    pen.disc(shade, ...here, r1);
    for (let i = 0; i < stones; i++) {
      const tint = rolled[(i * 5 + k * 11) % rolled.length];
      if (tint < 0.4) block(k + 1, i, next, here, r0, r1, lerpColor(shade, tint < 0.14 && t < 0.4 ? stone.moss : tint < 0.26 ? stone.wall : stone.dark, 0.3));
    }
    if (pen.pixel * r > 34) for (let i = 0; i < stones; i++) pen.line(withAlpha(stone.joint, 0.8), 0.011, polar(r0, joint(k + 1, i), ...next), polar(r1, joint(k + 1, i), ...here));
    pen.stroke(k ? withAlpha(stone.joint, 0.85) : stone.joint, k ? 0.012 : 0.02, (c) => c.arc(...here, r1, 0, TAU));
  }
  const [cx, cy] = middle(rings);
  const low = radius(rings);
  // Light climbs up the wall
  const shine = ctx.createRadialGradient(cx, cy, low * 0.7, cx, cy, r * 1.05);
  shine.addColorStop(0, withAlpha(glow.light, 0.62));
  shine.addColorStop(0.45, withAlpha(glow.light, 0.24));
  shine.addColorStop(1, withAlpha(glow.light, 0));
  pen.clip((c) => c.arc(0, 0, r, 0, TAU), () => pen.disc(shine, cx, cy, r * 1.05));
  const water = ctx.createRadialGradient(cx, cy, 0, cx, cy, low);
  water.addColorStop(0, lerpColor(glow.light, pen.look.pale, 0.75));
  water.addColorStop(0.6, lerpColor(glow.light, pen.look.pale, 0.3));
  water.addColorStop(1, glow.light);
  pen.ball(water, cx, cy, low, undefined, 0, 0.012);
  pen.clip((c) => c.arc(cx, cy, low, 0, TAU), () => {
    for (const [k, a] of [[0.92, 0.4], [0.8, 2.4], [0.86, 4.2]]) pen.arc(withAlpha(pen.look.pale, 0.9), 0.014, cx, cy, low * k, a, a + 1.1);
    pen.at(cx, cy, low, () => undefined);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(low, low);
    faces();
    ctx.restore();
    if (wish) pen.at(cx, cy, low * 0.74, (p) => wish(p, glow), 0, false, 0.05);
  });
  return { cx, cy, low };
}

/** One wish that rises: a coin, a star, a heart or a spark */
function mote(pen: Pen, x: number, y: number, size: number, kind: number, glow: Glow) {
  pen.disc(withAlpha(glow.light, 0.3), x, y, size * 2);
  pen.disc(withAlpha(glow.light, 0.35), x, y, size * 1.45);
  if (kind < 0.3) {
    pen.ball(glow.other, x, y, size, size * 0.86, 0, 0.01);
    pen.disc(glow.bright, x, y, size * 0.5, size * 0.42);
  } else if (kind < 0.62) pen.poly(glow.bright, starDots(size * 1.25, x, y, kind * 9), 0.01);
  else if (kind < 0.8) pen.form(glow.accent, (c) => {
    c.moveTo(x, y + size);
    c.bezierCurveTo(x - size * 2, y - size * 0.2, x - size * 0.9, y - size * 1.5, x, y - size * 0.4);
    c.bezierCurveTo(x + size * 0.9, y - size * 1.5, x + size * 2, y - size * 0.2, x, y + size);
  }, 0.01);
  else pen.ball(glow.bright, x, y, size * 0.7, undefined, 0, 0.008);
}

// scheme-mode: semantic — bg tints the grass, foregrounds for the glow, the moss and the clothes
export const wishingWellLights: PatternGenerator = {
  name: 'wishing-well-lights',
  displayName: 'Wishing Well Lights',
  description:
    'Mossy wells seen from above, ring under ring of stone down to a shining wish: paper boats, coins, a tiny town, a rocket. Children look in, frogs sing on the rim, and a bucket brings up a glowing fish.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wellSize = getParam(options, paramDefs, 'wellSize');
    const depth = getParam(options, paramDefs, 'depth');
    const wishes = getParam(options, paramDefs, 'wishes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 56);
    const [slideX, slideY, firstWish, firstGuest, firstHue, wishStep] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);
    const moteAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const across = 2.62;
    const down = across * 0.84;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const colors = look.brights;
    const green = single ? colors[1] : near(look, 125, 0.5);
    const grass = night ? toned(look, lerpColor(bg, green, 0.55), 0.17) : lerpColor(lerpColor(bg, pale, 0.2), green, single ? 0.16 : 0.34);
    const blade = night ? lerpColor(grass, pale, 0.2) : lerpColor(grass, green, 0.6);
    const leaf = toned(look, green, night ? 0.52 : 0.42);
    const grey = lerpColor(lerpColor(ink, pale, night ? 0.56 : 0.66), colors[0], single ? 0 : 0.08);
    const stone: Stone = { rim: grey, wall: lerpColor(ink, grey, 0.62), dark: lerpColor(ink, single ? pale : colors[0], single ? 0.02 : 0.06), joint: lerpColor(ink, grey, 0.12), moss: toned(look, green, 0.44) };
    const cloths = colors.map((color) => toned(look, color, night ? 0.62 : 0.46));
    const glowOf = (i: number): Glow => {
      const hue = [46, 176, 338, 205, 28, 96][wrap(i, 6)];
      const at = (h: number, level: number) => (single ? toned(look, colors[0], level) : near(look, h, level));
      return { light: at(hue, hue === 46 || single ? 0.8 : 0.66), bright: pale, accent: at(hue + 150, 0.46), other: at(hue + 250, 0.62), line: ink };
    };
    const stride = pick([1, 5, 7, 11], wishStep);

    pen.flat(grass, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const step = 0.36;
    for (let j = Math.floor((-halfY - offY) / step) - 1; j * step + offY < halfY + 0.3; j++) for (let i = Math.floor((-halfX - offX) / step) - 1; i * step + offX < halfX + 0.3; i++) {
      const [dx, dy, kind, tint] = rolls(grassAt(j, i), 4);
      const [x, y] = [offX + (i + dx) * step, offY + (j + dy) * step];
      if (kind < 0.5) for (const k of [-1, 0, 1]) pen.curve(blade, 0.018, [[x + k * 0.02, y], [x + k * 0.035, y - 0.05], [x + k * 0.065, y - 0.085]]);
      else if (kind < 0.72) for (let k = 0; k < 3; k++) pen.disc(blade, ...polar(0.032, (k / 3) * TAU - 0.5, x, y), 0.03);
      else if (kind < 0.88) {
        for (let k = 0; k < 5; k++) pen.disc(pick([pale, ...cloths], tint), ...polar(0.03, (k / 5) * TAU, x, y), 0.024);
        pen.disc(near(look, 46, 0.72), x, y, 0.018);
      } else pen.ball(lerpColor(grass, grey, 0.8), x, y, 0.05, 0.036, dx * 3, 0.01);
    }

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const [jx, jy, big, leanAt, turn, plant, plant2, spare] = rolls(cellAt(row, col), 8);
        const [x, y] = [shift + col * across + (jx - 0.5) * 0.2, offY + row * down + (jy - 0.5) * 0.16];
        const serial = col + row * 5;
        const r = 0.8 * wellSize * (0.86 + big * 0.22);
        const outer = r * 1.2;
        const glow = glowOf(serial + Math.floor(firstHue * 6));
        const guest = wrap(serial * 3 + Math.floor(firstGuest * 8), 8);
        const lean: Dot = guest === 1 ? [leanAt < 0.5 ? -0.34 : 0.34, 0.12] : polar(0.3, leanAt * TAU);
        const wear = ([0, 1] as const).map((k): Wear => {
          const own = wearOf(look, wearAt(row, col, k), grass, cloths);
          const hat = wrap(serial + k * 2, 4);
          return { ...own, hat: hat === 0 ? 'straw' : hat === 1 ? 'bobble' : 'none', style: own.style === 6 ? 7 : own.style, child: true };
        });
        // Angles of the gaps between three wells
        const spots = [Math.PI / 6 + 0.06, Math.PI / 2].map((a, k) => a + (k ? turn - 0.5 : plant - 0.5) * 0.24);
        const kids = [guest === 0 || guest === 4 || guest === 5 || guest === 7, guest === 0 || guest === 1 || guest === 3 || guest === 6];

        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * TAU + turn;
          const free = Math.min(...spots.map((spot) => Math.abs(Math.atan2(Math.sin(a - spot), Math.cos(a - spot)))));
          if ((i * 5 + serial) % 3 && free > 0.5) fern(pen, x + Math.cos(a) * outer * 0.95, y + Math.sin(a) * outer * 0.95, 0.4 + ((i * 7) % 5) * 0.04, a + (i % 2 ? 0.3 : -0.3), i % 2 ? 1 : -1, i % 3 ? leaf : light(look, leaf, 0.22));
        }
        pen.at(x, y, 1, (spot) => {
          const { cx, cy, low } = drawWell(spot, r, lean, depth, glow, stone, stoneAt(row, col), WISHES[wrap(serial * stride + Math.floor(firstWish * WISHES.length), WISHES.length)], () => {
            // The children see themselves
            spots.forEach((a, k) => {
              if (!kids[k]) return;
              const tint = (color: string) => lerpColor(color, glow.light, 0.24);
              const own = wear[k];
              const [fx, fy] = polar(0.77, a);
              spot.at(fx, fy, 0.19, () => undefined);
              ctx.save();
              ctx.translate(fx, fy);
              ctx.scale(0.2, 0.2);
              drawHead(new Pen(ctx, look, unit * 0.2 * r * 0.4, 0.1), { skin: tint(own.skin), hair: tint(own.hair), style: own.style, hat: 'none', hatColor: own.hatColor }, 0, k ? 'laugh' : 'smile');
              ctx.restore();
            });
          });
          // Wishes on their way up
          const floats = moteAt(row, col);
          for (let i = 0; i < 16; i++) {
            const [a, t, kind, there] = rolls(floats, 4);
            const reach = mix(low * 1.12, r * 0.92, t);
            const share = Math.min(1, (r - reach) / (r - low));
            if (there < wishes) mote(spot, cx * share + Math.cos(a * TAU) * reach, cy * share + Math.sin(a * TAU) * reach, 0.028 + t * 0.034, kind, glow);
          }
          // Moss and small ferns hang over the edge
          for (let i = 0; i < 6; i++) {
            const a = (i / 6) * TAU + plant2 * 5;
            if (i % 2 === 0) for (const k of [-1, 0, 1]) spot.ball(k ? stone.moss : light(look, stone.moss, 0.2), ...polar(r * (1.04 + (k ? 0.05 : 0)), a + k * 0.1), 0.075, undefined, 0, 0.01);
            else fern(spot, ...polar(r * 1.02, a), 0.24, a + Math.PI + (i > 2 ? 0.7 : -0.7), i > 2 ? 1 : -1, leaf);
          }
          const string = (from: Dot, to: Dot) => {
            spot.line(ink, 0.026, from, to);
            spot.line(lerpColor(near(look, 40, 0.8), pale, 0.4), 0.013, from, to);
          };
          if (guest === 1) {
            // A bucket brings up a fish that shines
            const [bx, by] = [cx < 0 ? r * 0.44 : -r * 0.44, r * 0.06];
            const wood = near(look, 28, 0.4);
            string([bx, -r * 0.55], [bx, by - 0.26]);
            spot.disc(withAlpha(glow.light, 0.35), bx, by, 0.36);
            spot.at(bx, by, 0.24, (bucket) => {
              bucket.form(wood, (c) => {
                c.moveTo(-1, 0);
                c.lineTo(-0.7, 1.15);
                c.quadraticCurveTo(0, 1.42, 0.7, 1.15);
                c.lineTo(1, 0);
                c.closePath();
              });
              for (const k of [-0.5, 0, 0.5]) bucket.line(deep(look, wood, 0.4), 0.05, [k, 0.3], [k * 0.72, 1.24]);
              for (const [a, w] of [[0.42, 0.9], [0.96, 0.76]]) bucket.curve(lerpColor(ink, pale, 0.6), 0.12, [[-w, a - 0.06], [0, a + 0.24], [w, a - 0.06]]);
              bucket.ball(deep(look, wood, 0.3), 0, 0, 1, 0.42);
              bucket.ball(lerpColor(glow.light, pale, 0.5), 0, 0.02, 0.84, 0.32, 0, 0.05);
              bucket.curve(ink, 0.07, [[-0.96, -0.04], [-0.6, -0.86], [0, -1.08], [0.6, -0.86], [0.96, -0.04]]);
              bucket.at(0.05, -0.32, 0.62, (fish) => {
                fish.disc(withAlpha(glow.light, 0.6), 0, 0, 1.25);
                fish.poly(glow.accent, [[0.5, 0], [1.15, -0.5], [1.05, 0.4]]);
                fish.blob(glow.accent, [[-0.8, 0.08], [-0.2, -0.46], [0.6, -0.06], [0.6, 0.12], [-0.2, 0.5]]);
                fish.curve(pale, 0.09, [[-0.1, -0.34], [0.04, 0], [-0.1, 0.34]]);
                fish.disc(ink, -0.44, -0.06, 0.09);
              }, -0.5);
            }, 0, false, 0.075);
            // The beam with its crank lies across
            const beam = outer * 1.04;
            spot.limb(wood, [[-beam, -r * 0.62], [0, -r * 0.6], [beam, -r * 0.62]], [0.058, 0.058, 0.058]);
            for (let i = 0; i < 6; i++) spot.line(i % 2 ? pale : near(look, 40, 0.7), 0.034, [bx - 0.12 + i * 0.045, -r * 0.6 - 0.066], [bx - 0.105 + i * 0.045, -r * 0.6 + 0.066]);
            spot.line(ink, 0.05, [beam, -r * 0.62], [beam + 0.1, -r * 0.62], [beam + 0.1, -r * 0.62 + 0.2]);
            spot.ball(cloths[0], beam + 0.1, -r * 0.62 + 0.22, 0.05);
          }
          if (guest === 2) {
            // The choir
            for (const [a, size, i] of [[-2.35, 0.16, 0], [-1.57, 0.19, 1], [-0.8, 0.16, 2]]) frog(spot, ...polar(r * 1.12, a), size * 1.12, true, i === 1 ? light(look, leaf, 0.24) : leaf);
            for (const [dx, dy, i] of [[-0.62, -1.5, 0], [-0.3, -1.72, 1], [0.34, -1.68, 2], [0.66, -1.46, 3]]) note(spot, dx * r * 1.05, dy * r, 0.09, cloths[i % cloths.length]);
          } else if (guest % 3 === 0 || guest === 7) frog(spot, ...polar(r * 1.12, -1.95), 0.16, guest !== 3, leaf);
          if (guest === 4) {
            // A mouse has a ladder of rope and takes a coin home
            const at = (t: number): Dot => [mix(-r * 0.74, cx - low * 0.5, t), mix(-r * 0.68, cy - low * 0.6, t)];
            const side = (t: number, s: number): Dot => [at(t)[0] + s * mix(0.075, 0.03, t) * 0.8, at(t)[1] - s * mix(0.075, 0.03, t) * 0.8];
            for (const s of [-1, 1]) string(side(-0.25, s), side(1, s));
            for (let i = 0; i < 7; i++) string(side(i / 7, -1), side(i / 7, 1));
            const fur = lerpColor(ink, pale, 0.62);
            spot.at(...at(0.34), 0.24, (mouse) => {
              mouse.curve(ink, 0.11, [[0.2, 0.6], [0.7, 1.0], [1.1, 0.7]]);
              mouse.ball(glow.other, 0.62, 0.06, 0.44);
              mouse.facet(ink, ...starDots(0.24, 0.62, 0.06));
              mouse.ball(fur, 0, 0.16, 0.46, 0.6, -0.5);
              for (const s of [-1, 1]) mouse.limb(fur, [[s * 0.3 - 0.05, -0.1], [s * 0.46 - 0.12, -0.36]], [0.12, 0.1]);
              for (const [ex, ey] of [[-0.62, -0.62], [0.12, -0.72]]) {
                mouse.ball(fur, ex, ey, 0.3);
                mouse.disc(lerpColor(fur, near(look, 8, 0.6), 0.5), ex, ey, 0.18);
              }
              mouse.blob(fur, [[-0.5, -0.36], [-0.24, -0.72], [0.06, -0.4], [-0.1, -0.12], [-0.36, -0.12]]);
              mouse.disc(ink, -0.24, -0.62, 0.075);
              for (const s of [-1, 1]) mouse.disc(ink, -0.22 + s * 0.13, -0.4, 0.05);
            }, 0, false, 0.09);
          }
          if (guest === 5) spot.at(...polar(r * 1.0, Math.PI / 2 + 0.05), 1, (p) => {
            for (const [dx, size] of [[-0.24, 0.72], [0.08, 0.95]]) p.at(dx, 0.02, size, (h) => hedgehog(h, near(look, 24, 0.34), lerpColor(near(look, 34, 0.7), pale, 0.4)), Math.PI / 2 + dx);
          });
          spots.forEach((a, k) => {
            if (!kids[k]) return;
            spot.at(...polar(r * 1.04, a), 0.92, (p) => lyingChild(p, wear[k], wear[k].style === 5 || wear[k].style === 1, guest === 3 && k ? (rod) => {
              // Goes fishing for a star
              const tip: Dot = [-r * 0.66, -0.16];
              rod.line(ink, 0.04, [0.02, -0.24], tip);
              rod.line(near(look, 30, 0.55), 0.022, [0.02, -0.24], tip);
            } : undefined), a, false, 0.02);
            if (guest === 3 && k) {
              const [tx, ty] = polar(1, a);
              const tip: Dot = [tx * r * 1.04 + 0.92 * (-r * 0.66 * tx + 0.16 * ty), ty * r * 1.04 + 0.92 * (-r * 0.66 * ty - 0.16 * tx)];
              const hook: Dot = [tip[0] * 0.9 + 0.02, tip[1] + r * 0.34];
              spot.line(pale, 0.014, tip, hook);
              spot.disc(withAlpha(glow.light, 0.4), hook[0], hook[1] + 0.09, 0.2);
              spot.poly(glow.bright, starDots(0.13, hook[0], hook[1] + 0.09), 0.014);
            }
          });
        });
        // Between three wells
        spots.forEach((a, k) => {
          if (kids[k] || (k === 1 && guest === 5)) return;
          const [gx, gy] = [x + Math.cos(a) * across * 0.575, y + Math.sin(a) * across * 0.55];
          const what = wrap(serial * 2 + k * 3 + Math.floor(spare * 3), 4);
          if (what < 2) pen.at(gx, gy, 1, (small) => {
            const own = glowOf(serial + k + 2);
            drawWell(small, 0.25, polar(0.2, leanAt * TAU + 2), Math.min(depth, 0.7), own, stone, stoneAt(row, col, k + 1), null, () => undefined);
            small.poly(own.bright, starDots(0.1, 0, 0.0), 0.012);
          });
          else if (what === 2) for (const [dx, dy, size, i] of [[-0.16, 0.06, 0.24, 0], [0.12, 0.0, 0.32, 1], [0.02, 0.18, 0.18, 2]]) mushroom(pen, gx + dx, gy + dy, size, cloths[i % cloths.length]);
          else for (let i = 0; i < 5; i++) fern(pen, gx, gy + 0.08, 0.34 + (i % 2) * 0.06, -Math.PI / 2 + (i - 2) * 0.56, i < 2 ? -1 : 1, i % 2 ? leaf : light(look, leaf, 0.22));
        });
      }
    }
    ctx.restore();
  },
};
