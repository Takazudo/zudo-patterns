import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'portholeSize', label: 'Porthole Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depths', label: 'Depths', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'brass', label: 'Brass', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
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

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

// ── Views. The glass has a radius of one. ─────────

interface Sea {
  look: Look;
  line: string;
  /** From the lightest water to the darkest, for this depth */
  water: readonly [string, string, string];
  /** What glows down here */
  glow: string;
  sand: string;
  gold: string;
  red: string;
  weed: string;
  colors: readonly string[];
  wear: Wear;
  roll: number;
}
type View = (pen: Pen, sea: Sea) => void;

const bubbles = (pen: Pen, sea: Sea, spots: readonly (readonly [number, number, number])[]) => {
  for (const [x, y, r] of spots) {
    pen.form(withAlpha(sea.look.pale, 0.28), (c) => c.arc(x, y, r, 0, TAU), 0);
    pen.arc(lerpColor(sea.water[0], sea.look.pale, 0.75), 0.022, x, y, r, 0, TAU);
    pen.disc(sea.look.pale, x - r * 0.3, y - r * 0.35, r * 0.2);
  }
};

/** Water in soft bands, with sun from above or small specks */
function waterOf(pen: Pen, { water, look, roll }: Sea, rays: boolean) {
  const [high, middle, low] = water;
  pen.flat(low, -1.1, -1.1, 2.2, 2.2);
  const band = (color: string, y: number, sway: number) => pen.form(color, (c) => {
    c.moveTo(-1.2, -1.2);
    c.lineTo(1.2, -1.2);
    c.lineTo(1.2, y);
    c.bezierCurveTo(0.5, y + sway, -0.4, y - sway * 1.4, -1.2, y + sway * 0.6);
    c.closePath();
  }, 0);
  band(middle, 0.36, 0.2);
  band(high, -0.3, -0.18);
  if (rays) for (const [x, w] of [[-0.6, 0.16], [-0.12, 0.24], [0.44, 0.14]]) pen.facet(withAlpha(look.pale, 0.24), [x, -1.2], [x + w, -1.2], [x + w * 2.3 - 0.44, 1.1], [x - 0.5, 1.1]);
  else for (let i = 0; i < 14; i++) pen.disc(withAlpha(look.pale, 0.42), ((i * 0.618 + roll) % 1) * 2 - 1, ((i * 0.414 + roll * 0.5) % 1) * 2 - 1, 0.012 + (i % 3) * 0.006);
}

const seaweed = (pen: Pen, color: string, x: number, high: number, lean = 0.1) => {
  pen.limb(color, [[x, 1.1], [x + lean, 1 - high * 0.4], [x - lean * 0.6, 1 - high * 0.75], [x + lean * 0.7, 1 - high]], [0.05, 0.055, 0.045, 0.012]);
};
const seabed = (pen: Pen, color: string, y = 0.74) => pen.form(color, (c) => {
  c.moveTo(-1.2, y);
  c.bezierCurveTo(-0.5, y - 0.16, 0.1, y + 0.16, 1.2, y - 0.06);
  c.lineTo(1.2, 1.2);
  c.lineTo(-1.2, 1.2);
  c.closePath();
});

/** A fish that looks to the right, about 1.2 long */
function fish(pen: Pen, body: string, stripe: string, kind: number, eye = true) {
  const { look } = pen;
  const tall = kind % 3 === 1 ? 0.36 : kind % 3 === 2 ? 0.17 : 0.26;
  pen.poly(stripe, [[-0.38, 0], [-0.7, -0.24], [-0.62, 0], [-0.7, 0.24]]);
  pen.blob(stripe, [[-0.24, -tall * 0.7], [-0.08, -tall * 1.55], [0.2, -tall * 0.8]]);
  if (kind % 3 !== 2) pen.blob(stripe, [[-0.14, tall * 0.7], [-0.1, tall * 1.4], [0.08, tall * 0.8]]);
  const shape: readonly Dot[] = [[-0.44, 0], [-0.2, -tall * 0.86], [0.14, -tall], [0.42, -tall * 0.6], [0.54, 0.02], [0.42, tall * 0.62], [0.14, tall], [-0.2, tall * 0.86]];
  pen.blob(body, shape);
  pen.clip((c) => traceSmooth(c, shape), () => {
    if (kind % 2 === 0) for (const x of [-0.18, 0.04]) pen.limb(stripe, [[x, -0.5], [x + 0.05, 0], [x, 0.5]], [0.05, 0.06, 0.05], 0);
    else for (let i = 0; i < 8; i++) pen.disc(stripe, -0.28 + (i % 4) * 0.13, -0.12 + Math.floor(i / 4) * 0.2 + (i % 2) * 0.06, 0.035);
    pen.curve(deep(look, body, 0.4), 0.025, [[0.24, -tall], [0.2, 0], [0.24, tall]]);
  });
  const dot = distinct(body, [look.ink, look.pale], 90);
  if (eye) pen.disc(dot, 0.36, -0.06, 0.04, 0.05);
  pen.curve(dot, 0.022, [[0.4, 0.09], [0.45, 0.08], [0.5, 0.05]]);
}

/** Rows of crests in front of each other */
const waves = (pen: Pen, colors: readonly string[], y: number, high: number, shift: number) => colors.forEach((color, k) => pen.form(color, (c) => {
  const top = y + k * 0.24;
  c.moveTo(-1.4, 1.2);
  c.lineTo(-1.4, top);
  for (let i = 0; i < 6; i++) {
    const x = -1.4 + i * 0.5 + ((k * 0.37 + shift) % 1) * 0.3;
    c.bezierCurveTo(x + 0.14, top + high * 0.4, x + 0.3, top + high * 0.2, x + 0.34, top - high);
    c.quadraticCurveTo(x + 0.4, top - high * 0.2, x + 0.5, top);
  }
  c.lineTo(1.6, 1.2);
  c.closePath();
}, 0.022));

const SHALLOW: readonly View[] = [
  // A storm, and a small boat that has seen worse
  (pen, sea) => {
    const { look, line, water, gold, red } = sea;
    const sky = lerpColor(look.ink, water[1], 0.4);
    pen.flat(sky, -1.1, -1.1, 2.2, 2.2);
    for (const [x, y, r] of [[-0.6, -0.84, 0.36], [-0.1, -0.94, 0.4], [0.44, -0.86, 0.38], [0.9, -0.76, 0.3]]) pen.ball(lerpColor(look.ink, look.pale, 0.4), x, y, r, r * 0.72, 0, 0.02);
    pen.poly(gold, [[0.5, -0.64], [0.28, -0.24], [0.44, -0.26], [0.3, 0.1], [0.66, -0.36], [0.5, -0.34], [0.66, -0.62]], 0.024);
    for (let i = 0; i < 16; i++) pen.line(withAlpha(look.pale, 0.5), 0.018, [-1 + i * 0.14, -0.6 + (i % 3) * 0.16], [-1.06 + i * 0.14, -0.42 + (i % 3) * 0.16]);
    waves(pen, [water[1]], 0.02, 0.2, sea.roll);
    pen.at(-0.24, 0.12, 1, (boat) => {
      boat.line(line, 0.05, [0.02, -0.02], [0.04, -0.62]);
      boat.poly(look.pale, [[0.08, -0.6], [0.4, -0.14], [0.07, -0.12]]);
      boat.poly(red, [[-0.4, -0.06], [0.44, -0.06], [0.3, 0.2], [-0.24, 0.2]]);
      boat.line(look.pale, 0.04, [-0.34, 0.03], [0.38, 0.03]);
      boat.at(-0.16, -0.18, 0.12, (h) => drawHead(h, { ...sea.wear, hat: 'cap', hatColor: gold }, 1, 'laugh'), 0, false, 0.12);
    }, -0.3);
    waves(pen, [water[1], water[2]], 0.36, 0.2, sea.roll + 0.4);
    for (const [x, y] of [[-0.5, 0.42], [0.1, 0.5], [0.62, 0.38], [-0.2, 0.76], [0.44, 0.8]]) for (const k of [0, 1, 2]) pen.disc(look.pale, x + k * 0.07, y - k * 0.03, 0.045 - k * 0.01);
  },
  // A calm evening
  (pen, sea) => {
    const { look, line, water, gold, red } = sea;
    const sky = [lerpColor(near(look, 20, 0.72), look.pale, 0.2), lerpColor(near(look, 40, 0.8), look.pale, 0.3)];
    pen.flat(sky[0], -1.1, -1.1, 2.2, 1.6);
    pen.flat(sky[1], -1.1, -0.5, 2.2, 0.8);
    pen.disc(look.single ? look.pale : near(look, 10, 0.6), 0.2, 0.02, 0.46);
    for (const [x, y] of [[-0.56, -0.62], [-0.3, -0.72], [0.62, -0.66]]) pen.curve(line, 0.03, [[x - 0.12, y - 0.05], [x - 0.05, y - 0.09], [x, y], [x + 0.05, y - 0.09], [x + 0.12, y - 0.05]]);
    pen.flat(water[1], -1.1, 0.12, 2.2, 1);
    for (let i = 0; i < 6; i++) pen.line(i % 2 ? gold : lerpColor(water[1], look.pale, 0.6), 0.045, [0.2 - 0.42 + i * 0.05, 0.2 + i * 0.13], [0.2 + 0.4 - i * 0.045, 0.2 + i * 0.13]);
    pen.poly(look.pale, [[-0.46, -0.52], [-0.46, 0.04], [-0.84, 0.04]]);
    pen.poly(red, [[-0.4, -0.44], [-0.4, 0.04], [-0.12, 0.04]]);
    pen.poly(line, [[-0.86, 0.1], [-0.08, 0.1], [-0.2, 0.26], [-0.72, 0.26]]);
    for (const [y, w] of [[0.36, 0.3], [0.48, 0.2], [0.6, 0.1]]) pen.line(lerpColor(water[1], line, 0.6), 0.035, [-0.46 - w, y], [-0.46 + w, y]);
  },
  // A rowing boat from below, and a boot on the hook
  (pen, sea) => {
    const { look, line, colors, gold } = sea;
    waterOf(pen, sea, true);
    pen.form(lerpColor(sea.water[0], look.pale, 0.6), (c) => {
      c.moveTo(-1.2, -1.2);
      c.lineTo(1.2, -1.2);
      c.lineTo(1.2, -0.66);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(1 - i * 0.4, -0.58 - (i % 2) * 0.14, 0.8 - i * 0.4, -0.66);
      c.closePath();
    }, 0.02);
    for (const s of [-1, 1]) pen.limb(near(look, 34, 0.5), [[s * 0.4, -0.8], [s * 0.78, -0.4], [s * 0.9, -0.24]], [0.03, 0.04, 0.09]);
    pen.blob(near(look, 14, 0.44), [[-0.66, -0.86], [0.7, -0.86], [0.5, -0.54], [0, -0.42], [-0.46, -0.52]]);
    pen.limb(line, [[0, -0.48], [0, -0.36]], [0.05, 0.03]);
    pen.line(line, 0.018, [0.34, -0.7], [0.34, 0.12]);
    pen.arc(line, 0.03, 0.29, 0.14, 0.05, 0, Math.PI);
    pen.at(0.3, 0.2, 1, (boot) => boot.blob(near(look, 26, 0.36), [[-0.12, -0.04], [0.1, -0.06], [0.11, 0.2], [0.34, 0.28], [0.34, 0.42], [-0.1, 0.42], [-0.12, 0.2]]), 0.2);
    pen.at(-0.42, 0.34, 0.66, (f) => fish(f, colors[1 % colors.length], look.pale, 1));
    pen.at(-0.5, 0.74, 0.4, (f) => fish(f, colors[2 % colors.length], gold, 2));
    bubbles(pen, sea, [[-0.06, 0.1, 0.05], [0.0, -0.08, 0.035]]);
  },
  // An otter on its back, with tea
  (pen, sea) => {
    const { look, water, colors } = sea;
    const fur = lerpColor(near(look, 24, 0.36), look.ink, 0.1);
    const face = lerpColor(fur, look.pale, 0.6);
    pen.flat(lerpColor(near(look, 200, 0.86), look.pale, 0.4), -1.1, -1.1, 2.2, 1.4);
    for (const [x, y, r] of [[-0.5, -0.66, 0.16], [-0.3, -0.72, 0.2], [-0.08, -0.64, 0.14], [0.6, -0.42, 0.12], [0.74, -0.46, 0.14]]) pen.disc(look.pale, x, y, r, r * 0.8);
    waves(pen, [water[0]], 0.14, 0.08, sea.roll);
    pen.limb(fur, [[0.5, 0.2], [0.76, 0.12], [0.96, 0.22]], [0.1, 0.07, 0.03]);
    for (const y of [0.0, 0.1]) pen.blob(fur, [[0.44, 0.12], [0.6, -0.1 + y], [0.68, -0.14 + y], [0.7, 0.0 + y], [0.54, 0.2]]);
    pen.blob(fur, [[-0.46, 0.04], [-0.1, -0.12], [0.34, -0.06], [0.6, 0.18], [0.3, 0.38], [-0.3, 0.38]]);
    pen.blob(face, [[-0.3, 0.02], [0, -0.05], [0.26, 0.04], [0.1, 0.18], [-0.2, 0.18]], 0);
    pen.ball(fur, -0.76, -0.1, 0.07);
    pen.ball(fur, -0.4, -0.22, 0.07);
    pen.ball(fur, -0.56, 0, 0.27, 0.25);
    pen.ball(face, -0.56, 0.05, 0.17, 0.13, 0, 0.015);
    pen.disc(look.ink, -0.56, 0.0, 0.05, 0.034);
    for (const s of [-1, 1]) pen.arc(distinct(fur, [look.ink, look.pale], 90), 0.026, -0.56 + s * 0.13, -0.08, 0.04, Math.PI, TAU);
    // The cup
    pen.limb(fur, [[-0.16, 0.06], [-0.04, -0.14], [0.02, -0.1]], [0.07, 0.055, 0.05]);
    pen.limb(fur, [[0.26, 0.06], [0.2, -0.14], [0.14, -0.1]], [0.07, 0.055, 0.05]);
    pen.poly(colors[0], [[-0.04, -0.3], [0.2, -0.3], [0.15, -0.08], [0.01, -0.08]]);
    pen.disc(look.pale, 0.08, -0.3, 0.115, 0.03);
    for (const x of [0.04, 0.13]) pen.curve(look.pale, 0.022, [[x, -0.38], [x + 0.03, -0.46], [x - 0.01, -0.54]]);
    waves(pen, [water[1], water[2]], 0.44, 0.1, sea.roll + 0.3);
  },
  // A turtle with a passenger
  (pen, sea) => {
    const { look, line, colors, weed, gold } = sea;
    waterOf(pen, sea, true);
    const skin = lerpColor(weed, look.pale, 0.35);
    pen.at(0, 0.06, 1, (t) => {
      t.limb(deep(look, skin, 0.24), [[0.24, 0.06], [0.44, 0.4], [0.32, 0.62]], [0.12, 0.12, 0.03]);
      t.limb(skin, [[-0.46, 0.08], [-0.7, 0.24], [-0.84, 0.2]], [0.09, 0.07, 0.03]);
      t.limb(skin, [[0.46, 0], [0.66, -0.08], [0.76, -0.12]], [0.1, 0.09, 0.13]);
      const shell: readonly Dot[] = [[-0.6, 0.1], [-0.42, -0.22], [0, -0.4], [0.4, -0.24], [0.56, 0.06], [0.3, 0.2], [-0.3, 0.22]];
      t.blob(weed, shell);
      t.clip((c) => traceSmooth(c, shell), () => {
        for (const [x, y, r] of [[-0.3, -0.06, 0.15], [0, -0.16, 0.17], [0.3, -0.06, 0.15], [-0.14, 0.14, 0.12], [0.16, 0.14, 0.12]]) t.poly(lerpColor(weed, gold, 0.5), Array.from({ length: 6 }, (_, i): Dot => polar(r, (i / 6) * TAU, x, y)), 0.02);
      });
      t.limb(skin, [[0.18, 0.12], [0.1, 0.46], [-0.12, 0.7]], [0.13, 0.13, 0.03]);
      t.disc(line, 0.82, -0.16, 0.03, 0.036);
      t.curve(line, 0.022, [[0.76, -0.04], [0.82, -0.02], [0.88, -0.06]]);
      // A crab rides along
      t.at(-0.04, -0.4, 0.42, (p) => crab(p, colors[0]));
    }, -0.18);
    pen.at(-0.5, -0.56, 0.32, (f) => fish(f, colors[2 % colors.length], look.pale, 0));
    pen.at(-0.2, -0.72, 0.28, (f) => fish(f, colors[2 % colors.length], look.pale, 0));
    bubbles(pen, sea, [[0.76, -0.44, 0.06], [0.68, -0.6, 0.04]]);
  },
];

function crab(pen: Pen, color: string) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.3), 0.06, [[s * 0.26, -0.14], [s * (0.5 - k * 0.04), -0.2 + k * 0.08], [s * (0.56 - k * 0.08), 0.04]]);
    pen.limb(color, [[s * 0.26, -0.3], [s * 0.46, -0.42], [s * 0.44, -0.58]], [0.05, 0.05, 0.06]);
    pen.blob(color, [[s * 0.38, -0.58], [s * 0.36, -0.76], [s * 0.46, -0.68], [s * 0.56, -0.78], [s * 0.54, -0.58]]);
    pen.line(color, 0.05, [s * 0.1, -0.36], [s * 0.12, -0.5]);
    pen.disc(look.ink, s * 0.12, -0.52, 0.045);
  }
  pen.ball(color, 0, -0.22, 0.34, 0.2);
  pen.arc(look.ink, 0.03, 0, -0.22, 0.09, 0.3, 2.8);
}

/** A thick arm with suckers, from outside the picture to the glass */
const arm = (pen: Pen, color: string, cup: string, points: readonly Dot[], from: number) => {
  pen.limb(color, points, points.map((_, i) => mix(from, 0.035, i / (points.length - 1))));
  const spots = sampleLimb(points, points.map((_, i) => mix(from, 0.035, i / (points.length - 1))), 5);
  spots.forEach(([x, y, w], i) => {
    if (i % 2 || i > spots.length - 2) return;
    const [nx, ny] = spots[i + 1];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    pen.ball(cup, x + Math.cos(a) * w * 0.4, y + Math.sin(a) * w * 0.4, w * 0.4, undefined, 0, 0.014);
  });
};

const MIDDLE: readonly View[] = [
  // A whale is larger than the window
  (pen, sea) => {
    const { look, line, water } = sea;
    const skin = lerpColor(lerpColor(look.ink, look.pale, 0.42), water[1], 0.35);
    waterOf(pen, sea, false);
    pen.form(skin, (c) => {
      c.moveTo(-1.2, -0.86);
      c.bezierCurveTo(-0.4, -1.1, 0.7, -0.9, 1.2, -0.44);
      c.lineTo(1.2, 1.2);
      c.lineTo(-1.2, 1.2);
      c.closePath();
    });
    const belly = lerpColor(skin, look.pale, 0.62);
    pen.form(belly, (c) => {
      c.moveTo(-1.2, 0.62);
      c.bezierCurveTo(-0.4, 0.34, 0.4, 0.34, 1.2, 0.72);
      c.lineTo(1.2, 1.2);
      c.lineTo(-1.2, 1.2);
      c.closePath();
    });
    for (const k of [0, 1, 2]) pen.curve(skin, 0.035, [[-1.2, 0.8 + k * 0.14], [-0.4, 0.55 + k * 0.14], [0.4, 0.56 + k * 0.14], [1.2, 0.86 + k * 0.14]]);
    // The mouth line smiles up to a small round eye, so that it is clearly an animal
    const fold = deep(look, skin, 0.3);
    pen.curve(fold, 0.045, [[1.2, 0.3], [0.7, 0.34], [0.2, 0.3], [-0.2, 0.14], [-0.44, -0.12]]);
    pen.stroke(fold, 0.03, (c) => c.ellipse(-0.02, -0.2, 0.28, 0.26, -0.2, Math.PI * 1.02, Math.PI * 1.9));
    pen.stroke(fold, 0.024, (c) => c.ellipse(-0.02, -0.2, 0.36, 0.35, -0.2, Math.PI * 1.1, Math.PI * 1.74));
    pen.ball(lerpColor(look.pale, water[0], 0.25), 0, -0.16, 0.19, 0.17);
    pen.ball(near(look, 205, 0.36), 0.02, -0.15, 0.14);
    pen.disc(line, 0.03, -0.15, 0.09);
    pen.disc(look.pale, -0.02, -0.2, 0.04);
    for (const [x, y, r] of [[-0.7, -0.4, 0.07], [-0.56, -0.52, 0.05], [0.7, 0.16, 0.06], [-0.76, 0.2, 0.05], [0.62, -0.3, 0.05]]) pen.ball(belly, x, y, r, r * 0.8, 0, 0.016);
  },
  // A fish who looks in
  (pen, sea) => {
    const { look, colors, water } = sea;
    waterOf(pen, sea, false);
    const skin = distinct(water[1], [colors[0], colors[1 % colors.length], look.pale], 90);
    const fin = deep(look, skin, 0.28);
    for (const s of [-1, 1]) pen.blob(fin, [[s * 0.6, 0.06], [s * 1.02, -0.2], [s * 1.08, 0.2], [s * 0.94, 0.5], [s * 0.6, 0.34]]);
    pen.blob(fin, [[-0.3, -0.6], [-0.2, -0.98], [0, -0.86], [0.2, -0.98], [0.3, -0.6]]);
    pen.blob(skin, [[0, -0.74], [0.5, -0.56], [0.74, -0.04], [0.6, 0.5], [0, 0.8], [-0.6, 0.5], [-0.74, -0.04], [-0.5, -0.56]]);
    for (const [x, y] of [[-0.2, -0.54], [0.2, -0.54], [0, -0.44], [-0.1, -0.62], [0.1, -0.62]]) pen.arc(fin, 0.03, x, y, 0.09, 0.2, Math.PI - 0.2);
    for (const s of [-1, 1]) {
      pen.ball(lerpColor(skin, look.pale, 0.62), s * 0.46, -0.14, 0.25, 0.28);
      pen.disc(look.ink, s * 0.4, -0.1, 0.13, 0.15);
      pen.disc(look.pale, s * 0.4 - 0.05, -0.17, 0.045);
    }
    pen.ball(lerpColor(skin, near(look, 0, 0.5), 0.5), 0, 0.34, 0.24, 0.17, 0, 0.026);
    pen.ball(look.ink, 0, 0.34, 0.12, 0.07);
    bubbles(pen, sea, [[0.5, 0.62, 0.07], [0.64, 0.76, 0.05], [-0.8, -0.62, 0.05]]);
  },
  // A diver waves
  (pen, sea) => {
    const { look, line, gold, colors, wear, sand } = sea;
    waterOf(pen, sea, true);
    seabed(pen, sand, 0.84);
    const suit = distinct(sea.water[1], [near(look, 38, 0.66), look.pale, look.ink], 80);
    pen.curve(line, 0.055, [[0.06, -0.62], [0.2, -0.86], [0.04, -1.2]]);
    pen.curve(colors[0], 0.032, [[0.06, -0.62], [0.2, -0.86], [0.04, -1.2]]);
    pen.limb(suit, [[-0.3, 0.16], [-0.58, 0.06], [-0.66, -0.3]], [0.13, 0.11, 0.09]);
    pen.ball(wear.skin, -0.67, -0.4, 0.085);
    for (const k of [-0.5, -0.1, 0.3, 0.7]) pen.limb(wear.skin, [polar(0.06, -1.7 + k, -0.67, -0.4), polar(0.17, -1.7 + k, -0.67, -0.4)], [0.026, 0.022], 0.02);
    for (const s of [-1, 1]) {
      pen.limb(suit, [[s * 0.15, 0.5], [s * 0.19, 0.8]], [0.15, 0.12]);
      pen.ball(line, s * 0.22, 0.9, 0.16, 0.08);
    }
    pen.limb(suit, [[0.3, 0.16], [0.5, 0.36], [0.36, 0.54]], [0.13, 0.11, 0.09]);
    pen.blob(suit, [[-0.32, 0.06], [0.32, 0.06], [0.34, 0.4], [0.26, 0.62], [-0.26, 0.62], [-0.34, 0.4]]);
    pen.box(line, -0.31, 0.46, 0.62, 0.08, 0.02);
    pen.box(gold, -0.08, 0.44, 0.16, 0.12, 0.02);
    pen.blob(gold, [[-0.36, 0.14], [-0.2, -0.02], [0.2, -0.02], [0.36, 0.14], [0.2, 0.24], [-0.2, 0.24]]);
    pen.ball(gold, 0, -0.24, 0.34);
    pen.ball(lerpColor(sea.water[0], look.pale, 0.35), 0, -0.23, 0.22);
    pen.clip((c) => c.arc(0, -0.23, 0.22, 0, TAU), () => pen.at(0, -0.17, 0.17, (h) => drawHead(h, { ...wear, hat: 'none' }, 0, 'laugh'), 0, false, 0.1));
    pen.arc(line, 0.03, 0, -0.23, 0.22, 0, TAU);
    pen.arc(look.pale, 0.03, 0, -0.24, 0.29, 3.5, 4.5);
    for (const s of [-1, 1]) pen.ball(gold, s * 0.34, -0.24, 0.05, 0.09);
    bubbles(pen, sea, [[0.44, -0.5, 0.08], [0.54, -0.7, 0.055], [0.42, -0.84, 0.04]]);
    pen.at(0.68, 0.06, 0.34, (f) => fish(f, colors[2 % colors.length], look.pale, 1), 0, true);
  },
  // An octopus holds on to the glass
  (pen, sea) => {
    const { look, line, colors, water } = sea;
    waterOf(pen, sea, false);
    const skin = distinct(water[1], [near(look, 340, 0.5), colors[0], look.pale], 95);
    const cup = lerpColor(skin, look.pale, 0.62);
    arm(pen, skin, cup, [[-0.3, 0.24], [-0.8, 0.04], [-0.9, -0.5], [-0.6, -0.72]], 0.17);
    arm(pen, skin, cup, [[0.3, 0.24], [0.76, 0.02], [0.92, -0.42], [0.66, -0.68]], 0.17);
    pen.blob(skin, [[0, -0.8], [0.42, -0.62], [0.5, -0.2], [0.34, 0.18], [0, 0.3], [-0.34, 0.18], [-0.5, -0.2], [-0.42, -0.62]]);
    arm(pen, skin, cup, [[-0.24, 0.16], [-0.56, 0.46], [-0.86, 0.36], [-0.8, 0.14]], 0.17);
    arm(pen, skin, cup, [[0.24, 0.16], [0.6, 0.42], [0.62, 0.8], [0.34, 0.84]], 0.17);
    arm(pen, skin, cup, [[-0.08, 0.2], [-0.24, 0.6], [-0.5, 0.82], [-0.7, 0.72]], 0.17);
    arm(pen, skin, cup, [[0.08, 0.2], [0.18, 0.58], [0.02, 0.88], [-0.16, 0.74]], 0.17);
    for (const s of [-1, 1]) {
      pen.ball(lerpColor(sea.gold, look.pale, 0.2), s * 0.2, -0.12, 0.13, 0.11);
      pen.box(line, s * 0.2 - 0.085, -0.145, 0.17, 0.05, 0.02, 0);
    }
    pen.arc(line, 0.03, 0, 0.04, 0.09, 0.3, 2.84);
    for (const [x, y, r] of [[-0.16, -0.56, 0.06], [0.06, -0.62, 0.045], [0.22, -0.46, 0.055]]) pen.disc(deep(look, skin, 0.24), x, y, r);
  },
  // Curtains, a sill and a flower pot
  (pen, sea) => {
    const { look, line, colors, weed, red } = sea;
    waterOf(pen, sea, true);
    pen.at(0.02, 0.1, 0.86, (f) => fish(f, distinct(sea.water[1], [colors[2 % colors.length], look.pale], 90), look.pale, 1));
    pen.at(-0.22, -0.46, 0.36, (f) => fish(f, distinct(sea.water[0], [colors[0], look.pale], 90), look.pale, 2), 0.1);
    const cloth = distinct(sea.water[1], [red, look.pale], 90);
    for (const s of [-1, 1]) {
      pen.form(cloth, (c) => {
        c.moveTo(s * 0.12, -1.1);
        c.bezierCurveTo(s * 0.24, -0.5, s * 0.6, -0.2, s * 0.74, 0.12);
        c.quadraticCurveTo(s * 0.62, 0.5, s * 0.6, 0.9);
        c.lineTo(s * 1.2, 1);
        c.lineTo(s * 1.2, -1.1);
        c.closePath();
      });
      for (let j = 0; j < 7; j++) for (let i = 0; i < 4; i++) {
        const [x, y] = [s * (0.52 + i * 0.17 + (j % 2) * 0.08), -0.9 + j * 0.27];
        if (Math.abs(x) > 0.36 + Math.max(0, 0.42 - Math.abs(y - 0.1)) * 0.9) pen.disc(look.pale, x, y, 0.034);
      }
      pen.curve(deep(look, cloth, 0.4), 0.025, [[s * 0.4, -0.9], [s * 0.66, -0.3], [s * 0.86, 0.1]]);
      pen.limb(sea.gold, [[s * 0.66, 0.1], [s * 0.98, 0.14]], [0.045, 0.045]);
    }
    pen.form(cloth, (c) => {
      c.moveTo(-1.1, -1.1);
      c.lineTo(1.1, -1.1);
      c.lineTo(1.1, -0.66);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.916 - i * 0.366, -0.5, 0.733 - i * 0.366, -0.68);
      c.closePath();
    });
    pen.box(near(look, 30, 0.5), -1.1, 0.66, 2.2, 0.14, 0);
    pen.poly(near(look, 16, 0.5), [[0.06, 0.38], [0.4, 0.38], [0.34, 0.68], [0.12, 0.68]]);
    for (const [x, y, k] of [[0.1, 0.0, 0], [0.24, -0.12, 1], [0.38, 0.04, 2]]) {
      pen.line(weed, 0.03, [0.23, 0.4], [x, y]);
      for (let i = 0; i < 5; i++) pen.ball([sea.gold, look.pale, sea.gold][k], ...polar(0.07, (i / 5) * TAU, x, y), 0.05, undefined, 0, 0.012);
      pen.disc(line, x, y, 0.035);
    }
  },
  // A ray, too wide for the glass
  (pen, sea) => {
    const { look, line, colors, water } = sea;
    waterOf(pen, sea, true);
    const back = distinct(water[1], [lerpColor(look.ink, water[2], 0.4), look.pale], 60);
    pen.curve(line, 0.05, [[0.24, 0.34], [0.44, 0.7], [0.4, 1.1]]);
    pen.blob(back, [[-0.1, -0.52], [0.26, -0.5], [0.8, -0.34], [1.4, -0.42], [0.96, 0.08], [0.4, 0.38], [0.14, 0.42], [-0.2, 0.34], [-0.8, 0.44], [-1.4, 0.24], [-0.86, -0.12], [-0.34, -0.36]]);
    for (const [x, y, r] of [[-0.5, 0.06, 0.07], [-0.28, 0.12, 0.05], [0.5, -0.1, 0.07], [0.3, 0.06, 0.05], [0.68, -0.18, 0.05], [-0.68, 0.14, 0.05]]) pen.disc(lerpColor(back, look.pale, 0.55), x, y, r, r * 0.7);
    pen.limb(back, [[-0.12, -0.46], [-0.18, -0.68]], [0.06, 0.05]);
    pen.limb(back, [[0.2, -0.46], [0.26, -0.68]], [0.06, 0.05]);
    for (const x of [-0.12, 0.2]) pen.disc(look.pale, x, -0.36, 0.045);
    for (const x of [-0.12, 0.2]) pen.disc(line, x, -0.365, 0.026);
    pen.curve(lerpColor(back, look.pale, 0.55), 0.028, [[-0.04, -0.24], [0.05, -0.2], [0.13, -0.24]]);
    for (const [x, y, k] of [[-0.62, 0.66, 0], [-0.32, 0.74, 1], [0.04, 0.68, 2]]) pen.at(x, y, 0.28, (f) => fish(f, colors[(k + 1) % colors.length], look.pale, 0), -0.1);
  },
  // Many small fish go round
  (pen, sea) => {
    const { look, colors } = sea;
    waterOf(pen, sea, false);
    const count = 26;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU * 2.02;
      const r = 0.34 + (i / count) * 0.5;
      pen.at(Math.cos(a) * r, Math.sin(a) * r * 0.9, 0.17 + (i / count) * 0.12, (f) => fish(f, colors[i % 3 === 0 ? 0 : 1 % colors.length], look.pale, 2), a + Math.PI / 2);
    }
    pen.at(0, 0.02, 0.44, (f) => {
      f.blob(sea.gold, [[0, -0.5], [0.14, -0.14], [0.5, -0.12], [0.22, 0.12], [0.32, 0.48], [0, 0.28], [-0.32, 0.48], [-0.22, 0.12], [-0.5, -0.12], [-0.14, -0.14]]);
      for (const s of [-1, 1]) f.disc(look.ink, s * 0.1, 0, 0.04);
      f.arc(look.ink, 0.03, 0, 0.06, 0.07, 0.3, 2.8);
    });
  },
];

const DEEP: readonly View[] = [
  // Tea in the wreck
  (pen, sea) => {
    const { look, line, colors, gold, weed, sand } = sea;
    waterOf(pen, sea, false);
    const wood = lerpColor(near(look, 24, 0.38), sea.water[2], 0.3);
    pen.at(0.1, 0.1, 1, (ship) => {
      ship.poly(wood, [[-1.1, -0.42], [-0.3, -0.24], [0.5, -0.2], [1.1, -0.36], [0.94, 0.6], [-0.86, 0.6]]);
      for (const y of [-0.06, 0.16, 0.38]) ship.line(deep(look, wood, 0.4), 0.03, [-1, y - 0.08], [1, y - 0.04]);
      ship.limb(wood, [[-0.3, -0.24], [-0.36, -1.1]], [0.06, 0.045]);
      ship.line(wood, 0.05, [-0.76, -0.7], [0.08, -0.86]);
      ship.poly(lerpColor(look.pale, sea.water[1], 0.5), [[-0.68, -0.68], [0.02, -0.8], [-0.04, -0.42], [-0.2, -0.5], [-0.34, -0.36], [-0.52, -0.46]]);
      ship.blob(sea.water[2], [[0.3, 0], [0.62, -0.06], [0.72, 0.2], [0.5, 0.34], [0.28, 0.22]]);
    }, -0.12);
    seabed(pen, sand, 0.72);
    // The table is laid
    pen.at(-0.02, 0.62, 1, (t) => {
      t.limb(line, [[0, -0.2], [0, 0.18]], [0.045, 0.08]);
      t.ball(look.pale, 0, -0.22, 0.42, 0.1);
      t.form(look.pale, (c) => {
        c.moveTo(-0.42, -0.22);
        for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.35 + i * 0.14, -0.02, -0.28 + i * 0.14, -0.1);
        c.lineTo(0.42, -0.22);
        c.quadraticCurveTo(0, -0.06, -0.42, -0.22);
      });
      t.ball(colors[0], 0.02, -0.38, 0.14, 0.12);
      t.poly(colors[0], [[0.14, -0.38], [0.3, -0.5], [0.16, -0.32]]);
      t.arc(line, 0.03, -0.14, -0.38, 0.07, 1.8, 4.6);
      t.ball(gold, 0.02, -0.51, 0.03);
      for (const x of [-0.28, 0.27]) t.poly(gold, [[x - 0.06, -0.34], [x + 0.06, -0.34], [x + 0.035, -0.24], [x - 0.035, -0.24]]);
    });
    pen.at(-0.62, 0.78, 0.62, (p) => crab(p, near(look, 8, 0.5)));
    pen.at(0.6, 0.38, 0.66, (f) => {
      fish(f, colors[1 % colors.length], look.pale, 1);
      f.box(line, 0.02, -0.62, 0.3, 0.24, 0.02);
      f.box(line, -0.08, -0.42, 0.5, 0.06, 0.02);
    }, 0, true);
    seaweed(pen, weed, -0.9, 0.7);
  },
  // An anglerfish reads in its own light
  (pen, sea) => {
    const { look, line, glow } = sea;
    waterOf(pen, sea, false);
    const skin = lerpColor(lerpColor(look.ink, look.pale, 0.34), near(look, 280, 0.4), 0.4);
    for (const [r, a] of [[0.62, 0.14], [0.44, 0.2], [0.28, 0.34]]) pen.disc(withAlpha(glow, a), 0.48, -0.42, r);
    pen.poly(deep(look, skin, 0.3), [[-0.6, 0.1], [-0.98, -0.16], [-0.9, 0.12], [-1, 0.42]]);
    pen.blob(deep(look, skin, 0.3), [[-0.4, -0.34], [-0.24, -0.6], [0, -0.42]]);
    pen.blob(skin, [[-0.66, 0.1], [-0.4, -0.32], [0.04, -0.46], [0.36, -0.24], [0.42, 0.02], [0.5, 0.38], [0.2, 0.62], [-0.24, 0.58]]);
    pen.curve(line, 0.045, [[0.04, -0.44], [0.12, -0.72], [0.36, -0.7], [0.48, -0.5]]);
    pen.curve(skin, 0.02, [[0.04, -0.44], [0.12, -0.72], [0.36, -0.7], [0.48, -0.5]]);
    pen.ball(glow, 0.48, -0.42, 0.1);
    pen.form(line, (c) => {
      c.moveTo(0.46, 0.02);
      c.quadraticCurveTo(0.16, 0.12, 0.02, 0.06);
      c.quadraticCurveTo(0.1, 0.34, 0.5, 0.32);
      c.closePath();
    });
    for (let i = 0; i < 4; i++) {
      pen.facet(look.pale, [0.12 + i * 0.09, 0.08], [0.18 + i * 0.09, 0.07], [0.155 + i * 0.09, 0.2]);
      pen.facet(look.pale, [0.16 + i * 0.08, 0.31], [0.22 + i * 0.08, 0.32], [0.195 + i * 0.08, 0.2]);
    }
    // Reading glasses with green glass
    for (const x of [0.06, 0.28]) {
      pen.ball(lerpColor(near(look, 150, 0.6), look.pale, 0.2), x, -0.14, 0.1, undefined, 0, 0.03);
      pen.disc(look.ink, x + 0.02, -0.12, 0.035);
    }
    pen.limb(deep(look, skin, 0.2), [[0.0, 0.42], [0.26, 0.56], [0.46, 0.52]], [0.1, 0.07, 0.04]);
    pen.at(0.66, 0.42, 1, (b) => {
      b.poly(near(look, 5, 0.46), [[-0.24, -0.16], [0.02, -0.1], [0.28, -0.18], [0.28, 0.16], [0.02, 0.24], [-0.24, 0.18]]);
      b.poly(look.pale, [[-0.2, -0.18], [0.02, -0.1], [0.02, 0.18], [-0.2, 0.12]], 0.016);
      b.poly(look.pale, [[0.24, -0.2], [0.02, -0.1], [0.02, 0.18], [0.24, 0.1]], 0.016);
      for (const y of [-0.06, 0.02, 0.09]) for (const s of [-1, 1]) b.line(line, 0.014, [0.02 + s * 0.06, y - 0.015], [0.02 + s * 0.17, y - 0.045]);
    }, -0.1);
  },
  // Jellyfish as lamps
  (pen, sea) => {
    const { look, glow, colors } = sea;
    waterOf(pen, sea, false);
    [[-0.34, -0.2, 0.44, 0], [0.44, 0.16, 0.34, 1], [0.34, -0.66, 0.2, 2], [-0.52, 0.66, 0.2, 1]].forEach(([x, y, r, k]) => {
      const color = lerpColor([glow, colors[0], colors[1 % colors.length]][k], look.pale, 0.35);
      pen.disc(withAlpha(color, 0.2), x, y, r * 1.35);
      for (let i = 0; i < 5; i++) pen.curve(color, 0.03, Array.from({ length: 5 }, (_, j): Dot => [x + (i - 2) * r * 0.34 + (j % 2 ? 0.05 : -0.04), y + j * r * 0.44]));
      pen.form(color, (c) => {
        c.moveTo(x - r, y + r * 0.12);
        c.bezierCurveTo(x - r, y - r * 1.16, x + r, y - r * 1.16, x + r, y + r * 0.12);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(x + r - (i + 0.5) * r * 0.5, y + r * 0.34, x + r - (i + 1) * r * 0.5, y + r * 0.12);
        c.closePath();
      });
      for (const [dx, dy] of [[-0.4, -0.3], [0.1, -0.5], [0.46, -0.24]]) pen.disc(look.pale, x + dx * r, y + dy * r, r * 0.1);
      if (r > 0.3) {
        for (const s of [-1, 1]) pen.disc(look.ink, x + s * r * 0.24, y - r * 0.08, 0.03);
        pen.arc(look.ink, 0.022, x, y - r * 0.02, r * 0.12, 0.3, 2.8);
      }
    });
  },
  // A small submarine looks back
  (pen, sea) => {
    const { look, line, gold, glow, wear, colors } = sea;
    waterOf(pen, sea, false);
    pen.facet(withAlpha(glow, 0.32), [0.62, 0.08], [1.2, -0.34], [1.2, 0.74]);
    pen.at(-0.12, 0.06, 1, (s) => {
      const hull = distinct(sea.water[1], [gold, look.pale], 80);
      s.ball(line, -0.72, 0.04, 0.05, 0.26);
      s.poly(deep(look, hull, 0.24), [[-0.56, 0], [-0.76, -0.24], [-0.64, 0.04], [-0.76, 0.32]]);
      s.box(deep(look, hull, 0.24), -0.16, -0.52, 0.28, 0.24, [0.06, 0.06, 0, 0]);
      s.line(line, 0.05, [0, -0.5], [0, -0.72], [0.14, -0.72]);
      s.blob(hull, [[-0.62, 0.04], [-0.34, -0.3], [0.26, -0.34], [0.62, -0.12], [0.68, 0.1], [0.44, 0.36], [-0.3, 0.38]]);
      s.ball(colors[0], 0.16, 0.0, 0.25);
      s.ball(lerpColor(glow, look.pale, 0.3), 0.16, 0.0, 0.18);
      s.clip((c) => c.arc(0.16, 0, 0.18, 0, TAU), () => s.at(0.16, 0.04, 0.12, (h) => drawHead(h, { ...wear, hat: 'cap', hatColor: colors[0] }, 0, 'open'), 0, false, 0.1));
      s.ball(lerpColor(glow, look.pale, 0.3), -0.3, 0.0, 0.1);
      s.ball(glow, 0.68, 0.1, 0.08);
    }, 0.06);
    bubbles(pen, sea, [[-0.84, -0.3, 0.06], [-0.76, -0.5, 0.045], [-0.86, -0.64, 0.03]]);
  },
  // A treasure chest is somebody's bed
  (pen, sea) => {
    const { look, line, gold, sand, weed, colors, glow } = sea;
    waterOf(pen, sea, false);
    pen.disc(withAlpha(glow, 0.18), 0, 0.1, 0.8);
    seabed(pen, sand, 0.6);
    const wood = near(look, 24, 0.4);
    pen.form(deep(look, wood, 0.2), (c) => {
      c.moveTo(-0.56, 0.08);
      c.bezierCurveTo(-0.66, -0.5, 0.5, -0.54, 0.5, 0.04);
      c.closePath();
    });
    for (const x of [-0.3, 0.02, 0.32]) pen.line(gold, 0.05, [x - 0.04, -0.32], [x, 0.06]);
    pen.box(look.pale, -0.46, -0.02, 0.36, 0.16, 0.06);
    const eel = distinct(wood, [weed, look.pale], 80);
    pen.limb(eel, [[0.3, 0.18], [0, 0.1], [-0.24, 0.02], [-0.32, -0.04]], [0.09, 0.11, 0.12, 0.13]);
    for (const s of [-1, 1]) pen.arc(line, 0.026, -0.3 + s * 0.07, -0.08, 0.04, 0.1, Math.PI - 0.1);
    pen.box(colors[0], -0.16, 0.06, 0.62, 0.16, 0.04);
    for (let i = 0; i < 5; i++) pen.disc(look.pale, -0.08 + i * 0.12, 0.12, 0.03);
    pen.box(wood, -0.56, 0.16, 1.06, 0.48, 0.02);
    for (const x of [-0.46, 0.3]) pen.box(gold, x, 0.16, 0.1, 0.48, 0, 0.016);
    pen.box(gold, -0.12, 0.12, 0.18, 0.2, 0.03);
    pen.disc(line, -0.03, 0.2, 0.03);
    for (const [x, y] of [[-0.8, 0.72], [-0.68, 0.8], [0.66, 0.66], [0.78, 0.74], [0.6, 0.82]]) pen.ball(gold, x, y, 0.07, 0.05, 0, 0.016);
    seaweed(pen, weed, 0.84, 0.9, -0.1);
    seaweed(pen, weed, -0.88, 0.6);
    bubbles(pen, sea, [[-0.12, -0.42, 0.06], [0.04, -0.6, 0.09], [0.26, -0.76, 0.12]]);
  },
  // A giant squid has found the window too
  (pen, sea) => {
    const { look, line, gold, water } = sea;
    waterOf(pen, sea, false);
    const skin = distinct(water[2], [near(look, 8, 0.5), look.pale], 90);
    const cup = lerpColor(skin, look.pale, 0.6);
    pen.form(skin, (c) => {
      c.moveTo(-1.2, -0.4);
      c.bezierCurveTo(-0.6, -0.96, 0.4, -0.9, 0.5, -0.24);
      c.bezierCurveTo(0.54, 0.3, -0.3, 0.7, -1.2, 0.6);
      c.closePath();
    });
    pen.ball(lerpColor(gold, look.pale, 0.2), -0.1, -0.14, 0.4, 0.38);
    pen.ball(line, -0.04, -0.12, 0.2, 0.24);
    pen.disc(look.pale, -0.12, -0.24, 0.07);
    pen.arc(deep(look, skin, 0.35), 0.045, -0.1, -0.12, 0.5, 3.4, 5.6);
    arm(pen, skin, cup, [[0.36, 0.12], [0.7, 0.3], [0.86, 0.0], [0.7, -0.3], [0.56, -0.1]], 0.13);
    arm(pen, skin, cup, [[0.1, 0.36], [0.42, 0.6], [0.8, 0.62], [0.86, 0.36]], 0.14);
    arm(pen, skin, cup, [[-0.3, 0.46], [-0.1, 0.84], [0.3, 0.92], [0.5, 0.78]], 0.15);
  },
];

/** The small windows show one thing each */
const SMALL: readonly View[] = [
  (pen, sea) => {
    waterOf(pen, sea, false);
    pen.at(0, 0, 1.15, (f) => fish(f, distinct(sea.water[1], [sea.colors[0], sea.look.pale], 90), sea.look.pale, 0));
  },
  (pen, sea) => {
    // Seahorse
    waterOf(pen, sea, false);
    const color = distinct(sea.water[1], [sea.gold, sea.look.pale], 80);
    pen.limb(color, [[0.1, -0.5], [-0.1, -0.2], [0.14, 0.2], [0.06, 0.56], [-0.2, 0.6], [-0.18, 0.4]], [0.16, 0.13, 0.2, 0.12, 0.08, 0.04]);
    pen.limb(color, [[0.12, -0.54], [0.5, -0.42]], [0.15, 0.06]);
    pen.blob(sea.colors[0], [[-0.04, -0.06], [-0.34, -0.16], [-0.3, 0.16], [0, 0.18]]);
    pen.disc(sea.look.ink, 0.16, -0.56, 0.05);
    for (const [x, y] of [[-0.04, -0.68], [0.1, -0.74]]) pen.line(sea.line, 0.05, [x + 0.03, y + 0.08], [x, y - 0.04]);
  },
  (pen, sea) => {
    waterOf(pen, sea, true);
    bubbles(pen, sea, [[-0.3, 0.44, 0.24], [0.26, 0.1, 0.3], [-0.24, -0.34, 0.2], [0.3, -0.6, 0.15]]);
  },
  (pen, sea) => {
    // Starfish on the glass
    waterOf(pen, sea, false);
    const color = distinct(sea.water[1], [near(sea.look, 15, 0.56), sea.look.pale], 80);
    pen.blob(color, Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.3 : 0.76, (i / 10) * TAU - 1.4)));
    for (let i = 0; i < 5; i++) for (const r of [0.2, 0.36, 0.52]) pen.disc(sea.look.pale, ...polar(r, (i / 5) * TAU - 1.4), 0.05);
  },
  (pen, sea) => {
    // Weed, and two eyes in it
    waterOf(pen, sea, false);
    for (const [x, h, l] of [[-0.66, 1.5, 0.12], [-0.3, 1.2, -0.14], [0.36, 1.3, 0.14], [0.7, 1.6, -0.1]]) seaweed(pen, sea.weed, x, h, l);
    for (const s of [-1, 1]) {
      pen.ball(sea.gold, 0.04 + s * 0.16, 0, 0.13);
      pen.disc(sea.look.ink, 0.06 + s * 0.16, 0.02, 0.06);
    }
  },
  (pen, sea) => {
    // Somebody swims past, only the flippers are left
    waterOf(pen, sea, true);
    for (const [s, y] of [[-1, 0], [1, 0.24]]) {
      pen.limb(sea.wear.skin, [[-1.2, -0.3 + y], [-0.3, -0.16 + y]], [0.16, 0.1]);
      pen.poly(sea.colors[s < 0 ? 0 : 1 % sea.colors.length], [[-0.34, -0.26 + y], [0.0, -0.34 + y], [0.62, -0.3 + y], [0.64, 0.08 + y], [-0.02, 0.0 + y], [-0.36, -0.06 + y]]);
      for (const k of [0, 1]) pen.line(sea.line, 0.03, [0.08, -0.24 + k * 0.12 + y], [0.54, -0.22 + k * 0.16 + y]);
    }
  },
];

// ── Brass ─────────

function porthole(pen: Pen, sea: Sea, view: View, ring: number, metal: string, turn: number, hinge: boolean) {
  const { look, line } = sea;
  const { pixel } = pen;
  const bright = lerpColor(metal, look.pale, 0.55);
  const dark = deep(look, metal, 0.4);
  pen.disc(withAlpha(look.ink, 0.24), 0.05, 0.08, 1.03);
  // Hinge and lock
  if (hinge) {
    for (const y of [-0.16, 0.16]) pen.box(metal, -1.16, y - 0.09, 0.3, 0.18, 0.05);
    pen.box(dark, -1.19, -0.24, 0.11, 0.48, 0.05);
  }
  pen.box(metal, 0.86, -0.1, 0.28, 0.2, 0.06);
  pen.limb(metal, [[1.13, -0.17], [1.1, 0], [1.13, 0.17]], [0.06, 0.05, 0.06]);
  pen.ball(metal, 0, 0, 1);
  pen.arc(dark, 0.05, 0, 0, 1 - ring * 0.13, 0, TAU);
  pen.arc(bright, 0.045, 0, 0, 1 - ring * 0.07, Math.PI * 1.04, Math.PI * 1.5);
  const glass = 1 - ring;
  const count = pixel > 60 ? 10 : 6;
  for (let i = 0; i < count; i++) {
    const [x, y] = polar(1 - ring * 0.54, ((i + 0.5) / count) * TAU + turn);
    pen.ball(bright, x, y, ring * 0.24, undefined, 0, 0.014);
    if (pixel > 50) pen.line(dark, ring * 0.09, polar(ring * 0.15, turn * 3 + i * 1.3, x, y), polar(-ring * 0.15, turn * 3 + i * 1.3, x, y));
  }
  pen.ball(dark, 0, 0, glass + 0.045);
  pen.clip((c) => c.arc(0, 0, glass, 0, TAU), () => {
    pen.at(0, 0, glass, (p) => view(p, sea), 0, false, 0.026);
    // The glass itself
    for (const [x, w] of [[-0.62, 0.16], [-0.36, 0.06]]) pen.facet(withAlpha(look.pale, 0.2), [x + 0.5, -1], [x + 0.5 + w, -1], [x - 0.5 + w, 1], [x - 0.5, 1]);
  });
  pen.arc(line, 0.025, 0, 0, glass, 0, TAU);
  pen.arc(withAlpha(look.ink, 0.3), 0.05, 0, 0, glass - 0.03, Math.PI * 1.05, Math.PI * 1.75);
  pen.arc(look.pale, 0.04, 0, 0, 1 - ring * 0.07, Math.PI * 1.2, Math.PI * 1.32);
}

function rope(pen: Pen, color: string, line: string, points: readonly Dot[], half = 0.03) {
  pen.limb(color, points, points.map(() => half));
  const spots = sampleLimb(points, [half], 14);
  for (let i = 1; i < spots.length - 1; i++) {
    const [[x, y], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x);
    pen.line(line, 0.009, polar(half, a + Math.PI / 2 + 0.6, x, y), polar(-half, a + Math.PI / 2 + 0.6, x, y));
  }
}

// scheme-mode: semantic — bg for the painted wall, foregrounds for brass, water and what lives in it
export const portholeOceanViews: PatternGenerator = {
  name: 'porthole-ocean-views',
  displayName: 'Porthole Ocean Views',
  description:
    'A riveted ship wall of heavy brass portholes, each with another part of the ocean: a storm, a calm evening, a whale eye, a diver who waves, tea in a shipwreck, a fish who looks in and one window with curtains.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const portholeSize = getParam(options, paramDefs, 'portholeSize');
    const depths = getParam(options, paramDefs, 'depths');
    const brass = getParam(options, paramDefs, 'brass');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 62);
    const [slideX, slideY, firstView, firstSmall, firstHue, viewStep, tilt] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // From the sunny top of the picture to its dark bottom
    const visible = halfY / getOversampleScale(options);
    const [across, down] = [2.02, 1.36];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.7];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single
      ? [0.3, 0.7, 0.5].map((level) => toned(look, look.brights[0], level))
      : look.brights.map((color, i) => toned(look, color, 0.54 + [0, 0.1, -0.08][i % 3]));
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 205);
    const hue = colors[Math.floor(firstHue * colors.length)];
    const gold = near(look, 44, 0.72);
    const metals = [lerpColor(gold, near(look, 30, 0.6), 0.25), lerpColor(gold, near(look, 20, 0.5), 0.6), lerpColor(gold, pale, 0.2)];

    // The wall is made of plates
    const wall = night ? toned(look, lerpColor(bg, hue, 0.6), 0.24) : toned(look, lerpColor(bg, hue, look.single ? 0.3 : 0.42), look.single ? 0.7 : 0.66);
    const plate = [wall, lerpColor(wall, night ? ink : pale, 0.12), lerpColor(wall, hue, 0.16)];
    const seam = deep(look, wall, 0.45);
    const [wide, high] = [2.3, 0.9];
    for (let j = Math.floor((-halfY - offY) / high) - 1; j * high + offY < halfY; j++) for (let i = Math.floor((-halfX - offX) / wide) - 2; i * wide + offX < halfX; i++) {
      const [x, y] = [i * wide + offX + wrap(j, 2) * wide * 0.5, j * high + offY];
      if (x > halfX || x + wide < -halfX) continue;
      pen.form(plate[Math.floor(cellAt(j, i, 7)() * plate.length)], (c) => c.rect(x, y, wide, high), 0.014, seam);
      pen.line(lerpColor(wall, pale, 0.4), 0.012, [x + 0.03, y + 0.025], [x + wide - 0.03, y + 0.025]);
      for (let k = 0; k < 14; k++) for (const edge of [0.07, high - 0.07]) {
        const px = x + ((k + 0.5) * wide) / 14;
        pen.disc(seam, px + 0.008, y + edge + 0.01, 0.024);
        pen.disc(lerpColor(wall, pale, 0.34), px, y + edge, 0.02);
      }
      for (let k = 1; k < 5; k++) for (const edge of [0.07, wide - 0.07]) {
        pen.disc(seam, x + edge + 0.008, y + 0.07 + (k * (high - 0.14)) / 5 + 0.01, 0.024);
        pen.disc(lerpColor(wall, pale, 0.34), x + edge, y + 0.07 + (k * (high - 0.14)) / 5, 0.02);
      }
    }

    const seaAt = (y: number, place: readonly [number, number, number]): Sea => {
      const t = Math.max(0, Math.min(1, (y / visible + 0.9) / 1.8)) * depths;
      const level = mix(look.single ? 0.8 : 0.72, 0.13, t);
      const own = wearAt(...place);
      const roll = own();
      return {
        look,
        line,
        water: [toned(look, blue, Math.min(0.86, level + 0.14)), toned(look, blue, level), toned(look, blue, Math.max(0.08, level - 0.13))],
        glow: near(look, 58, 0.86),
        sand: toned(look, look.single ? blue : lerpColor(near(look, 38, 0.7), blue, 0.3), mix(0.78, 0.36, t)),
        gold: near(look, 45, 0.76),
        red: near(look, 5, 0.46),
        weed: toned(look, look.single ? blue : nearestHue(look.brights, 145), mix(0.5, 0.34, t)),
        colors: colors.map((_, i) => colors[(i + Math.floor(roll * 7)) % colors.length]),
        wear: wearOf(look, own, bg, colors),
        roll,
      };
    };
    const zoneOf = (y: number) => {
      const t = (y / visible + 1) / 2;
      return t < 0.32 ? SHALLOW : t < 0.68 ? MIDDLE : DEEP;
    };
    const steps = viewStep < 0.5 ? 1 : -1;

    const rows: number[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) rows.push(row);
    const cells = rows.flatMap((row) => {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const list: { row: number; col: number; x: number; y: number }[] = [];
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) list.push({ row, col, x: shift + col * across, y: offY + row * down });
      return list;
    });
    // Ropes hang from hook to hook, behind the brass
    const hemp = lerpColor(near(look, 38, 0.72), pale, 0.25);
    for (const { row, col, x, y } of cells) {
      const [sag, there] = rolls(cellAt(row, col, 3), 2);
      if (there > 0.75) continue;
      const [a, b]: Dot[] = [[x - across * 0.5, y - 0.42], [x + across * 0.5, y - 0.42]];
      pen.arc(line, 0.05, b[0], b[1] - 0.02, 0.05, 0, TAU);
      pen.arc(metals[1], 0.026, b[0], b[1] - 0.02, 0.05, 0, TAU);
      pen.arc(line, 0.05, a[0], a[1] - 0.02, 0.05, 0, TAU);
      pen.arc(metals[1], 0.026, a[0], a[1] - 0.02, 0.05, 0, TAU);
      rope(pen, hemp, deep(look, hemp, 0.6), [a, [x - across * 0.25, y + 0.5 + sag * 0.12], [x, y + 0.74 + sag * 0.16], [x + across * 0.25, y + 0.5 + sag * 0.12], b]);
    }
    for (const { row, col, x, y } of cells) {
      const [size, turn, metal, small, smallKind, tenant, dx, dy] = rolls(cellAt(row, col), 8);
      const serial = col + row * 4;
      const zone = zoneOf(y);
      const view = zone[wrap(serial * steps + Math.floor(firstView * zone.length), zone.length)];
      const r = (0.62 + size * 0.09) * portholeSize;
      const [px, py] = [x + (dx - 0.5) * 0.08, y + (dy - 0.5) * 0.12];
      const hidden = px - r * 1.2 > halfX || px + r * 1.2 < -halfX || py - r * 1.2 > halfY || py + r * 1.2 < -halfY;
      if (!hidden) pen.at(px, py, r, (p) => porthole(p, seaAt(y, [row, col, 0]), view, 0.2 * brass, metals[Math.floor(metal * metals.length)], turn, true), (turn - 0.5) * 0.24 * (tilt < 0.5 ? 1 : 0.6), false, 0.022);
      // A small one in the gap to the right
      const [gx, gy] = [x + across * 0.5 + (dy - 0.5) * 0.06, y + (dx - 0.5) * 0.16];
      const gap = 0.215 * mix(1.2, 0.95, (portholeSize - 0.8) / 0.35);
      if (small < 0.7) {
        pen.at(gx, gy, gap, (p) => porthole(p, seaAt(y, [row, col, 1]), SMALL[wrap(serial + Math.floor(firstSmall * SMALL.length) + Math.floor(smallKind * 2), SMALL.length)], 0.24 * brass, metals[Math.floor(turn * metals.length)], size, false), 0, false, 0.05);
        if (tenant < 0.34) pen.at(gx - 0.02, gy - gap * 0.98, 0.3, (p) => drawCat(p, near(look, 28, 0.6), line, tenant < 0.17 ? 'sleep' : 'sit'), 0, dy < 0.5, 0.04);
      } else {
        // A lamp in a cage
        pen.at(gx, gy, 1, (lamp) => {
          lamp.line(line, 0.05, [0, -0.3], [0, -0.16]);
          lamp.box(metals[0], -0.07, -0.2, 0.14, 0.07, 0.02);
          lamp.disc(withAlpha(near(look, 52, 0.86), 0.3), 0, -0.02, 0.24);
          lamp.form(lerpColor(near(look, 52, 0.86), pale, 0.3), (c) => c.ellipse(0, -0.01, 0.1, 0.13, 0, 0, TAU));
          for (const k of [-0.05, 0, 0.05]) lamp.curve(metals[1], 0.018, [[k, -0.13], [k * 2.3, 0], [k * 0.6, 0.14]]);
          lamp.line(metals[1], 0.018, [-0.11, 0], [0.11, 0]);
        });
      }
    }
    ctx.restore();
  },
};
