import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beardSize', label: 'Beard Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knots', label: 'Knots (simple to artful)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'ship', label: 'Ship (bare to rigged)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── True knots. A strand is a line in space: what is higher runs over what is lower. ─────────

type Spot = readonly [x: number, y: number, z: number];
type Knot = (t: number) => Spot;

/** Closed lines inside a circle with a radius of one, t from 0 to 1 */
const KNOTS: Record<string, readonly Knot[]> = {
  trefoil: [(t) => [(Math.sin(t * TAU) + 2 * Math.sin(2 * t * TAU)) / 3, (Math.cos(t * TAU) - 2 * Math.cos(2 * t * TAU)) / 3, -Math.sin(3 * t * TAU)]],
  figureEight: [(t) => [((2 + Math.cos(2 * t * TAU)) * Math.cos(3 * t * TAU)) / 3, ((2 + Math.cos(2 * t * TAU)) * Math.sin(3 * t * TAU)) / 3, Math.sin(4 * t * TAU)]],
  cinquefoil: [(t) => [((2.1 + Math.cos(5 * t * TAU)) * Math.sin(2 * t * TAU)) / 3.1, (-(2.1 + Math.cos(5 * t * TAU)) * Math.cos(2 * t * TAU)) / 3.1, -Math.sin(5 * t * TAU)]],
  threeTwist: [(t) => [Math.cos(3 * t * TAU + 0.7), Math.cos(2 * t * TAU + 0.2) * 0.8, Math.cos(7 * t * TAU)]],
  solomon: [0, 1].map((k): Knot => (t) => [((2 + Math.cos(2 * t * TAU + k * Math.PI)) * Math.cos(t * TAU + 0.4)) / 3, ((2 + Math.cos(2 * t * TAU + k * Math.PI)) * Math.sin(t * TAU + 0.4)) / 3, Math.sin(2 * t * TAU + k * Math.PI)]),
  turksHead: [(t) => [((2 + Math.cos(8 * t * TAU / 2)) * Math.cos(3 * t * TAU)) / 3, ((2 + Math.cos(8 * t * TAU / 2)) * Math.sin(3 * t * TAU)) / 3, Math.sin(8 * t * TAU)]],
  basket: [(t) => [Math.cos(3 * t * TAU + 0.15), Math.cos(4 * t * TAU + 0.7) * 0.86, Math.cos(7 * t * TAU)]],
  rings: [0, 1, 2].map((k): Knot => (t) => {
    const [cx, cy] = polar(0.36, (k * TAU) / 3 - Math.PI / 2);
    // Three rings of which no two hold on to each other
    return [cx + Math.cos(t * TAU) * 0.62, cy + Math.sin(t * TAU) * 0.62, Math.cos(3 * (t * TAU - (k * TAU) / 3 + Math.PI / 2)) * 1.0];
  }),
  septafoil: [(t) => [((2.4 + Math.cos(7 * t * TAU)) * Math.sin(2 * t * TAU)) / 3.4, (-(2.4 + Math.cos(7 * t * TAU)) * Math.cos(2 * t * TAU)) / 3.4, -Math.sin(7 * t * TAU)]],
};

interface Strand {
  spots: Spot[];
  color: string;
}

/** Draws strands piece by piece from the lowest to the highest, so that every crossing is right */
function tie(pen: Pen, strands: readonly Strand[], width: number) {
  const { ctx, look, pixel } = pen;
  const fine = width * pixel > 7;
  const pieces: { z: number; from: number; to: number; strand: Strand }[] = [];
  const step = fine ? 3 : 4;
  for (const strand of strands) for (let i = 0; i < strand.spots.length - 1; i += step) {
    const to = Math.min(strand.spots.length - 1, i + step);
    pieces.push({ z: (strand.spots[i][2] + strand.spots[to][2]) / 2, from: i, to, strand });
  }
  pieces.sort((a, b) => a.z - b.z);
  ctx.lineJoin = 'round';
  const run = (spots: readonly Spot[], from: number, to: number, off: number) => {
    ctx.beginPath();
    for (let i = Math.max(0, from); i <= Math.min(spots.length - 1, to); i++) {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      ctx.lineTo(spots[i][0] - ((b[1] - a[1]) / long) * off, spots[i][1] + ((b[0] - a[0]) / long) * off);
    }
    ctx.stroke();
  };
  for (const { from, to, strand } of pieces) {
    const { spots, color } = strand;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = deep(look, color, 0.72);
    ctx.lineWidth = width + Math.max(0.022, 2.4 / pixel);
    run(spots, from - 1, to + 1, 0);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    run(spots, from - 1, to + 1, 0);
    if (!fine) continue;
    ctx.lineWidth = width * 0.11;
    ctx.strokeStyle = deep(look, color, 0.3);
    run(spots, from - 1, to + 1, width * 0.2);
    run(spots, from - 1, to + 1, -width * 0.24);
    ctx.strokeStyle = light(look, color, 0.4);
    run(spots, from - 1, to + 1, -width * 0.04);
  }
}
const loop = (knot: Knot, x: number, y: number, r: number, steps: number): Spot[] => Array.from({ length: steps + 1 }, (_, i) => {
  const [a, b, z] = knot(i / steps);
  return [x + a * r, y + b * r, z];
});
/** Three strands of a plait along a line */
function plait(from: Dot, to: Dot, wide: number, turns: number, colors: readonly string[]): Strand[] {
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const steps = Math.round(turns * 10);
  return [0, 1, 2].map((k) => ({
    color: colors[k % colors.length],
    spots: Array.from({ length: steps + 1 }, (_, i): Spot => {
      const [x, y] = between(from, to, i / steps);
      const p = (i / 10) * Math.PI + (k * TAU) / 3;
      const off = Math.sin(p) * wide;
      return [x - Math.sin(a) * off, y + Math.cos(a) * off, Math.sin(2 * p)];
    }),
  }));
}

type Tar = 'cat' | 'joined' | 'captain' | 'fish' | 'cook' | 'boy' | 'pipe' | 'gull' | 'plain';
const CREW: readonly Tar[] = ['captain', 'plain', 'cat', 'pipe', 'joined', 'fish', 'cook', 'gull', 'boy', 'plain', 'pipe'];
const ARTFUL = ['threeTwist', 'cinquefoil', 'turksHead', 'rings', 'figureEight', 'basket', 'septafoil', 'solomon', 'trefoil'] as const;
const ACROSS = 1.15;
const DOWN = 1.42;

// scheme-mode: semantic — sea and deck toned from the bg, foregrounds for beards, shirts and caps
export const sailorBeardKnots: PatternGenerator = {
  name: 'sailor-beard-knots',
  displayName: 'Sailor Beard Knots',
  description:
    'On the long voyage the sailors have tied their beards into knots: one is a hammock for the cat, two are joined since the storm, the captain has a proper anchor hitch, one hides a fish, the cook wears a net, and the boy with a smooth face practises with rope.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beardSize = getParam(options, paramDefs, 'beardSize');
    const knots = getParam(options, paramDefs, 'knots');
    const ship = getParam(options, paramDefs, 'ship');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 126);
    const seed = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const deckAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, -0.32 + (seed[1] - 0.5) * 0.4];
    const white = lerpColor(pale, '#ffffff', 0.4);
    const paints = single ? [0.4, 0.66, 0.26].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, night ? 0.6 : 0.48));
    const softs = single ? [0.92, 0.76].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.8));
    const blue = near(look, 215, 0.4);
    const sea = night ? toned(look, blue, 0.2) : lerpColor(toned(look, blue, 0.78), bg, 0.25);
    const wave = night ? toned(look, blue, 0.32) : toned(look, blue, 0.64);
    const plank = night ? lerpColor(toned(look, bg, 0.2), near(look, 32, 0.4), 0.4) : lerpColor(single ? toned(look, brights[0], 0.9) : near(look, 36, 0.82), bg, 0.3);
    const metal = lerpColor(ink, pale, 0.62);
    // Beards in every colour that wind and weather make
    const beards = single
      ? [0.72, 0.4, 0.9, 0.56, 0.28].map((level) => toned(look, brights[0], level))
      : [near(look, 22, 0.52), lerpColor(ink, pale, 0.22), white, near(look, 42, 0.72), near(look, 18, 0.34), lerpColor(ink, pale, 0.58), near(look, 8, 0.6), lerpColor(near(look, 40, 0.84), white, 0.4), near(look, 215, 0.56), near(look, 150, 0.5)].map((color) => (contrastRatio(color, sea) < 1.25 ? lerpColor(color, night ? pale : ink, 0.3) : color));
    const crewShift = Math.floor(seed[2] * CREW.length);
    const knotShift = Math.floor(seed[3] * ARTFUL.length);
    const [order, stride] = [pick([1, 2, 3, 5, 7], seed[4]), pick([3, 4, 5], seed[5])];
    const tint = Math.floor(seed[6] * beards.length);
    pen.flat(sea, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      // The eyes of the crew are at this height
      const y = offY + row * DOWN;
      if (y - 0.7 > halfY || y + 1.2 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const cols = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1] as const;

      // ── Sea in bands behind the rail, then the deck
      const left = Math.floor((-halfX - 0.2) / 0.1) * 0.1;
      for (const [k, dy] of [-0.42, -0.3, -0.18, -0.06].entries()) {
        const crest = (x: number) => y + dy + Math.sin(x * 5.2 + k * 2.1 + row + seed[7] * TAU) * 0.025;
        pen.form(k % 2 ? lerpColor(sea, wave, 0.35 + k * 0.12) : lerpColor(sea, wave, 0.75), (c) => {
          for (let x = left; x < halfX + 0.3; x += 0.1) c.lineTo(x, crest(x));
          c.lineTo(halfX + 0.3, y + 0.3);
          c.lineTo(left, y + 0.3);
          c.closePath();
        }, 0);
        pen.stroke(lerpColor(sea, white, night ? 0.3 : 0.7), 0.012, (c) => {
          for (let x = left; x < halfX + 0.3; x += 0.1) c.lineTo(x, crest(x));
        });
      }
      const deckY = y + 0.16;
      pen.flat(plank, -halfX - 0.1, deckY, halfX * 2 + 0.2, 0.82);
      pen.stroke(lerpColor(plank, night ? pale : ink, 0.16), 0.01, (c) => {
        for (let k = 1; k < 7; k++) {
          c.moveTo(-halfX - 0.1, deckY + k * 0.12);
          c.lineTo(halfX + 0.1, deckY + k * 0.12);
        }
        for (let i = Math.floor((-halfX - shift) / 0.62); i * 0.62 + shift < halfX; i++) for (let k = 0; k < 7; k++) {
          const px = i * 0.62 + shift + ((k * 0.37) % 1) * 0.62;
          c.moveTo(px, deckY + k * 0.12);
          c.lineTo(px, deckY + k * 0.12 + 0.12);
        }
      });
      pen.box(paints[wrap(row + tint, paints.length)], -halfX - 0.2, deckY + 0.82, halfX * 2 + 0.4, 0.05);
      // ── Rail, shrouds, lifebelts and gulls
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(deckAt(row, col), 6);
        const x = shift + (col + 0.5) * ACROSS;
        if (Math.abs(x) - 0.7 > halfX) continue;
        if (own[0] < ship) {
          for (const k of [-1, 0, 1]) pen.box(white, x + k * 0.34 - 0.014, deckY - 0.17, 0.028, 0.18, 0, 0.009);
          pen.line(white, 0.03, [x - 0.52, deckY - 0.17], [x + 0.52, deckY - 0.17]);
        }
        if (own[1] < ship * 0.45) {
          // Rope ladder up to the mast
          const rope = night ? near(look, 40, 0.6) : near(look, 32, 0.4);
          for (const k of [-1, 0, 1]) pen.line(rope, 0.014, [x + k * 0.16, deckY - 0.17], [x + k * 0.05, y - 0.58]);
          for (const j of [0, 1, 2, 3]) {
            const w = 0.145 - j * 0.026;
            pen.line(rope, 0.012, [x - w, deckY - 0.27 - j * 0.12], [x + w, deckY - 0.27 - j * 0.12]);
          }
        } else if (own[1] < ship * 0.72) {
          const ring = paints[wrap(col + row, paints.length)];
          pen.ball(white, x, deckY - 0.12, 0.13);
          for (const k of [0, 1, 2, 3]) pen.arc(ring, 0.062, x, deckY - 0.12, 0.092, k * 1.571 + 0.45, k * 1.571 + 1.1);
          pen.ball(lerpColor(sea, wave, 0.5), x, deckY - 0.12, 0.052);
        } else if (own[1] < ship) pen.at(x, y - 0.34 + own[2] * 0.1, 0.17, (p) => {
          p.limb(white, [[-0.9, -0.3], [-0.45, -0.42], [0, 0], [0.45, -0.46], [0.9, -0.36]], [0.03, 0.1, 0.13, 0.1, 0.03]);
          p.ball(white, 0, 0.05, 0.3, 0.15);
          p.ball(white, 0.3, -0.02, 0.13);
          p.poly(near(look, 42, 0.6), [[0.4, -0.04], [0.62, 0.03], [0.4, 0.07]]);
          p.disc(ink, 0.34, -0.05, 0.03);
        }, 0, own[3] < 0.5, 0.06);
      }

      // ── The crew
      const manAt = (col: number) => {
        const own = rolls(placeAt(row, col), 8);
        const tar = CREW[wrap(col * order + row * stride + crewShift, CREW.length)];
        const beard = beards[wrap(col * 3 + row * 2 + tint, beards.length)];
        return { x: shift + col * ACROSS + (own[0] - 0.5) * 0.05, y: y + (own[1] - 0.5) * 0.06, own, tar, beard, second: light(look, beard, 0.24) };
      };
      // Beards run on to the next sailor, below the knots
      const knotY = 0.6;
      const links = () => {
      for (let col = cols[0] - 1; col <= cols[1]; col++) {
        const [a, b] = [manAt(col), manAt(col + 1)];
        if (a.tar === 'boy' || b.tar === 'boy') continue;
        if (b.x < -halfX - 0.4 || a.x > halfX + 0.4) continue;
        const sag = 0.1 + a.own[2] * 0.08;
        const hammock = a.tar === 'cat';
        const mid: Dot = [(a.x + b.x) / 2, (a.y + b.y) / 2 + knotY + (hammock ? 0.2 : sag)];
        for (const [from, to, color] of [[[a.x, a.y + knotY], mid, a.beard], [mid, [b.x, b.y + knotY], b.beard]] as const) {
          const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
          tie(pen, plait(from, to, hammock ? 0.055 : 0.04, Math.round(far * 9), [color, light(look, color, 0.24), color]), 0.044);
        }
        // Where two beards meet they hold on to each other
        if (hammock) {
          pen.at(mid[0] - 0.02, mid[1] - 0.03, 0.56, (p) => {
            const fur = pick([near(look, 28, 0.6), ink, white], a.own[3]);
            const line = distinct(fur, [ink, pale], 80);
            p.limb(fur, [[-0.3, -0.06], [-0.44, 0.0], [-0.42, 0.14]], [0.035, 0.03, 0.025]);
            p.blob(fur, [[-0.34, 0], [-0.3, -0.18], [-0.05, -0.24], [0.2, -0.16], [0.26, 0], [0, 0.05]]);
            for (const k of [0, 1, 2]) p.line(deep(look, fur, 0.35), 0.024, [-0.2 + k * 0.1, -0.22], [-0.18 + k * 0.1, -0.13]);
            for (const s of [-1, 1]) p.poly(fur, [[0.2 + s * 0.03, -0.24], [0.2 + s * 0.13, -0.36], [0.2 + s * 0.13, -0.18]]);
            p.ball(fur, 0.2, -0.16, 0.145, 0.12);
            for (const s of [-1, 1]) p.arc(line, 0.017, 0.2 + s * 0.06, -0.18, 0.028, 0.1, Math.PI - 0.1);
            p.disc(near(look, 6, 0.55), 0.2, -0.13, 0.018, 0.012);
            p.limb(fur, [[0.24, -0.02], [0.34, 0.1]], [0.032, 0.028]);
          }, 0, false, 0.024);
        } else tie(pen, (a.tar === 'joined' ? KNOTS.solomon : KNOTS.trefoil).map((knot, k) => ({ spots: loop(knot, mid[0], mid[1], a.tar === 'joined' ? 0.17 : 0.1, a.tar === 'joined' ? 36 : 45), color: k ? b.beard : a.beard })), a.tar === 'joined' ? 0.05 : 0.034);
      }
      };
      for (const beardy of [false, true]) {
        if (beardy) links();
        for (let col = cols[0]; col <= cols[1]; col++) {
        const { x, y: my, own, tar, beard, second } = manAt(col);
        if (Math.abs(x) - 0.65 > halfX) continue;
        const roll = crowdAt(row, col);
        const wear = wearOf(look, roll, sea, [...paints, ...softs]);
        const cloth = distinct(wear.skin, [paints[wrap(col * 2 + row, paints.length)], blue, ink], 70);
        pen.at(x, my, 1, (p) => {
          const r = 0.2;
          if (!beardy) {
          // Shoulders in a striped shirt
          const chest = (c: Ctx) => traceSmooth(c, [[-0.09, 0.16], [-0.3, 0.24], [-0.36, 0.5], [-0.3, 0.84], [0.3, 0.84], [0.36, 0.5], [0.3, 0.24], [0.09, 0.16]]);
          p.form(tar === 'captain' ? lerpColor(blue, ink, 0.45) : white, chest);
          p.clip(chest, () => {
            if (tar === 'captain') {
              for (const s of [-1, 1]) for (const k of [0, 1, 2]) p.disc(near(look, 44, 0.68), s * 0.22, 0.42 + k * 0.13, 0.022);
            } else for (let k = 0; k < 8; k++) p.flat(cloth, -0.4, 0.22 + k * 0.09, 0.8, 0.045);
          });
          for (const s of [-1, 1]) {
            const hand: Dot = tar === 'boy' ? [s * 0.15, 0.56] : [s * 0.42, 0.72];
            const joint: Dot = tar === 'boy' ? [s * 0.4, 0.56] : [s * 0.43, 0.48];
            p.limb(tar === 'captain' ? lerpColor(blue, ink, 0.45) : cloth, [[s * 0.29, 0.31], joint, between(joint, hand, 0.7)], [0.062, 0.055, 0.048]);
            p.ball(wear.skin, hand[0], hand[1], 0.05);
          }
          return;
          }
          // Beard, first the mass, then the knot
          const kind = own[4] < knots ? ARTFUL[wrap(col * 2 + row * 5 + knotShift, ARTFUL.length)] : 'trefoil';
          if (tar === 'boy') {
            // He practises with real rope
            const rope = near(look, 40, 0.7);
            p.limb(rope, [[-0.15, 0.56], [-0.2, 0.72], [-0.12, 0.8]], [0.016, 0.016, 0.014]);
            p.limb(rope, [[0.15, 0.56], [0.22, 0.7], [0.14, 0.82]], [0.016, 0.016, 0.014]);
            tie(p, [{ spots: loop(KNOTS.trefoil[0], 0, 0.55, 0.13, 48), color: rope }], 0.04);
          } else {
            const mass = (c: Ctx) => traceSmooth(c, [[-0.21, -0.02], [-0.25, 0.14], [-0.17, 0.31], [-0.06, 0.41], [0.06, 0.41], [0.17, 0.31], [0.25, 0.14], [0.21, -0.02], [0, 0.06]]);
            p.form(beard, mass);
            for (const k of [-3, -2, -1, 1, 2, 3]) p.curve(k % 2 ? deep(look, beard, 0.3) : second, 0.013, [[k * 0.062, 0.12], [k * 0.055, 0.24], [k * 0.022, 0.38]]);
            if (tar === 'fish') {
              // The head on one side of the knot and the tail on the other
              const scales = near(look, 200, 0.62);
              p.poly(scales, [[-0.25, knotY + 0.02], [-0.42, knotY - 0.09], [-0.38, knotY + 0.03], [-0.42, knotY + 0.13]]);
              p.blob(scales, [[-0.26, knotY], [0.1, knotY - 0.1], [0.3, knotY - 0.09], [0.42, knotY + 0.01], [0.3, knotY + 0.1], [0.1, knotY + 0.1]]);
              p.ball(white, 0.33, knotY - 0.025, 0.028);
              p.disc(ink, 0.338, knotY - 0.022, 0.014);
              p.line(ink, 0.012, [0.41, knotY + 0.025], [0.36, knotY + 0.035]);
            }
            if (tar === 'captain') {
              const iron = metal;
              p.limb(iron, [[0, knotY + 0.1], [0, knotY + 0.46]], [0.022, 0.026]);
              p.stroke(deep(look, iron, 0.72), 0.075, (c) => c.arc(0, knotY + 0.26, 0.2, 0.35, Math.PI - 0.35));
              p.stroke(iron, 0.05, (c) => c.arc(0, knotY + 0.26, 0.2, 0.35, Math.PI - 0.35));
              for (const s of [-1, 1]) p.poly(iron, [[s * 0.15, knotY + 0.33], [s * 0.23, knotY + 0.22], [s * 0.25, knotY + 0.37]]);
              p.limb(iron, [[-0.1, knotY + 0.2], [0.1, knotY + 0.2]], [0.018, 0.018]);
            }
            const size = (tar === 'captain' ? 0.2 : 0.245) * beardSize;
            // Three strands lead into the knot
            tie(p, plait([0, 0.36], [0, knotY], 0.05, 3, [beard, second, beard]), 0.055);
            tie(p, KNOTS[kind].map((knot, k) => ({ spots: loop(knot, 0, knotY, size, kind === 'solomon' || kind === 'rings' ? 48 : kind === 'trefoil' ? 60 : 105), color: k % 2 ? second : beard })), (kind === 'trefoil' || kind === 'solomon' ? 0.076 : kind === 'rings' || kind === 'figureEight' ? 0.06 : 0.05) * beardSize);
          }
          // Head
          const hat = tar === 'cook' ? 'baker' : tar === 'boy' ? 'bobble' : tar === 'captain' ? 'none' : (['bobble', 'band', 'none', 'scarf'] as const)[Math.floor(own[5] * 4)];
          const mood: Mood = tar === 'joined' ? 'puff' : tar === 'cat' ? 'shut' : own[6] < 0.35 ? 'laugh' : 'smile';
          p.at(0, 0, r, (h) => {
            drawHead(h, { skin: wear.skin, hair: tar === 'boy' ? wear.hair : beard, style: tar === 'boy' ? 0 : 4, hat, hatColor: tar === 'cook' ? white : distinct(beard, [paints[wrap(col + row + 1, paints.length)], ...paints, white], 80) }, 0, mood);
            if (tar !== 'boy') {
              // Whiskers frame the mouth
              const lip = distinct(wear.skin, [ink, pale], 55);
              h.form(beard, (c) => {
                c.moveTo(-0.98, -0.02);
                c.quadraticCurveTo(-0.75, 0.34, -0.42, 0.26);
                c.quadraticCurveTo(0, 0.12, 0.42, 0.26);
                c.quadraticCurveTo(0.75, 0.34, 0.98, -0.02);
                c.bezierCurveTo(1.16, 1.3, 0.4, 1.5, 0, 1.5);
                c.bezierCurveTo(-0.4, 1.5, -1.16, 1.3, -0.98, -0.02);
              });
              for (const s of [-1, 1]) h.blob(second, [[0, 0.26], [s * 0.3, 0.16], [s * 0.66, 0.34], [s * 0.74, 0.56], [s * 0.36, 0.52], [0, 0.42]]);
              if (mood === 'laugh') h.form(lip, (c) => {
                c.moveTo(-0.22, 0.6);
                c.quadraticCurveTo(0, 0.68, 0.22, 0.6);
                c.quadraticCurveTo(0, 0.98, -0.22, 0.6);
              }, 0);
              else h.stroke(distinct(beard, [ink, pale], 60), 0.09, (c) => {
                c.moveTo(-0.16, 0.66);
                c.quadraticCurveTo(0, mood === 'puff' ? 0.6 : 0.8, 0.16, 0.66);
              });
              h.ball(lerpColor(wear.skin, single ? ink : near(look, 8, 0.5), 0.22), 0, 0.16, 0.2, 0.16);
            }
            if (tar === 'captain') {
              h.form(white, (c) => {
                c.moveTo(-0.96, -0.52);
                c.bezierCurveTo(-1.6, -1.05, -0.9, -1.6, 0, -1.55);
                c.bezierCurveTo(0.9, -1.6, 1.6, -1.05, 0.96, -0.52);
                c.closePath();
              });
              h.box(lerpColor(blue, ink, 0.45), -0.98, -0.76, 1.96, 0.28, 0.06);
              h.ball(near(look, 44, 0.68), 0, -1.0, 0.18);
              h.blob(ink, [[-0.72, -0.52], [0, -0.6], [0.72, -0.52], [0.4, -0.3], [-0.4, -0.3]]);
            }
            if (tar === 'pipe') {
              h.limb(near(look, 26, 0.36), [[0.18, 0.66], [0.62, 0.8], [0.92, 0.72]], [0.06, 0.07, 0.08]);
              h.box(near(look, 26, 0.36), 0.78, 0.34, 0.36, 0.44, 0.08);
            }
            if (tar === 'gull') h.at(0.1, -1.2, 1, (g) => {
              g.blob(white, [[-0.72, -0.1], [-0.2, -0.44], [0.3, -0.42], [0.42, -0.16], [0.2, 0.06], [-0.3, 0.08]]);
              g.poly(lerpColor(ink, pale, 0.6), [[-0.86, -0.06], [-0.1, -0.34], [0.1, -0.12], [-0.3, 0.0]]);
              g.ball(white, 0.42, -0.6, 0.26);
              g.poly(near(look, 42, 0.6), [[0.62, -0.68], [1.02, -0.52], [0.62, -0.46]]);
              g.disc(ink, 0.5, -0.64, 0.05);
            });
          }, 0, false, 0.1);
          if (tar === 'cook') {
            // A net keeps the beard out of the soup
            const mesh = (c: Ctx) => traceSmooth(c, [[-0.23, 0.05], [-0.27, 0.2], [-0.29, 0.6], [-0.2, 0.86], [0.2, 0.86], [0.29, 0.6], [0.27, 0.2], [0.23, 0.05], [0, 0.2]]);
            p.clip(mesh, () => p.stroke(withAlpha(distinct(beard, [white, ink], 110), 0.85), 0.011, (c) => {
              for (let k = -12; k < 13; k++) {
                c.moveTo(k * 0.075, 0);
                c.lineTo(k * 0.075 + 0.6, 0.9);
                c.moveTo(k * 0.075, 0);
                c.lineTo(k * 0.075 - 0.6, 0.9);
              }
            }));
            p.stroke(white, 0.02, (c) => traceSmooth(c, [[-0.23, 0.05], [-0.27, 0.2], [-0.29, 0.6], [-0.2, 0.86], [0.2, 0.86], [0.29, 0.6], [0.27, 0.2], [0.23, 0.05]], false));
          }
        });
        }
      }
    }
    ctx.restore();
  },
};
