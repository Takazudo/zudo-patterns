import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slatSize', label: 'Slat Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'peepers', label: 'Peepers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'facade', label: 'Facade (sills, plants and visitors)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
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

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Animals ─────────

type Kind = 'bear' | 'cat' | 'dog' | 'mouse' | 'rabbit' | 'fox' | 'pig' | 'monkey' | 'elephant' | 'zebra' | 'giraffe' | 'lion' | 'panda' | 'frog' | 'sloth' | 'koala' | 'crocodile' | 'owl';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Kind, fur: string, mark: string, mood: Mood = 'smile') {
  const { look } = pen;
  const belly = light(look, fur, 0.55);
  const feature = distinct(fur, [look.ink, look.pale], 95);
  const cheek = lerpColor(belly, look.single ? look.ink : near(look, 8, 0.5), 0.3);
  const sides = [-1, 1] as const;
  // Ears and horns
  for (const s of sides) {
    if (kind === 'bear' || kind === 'panda' || kind === 'lion') {
      if (kind !== 'lion') {
        pen.ball(kind === 'panda' ? mark : fur, s * 0.74, -0.78, 0.36);
        pen.disc(kind === 'panda' ? mark : belly, s * 0.74, -0.76, 0.18);
      }
    } else if (kind === 'mouse' || kind === 'koala' || kind === 'monkey') {
      const [x, y, r] = kind === 'mouse' ? [0.82, -0.78, 0.56] : kind === 'koala' ? [1.02, -0.42, 0.52] : [1.02, 0, 0.36];
      pen.ball(fur, s * x, y, r);
      pen.disc(cheek, s * x, y, r * 0.58);
    } else if (kind === 'cat' || kind === 'fox') {
      pen.form(fur, (c) => {
        c.moveTo(s * 0.98, 0);
        c.quadraticCurveTo(s * 1.14, -0.8, s, -1.3);
        c.quadraticCurveTo(s * 0.5, -1.1, s * 0.12, -0.72);
        c.closePath();
      });
      pen.facet(kind === 'fox' ? mark : cheek, [s * 0.84, -0.5], [s * 0.92, -1.06], [s * 0.42, -0.8]);
    } else if (kind === 'rabbit') {
      pen.limb(fur, [[s * 0.36, -0.7], [s * 0.5, -1.5], [s * 0.62, -1.95]], [0.2, 0.28, 0.14]);
      pen.limb(cheek, [[s * 0.38, -0.9], [s * 0.5, -1.5], [s * 0.6, -1.8]], [0.09, 0.14, 0.05], 0);
    } else if (kind === 'pig') pen.poly(fur, [[s * 0.25, -0.8], [s * 0.95, -1.2], [s * 0.9, -0.4]]);
    else if (kind === 'elephant') pen.blob(fur, [[s * 0.6, -0.8], [s * 1.5, -1], [s * 1.95, -0.2], [s * 1.6, 0.6], [s * 1, 0.7], [s * 0.7, 0.2]]);
    else if (kind === 'zebra' || kind === 'giraffe') {
      pen.limb(fur, [[s * 0.5, -0.7], [s * 0.98, -1.06]], [0.2, 0.12]);
      if (kind === 'giraffe') {
        pen.limb(fur, [[s * 0.26, -0.8], [s * 0.3, -1.35]], [0.1, 0.09]);
        pen.ball(mark, s * 0.3, -1.42, 0.16);
      }
    } else if (kind === 'owl') pen.poly(mark, [[s * 0.2, -0.86], [s * 0.86, -1.34], [s * 0.94, -0.4]]);
  }
  if (kind === 'lion') for (let i = 0; i < 12; i++) pen.ball(mark, ...polar(0.98, (i / 12) * TAU), 0.42);
  if (kind === 'lion') pen.disc(mark, 0, 0, 1.05);
  if (kind === 'zebra') pen.limb(mark, [[0, -0.7], [0.02, -1.25]], [0.26, 0.2]);
  // Skull
  const long = kind === 'zebra' || kind === 'giraffe';
  const skull: Dot[] = long
    ? [[0, -0.92], [0.56, -0.78], [0.7, -0.2], [0.52, 0.5], [0.56, 0.98], [0, 1.24], [-0.56, 0.98], [-0.52, 0.5], [-0.7, -0.2], [-0.56, -0.78]]
    : kind === 'frog'
      ? [[0, -0.62], [0.7, -0.6], [1.14, 0.1], [0.84, 0.68], [0, 0.84], [-0.84, 0.68], [-1.14, 0.1], [-0.7, -0.6]]
      : [[0, -0.92], [0.62, -0.78], [0.98, -0.16], [0.86, 0.5], [0, 0.88], [-0.86, 0.5], [-0.98, -0.16], [-0.62, -0.78]];
  if (kind === 'frog') for (const s of sides) pen.ball(fur, s * 0.56, -0.62, 0.38);
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(fur, trace);
  pen.clip(trace, () => {
    if (kind === 'zebra') for (const y of [-0.62, -0.3, 0.06, 0.42]) for (const s of sides) pen.limb(mark, [[s * 0.9, y - 0.12], [s * 0.2, y + 0.08]], [0.12, 0.02], 0);
    if (kind === 'giraffe') for (const [x, y] of [[-0.4, -0.55], [0.42, -0.5], [0, -0.2], [-0.5, 0.2], [0.5, 0.24]]) pen.disc(mark, x, y, 0.17, 0.14);
    if (kind === 'panda' || kind === 'sloth') for (const s of sides) pen.disc(mark, s * 0.44, 0.02, 0.32, kind === 'panda' ? 0.36 : 0.2, s * 0.5);
    if (kind === 'fox') for (const s of sides) pen.disc(belly, s * 0.62, 0.56, 0.56, 0.5);
    if (kind === 'monkey') {
      for (const s of sides) pen.disc(belly, s * 0.34, -0.08, 0.42, 0.44);
      pen.disc(belly, 0, 0.46, 0.68, 0.46);
    }
    if (kind === 'dog') pen.disc(mark, -0.52, -0.2, 0.48, 0.6);
    if (long) pen.disc(kind === 'zebra' ? mark : belly, 0, 0.98, 0.6, 0.44);
    if (kind === 'owl') for (const s of sides) pen.disc(belly, s * 0.42, -0.02, 0.46);
    if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x * 1.2, -1], [x * 0.9, -0.5]], [0.09, 0.03], 0);
  });
  if (kind === 'dog') for (const s of sides) pen.limb(mark, [[s * 0.66, -0.78], [s * 1.12, -0.4], [s * 1.08, 0.3]], [0.16, 0.3, 0.22]);
  // Nose and snout
  const nose = distinct(belly, [look.ink, look.pale], 95);
  if (['bear', 'cat', 'dog', 'mouse', 'rabbit', 'lion', 'panda'].includes(kind)) pen.disc(belly, 0, 0.42, 0.48, 0.34);
  const mouthY = kind === 'frog' ? 0.22 : long ? 1.02 : 0.52;
  if (kind === 'pig') {
    pen.ball(cheek, 0, 0.3, 0.42, 0.3);
    for (const s of sides) pen.disc(nose, s * 0.15, 0.3, 0.07, 0.11);
  } else if (kind === 'elephant') {
    pen.limb(fur, [[0, 0.1], [0.02, 0.8], [0.12, 1.4], [0.5, 1.6]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.5, 0.8, 1.1]) pen.line(deep(look, fur, 0.35), 0.06, [-0.16, y], [0.18, y + 0.04]);
  } else if (kind === 'koala') pen.ball(nose, 0, 0.2, 0.22, 0.34);
  else if (kind === 'crocodile') {
    pen.blob(fur, [[-0.5, 0.05], [0.5, 0.05], [0.62, 0.9], [0.4, 1.3], [-0.4, 1.3], [-0.62, 0.9]]);
    for (const s of sides) {
      pen.disc(nose, s * 0.18, 1.08, 0.07);
      for (const y of [0.5, 0.8, 1.06]) pen.facet(look.pale, [s * 0.62, y - 0.1], [s * 0.62, y + 0.1], [s * 0.42, y]);
    }
  } else if (kind === 'owl') pen.poly(near(look, 42, 0.7), [[-0.16, 0.12], [0.16, 0.12], [0, 0.48]]);
  else if (long) for (const s of sides) pen.disc(kind === 'zebra' ? belly : nose, s * 0.22, 0.86, 0.07, 0.1);
  else if (kind !== 'frog') pen.disc(nose, 0, kind === 'monkey' ? 0.22 : 0.26, 0.16, 0.11);
  // Eyes and mouth
  for (const s of sides) {
    const [x, y] = kind === 'frog' ? [s * 0.56, -0.62] : long ? [s * 0.46, -0.24] : [s * 0.4, -0.06];
    const around = kind === 'panda' || kind === 'sloth' ? mark : kind === 'dog' && s < 0 ? mark : kind === 'monkey' || kind === 'owl' ? belly : fur;
    const eye = distinct(around, [look.ink, look.pale], 95);
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(eye, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, y, kind === 'owl' ? 0.2 : 0.12, kind === 'owl' ? 0.2 : 0.16);
  }
  if (kind === 'elephant' || kind === 'crocodile' || kind === 'owl') return;
  const lip = kind === 'frog' || kind === 'pig' || kind === 'koala' || kind === 'sloth' ? feature : kind === 'zebra' ? belly : nose;
  if (mood === 'laugh' || mood === 'open') pen.disc(lip, 0, mouthY + (kind === 'pig' ? 0.18 : 0.06), mood === 'laugh' ? 0.24 : 0.14, 0.13);
  else pen.arc(lip, 0.08, 0, mouthY - (kind === 'frog' ? 0.4 : 0.12), kind === 'frog' ? 0.62 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** A small bird in profile, looks to the right, stands on y = 0, about one unit tall */
function bird(pen: Pen, color: string, wing: string, beak: string, open = false) {
  const { look } = pen;
  for (const x of [-0.06, 0.08]) pen.line(beak, 0.035, [x, -0.2], [x + 0.02, 0], [x + 0.1, 0]);
  pen.poly(wing, [[-0.3, -0.42], [-0.82, -0.34], [-0.78, -0.14], [-0.3, -0.24]]);
  pen.blob(color, [[-0.42, -0.36], [-0.2, -0.62], [0.06, -0.72], [0.14, -0.94], [0.38, -0.98], [0.5, -0.78], [0.4, -0.46], [0.16, -0.18], [-0.2, -0.16]]);
  if (open) {
    pen.poly(beak, [[0.46, -0.88], [0.84, -0.98], [0.5, -0.76]]);
    pen.poly(beak, [[0.46, -0.74], [0.78, -0.62], [0.44, -0.66]]);
  } else pen.poly(beak, [[0.47, -0.86], [0.78, -0.75], [0.46, -0.68]]);
  pen.disc(distinct(color, [look.ink, look.pale], 95), 0.32, -0.82, 0.045);
  pen.blob(wing, [[-0.34, -0.42], [0, -0.58], [0.16, -0.42], [0, -0.26], [-0.3, -0.28]]);
}

/** Soft marks of the same colour as the ground: tufts, stars or crumbs */
function leaf(pen: Pen, color: string, x: number, y: number, length: number, turn: number, wide = 0.32, rim = pen.rim) {
  pen.at(x, y, length, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.45, -wide, 1, 0);
      c.quadraticCurveTo(0.45, wide, 0, 0);
    }, rim / length);
    if (length * pen.pixel > 16) p.line(deep(pen.look, color, 0.3), 0.03, [0.05, 0], [0.8, 0]);
  }, turn);
}

/** Fills an outline with one of twelve bold designs. `step` is the size of the repeat. */
function cloth(pen: Pen, trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], kind: number, colors: readonly [string, string, string], step: number, rim = pen.rim) {
  const [a, b, c] = colors;
  pen.form(a, trace, rim);
  if (step * pen.pixel < 3) return;
  pen.clip(trace, () => {
    const cols = Math.ceil((x1 - x0) / step) + 1;
    const rows = Math.ceil((y1 - y0) / step) + 1;
    const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + i * step, y0 + j * step, i, j);
    };
    const h = step / 2;
    if (kind === 0) for (let j = 0; j < rows; j++) pen.flat(j % 2 ? b : c, x0, y0 + j * step, x1 - x0, step * 0.55);
    if (kind === 1) for (let i = 0; i < cols; i++) pen.flat(b, x0 + i * step, y0, step * 0.5, y1 - y0);
    if (kind === 2) each((x, y, _, j) => pen.disc(b, x + (j % 2) * h, y + h, step * 0.27));
    if (kind === 3) for (let j = 0; j < rows; j++) pen.line(j % 2 ? c : b, step * 0.26, ...Array.from({ length: cols * 2 }, (_, i): Dot => [x0 + i * h, y0 + j * step + (i % 2 ? h : 0)]));
    if (kind === 4) each((x, y, i, j) => (i + j) % 2 && pen.flat(b, x, y, step * 1.02, step * 1.02));
    if (kind === 5) each((x, y, i, j) => pen.facet((i + j) % 2 ? b : c, [x + h, y], [x + step * 0.9, y + h], [x + h, y + step], [x + step * 0.1, y + h]));
    if (kind === 6) {
      for (let i = 0; i < cols; i++) pen.flat(withAlpha(b, 0.6), x0 + i * step, y0, step * 0.5, y1 - y0);
      for (let j = 0; j < rows; j++) pen.flat(withAlpha(b, 0.6), x0, y0 + j * step, x1 - x0, step * 0.5);
      for (let i = 0; i < cols; i++) pen.flat(c, x0 + (i + 0.72) * step, y0, step * 0.07, y1 - y0);
    }
    if (kind === 7) each((x, y, _, j) => {
      const [mx, my] = [x + h + (j % 2) * h, y + h];
      for (let k = 0; k < 5; k++) pen.disc(b, ...polar(step * 0.2, (k / 5) * TAU, mx, my), step * 0.13);
      pen.disc(c, mx, my, step * 0.11);
    });
    if (kind === 8) each((x, y, _, j) => {
      pen.disc(j % 2 ? b : c, x + (j % 2) * h, y + step, h * 1.02);
      pen.disc(a, x + (j % 2) * h, y + step, h * 0.55);
    });
    if (kind === 9) for (let i = -rows; i < cols; i++) pen.line(b, step * 0.36, [x0 + i * step, y0], [x0 + i * step + (y1 - y0), y1]);
    if (kind === 10) each((x, y, i, j) => {
      pen.facet((i + j) % 2 ? b : c, [x, y + step], [x + h, y + step * 0.1], [x + step, y + step]);
    });
    if (kind === 11) each((x, y, i, j) => {
      const s = step * 0.17;
      if ((i + j) % 2) pen.disc(c, x + h, y + h, s * 0.8);
      else for (const t of [0, 1, 2]) pen.line(b, s * 0.7, polar(step * 0.36, (t / 3) * Math.PI, x + h, y + h), polar(step * 0.36, (t / 3) * Math.PI + Math.PI, x + h, y + h));
    });
  });
}

type Peep = 'fingers' | 'cat' | 'parrot' | 'detective' | 'upside' | 'sunflower' | 'eyes' | 'dog' | 'child' | 'mother' | 'hands' | 'monkey' | 'pair' | 'frog';
const PEEPS: readonly Peep[] = ['fingers', 'cat', 'eyes', 'parrot', 'hands', 'detective', 'mother', 'upside', 'dog', 'child', 'sunflower', 'pair', 'monkey', 'eyes', 'frog'];

/** Where a blind is pushed apart: middle, half width and how far the slats move */
interface Gap {
  x: number;
  y: number;
  wide: number;
  open: number;
}

// scheme-mode: semantic — bg for the wall, foregrounds for the slats and the rooms behind them
export const venetianBlindPeek: PatternGenerator = {
  name: 'venetian-blind-peek',
  displayName: 'Venetian Blind Peek',
  description:
    'Behind the blinds everybody watches everybody: two fingers bend a slat, a cat has made her own gap, a parrot repeats what he saw, a detective is watched by his mother, one blind is upside down, a sunflower peeps in.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slatSize = getParam(options, paramDefs, 'slatSize');
    const peepers = getParam(options, paramDefs, 'peepers');
    const facade = getParam(options, paramDefs, 'facade');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 80);
    const [slideX, slideY, first, firstTone] = rolls(forkRand(rand), 4);
    const windowAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.009);

    const wall = night ? lerpColor(bg, single ? brights[0] : near(look, 220, 0.3), 0.3) : lerpColor(bg, single ? ink : near(look, 30, 0.6), 0.16);
    const mortar = lerpColor(wall, night ? pale : ink, 0.1);
    const frame = night ? lerpColor(wall, pale, 0.72) : pale;
    const gold = single ? lerpColor(ink, pale, 0.74) : near(look, 46, 0.78);
    const leafy = single ? lerpColor(ink, pale, 0.44) : near(look, 125, 0.46);
    /** Tone pairs of the slats: front and shaded edge, and the room behind */
    const pairs: [string, string, string][] = [];
    for (const [i, color] of brights.entries()) {
      const next = brights[(i + 2) % brights.length];
      pairs.push([toned(look, color, 0.62), toned(look, color, 0.44), toned(look, next, 0.2)], [lerpColor(toned(look, color, 0.84), pale, 0.35), toned(look, color, 0.58), toned(look, color, 0.2)]);
    }
    pairs.push([pale, lerpColor(ink, pale, 0.68), lerpColor(ink, brights[0], 0.2)], [lerpColor(ink, pale, 0.34), lerpColor(ink, pale, 0.16), lerpColor(gold, pale, 0.2)], [gold, lerpColor(gold, ink, 0.32), lerpColor(ink, brights[0], 0.24)]);

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [across, down] = [0.76, 0.86];
    const [w, h] = [0.62, 0.64];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    // Bricks
    for (let j = Math.floor((-halfY - offY) / 0.0717) - 1; offY + j * 0.0717 < halfY; j++) {
      const y = offY + j * 0.0717;
      pen.flat(mortar, -halfX - 0.1, y, halfX * 2 + 0.2, 0.007);
      for (let i = Math.floor((-halfX - offX) / 0.152) - 1; offX + i * 0.152 < halfX; i++) pen.flat(mortar, offX + (i + (wrap(j, 2) ? 0.5 : 0)) * 0.152, y, 0.007, 0.0717);
    }

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) for (let col = Math.floor((-halfX - offX) / across) - 1; col <= Math.ceil((halfX - offX) / across); col++) {
      const own = windowAt(row, col);
      const [there, toneRoll, tilt, shiftRoll, mirror, sill, state, hue] = rolls(own, 8);
      const [cx, cy] = [offX + (col + 0.5) * across, offY + (row + 0.5) * down];
      if (Math.abs(cx) > halfX + 0.45 || Math.abs(cy) > halfY + 0.55) continue;
      const s = mirror < 0.5 ? -1 : 1;
      const kind = PEEPS[wrap(col * 4 + row * 7 + Math.floor(first * PEEPS.length), PEEPS.length)];
      const busy = there < peepers;
      const [front, edge, room] = pairs[wrap(col * 2 + row * 5 + Math.floor(toneRoll * 2 + firstTone * pairs.length), pairs.length)];
      const upside = kind === 'upside' && busy;
      const px = (shiftRoll - 0.5) * 0.16;
      const hole = (c: Ctx) => c.rect(cx - w / 2, cy - h / 2, w, h);

      // Frame
      pen.box(withAlpha(ink, 0.25), cx - w / 2 - 0.02, cy - h / 2 - 0.01, w + 0.07, h + 0.08, 0.01, 0);
      pen.box(frame, cx - w / 2 - 0.035, cy - h / 2 - 0.035, w + 0.07, h + 0.07, 0.008);
      pen.form(room, hole);

      const wear = wearOf(look, windowAt(row, col, 1), room, brights.map((color) => toned(look, color, 0.56)));
      const gaps: Gap[] = [];
      const late: (() => void)[] = [];
      pen.clip(hole, () => {
        // The light in the room
        pen.disc(lerpColor(room, single ? pale : gold, 0.22), cx + s * 0.1, cy - 0.06, 0.26, 0.24);
        const face = (x: number, y: number, r: number, mood: Mood, turned: number, change: Partial<Wear> = {}) => {
          const who = { ...wear, ...change };
          pen.blob(who.top, [[cx + x - r * 1.9, cy + y + r * 3.4], [cx + x - r * 1.5, cy + y + r * 1.5], [cx + x, cy + y + r * 1.05], [cx + x + r * 1.5, cy + y + r * 1.5], [cx + x + r * 1.9, cy + y + r * 3.4]]);
          pen.at(cx + x, cy + y, r, (p) => drawHead(p, who, turned, mood), 0, false, 0.07);
        };
        const beast = (animal: Kind, x: number, y: number, r: number, fur: string, mark: string, mood: Mood = 'smile') => {
          pen.blob(fur, [[cx + x - r * 1.2, cy + y + r * 3], [cx + x - r * 0.8, cy + y + r * 0.8], [cx + x + r * 0.8, cy + y + r * 0.8], [cx + x + r * 1.2, cy + y + r * 3]]);
          pen.at(cx + x, cy + y, r, (p) => beastHead(p, animal, fur, mark, mood), 0, false, 0.07);
        };
        if (!busy) return;
        /** Fingers that hold a slat, drawn after the blind */
        const grip = (x: number, y: number, skin: string, dir: number) => late.push(() => {
          for (let k = 0; k < 4; k++) pen.limb(skin, [[cx + x + k * 0.03, cy + y - dir * 0.012], [cx + x + k * 0.03, cy + y + dir * (0.034 - Math.abs(k - 1.4) * 0.005)]], [0.015, 0.014], 0.007);
        });
        if (kind === 'fingers') {
          face(px, -0.02, 0.15, 'smile', 0);
          gaps.push({ x: px, y: -0.02, wide: 0.2, open: 0.075 });
          late.push(() => {
            // Two fingers bend a slat
            for (const [k, long] of [[0, 0.1], [1, 0.115]] as const) pen.limb(wear.skin, [[cx + px + 0.13 + k * 0.035, cy + 0.13], [cx + px + 0.115 + k * 0.035, cy + 0.13 - long]], [0.018, 0.016], 0.008);
            pen.blob(wear.skin, [[cx + px + 0.1, cy + 0.12], [cx + px + 0.2, cy + 0.12], [cx + px + 0.21, cy + 0.19], [cx + px + 0.11, cy + 0.2]], 0.008);
          });
        } else if (kind === 'cat') {
          const fur = single ? lerpColor(ink, pale, 0.6) : hue < 0.5 ? near(look, 30, 0.62) : lerpColor(ink, pale, 0.3);
          beast('cat', px, 0.1, 0.16, fur, deep(look, fur, 0.45), 'smile');
          gaps.push({ x: px, y: 0.08, wide: 0.17, open: 0.13 });
          late.push(() => {
            for (const q of [-1, 1]) {
              pen.ball(fur, cx + px + q * 0.105, cy + 0.235, 0.042, 0.03);
              for (const d of [-0.012, 0.012]) pen.line(ink, 0.006, [cx + px + q * 0.105 + d, cy + 0.245], [cx + px + q * 0.105 + d, cy + 0.26]);
            }
          });
        } else if (kind === 'parrot') {
          const feather = toned(look, brights[Math.floor(hue * brights.length)], 0.55);
          pen.at(cx + px, cy + 0.02, 0.17 * 1, (p) => {
            p.blob(feather, [[0, -1], [0.75, -0.6], [0.85, 0.3], [0.8, 1.8], [-0.8, 1.8], [-0.85, 0.3], [-0.75, -0.6]]);
            for (const q of [-0.3, 0, 0.3]) p.limb(gold, [[q * 0.6, -0.9], [q * 1.6, -1.5]], [0.14, 0.05]);
            for (const q of [-1, 1]) {
              p.disc(pale, q * 0.42, -0.28, 0.33, 0.36);
              p.disc(ink, q * 0.4, -0.26, 0.13, 0.15);
              p.disc(pale, q * 0.4 - 0.05, -0.32, 0.05);
            }
            p.blob(gold, [[-0.24, -0.02], [0, -0.16], [0.24, -0.02], [0.14, 0.4], [0, 0.6], [-0.14, 0.4]]);
          }, 0, false, 0.07);
          gaps.push({ x: px, y: 0, wide: 0.19, open: 0.12 });
          // He tells it all: a balloon with an eye
          late.push(() => {
            const [bx, by] = [cx + px + s * 0.2, cy - 0.2];
            pen.poly(pale, [[bx - s * 0.05, by + 0.05], [bx - s * 0.1, by + 0.12], [bx, by + 0.06]]);
            pen.ball(pale, bx, by, 0.1, 0.075);
            pen.poly(pale, [[bx - 0.06, by], [bx, by - 0.036], [bx + 0.06, by], [bx, by + 0.036]], 0.008);
            pen.disc(ink, bx, by, 0.019);
          });
        } else if (kind === 'detective') {
          const coat = lerpColor(single ? pale : near(look, 34, 0.64), ink, 0.12);
          face(px, 0.02, 0.145, 'smile', s, { top: coat, hat: 'none', style: 0 });
          pen.at(cx + px, cy + 0.02, 0.145, (p) => {
            p.limb(coat, [[-1.75, -0.62], [0, -0.78], [1.75, -0.62]], [0.12, 0.17, 0.12], 0.07);
            p.blob(coat, [[-0.95, -0.76], [-0.85, -1.55], [0, -1.45], [0.85, -1.55], [0.95, -0.76]], 0.07);
            p.line(ink, 0.24, [-0.93, -0.95], [0.93, -0.95]);
          }, 0, false, 0.07);
          gaps.push({ x: px, y: -0.035, wide: 0.24, open: 0.135 });
          late.push(() => {
            const [gx, gy] = [cx + px + s * 0.1, cy + 0.035];
            pen.line(ink, 0.028, [gx + s * 0.05, gy + 0.05], [gx + s * 0.11, gy + 0.13]);
            pen.stroke(ink, 0.026, (c) => c.arc(gx, gy, 0.064, 0, TAU));
            pen.disc(withAlpha(pale, 0.6), gx, gy, 0.055);
            pen.disc(pale, gx, gy, 0.04, 0.034);
            pen.disc(ink, gx + s * 0.008, gy, 0.02);
          });
        } else if (kind === 'mother') {
          // The mother of the detective, with opera glasses
          face(px, 0.02, 0.145, 'smile', 0, { style: 2, hair: lerpColor(ink, pale, 0.78) });
          gaps.push({ x: px, y: 0.0, wide: 0.22, open: 0.1 });
          late.push(() => {
            for (const q of [-1, 1]) {
              pen.ball(gold, cx + px + q * 0.05, cy + 0.01, 0.045);
              pen.disc(ink, cx + px + q * 0.05, cy + 0.01, 0.032);
              pen.disc(pale, cx + px + q * 0.05 - 0.01, cy - 0.002, 0.01);
            }
            pen.line(gold, 0.018, [cx + px + 0.09, cy + 0.03], [cx + px + 0.14, cy + 0.13]);
            pen.ball(wear.skin, cx + px + 0.14, cy + 0.14, 0.03);
          });
        } else if (kind === 'upside') {
          face(px, -0.03, 0.14, 'open', 0);
          gaps.push({ x: px, y: -0.03, wide: 0.2, open: 0.075 });
        } else if (kind === 'sunflower') {
          gaps.push({ x: px, y: 0.02, wide: 0.23, open: 0.13 });
          face(px - s * 0.1, 0.0, 0.12, 'open', s);
        } else if (kind === 'eyes') {
          // Only eyes in the dark
          for (const [n, [x, y]] of [[-0.14, -0.12], [0.12, 0.02], [-0.06, 0.16]].entries()) {
            for (const q of [-1, 1]) {
              pen.disc(n === 1 ? gold : pale, cx + x + q * 0.036, cy + y, 0.03, 0.034);
              pen.disc(ink, cx + x + q * 0.036 + s * 0.008, cy + y, 0.013, 0.017);
            }
            gaps.push({ x, y, wide: 0.12, open: 0.03 });
          }
        } else if (kind === 'dog') {
          const fur = single ? pale : lerpColor(near(look, 30, 0.6), pale, 0.35);
          beast('dog', px, 0.12, 0.16, fur, single ? ink : near(look, 24, 0.36), 'laugh');
          gaps.push({ x: px, y: 0.12, wide: 0.24, open: 0.11 });
        } else if (kind === 'child') {
          face(px, 0.16, 0.13, 'laugh', 0, { style: 5, hair: look.hairs[wrap(col, look.hairs.length)] });
          gaps.push({ x: px, y: 0.14, wide: 0.19, open: 0.12 });
          grip(px - 0.19, 0.22, wear.skin, 1);
          grip(px + 0.1, 0.22, wear.skin, 1);
        } else if (kind === 'hands') {
          face(px, 0.0, 0.15, 'puff', 0, { style: 4 });
          gaps.push({ x: px, y: -0.02, wide: 0.27, open: 0.12 });
          grip(px - 0.17, -0.145, wear.skin, -1);
          grip(px + 0.08, -0.145, wear.skin, -1);
          grip(px - 0.17, 0.105, wear.skin, 1);
          grip(px + 0.08, 0.105, wear.skin, 1);
        } else if (kind === 'monkey') {
          const fur = single ? lerpColor(ink, pale, 0.36) : near(look, 26, 0.42);
          pen.at(cx + px, cy - 0.02, 0.14, (p) => beastHead(p, 'monkey', fur, lerpColor(fur, pale, 0.6), 'laugh'), Math.PI, false, 0.07);
          gaps.push({ x: px, y: -0.03, wide: 0.22, open: 0.12 });
          late.push(() => pen.limb(fur, [[cx + px - 0.05, cy - 0.33], [cx + px - 0.02, cy - 0.24], [cx + px + 0.05, cy - 0.21], [cx + px + 0.06, cy - 0.26]], [0.018, 0.018, 0.016, 0.01]));
        } else if (kind === 'frog') {
          const green = single ? lerpColor(ink, pale, 0.5) : near(look, 115, 0.54);
          beast('frog', px, 0.09, 0.15, green, light(look, green, 0.5), 'smile');
          gaps.push({ x: px, y: 0.02, wide: 0.24, open: 0.135 });
        } else {
          // Two heads, one gap
          face(px - 0.12, 0.0, 0.115, 'open', 1, {});
          face(px + 0.13, 0.03, 0.115, 'smile', -1, { ...wearOf(look, windowAt(row, col, 2), room), top: wear.trim });
          gaps.push({ x: px, y: 0.01, wide: 0.27, open: 0.085 });
        }
      });

      // The slats
      const pitch = 0.0535 * slatSize;
      const count = Math.round((h - 0.05) / pitch);
      const real = (h - 0.05) / count;
      // Some blinds are half open, some shut, one hangs askew
      const cover = state < 0.45 ? 0.98 : state < 0.75 ? 0.8 : 0.66;
      const skew = !busy && tilt < 0.5 ? (tilt - 0.25) * 0.5 : (tilt - 0.5) * 0.02;
      const raised = !busy && sill < 0.35 ? 0.4 : 1;
      const xs = Array.from({ length: 19 }, (_, i) => -w / 2 - 0.02 + (i / 18) * (w + 0.04));
      pen.clip(hole, () => {
        const draw = () => {
          const bend = (x: number, y: number) => {
            let move = x * skew;
            for (const gap of gaps) {
              const t = Math.abs(x - gap.x) / (gap.wide * 1.25);
              if (t >= 1) continue;
              const force = gap.open * (1 - t * t) ** 1.5;
              const d = y - gap.y;
              move += (d < 0 ? -1 : 1) * force * Math.exp(-((d / (gap.open * 2.6)) ** 2));
            }
            return move;
          };
          for (let i = 0; i < count; i++) {
            const y = -h / 2 + 0.045 + (i + 0.5) * real * raised;
            const thick = real * raised * cover;
            pen.form(front, (c) => {
              for (const [k, x] of xs.entries()) {
                const [a, b] = [cx + x, cy + y - thick / 2 + bend(x, y)];
                if (k) c.lineTo(a, b);
                else c.moveTo(a, b);
              }
              for (const x of [...xs].reverse()) c.lineTo(cx + x, cy + y + thick / 2 + bend(x, y));
              c.closePath();
            }, 0.006);
            pen.stroke(edge, thick * 0.3, (c) => {
              for (const [k, x] of xs.entries()) {
                const [a, b] = [cx + x, cy + y + thick * 0.31 + bend(x, y)];
                if (k) c.lineTo(a, b);
                else c.moveTo(a, b);
              }
            });
          }
          // Cords
          for (const x of [-0.24, 0.24]) {
            const ys = Array.from({ length: 12 }, (_, i) => -h / 2 + (i / 11) * (h * raised - 0.02));
            pen.stroke(lerpColor(front, ink, 0.55), 0.006, (c) => {
              for (const [k, y] of ys.entries()) if (k) c.lineTo(cx + x, cy + y + bend(x, y)); else c.moveTo(cx + x, cy + y + bend(x, y));
            });
          }
          pen.box(lerpColor(front, pale, 0.25), cx - w / 2, cy - h / 2, w, 0.045, 0.004);
        };
        if (upside) {
          // This blind hangs upside down
          ctx.save();
          ctx.translate(cx, cy);
          ctx.scale(1, -1);
          ctx.translate(-cx, -cy);
          for (const gap of gaps) gap.y = -gap.y;
          draw();
          ctx.restore();
        } else draw();
        for (const act of late) act();
        // Pull cord
        if (!upside) {
          pen.line(frame, 0.007, [cx + 0.275, cy - h / 2 + 0.04], [cx + 0.275, cy + 0.1]);
          pen.ball(frame, cx + 0.275, cy + 0.11, 0.013, 0.018, 0, 0.005);
        } else {
          pen.line(frame, 0.007, [cx + 0.275, cy + h / 2 - 0.04], [cx + 0.275, cy - 0.1]);
          pen.ball(frame, cx + 0.275, cy - 0.11, 0.013, 0.018, 0, 0.005);
        }
      });
      pen.stroke(ink, pen.rim, hole);
      pen.box(frame, cx - w / 2 - 0.06, cy + h / 2 + 0.02, w + 0.12, 0.04, 0.006);

      // Outside
      if (kind === 'sunflower' && busy) {
        const [fx, fy] = [cx + px + s * 0.1, cy + 0.03];
        pen.curve(leafy, 0.028, [[fx + s * 0.1, cy + h / 2 + 0.2], [fx + s * 0.13, cy + 0.24], [fx, fy + 0.03]]);
        leaf(pen, leafy, fx + s * 0.12, cy + 0.27, 0.15, s > 0 ? 0.3 : Math.PI - 0.3, 0.6);
        for (let k = 0; k < 13; k++) pen.at(fx, fy, 0.135, (p) => p.form(gold, (c) => {
          c.moveTo(0.3, 0);
          c.quadraticCurveTo(0.7, -0.32, 1, 0);
          c.quadraticCurveTo(0.7, 0.32, 0.3, 0);
        }, 0.05), (k / 13) * TAU);
        pen.ball(single ? ink : near(look, 24, 0.3), fx, fy, 0.066);
        for (const q of [-1, 1]) {
          pen.disc(pale, fx + q * 0.023 - s * 0.01, fy - 0.01, 0.014, 0.017);
          pen.disc(ink, fx + q * 0.023 - s * 0.015, fy - 0.008, 0.007);
        }
        pen.arc(pale, 0.007, fx - s * 0.008, fy + 0.013, 0.022, 0.3, Math.PI - 0.3);
      } else if (sill < facade * 0.55) {
        // Boxes with plants
        const box = toned(look, brights[Math.floor(hue * brights.length)], 0.46);
        const y = cy + h / 2 + 0.02;
        for (let k = 0; k < 7; k++) {
          const x = cx - 0.21 + k * 0.07;
          for (const q of [-0.5, 0, 0.5]) leaf(pen, k % 2 ? leafy : light(look, leafy, 0.25), x, y - 0.045, 0.06, -Math.PI / 2 + q, 0.55, 0.005);
          if (k % 2) {
            for (let n = 0; n < 5; n++) pen.disc(tilt < 0.5 ? pale : gold, ...polar(0.016, (n / 5) * TAU, x, y - 0.105), 0.012);
            pen.disc(ink, x, y - 0.105, 0.007);
          }
        }
        pen.box(box, cx - 0.25, y - 0.05, 0.5, 0.075, 0.008);
      } else if (sill > 1 - facade * 0.35) {
        const color = lerpColor(ink, pale, 0.62);
        for (const [q, turn] of [[-0.12, 1], [0.1, -1]]) pen.at(cx + q, cy + h / 2 + 0.02, 0.13, (p) => bird(p, color, deep(look, color, 0.3), gold), 0, turn < 0, 0.05);
      }
    }
    ctx.restore();
  },
};
