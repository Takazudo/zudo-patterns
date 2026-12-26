import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bedSize', label: 'Bed Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dreamWaves', label: 'Dream Waves', min: 2, max: 8, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'sleepers', label: 'Sleepers', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

// ── Tools ─────────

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

/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}

type Thing = (pen: Pen, a: string, b: string) => void;
const heartThing: Thing = (pen, a) => pen.form(a, (c) => {
  c.moveTo(0, 0.8);
  c.bezierCurveTo(-1.35, -0.08, -0.8, -1.02, 0, -0.38);
  c.bezierCurveTo(0.8, -1.02, 1.35, -0.08, 0, 0.8);
}, 0.08);

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

// ── This pattern ─────────

/** A picture made from one line that comes in at (-1, 0.5) and goes out at (1, 0.5) */
interface Dream {
  line: readonly Dot[];
  sharp?: boolean;
  more: (pen: Pen, line: string, fill: string) => void;
}

const woolly: Dot[] = Array.from({ length: 21 }, (_, k): Dot => {
  const angle = Math.PI * (1.08 + (k / 20) * 1.02);
  return polar(k % 2 ? 1.2 : 0.96, angle, 0, 0).map((v, n) => (n ? v * 0.58 + 0.1 : v * 0.66)) as unknown as Dot;
});

const DREAMS: readonly Dream[] = [
  // A sheep
  { line: [[-1, 0.5], [-0.66, 0.5], ...woolly, [0.62, 0.5], [1, 0.5]], more: (pen, line, fill) => {
    for (const x of [-0.36, -0.14, 0.14, 0.36]) pen.line(line, 0.12, [x, 0.5], [x, 0.84]);
    pen.ball(line, 0.74, -0.22, 0.24, 0.19, 0.4, 0);
    pen.limb(line, [[0.6, -0.32], [0.46, -0.24]], [0.06, 0.08], 0);
    pen.disc(fill, 0.8, -0.25, 0.05);
  } },
  // A whale
  { line: [[-1, 0.5], [-0.8, 0.45], [-0.78, -0.05], [-0.4, -0.36], [0.1, -0.24], [0.5, 0.12], [0.7, -0.1], [0.56, -0.46], [0.78, -0.36], [0.96, -0.52], [0.92, 0], [0.7, 0.42], [1, 0.5]], more: (pen, line) => {
    pen.disc(line, -0.5, 0.04, 0.07);
    pen.arc(line, 0.08, -0.62, 0.16, 0.16, 0.2, 1.8);
    for (const s of [-1, 1]) pen.curve(line, 0.08, [[-0.3, -0.5], [-0.3, -0.74], [-0.3 + s * 0.22, -0.8], [-0.3 + s * 0.26, -0.62]]);
  } },
  // A house with smoke
  { sharp: true, line: [[-1, 0.5], [-0.5, 0.5], [-0.5, -0.14], [-0.68, -0.14], [0, -0.78], [0.24, -0.56], [0.24, -0.76], [0.42, -0.76], [0.42, -0.38], [0.68, -0.14], [0.5, -0.14], [0.5, 0.5], [1, 0.5]], more: (pen, line) => {
    pen.flat(line, -0.14, 0.08, 0.28, 0.42, [0.14, 0.14, 0, 0]);
    pen.curve(line, 0.07, [[0.36, -0.88], [0.48, -1], [0.4, -1.08], [0.54, -1.2]]);
  } },
  // A cat
  { line: [[-1, 0.5], [-0.6, 0.46], [-0.6, -0.1], [-0.52, -0.72], [-0.2, -0.42], [0.2, -0.42], [0.52, -0.72], [0.6, -0.1], [0.6, 0.46], [1, 0.5]], more: (pen, line) => {
    for (const s of [-1, 1]) {
      pen.arc(line, 0.08, s * 0.26, 0, 0.1, Math.PI, TAU);
      for (const k of [0, 1]) pen.line(line, 0.05, [s * 0.36, 0.2 + k * 0.1], [s * 0.76, 0.14 + k * 0.2]);
    }
    pen.facet(line, [-0.08, 0.14], [0.08, 0.14], [0, 0.23]);
  } },
  // A ship
  { line: [[-1, 0.5], [-0.62, 0.46], [-0.82, 0.12], [-0.3, 0.14], [0.3, 0.14], [0.82, 0.12], [0.62, 0.46], [1, 0.5]], more: (pen, line, fill) => {
    pen.line(line, 0.08, [0, 0.12], [0, -0.92]);
    pen.poly(fill, [[0.08, -0.86], [0.08, -0.04], [0.62, -0.04]], 0);
    for (const [a, b] of [[[0.08, -0.86], [0.62, -0.04]], [[0.62, -0.04], [0.08, -0.04]], [[-0.08, -0.7], [-0.46, -0.04]], [[-0.46, -0.04], [-0.08, -0.04]]] as const) pen.line(line, 0.09, a, b);
  } },
  // Mountains and the moon
  { sharp: true, line: [[-1, 0.5], [-0.42, -0.5], [-0.14, -0.04], [0.16, -0.72], [0.76, 0.5], [1, 0.5]], more: (pen, line, fill) => {
    for (const [x, y] of [[-0.42, -0.5], [0.16, -0.72]]) pen.line(line, 0.08, [x - 0.13, y + 0.26], [x - 0.02, y + 0.18], [x + 0.06, y + 0.28], [x + 0.14, y + 0.24]);
    pen.form(fill, (c) => {
      c.arc(0.74, -0.62, 0.2, 0.6, 4.6);
      c.quadraticCurveTo(0.66, -0.5, 0.74 + Math.cos(0.6) * 0.2, -0.62 + Math.sin(0.6) * 0.2);
      c.closePath();
    }, 0.06);
  } },
  // A rabbit
  { line: [[-1, 0.5], [-0.42, 0.48], [-0.5, 0.1], [-0.3, -0.18], [-0.44, -0.86], [-0.24, -0.98], [-0.08, -0.3], [0.08, -0.3], [0.24, -0.98], [0.44, -0.86], [0.3, -0.18], [0.5, 0.1], [0.42, 0.48], [1, 0.5]], more: (pen, line) => {
    for (const s of [-1, 1]) pen.disc(line, s * 0.18, 0.04, 0.06, 0.08);
    pen.arc(line, 0.07, 0, 0.18, 0.1, 0.2, Math.PI - 0.2);
  } },
  // A flower
  { line: [[-1, 0.5], [-0.08, 0.5], [0, 0.1], [-0.12, -0.06], [-0.44, 0], [-0.4, -0.34], [-0.58, -0.6], [-0.24, -0.66], [0, -0.96], [0.24, -0.66], [0.58, -0.6], [0.4, -0.34], [0.44, 0], [0.12, -0.06], [0.02, 0.1], [0.1, 0.5], [1, 0.5]], more: (pen, line, fill) => {
    pen.ball(fill, 0, -0.44, 0.16, 0.16, 0, 0.07);
    pen.limb(line, [[0.04, 0.4], [0.34, 0.2]], [0.04, 0.09], 0);
  } },
  // A teapot
  { line: [[-1, 0.5], [-0.44, 0.48], [-0.5, 0.1], [-0.8, -0.2], [-0.9, -0.36], [-0.62, -0.34], [-0.4, -0.16], [-0.14, -0.44], [0, -0.66], [0.14, -0.44], [0.44, -0.2], [0.8, -0.3], [0.8, 0.12], [0.48, 0.24], [0.42, 0.48], [1, 0.5]], more: (pen, line) => {
    pen.line(line, 0.07, [-0.34, -0.2], [0.36, -0.2]);
    pen.at(0, 0.14, 0.2, (p) => heartThing(p, line, line), 0, false, 0);
  } },
  // A fish
  { line: [[-1, 0.5], [-0.72, 0.42], [-0.84, -0.04], [-0.7, -0.4], [-0.4, -0.04], [0.1, -0.36], [0.6, -0.18], [0.82, 0.06], [0.5, 0.4], [1, 0.5]], more: (pen, line) => {
    pen.disc(line, 0.5, 0, 0.07);
    for (const x of [-0.12, 0.12]) pen.arc(line, 0.07, x - 0.08, 0.08, 0.18, -1, 1);
  } },
  // A snail
  { line: [[-1, 0.5], [-0.6, 0.48], [-0.52, 0], [-0.3, -0.5], [0.1, -0.54], [0.34, -0.2], [0.36, 0.2], [0.6, 0.1], [0.56, -0.24], [0.82, -0.3], [0.9, 0.1], [0.76, 0.48], [1, 0.5]], more: (pen, line) => {
    pen.curve(line, 0.09, [[0.1, 0.3], [-0.26, 0.24], [-0.32, -0.12], [-0.02, -0.28], [0.12, -0.02], [-0.08, 0.06]]);
    for (const x of [0.62, 0.78]) pen.line(line, 0.06, [x, -0.28], [x + 0.03, -0.56]);
  } },
  // A crown, for the best result
  { sharp: true, line: [[-1, 0.5], [-0.58, 0.5], [-0.7, -0.46], [-0.32, -0.02], [0, -0.72], [0.32, -0.02], [0.7, -0.46], [0.58, 0.5], [1, 0.5]], more: (pen, line, fill) => {
    for (const [x, y] of [[-0.7, -0.56], [0, -0.84], [0.7, -0.56]]) pen.ball(fill, x, y, 0.1, 0.1, 0, 0.06);
    pen.line(line, 0.08, [-0.54, 0.26], [0.54, 0.26]);
  } },
];

const PATIENTS: readonly (Kind | null)[] = [null, 'bear', 'cat', null, 'rabbit', 'pig', null, 'dog', 'fox', null, 'sheep', 'penguin', null, 'koala'];
// scheme-mode: semantic
export const sleepWaveLaboratory: PatternGenerator = {
  name: 'sleep-wave-laboratory',
  displayName: 'Sleep Wave Laboratory',
  description:
    'The laboratory measures dreams: one line has drawn a sheep, the bear is too much for the paper, somebody is awake and pretends, and the researcher has fallen asleep and gives the best result of the night.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bedSize = getParam(options, paramDefs, 'bedSize');
    const dreamWaves = getParam(options, paramDefs, 'dreamWaves');
    const sleepers = getParam(options, paramDefs, 'sleepers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 70);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.022);
    const place = forkPlaces(rand);
    const dreams = deckOf(rand, DREAMS.length);
    const guests = deckOf(rand, PATIENTS.length);
    const [shiftX, shiftY, hue] = rolls(forkRand(rand), 3);

    const cloths = turned(dyes(look, 0.48), hue * 8);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const wall = single ? lerpColor(ink, pale, 0.16) : lerpColor(lerpColor(ink, '#000000', 0.1), near(look, 225, 0.3), 0.6);
    const floor = lerpColor(wall, ink, 0.5);
    const paper = single ? pale : lerpColor(white, near(look, 46, 0.8), 0.22);
    const grid = lerpColor(paper, single ? ink : near(look, 200, 0.6), 0.2);
    const gold = single ? lerpColor(ink, pale, 0.8) : near(look, 46, 0.78);
    const steel = lerpColor(ink, pale, 0.68);
    const wood = single ? lerpColor(ink, pale, 0.5) : near(look, 28, 0.46);

    const [cell, row] = [2.12, 1.96];
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(wall, -hx, -hy, hx * 2, hy * 2);
    const over: (() => void)[] = [];
    for (const j of span(-hy, hy + 1.8, row, sy)) {
      const y = sy + j * row;
      const shift = sx + wrap(j, 2) * cell * 0.5;
      const cols = span(-hx, hx, cell, shift, 2);
      pen.flat(floor, -hx, y - 0.1, hx * 2, 0.36);
      for (const i of span(-hx, hx, cell / 4, shift)) pen.flat(lerpColor(floor, pale, 0.08), shift + (i * cell) / 4, y - 0.1, 0.02, 0.36);
      // Light of the bedside lamps
      for (const i of cols) for (const k of [0, 1, 2]) pen.disc(withAlpha(gold, 0.09), shift + (i + 0.5) * cell, y - 0.6, 0.72 - k * 0.18, 0.56 - k * 0.14);
      // The paper hangs in a long band over the beds
      const [top, low] = [y - 1.66, y - 0.94];
      pen.box(paper, -hx - 1, top, hx * 2 + 2, low - top);
      for (const i of span(-hx, hx, 0.18, shift)) pen.flat(grid, shift + i * 0.18, top + 0.02, 0.01, low - top - 0.04);
      for (let k = 1; k < 4; k++) pen.flat(grid, -hx, top + k * 0.18, hx * 2, 0.01);
      for (const i of span(-hx, hx, 0.09, shift)) for (const e of [top + 0.045, low - 0.045]) if (pen.pixel * 0.02 > 0.8) pen.disc(lerpColor(paper, ink, 0.55), shift + i * 0.09 + 0.045, e, 0.014);
      for (const i of cols) {
        const x = shift + i * cell;
        if (!see(x, y - 0.8, 2)) continue;
        const own = rolls(place(i, j), 10);
        const guest = PATIENTS[dealt(guests, i + j * 5)];
        const researcher = wrap(i * 2 + j * 3, 7) === 3;
        const awake = !researcher && own[0] < 0.16 && guest !== 'bear';
        const bear = guest === 'bear' && !researcher;
        const here = own[1] < sleepers;
        const base = mix(top, low, 0.66);
        const tone = cloths[wrap(i + j * 2, cloths.length)];
        const stroke = distinct(paper, [tone, cloths[wrap(i + j * 2 + 1, cloths.length)], ink], 105);
        // From the middle of the last picture to the middle of this one
        const dream = DREAMS[researcher ? DREAMS.length - 1 : dealt(dreams, i + j * 5 + 2)];
        const size = 0.4;
        const to = x + cell / 2 - size;
        const strong = bear ? 0.58 : awake ? 0.06 : 0.17 + own[2] * 0.06;
        const steps = dreamWaves * 24;
        const wave = (): Dot[] => Array.from({ length: steps + 1 }, (_, k): Dot => {
          const u = k / steps;
          const swell = Math.sin(u * Math.PI) ** 0.6;
          const beat = Math.sin(u * TAU * dreamWaves);
          const nervous = awake ? (wrap(k * 7, 5) - 2) * 0.03 : 0;
          return [mix(x - cell / 2 + size, to, u), base + 0.02 - (beat * (beat < 0 ? Math.min(strong, 0.25) : strong) + nervous) * swell];
        });
        const draw = (color: string, width: number) => pen.line(color, width, ...wave());
        if (bear) over.push(() => {
          draw(wall, 0.13);
          draw(stroke, 0.075);
        });
        else draw(stroke, 0.06);
        pen.at(x + cell / 2, base - size * 0.5 + 0.02, size, (p) => {
          const fill = distinct(stroke, [light(look, lerpColor(tone, gold, 0.4), 0.55), paper], 50);
          p.form(fill, (c) => {
            if (dream.sharp) for (const q of dream.line) c.lineTo(...q);
            else traceSmooth(c, dream.line, false);
          }, 0);
          if (dream.sharp) p.line(stroke, 0.15, ...dream.line);
          else p.curve(stroke, 0.15, dream.line);
          dream.more(p, stroke, fill);
        });
        // The machine between two beds, with a lamp
        pen.at(x + cell / 2, y, 1, (p) => {
          p.box(wood, -0.26, -0.3, 0.52, 0.3, 0.02);
          p.box(steel, -0.24, -0.74, 0.48, 0.45, 0.05);
          p.box(floor, -0.19, -0.69, 0.38, 0.17, 0.03, 0.012);
          p.line(gold, 0.022, ...Array.from({ length: 9 }, (_, k): Dot => [-0.16 + k * 0.04, -0.605 - [0, 0.02, -0.03, 0.05, -0.05, 0.03, -0.01, 0.02, 0][k]]));
          for (const s of [-1, 0, 1]) {
            p.ball(white, s * 0.14, -0.41, 0.055, undefined, 0, 0.014);
            p.line(ink, 0.016, [s * 0.14, -0.41], polar(0.045, -Math.PI / 2 + s * 0.8 + own[3], s * 0.14, -0.41));
          }
          p.poly(gold, [[-0.1, -0.88], [0.1, -0.88], [0.06, -0.76], [-0.06, -0.76]]);
        });
        // The bed
        pen.disc(withAlpha(ink, 0.35), x, y + 0.03, 0.8, 0.06);
        const cover = distinct(wall, [cloths[wrap(i + j * 2 + 2, cloths.length)], tone, pale], 60);
        pen.at(x, y + 0.04, bedSize, (p) => {
          for (const s of [-0.72, 0.68]) p.box(wood, s - 0.05, -0.2, 0.1, 0.22, 0.03);
          p.box(wood, -0.8, -0.72, 0.13, 0.6, [0.06, 0.06, 0, 0]);
          p.box(wood, 0.66, -0.46, 0.11, 0.34, [0.05, 0.05, 0, 0]);
          p.box(white, -0.68, -0.36, 1.35, 0.2, 0.05);
          p.box(wood, -0.74, -0.2, 1.46, 0.1, 0.02);
          p.blob(white, [[-0.68, -0.38], [-0.66, -0.56], [-0.42, -0.58], [-0.18, -0.5], [-0.2, -0.36]]);
          if (!here) {
            // Nobody at home; the slippers are gone as well
            p.box(cover, -0.2, -0.42, 0.88, 0.27, 0.05);
            return;
          }
          const stream = place(i, j, 1);
          const cap = distinct(cover, [cloths[wrap(i + j, cloths.length)], gold, white], 60);
          const mood: Mood = awake ? 'puff' : own[4] < 0.3 ? 'open' : 'sleep';
          const at: Dot = [-0.4, -0.62];
          const big = bear ? 1.25 : 1;
          // Cables run from the cap to the machine
          for (let k = 0; k < 3; k++) {
            const color = [cloths[wrap(i + k, cloths.length)], gold, cloths[wrap(i + k + 2, cloths.length)]][k];
            p.curve(distinct(wall, [color, pale], 60), 0.026, [[-0.44 + k * 0.05, -0.84], [-0.2 + k * 0.06, -0.92 + k * 0.03], [0.3, -0.78 + k * 0.07], [cell / 2 - 0.24, -0.6 + k * 0.08]]);
          }
          const mound: Dot[] = bear ? [[-0.24, -0.2], [-0.22, -0.52], [0.1, -0.72], [0.42, -0.62], [0.62, -0.62], [0.72, -0.44], [0.72, -0.18]] : [[-0.24, -0.2], [-0.22, -0.5], [0.06, -0.6], [0.36, -0.48], [0.58, -0.56], [0.7, -0.4], [0.71, -0.18]];
          let skin = wood;
          p.at(...at, 0.19 * big, (h) => {
            if (guest && !researcher) {
              const coat = coatOf(look, guest, white);
              skin = coat.base;
              beastHead(h, coat, mood, 0.15);
            } else {
              const wear = wearOf(look, stream, white, cloths);
              skin = wear.skin;
              drawHead(h, { ...wear, hat: 'none' }, 0, mood);
              if (researcher) spectacles(h, cloths[0]);
            }
            // The cap with its three lamps
            h.form(cap, (c) => {
              c.arc(0, -0.3, 0.92, Math.PI * 1.02, Math.PI * 1.98);
              c.closePath();
            }, 0.1);
            for (const s of [-0.5, 0, 0.5]) h.ball(gold, s, -0.98 + Math.abs(s) * 0.3, 0.13, 0.13, 0, 0.06);
          }, -0.22, false, 0.022);
          const trace = (c: Ctx) => traceSmooth(c, mound);
          p.form(researcher ? white : cover, trace);
          p.clip(trace, () => {
            const mark = distinct(cover, [light(look, cover, 0.4), ink], 30);
            if (researcher) {
              for (const x0 of [0.08, 0.3]) p.disc(steel, x0, -0.34, 0.022);
              p.line(steel, 0.018, [-0.1, -0.3], [0.7, -0.26]);
            } else ornament(p, [0, 1, 2, 5, 7, 6][Math.floor(own[5] * 6)], mark, mark, [-0.3, -0.75, 0.75, -0.15], 0.17);
          });
          p.limb(researcher ? white : distinct(cover, [cap, white], 50), [[-0.25, -0.44], [-0.14, -0.36], [0.02, -0.4]], [0.06, 0.055, 0.045]);
          p.ball(skin, 0.07, -0.42, 0.062, 0.055);
          if (researcher) p.at(0.32, -0.62, 1, (q) => {
            q.box(wood, -0.13, -0.09, 0.26, 0.2, 0.02);
            q.box(paper, -0.1, -0.06, 0.2, 0.15, 0.01, 0);
            q.line(cloths[1], 0.02, [-0.08, 0.02], [-0.03, -0.03], [0.02, 0.05], [0.08, -0.02]);
          }, -0.1);
          if (awake) for (const s of [-1, 1]) p.line(pale, 0.02, [-0.4 + s * 0.27, -0.72], [-0.4 + s * 0.34, -0.76]);
        });
      }
    }
    for (const draw of over) draw();
    ctx.restore();
  },
};
