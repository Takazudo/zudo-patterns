import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wingDesigns', label: 'Wing Designs', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'hatchTurns', label: 'Hatch Turns', min: 1, max: 3, step: 1, defaultValue: 2 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

// ── Scene ─────────

/** Named tones made from the palette. With a single colour they differ by brightness only. */
function tonesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, alone: number) => (single ? by(alone) : near(look, hue, level));
  return {
    by,
    tone,
    line: lerpColor(ink, near(look, 20, 0.2), 0.3),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    cream: lerpColor(pale, tone(40, 0.86, 0.9), 0.4),
    red: tone(6, 0.46, 0.42),
    gold: tone(44, 0.68, 0.8),
    blue: tone(212, 0.36, 0.26),
    sky: tone(200, 0.68, 0.72),
    green: tone(156, 0.44, 0.5),
    violet: tone(300, 0.42, 0.36),
    orange: tone(20, 0.6, 0.64),
    brown: tone(22, 0.32, 0.3),
    grey: lerpColor(ink, pale, 0.55),
  };
}

/** Moves the origin to the middle of the picture. The pattern restores the canvas at the end. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim: number) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Ornament ─────────

type Box = readonly [x0: number, y0: number, x1: number, y1: number];

// ── Hatching ─────────

/**
 * Thick bent strokes with thin ends, side by side over a box and turned as one.
 * Strokes closer than three pixels would only flicker, so they become a flat tone there.
 */
function hatch(pen: Pen, color: string, [x0, y0, x1, y1]: Box, step: number, turn: number, bend: number, weight: number) {
  const { ctx, pixel } = pen;
  if (step * pixel < 3) {
    pen.flat(withAlpha(color, weight * 0.72), x0, y0, x1 - x0, y1 - y0);
    return;
  }
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const far = Math.hypot(x1 - x0, y1 - y0) / 2 + Math.abs(bend);
  const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
  const count = Math.ceil(far / step);
  ctx.beginPath();
  for (let i = -count; i <= count; i++) {
    const [px, py] = [cx - dy * i * step, cy + dx * i * step];
    const half = step * weight;
    ctx.moveTo(px - dx * far, py - dy * far);
    ctx.quadraticCurveTo(px - dy * (bend + half), py + dx * (bend + half), px + dx * far, py + dy * far);
    ctx.quadraticCurveTo(px - dy * (bend - half), py + dx * (bend - half), px - dx * far, py - dy * far);
  }
  ctx.fillStyle = color;
  ctx.fill();
}

// ── Wings ─────────

interface Wing {
  base: string;
  /** The line, and the second ink */
  a: string;
  b: string;
  pale: string;
  design: number;
}
const CLOAK: readonly Dot[] = [[0.015, -0.78], [0.12, -0.755], [0.24, -0.58], [0.34, -0.3], [0.385, -0.1], [0.3, -0.045], [0.21, -0.085], [0.13, -0.02], [0.05, -0.05], [0.03, -0.4]];
const FLYING: readonly Dot[] = [[0, -0.06], [0.2, -0.3], [0.5, -0.36], [0.62, -0.26], [0.5, -0.02], [0.42, 0.06], [0.4, 0.26], [0.22, 0.34], [0.05, 0.14]];

function eyeSpot(pen: Pen, { a, b, pale }: Wing, x: number, y: number, r: number) {
  pen.disc(a, x, y, r);
  pen.disc(pale, x, y, r * 0.8);
  pen.disc(b, x, y, r * 0.62);
  pen.disc(a, x, y, r * 0.34);
  pen.disc(pale, x - r * 0.1, y - r * 0.12, r * 0.1);
}
/** The markings of the right wing of a cloak */
function markings(pen: Pen, wing: Wing) {
  const { a, b, pale, design } = wing;
  const hem = (color: string, width: number, up: number) => pen.curve(color, width, [[0, -0.12 - up], [0.13, -0.1 - up], [0.22, -0.17 - up], [0.31, -0.13 - up], [0.42, -0.2 - up]]);
  if (design === 0) {
    hem(b, 0.06, 0);
    hem(a, 0.016, 0.05);
    eyeSpot(pen, wing, 0.18, -0.38, 0.095);
  } else if (design === 1) {
    for (const [i, up] of [0, 0.15, 0.3].entries()) hem(i % 2 ? a : b, 0.055, up);
    eyeSpot(pen, wing, 0.12, -0.6, 0.045);
  } else if (design === 2) {
    pen.blob(a, [[-0.02, -0.82], [0.2, -0.8], [0.26, -0.5], [0.13, -0.44], [0, -0.5]], 0);
    for (let i = 0; i < 5; i++) {
      pen.disc(a, 0.06 + i * 0.07, -0.16 - i * 0.012, 0.034);
      pen.disc(b, 0.06 + i * 0.07, -0.16 - i * 0.012, 0.02);
      pen.disc(b, 0.05 + i * 0.055, -0.3 - i * 0.012, 0.02);
    }
    pen.disc(pale, 0.12, -0.6, 0.036);
  } else if (design === 3) {
    for (const [i, up] of [0.02, 0.13, 0.24, 0.35].entries()) pen.line(i % 2 ? b : a, 0.042, ...Array.from({ length: 8 }, (_, k): Dot => [k * 0.06, -0.1 - up - (k % 2) * 0.06]));
  } else if (design === 4) {
    for (const [x, y, r] of [[0.13, -0.56, 0.06], [0.2, -0.36, 0.085], [0.24, -0.15, 0.06], [0.08, -0.2, 0.05]]) {
      pen.disc(a, x, y, r);
      pen.disc(b, x + r * 0.32, y - r * 0.2, r * 0.72);
    }
  } else if (design === 5) {
    for (const [x, y] of [[0.36, -0.2], [0.29, -0.1], [0.2, -0.12], [0.12, -0.08]] as const) {
      pen.curve(a, 0.02, [[0.07, -0.72], [x * 0.7, y - 0.24], [x, y]]);
      pen.disc(b, x, y, 0.036);
    }
    eyeSpot(pen, wing, 0.2, -0.46, 0.055);
  } else if (design === 6) {
    pen.blob(a, [[-0.02, -0.5], [0.16, -0.6], [0.36, -0.36], [0.44, -0.1], [0.3, 0.02], [-0.02, 0]], 0);
    pen.blob(pale, [[0.06, -0.42], [0.15, -0.47], [0.2, -0.36], [0.1, -0.3]], 0);
    eyeSpot(pen, wing, 0.22, -0.2, 0.07);
  } else {
    for (const [x, y, w] of [[0.1, -0.64, 0.05], [0.16, -0.48, 0.065], [0.2, -0.32, 0.075], [0.24, -0.16, 0.07]]) pen.limb(a, [[x - 0.14, y + 0.03], [x, y], [x + 0.14, y + 0.05]], [w * 0.2, w * 0.6, w * 0.3], 0);
    for (const y of [-0.56, -0.4, -0.24]) pen.disc(b, 0.09 + (y + 0.56) * 0.2, y, 0.026);
  }
}

function halfCloak(pen: Pen, wing: Wing, step: number, turns: number) {
  const shape = (c: Ctx) => {
    c.moveTo(...CLOAK[0]);
    traceSmooth(c, CLOAK);
  };
  const all: Box = [-0.02, -0.82, 0.42, 0.02];
  pen.form(wing.base, shape, undefined, wing.a);
  pen.clip(shape, () => {
    hatch(pen, wing.a, all, step, 1.16, -0.16, 0.2);
    markings(pen, wing);
    if (turns > 1) pen.clip((c) => {
      c.moveTo(0.1, -0.8);
      c.quadraticCurveTo(0.2, -0.4, 0.28, 0.02);
      c.lineTo(0.5, 0.02);
      c.lineTo(0.5, -0.8);
      c.closePath();
    }, () => hatch(pen, wing.a, all, step, 0.3, 0.12, 0.22));
    if (turns > 2) pen.clip((c) => c.rect(-0.02, -0.26, 0.5, 0.3), () => hatch(pen, wing.a, all, step, 2.4, 0.12, 0.18));
  });
}

/** A moth in the air, about 1.2 units wide */
function flyingMoth(pen: Pen, wing: Wing, step: number, face: string | null) {
  for (const s of [-1, 1]) pen.at(0, 0, 1, (p) => {
    p.form(wing.base, (c) => traceSmooth(c, FLYING), undefined, wing.a);
    p.clip((c) => traceSmooth(c, FLYING), () => {
      hatch(p, wing.a, [0, -0.4, 0.65, 0.36], step, -0.4, 0.14, 0.22);
      p.curve(wing.b, 0.07, [[0.36, -0.36], [0.45, -0.14], [0.3, 0.02], [0.3, 0.36]]);
      eyeSpot(p, wing, 0.26, -0.15, 0.085);
    });
  }, 0, s < 0);
  for (const s of [-1, 1]) pen.curve(wing.a, 0.022, [[s * 0.03, -0.2], [s * 0.08, -0.36], [s * 0.18, -0.42]]);
  pen.ball(face ?? wing.a, 0, 0.04, 0.05, 0.2);
  pen.ball(face ?? wing.a, 0, -0.18, 0.07);
  if (face) for (const s of [-1, 1]) pen.disc(wing.a, s * 0.026, -0.19, 0.014);
}

// scheme-mode: semantic — bg tones the paper, the dark end and one of the foregrounds are the two inks
export const etchingMothLadies: PatternGenerator = {
  name: 'etching-moth-ladies',
  displayName: 'Etching Moth Ladies',
  description:
    'The ladies in the etching wear living moths for coats. One coat has gone to the lamp, a hat flutters at the general, the acid has bitten a hole, and a butterfly looks through it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const designs = Math.round(getParam(options, paramDefs, 'wingDesigns'));
    const turns = Math.round(getParam(options, paramDefs, 'hatchTurns'));

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.39, 100);
    const [slideX, slideY, firstStory, firstWing, firstInk] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.012);
    const [across, down] = [0.7, 1.34];
    const [offX, offY] = [slideX * across, slideY * down];
    const [x0, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
    const step = 0.034;

    const pale = lerpColor(white, cream, 0.4);
    const paper = night ? lerpColor(bg, t.tone(34, 0.4, 0.5), 0.34) : lerpColor(lerpColor(t.tone(38, 0.78, 0.82), bg, 0.4), pale, 0.34);
    // By night the lines are scratched out of the dark
    const black = night ? lerpColor(ink, bg, 0.3) : lerpColor(ink, t.tone(20, 0.2, 0.1), 0.35);
    const scratch = night ? lerpColor(paper, pale, 0.5) : lerpColor(paper, black, 0.62);
    const second = single ? by(0.46) : firstInk < 0.34 ? t.tone(6, 0.46, 0.46) : firstInk < 0.67 ? t.tone(190, 0.42, 0.46) : t.tone(345, 0.46, 0.46);
    const tint = lerpColor(second, pale, 0.55);
    const skin = pale;

    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    const wallTone = lerpColor(paper, scratch, 0.5);
    ctx.fillStyle = paper;
    ctx.fillRect(x0, -halfY - 0.1, wide, halfY * 2 + 0.2);
    for (let row = firstRow; row * down + offY - 0.2 < halfY; row++) {
      const top = row * down + offY;
      const floor = top + down - 0.16;
      // Long bent strokes on the wall, closer near the ceiling
      const bays = Math.ceil(halfX / 1.4) + 2;
      for (let i = -bays; i <= bays; i++) {
        const x = i * 1.4 + wrap(offX, 1.4) + wrap(row, 2) * 0.7;
        for (let k = 0; k < 9; k++) {
          const y = top + 0.07 + k * 0.062;
          const half = 0.62 - k * 0.055;
          pen.form(wallTone, (c) => {
            c.moveTo(x - half, y);
            c.quadraticCurveTo(x, y + 0.05 + 0.011, x + half, y);
            c.quadraticCurveTo(x, y + 0.05 - 0.011, x - half, y);
          }, 0);
        }
      }
      const ground = lerpColor(paper, scratch, 0.3);
      pen.flat(ground, x0, floor - 0.06, wide, down - (floor - 0.06 - top));
      pen.clip((c) => c.rect(x0, floor - 0.06, wide, 0.22), () => hatch(pen, wallTone, [x0, floor - 0.06, x0 + wide, floor + 0.16], 0.05, 0, 0, 0.3));
      pen.line(scratch, 0.018, [x0, floor - 0.06], [x0 + wide, floor - 0.06]);
      pen.line(night ? pale : black, 0.024, [x0, top], [x0 + wide, top]);
    }

    const HIGH = [0, 0.09, 0.18, 0, 0, 0.09, 0.18, 0.27, 0.12];
    for (let row = firstRow; row * down + offY - 0.2 < halfY; row++) {
      const top = row * down + offY;
      const floor = top + down - 0.16;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const first = Math.floor((-halfX - shift) / across) - 1;
      const last = Math.ceil((halfX - shift) / across) + 1;
      const storyOf = (col: number) => wrap(col + row * 3 + Math.floor(firstStory * 9), 9);
      // ── Stairs ─────────
      for (let col = first; col <= last; col++) {
        const high = HIGH[storyOf(col)];
        if (high === 0) continue;
        const x = col * across + shift;
        const box: Box = [x - across / 2, floor - high, x + across / 2, floor + 0.05];
        pen.box(lerpColor(paper, pale, 0.5), box[0], box[1], box[2] - box[0], box[3] - box[1], 0, 0.012);
        pen.clip((c) => c.rect(box[0], box[1] + 0.035, box[2] - box[0], box[3] - box[1]), () => hatch(pen, scratch, box, 0.04, 1.2, 0.03, 0.24));
      }
      for (let col = first; col <= last; col++) {
        const x = col * across + shift;
        const story = storyOf(col);
        const own = rolls(cellAt(row, col), 6);
        const place = col * 3 + row * 5 + Math.floor(firstWing * 8);
        const wingOf = (n: number): Wing => {
          const kind = wrap(place + n, 4);
          const base = [pale, tint, lerpColor(black, pale, 0.12), second][kind];
          const line = distinct(base, [black, pale], 100);
          const other = distinct(base, [second, tint, pale, black], 85);
          return { base, a: line, b: other, pale: distinct(line, [pale, black], 110), design: wrap(place + n, designs) };
        };
        const feet = floor - HIGH[story] + 0.03;
        const size = figureSize * (0.98 + own[0] * 0.08);

        const head = (p: Pen, hat: 'moth' | 'feather' | 'none', mood: Mood, face: -1 | 0 | 1, hatWing: Wing) => {
          p.limb(skin, [[0, -0.72], [0, -0.83]], [0.026, 0.024]);
          p.at(0, -0.885, 0.082, (h) => {
            drawHead(h, { skin, hair: black, style: 2, hat: 'none', hatColor: black }, face, mood);
            if (hat === 'feather') {
              h.ball(hatWing.base === skin ? second : hatWing.base, 0, -0.78, 1.7, 0.42, -0.1);
              h.blob(hatWing.base === skin ? second : hatWing.base, [[-0.8, -0.8], [-0.6, -1.7], [0.6, -1.75], [0.85, -0.85]]);
              for (const k of [0, 1]) h.curve(night ? pale : black, 0.16, [[0.5, -1.3], [1.1 + k * 0.4, -2.3 + k * 0.4], [1.9 + k * 0.3, -2 + k * 0.5]]);
            }
          }, 0, false, 0.13);
          if (hat === 'moth') p.at(0, -1.03, 0.29, (h) => flyingMoth(h, hatWing, step / 0.3, null), 0, false, 0.035);
        };
        const lady = (lx: number, ly: number, tall: number, n: number, hat: 'moth' | 'feather' | 'none') => {
          pen.disc(withAlpha(ink, 0.2), lx, ly, tall * 0.34, 0.025);
          pen.at(lx, ly, tall, (p) => {
            const wing = wingOf(n);
            const dress = distinct(wing.base, [second, pale, tint, black], 90);
            p.blob(dress, [[-0.06, -0.76], [0.06, -0.76], [0.1, -0.5], [0.17, -0.02], [0, 0.005], [-0.17, -0.02], [-0.1, -0.5]]);
            const line = distinct(dress, [black, pale], 90);
            for (const k of [-0.05, 0, 0.05]) p.curve(line, 0.011, [[k * 0.4, -0.56], [k * 1.1, -0.3], [k * 1.8, -0.03]]);
            for (const s of [-1, 1]) p.at(0, 0, 1, (q) => halfCloak(q, wing, step, turns), 0, s < 0);
            // A collar of fur
            p.limb(wing.b, [[-0.115, -0.745], [0, -0.7], [0.115, -0.745]], [0.034, 0.04, 0.034]);
            if (own[1] < 0.55) {
              // One hand comes out with a fan
              p.limb(skin, [[0.03, -0.46], [0.13, -0.5]], [0.022, 0.018]);
              p.at(0.14, -0.51, 0.17, (f) => {
                for (let i = 0; i < 5; i++) f.poly(i % 2 ? pale : second, [[0, 0], polar(1, -2.1 + i * 0.4), polar(1, -1.7 + i * 0.4)], 0.06);
              });
            }
            head(p, hat, own[2] < 0.3 ? 'shut' : 'smile', own[3] < 0.4 ? 0 : own[3] < 0.7 ? 1 : -1, wingOf(n + 2));
          }, 0, false, 0.016);
        };

        if (story === 0) {
          // ── The coat has gone to the lamp ─────────
          const px = x + 0.18;
          const glow = lerpColor(paper, pale, 0.75);
          for (const r of [0.3, 0.23, 0.16]) pen.disc(lerpColor(paper, glow, r < 0.2 ? 1 : r < 0.25 ? 0.66 : 0.36), px, top + 0.3, r);
          pen.limb(night ? pale : black, [[px, floor + 0.02], [px, top + 0.42]], [0.026, 0.015], 0);
          pen.blob(night ? pale : black, [[px - 0.1, floor + 0.04], [px, floor - 0.08], [px + 0.1, floor + 0.04]], 0);
          pen.poly(second, [[px - 0.08, top + 0.17], [px + 0.08, top + 0.17], [px + 0.055, top + 0.41], [px - 0.055, top + 0.41]]);
          pen.disc(pale, px, top + 0.29, 0.042, 0.065);
          pen.box(night ? pale : black, px - 0.1, top + 0.13, 0.2, 0.045, 0.01, 0);
          pen.at(px - 0.03, top + 0.3, 0.44, (p) => flyingMoth(p, { ...wingOf(0), base: tint, a: black, b: second, pale }, step / 0.44, null), -0.4, false, 0.028);
          // She is left in a striped petticoat
          pen.disc(withAlpha(ink, 0.2), x - 0.17, feet, 0.2, 0.025);
          pen.at(x - 0.17, feet, size * 0.86, (p) => {
            const slip: Dot[] = [[-0.075, -0.75], [0.075, -0.75], [0.085, -0.56], [0.2, -0.04], [0, 0], [-0.2, -0.04], [-0.085, -0.56]];
            p.blob(pale, slip);
            p.clip((c) => traceSmooth(c, slip), () => {
              for (const y of [-0.06, -0.15, -0.24, -0.33, -0.42]) p.curve(second, 0.032, [[-0.24, y - 0.02], [0, y + 0.015], [0.24, y - 0.02]]);
              hatch(p, black, [0.02, -0.76, 0.24, 0], step, 1.2, -0.05, 0.16);
            });
            for (const s of [-1, 1]) p.limb(skin, [[s * 0.075, -0.71], [s * 0.19, -0.66], [s * 0.24, -0.86]], [0.026, 0.022, 0.02]);
            head(p, 'none', 'open', 1, wingOf(1));
          }, 0, false, 0.016);
        } else if (story === 3) {
          // ── The general, and the hat of the lady beside him ─────────
          pen.disc(withAlpha(ink, 0.2), x - 0.08, feet, 0.24, 0.025);
          pen.at(x - 0.08, feet, size, (p) => {
            for (const s of [-1, 1]) {
              p.limb(pale, [[s * 0.05, -0.42], [s * 0.065, -0.2]], [0.055, 0.045]);
              p.limb(black, [[s * 0.065, -0.24], [s * 0.07, -0.03]], [0.05, 0.04]);
              p.ball(black, s * 0.095, -0.015, 0.06, 0.026);
            }
            const coat: Dot[] = [[-0.1, -0.77], [0.1, -0.77], [0.16, -0.62], [0.15, -0.42], [0.2, -0.24], [0, -0.3], [-0.2, -0.24], [-0.15, -0.42], [-0.16, -0.62]];
            p.blob(second, coat);
            p.clip((c) => traceSmooth(c, coat), () => hatch(p, black, [0, -0.8, 0.22, -0.2], step, 1.3, -0.05, 0.22));
            for (const y of [-0.68, -0.59, -0.5]) for (const s of [-1, 1]) p.ball(pale, s * 0.045, y, 0.016, undefined, 0, 0.01);
            for (const s of [-1, 1]) {
              p.limb(second, [[s * 0.14, -0.7], [s * 0.24, -0.6], [s * 0.2, -0.46]], [0.045, 0.038, 0.034]);
              p.ball(skin, s * 0.2, -0.45, 0.03);
              p.ball(pale, s * 0.14, -0.735, 0.058, 0.03);
              for (const k of [-1, 0, 1]) p.line(pale, 0.013, [s * 0.14 + k * 0.03, -0.72], [s * 0.145 + k * 0.034, -0.67]);
            }
            p.limb(skin, [[0, -0.74], [0, -0.84]], [0.036, 0.034]);
            p.at(0, -0.89, 0.09, (h) => {
              drawHead(h, { skin, hair: black, style: 0, hat: 'none', hatColor: black }, 1, 'open');
              for (const s of [-1, 1]) h.limb(black, [[0.52, 0.32], [0.52 + s * 0.45, 0.42], [0.52 + s * 0.8, 0.14]], [0.14, 0.14, 0.03], 0);
              // A hat with two corners and a tuft
              h.blob(black, [[-1.7, -0.42], [-0.9, -1.35], [0, -1.7], [0.9, -1.35], [1.7, -0.42], [0, -0.72]]);
              h.limb(pale, [[-1.2, -0.72], [0, -1], [1.2, -0.72]], [0.08, 0.08, 0.08], 0);
              h.blob(second, [[-0.14, -1.6], [-0.4, -2.3], [0.1, -2.6], [0.4, -2.2], [0.16, -1.6]]);
            }, -0.08, false, 0.13);
          }, 0, false, 0.016);
          pen.at(x + 0.24, feet - size * 0.93, 0.3, (p) => flyingMoth(p, { ...wingOf(1), base: pale, a: black, b: second, pale }, step / 0.3, null), 0.35, false, 0.035);
          for (const k of [0, 1, 2]) pen.disc(night ? pale : black, x + 0.38 + k * 0.05, feet - size * 0.97 + Math.abs(k - 1) * 0.02, 0.009);
        } else if (story === 7) {
          // ── The acid has bitten a hole ─────────
          const [hx, hy] = [x, top + 0.42];
          const wobble = Array.from({ length: 11 }, (_, i): Dot => polar(0.25 * (0.86 + ((i * 7) % 5) * 0.07), (i * TAU) / 11, hx, hy));
          pen.blob(black, wobble.map(([a, b]): Dot => [hx + (a - hx) * 1.16, hy + (b - hy) * 1.16]), 0);
          pen.blob(second, wobble, 0);
          for (const [dx, dy, r] of [[-0.33, 0.13, 0.035], [0.32, -0.15, 0.03], [0.3, 0.2, 0.042], [-0.27, -0.21, 0.022]]) {
            pen.disc(black, hx + dx, hy + dy, r * 1.35);
            pen.disc(second, hx + dx, hy + dy, r * 0.9);
          }
          pen.at(hx, hy + 0.015, 0.4, (p) => flyingMoth(p, { base: single ? pale : t.gold, a: black, b: single ? by(0.7) : t.tone(24, 0.6, 0.6), pale, design: 0 }, step / 0.4, pale), 0.08, false, 0.035);
          // Drops run down from it onto the stairs
          for (const [dx, far] of [[-0.1, 0.16], [0.04, 0.24], [0.13, 0.13]]) pen.limb(black, [[hx + dx, hy + 0.2], [hx + dx, hy + 0.24 + far]], [0.014, 0.024], 0);
        } else lady(x, feet, size, 0, story === 4 ? 'none' : own[4] < 0.6 ? 'moth' : 'feather');
      }
    }
    ctx.restore();
  },
};
