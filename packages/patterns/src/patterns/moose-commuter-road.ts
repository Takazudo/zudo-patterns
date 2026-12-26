import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mooseSize', label: 'Moose Size', min: 0.7, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'luggage', label: 'Luggage', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Pastels and dark mixtures get a stronger end for outlines and faces
  if (contrastRatio(pale, ink) < 4.5) {
    if (lightness(bg) < contrastRatio(bg, '#ffffff')) pale = lerpColor(pale, '#ffffff', 0.55);
    else ink = lerpColor(ink, '#000000', 0.62);
  }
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

/** The palette's colour closest to a hue, at a lightness from 0 to 100. It stays strong, where a mix with cream or black gets dull. */
function vivid(look: Look, hue: number, lightness: number, most = 55): string {
  if (look.single) return lerpColor(look.ink, look.pale, lightness / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'beret' | 'crown' | 'bath' | 'sailor';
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
  /** Rims of glasses */
  specs?: string;
  /** Ornament on the body, for example of a knitted jumper: `at` gives a place along the back (0 to 1) and across it */
  weave?: (pen: Pen, at: (along: number, across: number) => Dot) => void;
  /** Soft slippers with a ball of this colour */
  pom?: string;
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
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, specs }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'specs'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor, specs }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban' || hat === 'bath' || hat === 'crown';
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
  if (specs) for (const side of [-1, 1]) {
    pen.disc(withAlpha(specs, 0.25), cx + side * gap, 0.02, front ? 0.27 : 0.21, 0.27);
    pen.stroke(specs, 0.09, (c) => c.ellipse(cx + side * gap, 0.02, front ? 0.27 : 0.21, 0.27, 0, 0, TAU));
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
  else if (hat === 'beret') {
    pen.ball(color, front ? 0.1 : -0.14, -0.86, 1.16, 0.46, front ? 0.12 : -0.16);
    pen.line(color, 0.16, [-0.02, -1.24], [0.04, -1.48]);
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1.0, -1.42], [-0.46, -1.02], [0, -1.6], [0.46, -1.02], [1.0, -1.42], [0.86, -0.54]]);
    for (const x of [-0.5, 0, 0.5]) pen.disc(distinct(color, [near(look, 350, 0.45), look.pale, look.ink]), x, -0.74, 0.11);
  } else if (hat === 'bath') {
    pen.form(color, dome(-0.34, -1.52));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.4], [0, -0.58], [1.0, -0.46]], [0.1, 0.1, 0.1]);
    for (const [x, y] of [[-0.5, -0.86], [0.02, -1.0], [0.5, -0.84]]) pen.disc(light(look, color, 0.55), x, y, 0.13);
  } else if (hat === 'sailor') {
    pen.ball(color, 0, -1.02, 1.12, 0.34);
    pen.form(distinct(color, [near(look, 215, 0.3), look.ink]), (c) => c.roundRect(-0.94, -0.92, 1.88, 0.4, 0.1));
    if (!front) pen.limb(distinct(color, [near(look, 215, 0.3), look.ink]), [[-0.9, -0.7], [-1.3, -0.4], [-1.35, 0]], [0.09, 0.09, 0.06]);
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

/** A pigeon, a sparrow or a gull: about one unit long */
function drawBird(pen: Pen, body: string, wing: string, beak: string, pecks = false) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.18], [x + 0.02, 0]);
  pen.blob(body, [[-0.72, -0.32], [-0.3, -0.52], [0.1, -0.6], [0.34, -0.5], [0.36, -0.28], [0.1, -0.13], [-0.26, -0.16]]);
  const [hx, hy] = pecks ? [0.5, -0.2] : [0.32, -0.7];
  pen.limb(body, [[0.2, -0.42], [hx, hy]], [0.17, 0.14]);
  pen.facet(beak, [hx + 0.1, hy - 0.07], [hx + (pecks ? 0.22 : 0.32), hy + (pecks ? 0.16 : 0.02)], [hx + 0.08, hy + 0.08]);
  pen.disc(look.ink, hx + 0.04, hy - 0.03, 0.032);
  pen.blob(wing, [[-0.62, -0.3], [-0.2, -0.5], [0.16, -0.44], [0.08, -0.26], [-0.24, -0.22]]);
}

// ── The colours of the scene ─────────

interface Kit {
  look: Look;
  /** Strong colours for cloth and paint */
  colors: readonly string[];
  /** The palette's colour closest to a hue, from dark (0) to light (100) */
  tint: (hue: number, lightness: number, most?: number) => string;
  /** Outlines, eyes */
  line: string;
  red: string;
  gold: string;
  green: string;
  brown: string;
  blue: string;
  coal: string;
}

function kitOf(look: Look): Kit {
  const tint = (hue: number, lightness: number, most?: number) => vivid(look, hue, lightness, most);
  return {
    look,
    colors: look.brights,
    tint,
    line: deep(look, look.ink, 0),
    red: tint(6, 48, 62),
    gold: tint(44, 62, 68),
    green: tint(135, 36, 42),
    brown: tint(26, 36, 40),
    blue: tint(212, 42, 48),
    coal: lerpColor(look.ink, look.pale, 0.14),
  };
}

/** One of the colours, whatever the number */
const colorAt = ({ colors }: Kit, i: number) => colors[wrap(i, colors.length)];

function drawGoat(pen: Pen, { look, line, tint }: Kit, fur: string) {
  for (const x of [-0.3, 0.14]) pen.limb(deep(look, fur, 0.28), [[x, -0.4], [x + 0.03, -0.02]], [0.06, 0.035]);
  pen.limb(fur, [[-0.42, -0.62], [-0.54, -0.76]], [0.06, 0.03]);
  pen.blob(fur, [[-0.46, -0.6], [-0.2, -0.76], [0.2, -0.72], [0.36, -0.5], [0.16, -0.32], [-0.36, -0.34]]);
  for (const x of [-0.38, 0.22]) pen.limb(fur, [[x, -0.42], [x, -0.03]], [0.075, 0.04]);
  pen.limb(fur, [[0.22, -0.6], [0.42, -0.84]], [0.14, 0.1]);
  for (const k of [0, 0.08]) pen.limb(tint(40, 78, 30), [[0.4 + k, -0.96], [0.32 + k, -1.12], [0.16 + k, -1.18]], [0.032, 0.026, 0.01]);
  pen.blob(fur, [[0.32, -0.98], [0.5, -0.98], [0.72, -0.8], [0.68, -0.7], [0.48, -0.74], [0.34, -0.84]]);
  pen.blob(deep(look, fur, 0.25), [[0.36, -0.94], [0.2, -0.86], [0.24, -0.76], [0.38, -0.84]]);
  pen.disc(line, 0.52, -0.87, 0.028);
  pen.limb(deep(look, fur, 0.2), [[0.58, -0.7], [0.55, -0.56]], [0.035, 0.012]);
}

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── The stage ─────────

interface Stage extends Kit {
  pen: Pen;
  /** Half of the picture's size in drawing units */
  halfX: number;
  halfY: number;
  /** One of the strong colours, turned by the seed */
  at: (i: number) => string;
  /** A colour that stands out from another one */
  on: (behind: string, i?: number) => string;
  /** The clothes of the person with this number */
  wearAt: (n: number, behind?: string) => Wear;
  /** The random numbers of a place */
  own: (count: number, ...place: number[]) => number[];
}

/** Draws three numbers from `rand`. The caller restores the context. */
function stageFor(ctx: Ctx, options: PatternOptions, colors: { bg: string; fgColors: readonly string[] }, unit: number, rim: number): Stage {
  const look = lookOf(colors.bg, colors.fgColors);
  const kit = kitOf(look);
  const [turn] = rolls(forkRand(options.rand), 1);
  const placeAt = forkPlaces(options.rand);
  const wearAt = forkPlaces(options.rand);
  const first = Math.floor(turn * 30);
  return {
    ...kit,
    ...stageOf(ctx, options, look, unit, rim),
    at: (i) => colorAt(kit, i + first),
    on: (behind, i = 0) => distinct(behind, [colorAt(kit, i + first + 1), look.pale, kit.gold, kit.coal], 120),
    wearAt: (n, behind = look.bg) => wearOf(look, wearAt(n, 3), behind, kit.colors),
    own: (count, ...place) => rolls(placeAt(...place), count),
  };
}

/** The whole numbers whose places, `step` apart from `from`, can show between -half and half */
function placesIn(half: number, from: number, step: number, margin: number): number[] {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
}

/** A colour for a surface: light by day, dark at night, and a mix of the two ends when there is only one colour */
function ground({ look, tint }: Kit, hue: number, day: number, dark: number, most = 48): string {
  const { ink, pale, night, single } = look;
  return single ? lerpColor(ink, pale, (night ? dark * 0.8 : 24 + day * 0.74) / 100) : tint(hue, night ? dark : day, most);
}

// ── Animals, about one unit long, looking to the right ─────────

function drawHen(pen: Pen, { look, red, gold }: Kit, body: string, pecks = false) {
  for (const x of [-0.06, 0.1]) pen.line(gold, 0.04, [x, -0.24], [x, 0], [x + 0.09, 0]);
  pen.blob(body, [[-0.5, -0.78], [-0.3, -0.52], [0.04, -0.5], [0.2, -0.62], [0.36, -0.46], [0.24, -0.22], [-0.08, -0.16], [-0.38, -0.3], [-0.6, -0.56]]);
  const [hx, hy] = pecks ? [0.46, -0.14] : [0.3, -0.84];
  pen.limb(body, [[0.2, -0.46], [hx, hy]], [0.18, 0.12]);
  for (const k of [-0.07, 0.01, 0.09]) pen.disc(red, hx + k - 0.02, hy - 0.13, 0.055, 0.075);
  pen.limb(body, [[hx - 0.05, hy + 0.04], [hx, hy]], [0.1, 0.11], 0);
  pen.facet(gold, [hx + 0.08, hy - 0.05], [hx + 0.25, hy + 0.02], [hx + 0.08, hy + 0.06]);
  pen.disc(look.ink, hx + 0.03, hy - 0.02, 0.025);
  pen.blob(deep(look, body, 0.22), [[-0.36, -0.5], [0, -0.46], [0.08, -0.34], [-0.1, -0.26]]);
}

/** Sits and looks at us */
function drawFrog(pen: Pen, { look }: Kit, skin: string, belly: string, sings = false) {
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.14, 0], [s * 0.5, 0.0], [s * 0.42, -0.3], [s * 0.16, -0.26]]);
    pen.ball(skin, s * 0.2, -0.68, 0.13);
  }
  pen.blob(skin, [[-0.32, -0.02], [-0.36, -0.44], [0, -0.68], [0.36, -0.44], [0.32, -0.02], [0, 0.03]]);
  pen.disc(belly, 0, -0.16, 0.2, 0.15);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.2, -0.7, 0.075);
    pen.disc(look.ink, s * 0.19, -0.7, 0.04);
  }
  if (sings) pen.form(deep(look, skin, 0.7), (c) => c.ellipse(0, -0.4, 0.16, 0.1, 0, 0, TAU));
  else pen.arc(deep(look, skin, 0.7), 0.035, 0, -0.52, 0.2, 0.3, Math.PI - 0.3);
}

/** The numbers from 0 to count - 1 in an order that belongs to `roll` */
function orderOf(count: number, roll: number): number[] {
  const list = Array.from({ length: count }, (_, i) => i);
  let state = Math.floor(roll * 233280);
  for (let i = count - 1; i > 0; i--) {
    state = (state * 9301 + 49297) % 233280;
    const j = Math.floor((state / 233280) * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// ── The moose, looking to the right, with the hooves on y = 0 ─────────

interface Coat {
  fur: string;
  /** Legs and muzzle */
  sock: string;
  horn: string;
}

interface Load {
  /** Lies on the antler behind; (0, 0) is the middle of the shelf, which is about 0.8 wide */
  back?: (pen: Pen, stage: Stage, n: number) => void;
  /** The same on the other antler */
  front?: (pen: Pen, stage: Stage, n: number) => void;
  /** Hangs from the antler behind */
  hang?: (pen: Pen, stage: Stage, n: number) => void;
  /** On the back, where y = 0 is the fur */
  saddle?: (pen: Pen, stage: Stage, n: number) => void;
  /** Around the neck, which is 0.25 wide at each side */
  neck?: (pen: Pen, stage: Stage, n: number) => void;
  eyes?: 'open' | 'shut' | 'wide';
  shades?: boolean;
  runs?: boolean;
}

const scarf = (pen: Pen, stage: Stage, n: number) => {
  const color = stage.at(n);
  pen.limb(color, [[-0.06, 0.16], [-0.3, 0.36], [-0.56, 0.26]], [0.09, 0.09, 0.1]);
  pen.limb(color, [[-0.27, -0.12], [0.0, 0.14], [0.27, 0.12]], [0.1, 0.11, 0.09]);
  for (const x of [-0.16, 0.02, 0.18]) pen.line(stage.on(color, n), 0.045, [x - 0.03, -0.04 + Math.abs(x + 0.16) * 0.3], [x + 0.03, 0.14 + Math.abs(x + 0.16) * 0.3]);
};
const tie = (pen: Pen, stage: Stage, n: number) => {
  pen.limb(pen.look.pale, [[-0.27, -0.1], [0, 0.12], [0.27, 0.1]], [0.07, 0.08, 0.07]);
  pen.poly(stage.at(n), [[0.1, 0.12], [0.26, 0.1], [0.3, 0.5], [0.2, 0.62], [0.09, 0.5]]);
};
const bird = (pen: Pen, stage: Stage, x: number, n: number, size = 0.4) => pen.at(x, 0, size, (p) => drawBird(p, stage.at(n), pen.look.pale, stage.gold), 0, wrap(n, 2) === 1);
const mug = (pen: Pen, stage: Stage) => {
  pen.arc(pen.look.pale, 0.05, 0.14, -0.15, 0.08, -1.4, 1.4);
  pen.box(pen.look.pale, -0.14, -0.28, 0.28, 0.28, [0.02, 0.02, 0.07, 0.07]);
  pen.flat(stage.red, -0.13, -0.18, 0.26, 0.07);
  for (const x of [-0.06, 0.06]) pen.curve(pen.look.pale, 0.035, [[x, -0.34], [x + 0.05, -0.43], [x - 0.03, -0.52], [x + 0.03, -0.62]]);
};

const LOADS: readonly Load[] = [
  { // The briefcase, and on time
    hang: (pen, stage) => {
      pen.arc(stage.coal, 0.05, 0, 0.12, 0.1, Math.PI, TAU);
      pen.box(stage.brown, -0.3, 0.12, 0.6, 0.42, 0.06);
      pen.flat(light(pen.look, stage.brown, 0.3), -0.29, 0.26, 0.58, 0.05);
      pen.box(stage.gold, -0.05, 0.24, 0.1, 0.1, 0.02);
    },
    neck: tie,
  },
  { // Four passengers
    back: (pen, stage, n) => { for (const [k, x] of [-0.32, 0.0, 0.32].entries()) bird(pen, stage, x, n + k); },
    front: (pen, stage, n) => bird(pen, stage, 0, n + 4),
    eyes: 'open',
  },
  { // It is Sunday, but nobody has told him
    saddle: (pen, stage) => {
      const stripe = stage.blue;
      pen.at(0, 0, 1, (p) => {
        p.stroke(stage.red, 0.17, (c) => c.ellipse(0, 0.12, 0.42, 0.56, 0, 0, TAU));
        for (let i = 0; i < 6; i++) p.arc(p.look.pale, 0.13, 0, 0.12, 0.49, i * 1.047, i * 1.047 + 0.4);
      });
      pen.box(stripe, -0.62, -0.05, 0.24, 0.6, 0.04);
      for (const y of [0.05, 0.2, 0.35]) pen.flat(pen.look.pale, -0.61, y, 0.22, 0.06);
    },
    back: (pen, stage) => {
      pen.ball(stage.gold, 0, -0.2, 0.2);
      for (const a of [-0.6, 0.5]) pen.arc(stage.red, 0.05, a * 0.12, -0.2, 0.18, a - 0.6, a + 0.6);
    },
    shades: true,
  },
  { // First a coffee
    back: mug,
    neck: scarf,
    eyes: 'shut',
  },
  { // The cat sleeps on
    back: (pen, stage) => {
      pen.blob(stage.gold, [[-0.36, 0], [-0.36, -0.22], [-0.1, -0.34], [0.22, -0.28], [0.36, -0.04], [0.2, 0.02]]);
      for (const s of [-1, 1]) pen.poly(stage.gold, [[0.2 + s * 0.14, -0.22], [0.2 + s * 0.13, -0.4], [0.2 + s * 0.02, -0.3]]);
      pen.ball(stage.gold, 0.2, -0.16, 0.17, 0.14);
      for (const s of [-1, 1]) pen.arc(pen.look.ink, 0.024, 0.2 + s * 0.07, -0.18, 0.035, 0.1, Math.PI - 0.1);
      pen.limb(stage.gold, [[-0.32, -0.06], [-0.46, 0.1], [-0.38, 0.26]], [0.05, 0.05, 0.04]);
      for (const x of [-0.2, -0.08]) pen.line(pen.look.pale, 0.04, [x, -0.3], [x - 0.02, -0.18]);
    },
    neck: tie,
  },
  { // Flowers for the office
    back: (pen, stage) => {
      for (const [x, color] of [[-0.22, stage.red], [0.18, stage.blue]] as const) {
        for (const [dx, up] of [[-0.1, 0.5], [0.02, 0.6], [0.12, 0.48]]) {
          pen.line(stage.green, 0.035, [x, -0.2], [x + dx, -up]);
          for (let k = 0; k < 5; k++) pen.disc(color, ...polar(0.055, k * 1.257, x + dx, -up), 0.04);
          pen.disc(pen.look.pale, x + dx, -up, 0.03);
        }
        pen.blob(color, [[x - 0.13, -0.24], [x + 0.13, -0.24], [x + 0.09, 0], [x - 0.09, 0]]);
      }
    },
    neck: scarf,
  },
  { // Late, and the clock says so
    back: (pen, stage) => {
      for (const s of [-1, 1]) {
        pen.ball(stage.gold, s * 0.15, -0.46, 0.1, 0.07, s * 0.6);
        pen.line(stage.coal, 0.05, [s * 0.12, -0.08], [s * 0.18, 0.0]);
      }
      pen.disc(stage.red, 0, -0.24, 0.22);
      pen.disc(pen.look.pale, 0, -0.24, 0.16);
      pen.line(pen.look.ink, 0.035, [0, -0.36], [0, -0.24], [0.08, -0.2]);
      for (const s of [-1, 1]) pen.line(stage.red, 0.035, [s * 0.32, -0.5], [s * 0.44, -0.6]);
    },
    neck: tie,
    eyes: 'wide',
    runs: true,
  },
  { // The washing dries on the way
    hang: (pen, stage, n) => {
      pen.line(pen.look.pale, 0.03, [-0.5, 0], [0.5, 0.02]);
      for (const [k, x] of [-0.36, 0.0, 0.34].entries()) {
        if (k === 1) pen.poly(stage.at(n + 1), [[x - 0.16, 0], [x + 0.16, 0], [x + 0.18, 0.34], [x + 0.03, 0.34], [x, 0.14], [x - 0.03, 0.34], [x - 0.18, 0.34]]);
        else pen.blob(stage.at(n + k + 2), [[x - 0.08, 0], [x + 0.06, 0], [x + 0.06, 0.2], [x + 0.18, 0.28], [x + 0.14, 0.36], [x - 0.07, 0.32]]);
      }
    },
    front: (pen, stage, n) => bird(pen, stage, 0, n),
  },
  { // A squirrel reads to him from its books
    back: (pen, stage, n) => {
      for (const [k, w] of [0.6, 0.5, 0.54].entries()) {
        pen.box(stage.at(n + k), -w / 2, -0.12 - k * 0.12, w, 0.12, 0.02);
        pen.flat(pen.look.pale, -w / 2 + 0.05, -0.085 - k * 0.12, w - 0.05, 0.05);
      }
      pen.at(0.02, -0.36, 0.5, (p) => squirrel(p, stage));
    },
    neck: scarf,
    eyes: 'open',
  },
  { // Rain is possible
    back: (pen, stage, n) => {
      const color = stage.at(n + 1);
      pen.line(stage.coal, 0.045, [0.0, 0], [0.12, -0.76]);
      pen.form(color, (c) => {
        c.moveTo(-0.54, -0.5);
        c.bezierCurveTo(-0.4, -1.16, 0.62, -1.06, 0.72, -0.34);
        c.quadraticCurveTo(0.56, -0.44, 0.42, -0.38);
        c.quadraticCurveTo(0.24, -0.52, 0.1, -0.42);
        c.quadraticCurveTo(-0.08, -0.56, -0.22, -0.46);
        c.quadraticCurveTo(-0.38, -0.58, -0.54, -0.5);
      });
      pen.curve(stage.on(color), 0.04, [[-0.22, -0.46], [-0.12, -0.78], [0.12, -0.9]]);
      pen.curve(stage.on(color), 0.04, [[0.42, -0.38], [0.36, -0.72], [0.12, -0.9]]);
    },
    front: (pen, stage) => pen.at(0, 0, 0.5, (p) => drawFrog(p, stage, stage.green, pen.look.pale)),
    eyes: 'shut',
  },
  { // Breakfast on the way
    back: (pen, stage) => {
      for (const [k, w] of [0.36, 0.34, 0.32, 0.3].entries()) pen.ball(k % 2 ? stage.gold : light(pen.look, stage.brown, 0.4), 0, -0.05 - k * 0.09, w, 0.06);
      pen.blob(stage.brown, [[-0.18, -0.38], [0.16, -0.4], [0.26, -0.3], [0.27, -0.12], [0.18, -0.28], [-0.1, -0.3]]);
      pen.ball(stage.red, -0.02, -0.45, 0.07);
    },
    front: mug,
    neck: tie,
  },
  { // A bed and a hedgehog are still on him
    back: (pen, stage) => pen.at(0, 0, 0.56, (p) => hedgehog(p, stage)),
    saddle: (pen, stage, n) => {
      const color = stage.at(n + 2);
      pen.blob(color, [[-0.6, 0.04], [-0.2, -0.1], [0.32, -0.12], [0.44, 0.06], [0.42, 0.52], [-0.1, 0.62], [-0.6, 0.52]]);
      for (const x of [-0.4, -0.1, 0.2]) pen.curve(stage.on(color, n), 0.05, [[x, -0.02], [x + 0.04, 0.26], [x, 0.54]]);
      pen.blob(pen.look.pale, [[0.22, -0.3], [0.6, -0.36], [0.66, -0.12], [0.26, -0.08]]);
    },
    eyes: 'shut',
  },
];

const PALM: readonly Dot[] = [[0, 0], [0.22, -0.02], [0.44, 0.02], [0.78, -0.04], [1.06, -0.3], [1.14, -0.62], [0.95, -0.38], [0.88, -0.6], [0.75, -0.38], [0.62, -0.57], [0.52, -0.37], [0.37, -0.55], [0.29, -0.3], [0.12, -0.18]];
/** Where the shelf lies on an antler */
const SHELF: Dot = [0.64, -0.5];

function moose(pen: Pen, stage: Stage, coat: Coat, load: Load | undefined, n: number, step: number, calf = false) {
  const { look } = stage;
  const { fur, sock, horn } = coat;
  const far = deep(look, fur, 0.24);
  const reach = load?.runs ? 1.7 : 1;
  const leg = (color: string, x: number, swing: number, back: boolean, w: number) => {
    const foot: Dot = [x + swing * reach, load?.runs && swing > 0 ? -0.14 : 0];
    const knee: Dot = [x + swing * 0.4 * reach + (back ? -0.09 : 0.06), -0.62];
    pen.limb(color, [[x, -1.25], knee, [foot[0] - 0.02, foot[1] - 0.1]], [w, w * 0.56, w * 0.42]);
    pen.limb(lerpColor(sock, color, color === far ? 0.35 : 0), [between(knee, foot, 0.25), [foot[0] - 0.02, foot[1] - 0.1]], [w * 0.5, w * 0.44], 0);
    pen.blob(stage.coal, [[foot[0] - 0.09, foot[1] - 0.12], [foot[0] + 0.05, foot[1] - 0.12], [foot[0] + 0.13, foot[1]], [foot[0] - 0.1, foot[1]]]);
  };
  const swing = 0.26 * step;
  leg(far, -0.5, -swing, true, 0.19);
  leg(far, 0.52, swing, false, 0.17);
  const neck: Dot = [0.92, -1.72];
  const crown: Dot = [1.08, -2.16];
  const palm = (side: number, at: Load['back'], color: string) => pen.at(crown[0] + side * 0.05, crown[1], side < 0 ? 1 : 0.86, (p) => {
    if (at) p.at(SHELF[0] * side, SHELF[1] + 0.05, 1, (q) => at(q, stage, n));
    p.blob(color, PALM.map(([x, y]): Dot => [x * side, y]));
    p.curve(deep(look, color, 0.25), 0.035, [[side * 0.2, -0.1], [side * 0.5, -0.12], [side * 0.84, -0.22]]);
  });
  if (!calf) palm(1, load?.front, deep(look, horn, 0.14));
  pen.limb(fur, [[-0.84, -1.42], [-0.98, -1.26]], [0.07, 0.04]);
  pen.blob(fur, [[-0.88, -1.36], [-0.66, -1.64], [-0.1, -1.66], [0.34, -1.92], [0.74, -1.88], [0.86, -1.5], [0.62, -1.08], [0.0, -1.06], [-0.6, -1.1], [-0.86, -1.18]]);
  leg(fur, -0.6, swing, true, 0.22);
  leg(fur, 0.42, -swing, false, 0.19);
  // The knee joints vanish in the body
  pen.blob(fur, [[-0.8, -1.4], [-0.5, -1.55], [0.4, -1.7], [0.7, -1.5], [0.56, -1.14], [0, -1.12], [-0.6, -1.14]], 0);
  pen.limb(fur, [[0.55, -1.52], [0.86, -1.72], [1.1, -1.92]], [0.38, 0.28, 0.21]);
  pen.blob(fur, [[0.05, -1.5], [0.34, -1.82], [0.72, -1.72], [0.66, -1.36], [0.5, -1.16], [0.1, -1.18]], 0);
  if (load?.saddle) pen.at(-0.2, -1.62, 1, (p) => load.saddle?.(p, stage, n));
  // Beard and head
  pen.blob(far, [[0.98, -1.7], [1.2, -1.66], [1.14, -1.34], [1.06, -1.28]]);
  if (load?.neck) pen.at(neck[0] - 0.06, neck[1] + 0.02, 1, (p) => load.neck?.(p, stage, n), -0.12);
  pen.limb(fur, [[1.05, -2.02], [1.32, -1.82], [1.58, -1.56]], [0.2, 0.17, 0.2]);
  pen.blob(sock, [[1.46, -1.72], [1.68, -1.76], [1.84, -1.56], [1.8, -1.34], [1.62, -1.3], [1.42, -1.46]]);
  pen.disc(look.ink, 1.74, -1.58, 0.035, 0.05);
  pen.curve(look.ink, 0.035, [[1.74, -1.4], [1.62, -1.4], [1.52, -1.48]]);
  const eye = distinct(fur, [look.ink, look.pale], 60);
  if (load?.shades) {
    pen.blob(stage.coal, [[1.16, -2.04], [1.42, -1.98], [1.4, -1.82], [1.22, -1.84]]);
    pen.line(stage.coal, 0.045, [1.16, -2.0], [0.98, -2.06]);
  } else if (load?.eyes === 'shut') pen.arc(eye, 0.045, 1.26, -1.94, 0.07, 0.2, Math.PI);
  else {
    if (load?.eyes === 'wide') pen.disc(look.pale, 1.26, -1.92, 0.1);
    pen.disc(load?.eyes === 'wide' ? look.ink : eye, 1.27, -1.92, 0.045, 0.06);
  }
  pen.blob(fur, [[1.0, -2.08], [0.8, -2.2], [0.64, -2.12], [0.76, -2.0], [0.94, -1.96]]);
  if (!calf) {
    palm(-1, load?.back, horn);
    if (load?.hang) pen.at(crown[0] - 0.62, crown[1] + 0.02, 1, (p) => load.hang?.(p, stage, n));
  }
}

// ── The others ─────────

function squirrel(pen: Pen, stage: Stage) {
  const fur = stage.tint(16, 46, 56);
  pen.limb(fur, [[-0.12, -0.04], [-0.46, -0.24], [-0.42, -0.72], [-0.16, -0.7]], [0.1, 0.17, 0.17, 0.08]);
  pen.blob(fur, [[-0.2, 0], [-0.18, -0.4], [0.06, -0.52], [0.22, -0.26], [0.2, 0]]);
  pen.ball(fur, 0.12, -0.64, 0.2, 0.17);
  for (const x of [0, 0.18]) pen.poly(fur, [[x - 0.05, -0.76], [x, -0.96], [x + 0.07, -0.77]]);
  pen.disc(pen.look.ink, 0.18, -0.66, 0.03);
  pen.ball(pen.look.pale, 0.08, -0.24, 0.1, 0.16, 0, 0);
}
function hedgehog(pen: Pen, stage: Stage) {
  const spine = stage.tint(26, 34, 30);
  pen.blob(stage.tint(32, 74, 40), [[0.1, -0.02], [0.12, -0.36], [0.4, -0.3], [0.66, -0.12], [0.5, 0.0]]);
  pen.poly(spine, Array.from({ length: 15 }, (_, i) => polar(i % 2 ? 0.36 : 0.5, Math.PI * (0.98 + i * 0.057), -0.06, -0.02)));
  pen.disc(pen.look.ink, 0.66, -0.13, 0.05);
  pen.disc(pen.look.ink, 0.38, -0.2, 0.035);
}
function hare(pen: Pen, stage: Stage) {
  const fur = stage.tint(34, 62, 36);
  for (const x of [0.02, 0.16]) pen.limb(fur, [[x, -0.72], [x - 0.12, -1.16]], [0.075, 0.04]);
  pen.blob(fur, [[-0.3, 0], [-0.36, -0.3], [-0.1, -0.56], [0.16, -0.5], [0.24, -0.2], [0.24, 0]]);
  pen.ball(pen.look.pale, -0.36, -0.1, 0.09);
  pen.ball(fur, 0.14, -0.66, 0.2, 0.17);
  pen.disc(pen.look.ink, 0.2, -0.69, 0.032);
}
function fox(pen: Pen, stage: Stage) {
  const fur = stage.tint(18, 56, 70);
  const { pale, ink } = pen.look;
  pen.limb(fur, [[-0.2, -0.1], [-0.56, -0.12], [-0.72, -0.44]], [0.09, 0.15, 0.05]);
  pen.blob(fur, [[-0.24, 0], [-0.24, -0.4], [0.0, -0.66], [0.2, -0.4], [0.2, 0]]);
  pen.blob(pale, [[-0.02, -0.52], [0.14, -0.4], [0.1, -0.16], [-0.06, -0.24]], 0);
  for (const s of [-1, 1]) pen.poly(fur, [[0.02 + s * 0.22, -0.8], [0.02 + s * 0.22, -1.1], [0.02 + s * 0.02, -0.92]]);
  pen.blob(fur, [[-0.26, -0.84], [0.02, -0.96], [0.3, -0.84], [0.02, -0.52]]);
  for (const s of [-1, 1]) {
    pen.blob(pale, [[0.02 + s * 0.25, -0.8], [0.02 + s * 0.02, -0.7], [0.02 + s * 0.02, -0.56]], 0);
    pen.disc(ink, 0.02 + s * 0.1, -0.78, 0.028);
  }
  pen.disc(ink, 0.02, -0.55, 0.045);
}
function badger(pen: Pen, stage: Stage) {
  const { pale, ink } = pen.look;
  const fur = lerpColor(ink, pale, 0.42);
  for (const x of [-0.3, 0.2]) pen.limb(stage.coal, [[x, -0.2], [x + 0.03, -0.02]], [0.08, 0.06]);
  pen.blob(fur, [[-0.56, -0.24], [-0.3, -0.5], [0.2, -0.48], [0.36, -0.26], [0.2, -0.1], [-0.4, -0.1]]);
  pen.blob(pale, [[0.2, -0.5], [0.42, -0.52], [0.78, -0.24], [0.7, -0.14], [0.3, -0.14]]);
  pen.limb(stage.coal, [[0.26, -0.44], [0.46, -0.34], [0.64, -0.24]], [0.05, 0.05, 0.03], 0);
  pen.disc(ink, 0.78, -0.21, 0.045);
}
function duck(pen: Pen, stage: Stage) {
  const { pale, ink } = pen.look;
  pen.blob(pale, [[-0.44, -0.34], [-0.2, -0.24], [0.1, -0.3], [0.2, -0.12], [0, 0], [-0.26, -0.02]]);
  pen.limb(stage.green, [[0.12, -0.24], [0.16, -0.5]], [0.09, 0.12]);
  pen.blob(stage.gold, [[0.24, -0.54], [0.44, -0.48], [0.26, -0.42]]);
  pen.disc(ink, 0.18, -0.54, 0.025);
}
function owl(pen: Pen, stage: Stage) {
  const fur = stage.tint(30, 50, 34);
  pen.blob(fur, [[-0.22, 0], [-0.26, -0.4], [-0.2, -0.66], [0, -0.58], [0.2, -0.66], [0.26, -0.4], [0.22, 0]]);
  for (const s of [-1, 1]) {
    pen.disc(stage.gold, s * 0.1, -0.42, 0.095);
    pen.disc(pen.look.ink, s * 0.1, -0.42, 0.045);
  }
  pen.facet(stage.red, [-0.04, -0.36], [0.04, -0.36], [0, -0.26]);
}

/** Coffee from the fox, and the first guest */
function coffeeStall(pen: Pen, stage: Stage, n: number) {
  const color = stage.at(n);
  pen.at(0.02, -0.34, 0.78, (p) => fox(p, stage));
  pen.box(stage.brown, -0.52, -0.5, 1.04, 0.5, 0.03);
  pen.box(light(pen.look, stage.brown, 0.4), -0.58, -0.56, 1.16, 0.1, 0.03);
  pen.at(0, -0.24, 0.62, (p) => mug(p, stage));
  for (const x of [-0.54, 0.54]) pen.line(stage.coal, 0.045, [x, -0.5], [x, -1.32]);
  for (let i = 0; i < 6; i++) pen.blob(i % 2 ? pen.look.pale : color, [[-0.66 + i * 0.22, -1.5], [-0.44 + i * 0.22, -1.5], [-0.44 + i * 0.22, -1.24], [-0.55 + i * 0.22, -1.17], [-0.66 + i * 0.22, -1.24]]);
  for (const [k, x] of [-0.36, 0.38].entries()) pen.at(x, -0.55, 0.52, (p) => k ? mug(p, stage) : p.box(stage.coal, -0.14, -0.4, 0.28, 0.4, 0.08));
  pen.at(0.88, 0, 0.62, (p) => hare(p, stage), 0, true);
}

const NEIGHBOURS: readonly ((pen: Pen, stage: Stage) => void)[] = [
  fox,
  (pen, stage) => {
    for (const [k, x] of [0.5, 0, -0.34, -0.66].entries()) pen.at(x, 0, k ? 0.5 : 0.95, (p) => k ? drawBird(p, stage.gold, stage.gold, stage.red) : duck(p, stage));
  },
  hare,
  hedgehog,
  badger,
  (pen, stage) => drawFrog(pen, stage, stage.green, pen.look.pale),
  squirrel,
  (pen, stage) => drawHen(pen, stage, pen.look.pale),
  (pen, stage) => drawGoat(pen, stage, pen.look.pale),
];

/** A small car waits politely */
function car(pen: Pen, stage: Stage, color: string, n: number, kind: number) {
  const { look } = stage;
  pen.ball(withAlpha(look.ink, 0.2), 0, 0.02, 0.74, 0.06, 0, 0);
  const cabin: Dot[] = kind === 0 ? [[-0.44, -0.5], [-0.3, -0.92], [0.22, -0.92], [0.42, -0.5]] : [[-0.62, -0.5], [-0.6, -0.94], [0.16, -0.94], [0.36, -0.5]];
  pen.poly(color, cabin);
  const glass = cabin.map(([x, y]): Dot => [x * 0.84 - 0.01, y * 0.94 + 0.02]);
  pen.poly(light(look, stage.blue, 0.76), glass);
  pen.clip((c) => {
    for (const [x, y] of glass) c.lineTo(x, y);
    c.closePath();
  }, () => pen.at(0.02, -0.62, 0.15, (p) => drawHead(p, { ...stage.wearAt(n), hat: kind ? 'cap' : 'none' }, 1, 'shut'), 0, false, 0.17));
  pen.line(color, 0.05, [-0.22, -0.92], [-0.22, -0.5]);
  pen.box(color, -0.72, -0.54, 1.42, 0.4, [0.14, 0.18, 0.08, 0.08]);
  pen.line(light(look, color, 0.5), 0.045, [-0.6, -0.36], [0.56, -0.36]);
  pen.disc(stage.gold, 0.64, -0.4, 0.065);
  if (kind === 2) {
    pen.box(stage.brown, -0.5, -1.16, 0.56, 0.2, 0.03);
    pen.box(stage.at(n + 2), -0.36, -1.32, 0.34, 0.16, 0.03);
  }
  for (const x of [-0.42, 0.4]) {
    pen.disc(stage.coal, x, -0.13, 0.155);
    pen.disc(look.pale, x, -0.13, 0.07);
  }
}

function fir(pen: Pen, color: string, snow: string, x: number, y: number, size: number) {
  pen.flat(lerpColor(color, pen.look.ink, 0.4), x - 0.07 * size, y - 0.3 * size, 0.14 * size, 0.32 * size);
  for (const k of [0, 1, 2, 3]) {
    const [w, up] = [0.62 - k * 0.13, 0.22 + k * 0.45];
    pen.poly(color, [[x - w * size, y - up * size], [x - 0.02 * size, y - (up + 0.78) * size], [x + w * size, y - up * size], [x + w * 0.4 * size, y - (up - 0.07) * size], [x, y - (up - 0.01) * size], [x - w * 0.4 * size, y - (up - 0.07) * size]]);
    pen.line(snow, 0.045 * size, [x + (w - 0.12) * size, y - (up + 0.08) * size], [x + 0.06 * size, y - (up + 0.62) * size]);
  }
}

// scheme-mode: semantic — morning sky and meadow from bg and pale tones, foregrounds for loads, cars and animals
export const mooseCommuterRoad: PatternGenerator = {
  name: 'moose-commuter-road',
  displayName: 'Moose Commuter Road',
  description:
    'Every morning the moose take the forest road to work: one has a briefcase on his antler, one carries four birds, a calf goes to school, a car waits politely, a fox sells coffee, and one moose has come on the wrong day.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const mooseSize = getParam(options, paramDefs, 'mooseSize');
    const luggage = getParam(options, paramDefs, 'luggage');
    const traffic = getParam(options, paramDefs, 'traffic');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, dawn] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.028);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 3.5;
    const ROW = 3.95;
    const [offX, offY] = [(slideX - 0.5) * PLACE, (slideY - 0.5) * ROW];
    const order = orderOf(LOADS.length, first);
    const skies = pick([[34, 262, 350], [350, 32, 46], [46, 12, 300]] as const, dawn).map((hue, k) => ground(stage, night ? 235 + (hue % 90) : hue, 86 - k * 2, 20 + k * 3, night ? 30 : 56));
    const grass = ground(stage, 128, 62, 27, 34);
    const road = ground(stage, 262, 50, 44, 14);
    const needle = single ? lerpColor(ink, pale, night ? 0.3 : 0.24) : tint(158, night ? 36 : 32, 40);
    const coats: readonly Coat[] = ([[22, 34, 34], [14, 44, 42], [34, 56, 34], [230, 46, 10], [28, 74, 30], [345, 38, 26]] as const).map(([hue, tone, most]) => {
      const fur = single ? lerpColor(ink, pale, night ? 0.62 + (tone % 5) * 0.05 : 0.18 + (tone % 5) * 0.07) : tint(hue, tone + (night ? 8 : 0), most);
      return { fur, sock: light(look, fur, 0.46), horn: distinct(fur, [single ? pale : tint(40, 78, 44), single ? ink : tint(30, 40, 40)], 60) };
    });
    pen.flat(grass, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of placesIn(halfY, offY, ROW, 3.4)) {
      const y = offY + row * ROW;
      const flip = wrap(row, 2) === 1;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const sky = skies[wrap(row, 3)];
      const way = (x: number) => y + Math.sin(x * 0.72 + row * 0.55 + slideX * 6) * 0.3;
      const strip = (color: string, top: number, bottom: number, rim?: number) => pen.form(color, (c) => {
        for (let x = -halfX - 0.6; x < halfX + 0.8; x += 0.24) c.lineTo(x, way(x) + top);
        for (let x = halfX + 0.8; x > -halfX - 0.8; x -= 0.24) c.lineTo(x, way(x) + bottom);
        c.closePath();
      }, rim);
      strip(sky, -3.0, 0);
      for (const i of placesIn(halfX, shift, PLACE * 2, 2)) {
        const x = shift + i * PLACE * 2 + PLACE * 0.5;
        const sun = single ? lerpColor(sky, pale, 0.7) : lerpColor(sky, stage.gold, night ? 0.7 : 0.55);
        for (const [r, by] of [[0.98, 0.35], [0.74, 1]] as const) pen.disc(lerpColor(sky, sun, by), x, way(x) - 1.75, r);
      }
      for (const i of placesIn(halfX, offX, 0.62, 0.5)) {
        const own = rollAt(2, i, row, 4);
        const [x, size] = [offX + i * 0.62, 0.62 + own[0] * 0.4];
        const up = way(x) - 0.55;
        pen.poly(lerpColor(sky, needle, night ? 0.36 : 0.26), [[x - 0.42 * size, up], [x, up - 1.7 * size], [x + 0.42 * size, up]], 0);
      }
      strip(lerpColor(grass, pale, night ? 0.06 : 0.2), -0.62, 0.2);
      for (const i of placesIn(halfX, shift + PLACE * 0.5, PLACE, 1.4)) {
        const own = rollAt(5, i, row, 9);
        for (const [k, dx] of [-0.42, 0.3].entries()) {
          const x = shift + (i + 0.5) * PLACE + dx + (own[k] - 0.5) * 0.3;
          const size = 0.82 + own[k + 2] * 0.3 - k * 0.12;
          fir(pen, lerpColor(needle, k ? pale : ink, 0.1), light(look, needle, 0.3), x, way(x) - 0.42 + k * 0.08, size);
          if (k === 0 && own[4] < 0.4) pen.at(x, way(x) - 0.42 - size * 2.2, 0.62, (p) => owl(p, stage));
        }
      }
      strip(road, -0.36, 0.42);
      strip(lerpColor(road, pale, 0.34), -0.34, -0.27, 0);
      for (const i of placesIn(halfX, offX, 0.6, 0.4)) {
        const x = offX + i * 0.6;
        pen.line(lerpColor(road, pale, 0.75), 0.055, [x - 0.15, way(x - 0.15) + 0.06], [x + 0.15, way(x + 0.15) + 0.06]);
      }
      const seen = placesIn(halfX, shift, PLACE, 2.4);
      // Cars wait behind those who walk
      for (const i of placesIn(halfX, shift + PLACE * 0.5, PLACE, 1)) {
        const own = rollAt(4, i, row, 7);
        const x = shift + (i + 0.5) * PLACE + (flip ? 0.12 : -0.12);
        if (own[0] < traffic) pen.at(x, way(x) - 0.08, 0.98, (p) => car(p, stage, distinct(road, [stage.at(i + row), stage.red], 60), i * 3 + row, wrap(i + row * 2, 3)), 0, flip);
      }
      for (const i of seen) {
        const own = rollAt(6, i, row);
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.2;
        const n = i * 5 + row * 3;
        const which = order[wrap(i + row * 5, LOADS.length)];
        const coat = coats[wrap(i * 5 + row * 2 + Math.floor(first * 6), coats.length)];
        const load = own[1] < luggage || wrap(which, 6) === 2 ? LOADS[which] : undefined;
        pen.at(x, way(x) + 0.26, mooseSize * (0.94 + own[2] * 0.08), (p) => {
          // Low sun, long shadows
          p.poly(withAlpha(ink, 0.17), [[-0.9, -0.06], [0.7, -0.06], [-0.5, 0.14], [-2.1, 0.14]], 0);
          p.at(-0.35, 0, 1, (q) => moose(q, stage, coat, load, n, own[3] < 0.5 ? 1 : -0.8));
        }, 0, flip);
        if (wrap(which, 4) === 1) {
          // A calf on the way to school
          const near = x + (flip ? 1 : -1) * 1.72;
          pen.at(near, way(near) + 0.34, 0.5 * mooseSize, (p) => moose(p, stage, { ...coats[wrap(n + 2, coats.length)] }, {
            neck: scarf,
            saddle: (q) => {
              const bag = stage.at(n + 3);
              q.box(bag, -0.3, -0.42, 0.72, 0.62, 0.12);
              q.box(light(look, bag, 0.4), -0.3, -0.42, 0.72, 0.28, [0.12, 0.12, 0.02, 0.02]);
              q.box(stage.gold, 0.0, -0.22, 0.13, 0.15, 0.03);
            },
          }, n + 1, 1, true), 0, flip);
        }
      }
      // The meadow in front, and those who live there
      strip(grass, 0.42, 1.1 + ROW * 0.02);
      for (const i of placesIn(halfX, offX, 0.55, 0.3)) {
        const own = rollAt(3, i, row, 11);
        const x = offX + i * 0.55 + own[0] * 0.3;
        const foot = way(x) + 0.62 + own[1] * 0.3;
        if (own[2] < 0.35) {
          pen.disc(stage.at(i), x, foot - 0.08, 0.05);
          pen.disc(pale, x, foot - 0.08, 0.022);
        } else for (const dx of [-0.05, 0, 0.05]) pen.line(lerpColor(grass, ink, 0.3), 0.025, [x, foot], [x + dx, foot - 0.12]);
      }
      for (const i of placesIn(halfX, shift, PLACE * 0.5, 1.1)) {
        const own = rollAt(3, i, row, 13);
        const x = shift + i * PLACE * 0.5 + 0.3;
        const k = wrap(i * 2 + row * 3, NEIGHBOURS.length);
        if (wrap(i + row * 5, 9) === 2) pen.at(x, way(x) + 0.86, 0.86, (p) => coffeeStall(p, stage, i));
        else if (own[0] < 0.4 + traffic * 0.5) pen.at(x, way(x) + 0.86, 0.62 + own[1] * 0.08, (p) => NEIGHBOURS[k](p, stage), 0, own[2] < 0.5);
      }
    }
    ctx.restore();
  },
};
