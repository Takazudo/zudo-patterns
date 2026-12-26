import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'floaters', label: 'Floaters', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'ringPlans', label: 'Ring Plans', min: 2, max: 12, step: 1, defaultValue: 12 },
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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
  /** A robe is a skirt down to the ankles */
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** An animal in clothes */
  beast?: Coat;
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

// ── Animals ─────────

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole' | 'beaver' | 'walrus';

interface Coat {
  species: Species;
  base: string;
  /** Muzzle and belly */
  soft: string;
  /** Mane, horns, stripes */
  mark: string;
  /** Beak, nose, inside of the ears */
  pink: string;
}

const EARS: Partial<Record<Species, 'round' | 'big' | 'point' | 'long' | 'flop' | 'side'>> = {
  bear: 'round', beaver: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
  rabbit: 'long', dog: 'flop', goat: 'side', sheep: 'side', cow: 'side', camel: 'side',
};

function beastEars(pen: Pen, { species, base, pink }: Coat, lean: number) {
  const { look } = pen;
  const kind = EARS[species];
  if (species === 'elephant') for (const s of [-1, 1]) pen.blob(deep(look, base, 0.1), [[s * 0.6 + lean, -0.75], [s * 1.35 + lean, -1.05], [s * 1.85 + lean, -0.3], [s * 1.5 + lean, 0.6], [s * 0.8 + lean, 0.5]]);
  if (!kind) return;
  for (const s of [-1, 1]) {
    if (kind === 'round') {
      pen.ball(base, s * 0.72 + lean, -0.68, 0.36);
      pen.disc(pink, s * 0.72 + lean, -0.66, 0.19);
    } else if (kind === 'big') {
      pen.ball(base, s * 0.9 + lean, -0.74, 0.6);
      pen.disc(pink, s * 0.9 + lean, -0.72, 0.38);
    } else if (kind === 'point') {
      const h = species === 'pig' ? 1.1 : 1.38;
      pen.form(base, (c) => {
        c.moveTo(s * 0.98 + lean, -0.1);
        c.quadraticCurveTo(s * 1.12 + lean, -0.8, s * 0.9 + lean, -h);
        c.quadraticCurveTo(s * 0.44 + lean, -1.08, s * 0.14 + lean, -0.74);
        c.closePath();
      });
      pen.facet(pink, [s * 0.8 + lean, -0.6], [s * 0.82 + lean, -h * 0.82], [s * 0.42 + lean, -0.84]);
    } else if (kind === 'long') {
      const tip = s > 0 ? -1.75 : -2.05;
      pen.limb(base, [[s * 0.34 + lean, -0.6], [s * 0.42 + lean, -1.3], [s * 0.56 + lean + (s > 0 ? 0.3 : 0), tip]], [0.24, 0.3, 0.14]);
      pen.limb(pink, [[s * 0.36 + lean, -0.8], [s * 0.43 + lean, -1.3], [s * 0.52 + lean + (s > 0 ? 0.2 : 0), tip + 0.2]], [0.1, 0.14, 0.05], 0);
    } else if (kind === 'side') pen.limb(base, [[s * 0.75 + lean, -0.34], [s * 1.2 + lean, -0.38], [s * 1.52 + lean, -0.16]], [0.17, 0.22, 0.05]);
  }
}

/** Head of an animal with a radius of one. Looks to the left (-1), to us (0) or to the right (1). */
function beastHead(pen: Pen, coat: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => beastHead(other, coat, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const { species, base, soft, mark, pink } = coat;
  const front = face === 0;
  const lean = front ? 0 : -0.16;
  const cx = front ? 0 : 0.34;
  const feature = distinct(base, [look.ink, look.pale], 95);
  const nose = distinct(soft, [look.ink, look.pale], 95);
  if (species === 'lion') {
    for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, lean, 0), 0.42);
    pen.disc(mark, lean, 0, 1.2);
  }
  if (species === 'sheep') for (let i = 0; i < 9; i++) pen.ball(mark, ...polar(0.86, Math.PI * (0.8 + i * 0.175), lean, -0.1), 0.42);
  beastEars(pen, coat, lean);
  if (species === 'goat') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.3 + lean, -0.7], [s * 0.42 + lean - 0.1, -1.35], [s * 0.78 + lean - 0.3, -1.8]], [0.19, 0.15, 0.04]);
  if (species === 'cow') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.5 + lean, -0.72], [s * 0.96 + lean, -0.92], [s * 1.02 + lean, -1.34]], [0.15, 0.13, 0.04]);
  if (species === 'hen') for (const [x, r] of [[-0.3, 0.24], [0.02, 0.32], [0.34, 0.24]]) pen.ball(pink, x, -1, r);
  const long = species === 'horse' || species === 'camel' || species === 'goat' || species === 'cow';
  if (species === 'croc' && !front) pen.blob(base, [[-0.8, -0.3], [-0.3, -0.8], [0.4, -0.6], [1.2, -0.12], [2.1, -0.1], [2.25, 0.25], [1.9, 0.5], [0.6, 0.62], [-0.5, 0.6]]);
  else if (species === 'frog') {
    for (const s of [-1, 1]) pen.ball(base, s * 0.55 + (front ? 0 : 0.1), -0.68, 0.38);
    pen.ball(base, 0, 0.08, 1.12, 0.78);
  } else if (species === 'fox' || species === 'mongoose') pen.blob(base, front ? [[0, -0.86], [0.7, -0.66], [1.02, 0], [0.5, 0.62], [0, 0.98], [-0.5, 0.62], [-1.02, 0], [-0.7, -0.66]] : [[-0.1, -0.86], [0.55, -0.62], [0.8, -0.05], [1.5, 0.42], [0.9, 0.74], [0, 0.84], [-0.86, 0.5], [-1, -0.2], [-0.7, -0.68]]);
  else pen.ball(base, 0, 0, long ? 0.84 : 0.98, long ? 0.88 : 0.93);
  if (species === 'sheep' || species === 'camel') for (const [x, r] of [[-0.42, 0.34], [0, 0.42], [0.4, 0.32]]) pen.ball(mark, x + lean, -0.84, r);
  if (species === 'horse') pen.limb(mark, [[-0.1 + lean, -1.05], [0.05 + lean, -0.6], [0.2 + lean, -0.25]], [0.3, 0.26, 0.05]);
  // Marks and muzzle
  const face2 = (x: number) => (front ? x : 0.34 + x * 0.72);
  if (species === 'badger') {
    pen.clip((c) => c.ellipse(0, 0, 0.98, 0.93, 0, 0, TAU), () => {
      pen.flat(soft, cx - 1.2, -1, 2.4, 2);
      for (const s of [-1, 1]) pen.limb(mark, [[cx + s * 0.62, -1], [cx + s * 0.42, -0.1], [cx + s * 0.3, 0.6]], [0.24, 0.26, 0.1], 0);
    });
  }
  if (species === 'fox' || species === 'mongoose') {
    const trace = (c: Ctx) => traceSmooth(c, front ? [[-1.02, 0.05], [-0.42, 0.08], [0, 0.42], [0.42, 0.08], [1.02, 0.05], [0.5, 0.64], [0, 0.98], [-0.5, 0.64]] : [[-0.9, 0.36], [-0.2, 0.12], [0.6, 0.38], [1.5, 0.44], [0.9, 0.74], [0, 0.84]]);
    pen.form(soft, trace, 0);
    pen.ball(nose, front ? 0 : 1.46, front ? 0.72 : 0.38, 0.17, 0.14, 0, 0);
  } else if (species === 'monkey') {
    for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.34), -0.08, 0.42, 0.44);
    pen.disc(soft, cx, 0.4, 0.62, 0.42);
    for (const s of [-1, 1]) pen.disc(nose, cx + s * 0.09, 0.2, 0.05);
  } else if (species === 'penguin' || species === 'owl' || species === 'duck' || species === 'hen') {
    if (species === 'penguin' || species === 'owl') for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.38), 0, species === 'owl' ? 0.5 : 0.42, species === 'owl' ? 0.5 : 0.56);
    if (species === 'owl') for (const s of [-1, 1]) pen.poly(base, [[s * 0.4 + lean, -0.76], [s * 0.92 + lean, -1.3], [s * 0.92 + lean, -0.4]]);
    const beak = species === 'hen' ? mark : pink;
    if (front) pen.form(beak, (c) => c.ellipse(0, 0.36, species === 'duck' ? 0.52 : 0.24, 0.24, 0, 0, TAU));
    else if (species === 'duck') pen.blob(beak, [[0.7, 0.05], [1.2, 0.22], [1.7, 0.2], [1.66, 0.46], [0.8, 0.56]]);
    else pen.poly(beak, [[0.78, 0.02], [1.5, 0.32], [0.72, 0.5]]);
    if (species === 'hen') pen.ball(pink, front ? 0 : 0.8, 0.82, 0.17, 0.26);
  } else if (species === 'pig') {
    pen.ball(pink, front ? 0 : 0.78, 0.26, front ? 0.42 : 0.34, 0.33);
    for (const s of [-1, 1]) pen.disc(deep(look, pink, 0.55), (front ? 0 : 0.84) + s * 0.13, 0.26, 0.07, 0.11);
  } else if (species === 'elephant') {
    pen.limb(base, front ? [[0, 0.1], [0.04, 0.8], [0.34, 1.3], [0.72, 1.16]] : [[0.62, 0.1], [1.08, 0.7], [1.2, 1.3], [1.62, 1.42]], [0.36, 0.28, 0.2, 0.15]);
    for (let i = 0; i < 3; i++) pen.line(deep(look, base, 0.35), 0.05, front ? [-0.2, 0.5 + i * 0.2] : [0.72 + i * 0.12, 0.6 + i * 0.22], front ? [0.18, 0.5 + i * 0.2] : [1.08 + i * 0.08, 0.5 + i * 0.22]);
  } else if (species === 'croc') {
    if (front) pen.ball(light(look, base, 0.2), 0, 0.45, 0.76, 0.42);
    const [from, to, y] = front ? [-0.6, 0.6, 0.52] : [0.5, 2, 0.3];
    for (let i = 0; i < 6; i++) pen.facet(look.pale, [mix(from, to, i / 6), y], [mix(from, to, (i + 1) / 6), y], [mix(from, to, (i + 0.5) / 6), y + 0.2]);
    pen.line(feature, 0.07, [from, y], [to, y]);
  } else if (species !== 'frog' && species !== 'badger') {
    const [mx, my, rx, ry] = long ? [front ? 0 : 0.62, 0.48, 0.62, 0.46] : species === 'mouse' || species === 'mole' ? [front ? 0 : 0.72, 0.32, 0.36, 0.26] : [front ? 0 : 0.58, 0.34, 0.5, 0.38];
    pen.ball(soft, mx, my, rx, ry, 0, front ? 0 : undefined);
    if (long) for (const s of [-1, 1]) pen.disc(nose, mx + (front ? 0 : 0.2) + s * 0.2, my - 0.1, 0.07, 0.09);
    else pen.disc(species === 'mouse' || species === 'mole' || species === 'rabbit' ? pink : nose, mx + (front ? 0 : rx * 0.66), my - ry * 0.55, 0.19, 0.14);
  } else if (species === 'badger') pen.disc(nose, front ? 0 : 0.72, 0.42, 0.2, 0.15);
  if (species === 'dog') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.5 + lean, -0.86], [s * 1.02 + lean, -0.72], [s * 1.3 + lean, 0], [s * 1.16 + lean, 0.56], [s * 0.86 + lean, 0.3], [s * 0.78 + lean, -0.36]]);
  // Eyes
  const eyeY = species === 'frog' ? -0.72 : -0.12;
  for (const s of [-1, 1]) {
    const x = species === 'frog' ? s * 0.55 + (front ? 0 : 0.1) : species === 'croc' && !front ? 0.02 + s * 0.24 : face2(s * 0.38);
    const y = species === 'croc' && !front ? -0.44 : eyeY;
    const dark = species === 'badger' ? distinct(mark, [look.pale, look.ink], 95) : species === 'penguin' || species === 'owl' || species === 'monkey' ? nose : feature;
    if (species === 'frog') pen.disc(look.pale, x, y, 0.26);
    const tone = species === 'frog' ? distinct(look.pale, [look.ink, base], 95) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, y, 0.11, 0.14);
  }
  // Mouth
  const lip = species === 'frog' ? feature : nose;
  if (['penguin', 'owl', 'duck', 'hen', 'croc', 'elephant', 'pig'].includes(species)) return;
  const [ux, uy] = species === 'frog' ? [front ? 0 : 0.2, 0.2] : front ? [0, long ? 0.6 : species === 'fox' || species === 'mongoose' ? 0.5 : 0.42] : [long ? 0.7 : species === 'fox' || species === 'mongoose' ? 1 : 0.66, long ? 0.66 : species === 'fox' || species === 'mongoose' ? 0.52 : 0.44];
  if (mood === 'laugh' || mood === 'open') pen.form(lip, (c) => c.ellipse(ux, uy + 0.12, 0.17, mood === 'open' ? 0.14 : 0.18, 0, 0, TAU), 0);
  else pen.arc(lip, 0.075, ux, uy - 0.02, species === 'frog' ? 0.6 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Fur, feathers and horns of a kind, made from the palette */
function coatOf(look: Look, species: Species, roll = 0): Coat {
  const { ink, pale, single } = look;
  const n = (hue: number, level: number) => near(look, hue, level);
  const pink = single ? lerpColor(pale, ink, 0.4) : n(8, 0.66);
  const beak = single ? lerpColor(ink, pale, 0.5) : n(36, 0.7);
  const cream = single ? pale : lerpColor(pale, n(40, 0.8), 0.25);
  const grey = lerpColor(ink, pale, 0.58);
  const brown = lerpColor(n(24, 0.4), ink, 0.12);
  const make = (base: string, soft: string, mark: string, nose = pink): Coat => ({ species, base, soft, mark, pink: nose });
  switch (species) {
    case 'bear': return roll < 0.5 ? make(brown, light(look, brown, 0.55), ink) : roll < 0.75 ? make(cream, pale, brown) : make(lerpColor(ink, pale, 0.2), light(look, n(30, 0.6), 0.4), ink);
    case 'fox': case 'mongoose': return make(species === 'fox' ? n(18, 0.56) : lerpColor(n(30, 0.52), grey, 0.45), pale, ink);
    case 'cat': return roll < 0.35 ? make(n(28, 0.62), pale, n(20, 0.4)) : roll < 0.7 ? make(lerpColor(ink, pale, 0.16), pale, ink) : make(grey, pale, ink);
    case 'rabbit': return make(roll < 0.5 ? cream : light(look, brown, 0.3), pale, brown);
    case 'mouse': return make(grey, light(look, grey, 0.6), ink);
    case 'mole': return make(lerpColor(ink, pale, 0.25), light(look, grey, 0.4), ink);
    case 'pig': return make(light(look, pink, 0.4), pale, pink);
    case 'lion': return make(n(42, 0.72), cream, n(20, 0.42));
    case 'goat': return make(roll < 0.5 ? pale : light(look, brown, 0.35), cream, lerpColor(ink, n(36, 0.6), 0.55));
    case 'sheep': return make(lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.45), pale);
    case 'cow': return make(roll < 0.5 ? pale : brown, light(look, pink, 0.5), cream);
    case 'dog': return make(roll < 0.5 ? cream : n(32, 0.6), pale, roll < 0.5 ? brown : lerpColor(ink, brown, 0.4));
    case 'monkey': return make(brown, light(look, n(30, 0.7), 0.45), ink);
    case 'elephant': return make(single ? grey : lerpColor(grey, n(215, 0.55), 0.35), pale, pale);
    case 'frog': return make(n(110, 0.56), light(look, n(90, 0.7), 0.4), ink);
    case 'croc': return make(n(130, 0.46), pale, ink);
    case 'badger': return make(grey, pale, lerpColor(ink, pale, 0.08));
    case 'beaver': return make(lerpColor(n(22, 0.42), ink, 0.1), light(look, brown, 0.5), ink);
    case 'walrus': return make(lerpColor(brown, grey, 0.35), light(look, brown, 0.55), pale);
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

interface Build {
  /** Length of the body, half its height, length of the legs */
  long: number;
  girth: number;
  leg: number;
  /** From the shoulder to the head */
  neck: Dot;
  head: number;
  thick?: number;
  tail?: 'tuft' | 'up' | 'bush' | 'stub' | 'ring';
  hoof?: string;
}

/** An animal on four legs seen from the side, standing on y = 0 and looking to the right */
function beastWalk(pen: Pen, coat: Coat, { long, girth, leg, neck, head, thick = 0.055, tail = 'tuft', hoof }: Build, step = 0.5, mood: Mood = 'smile', over?: () => void, face = 1) {
  const { look } = pen;
  const { base } = coat;
  const far = deep(look, base, 0.18);
  const back = -leg - girth;
  const [hx, sx] = [-long / 2, long / 2];
  const foot = hoof ?? deep(look, base, 0.45);
  const swing = (step - 0.5) * 0.34;
  const limb = (x: number, dx: number, color: string, hind: boolean) => {
    const knee: Dot = [x + dx * 0.5 + (hind ? 0.045 : 0.02), -leg * 0.52];
    pen.limb(color, [[x, back + girth * 0.5], knee, [x + dx, -0.02]], [thick * (hind ? 1.7 : 1.4), thick, thick * 0.82]);
    pen.limb(foot, [[x + dx, -0.03], [x + dx + 0.03, -0.02]], [thick * 0.95, thick * 0.9]);
  };
  limb(hx + 0.12, swing + 0.06, far, true);
  limb(sx - 0.06, -swing + 0.06, far, false);
  if (tail === 'tuft') {
    pen.limb(base, [[hx, back - girth * 0.4], [hx - 0.14, back], [hx - 0.13, -leg * 0.8]], [0.03, 0.022, 0.018]);
    pen.ball(coat.mark, hx - 0.13, -leg * 0.74, 0.045, 0.07);
  } else if (tail === 'up') pen.limb(base, [[hx, back - girth * 0.5], [hx - 0.15, back - girth], [hx - 0.1, back - girth - 0.26]], [0.045, 0.04, 0.025]);
  else if (tail === 'bush') pen.limb(base, [[hx, back - girth * 0.3], [hx - 0.24, back - 0.06], [hx - 0.46, back + 0.08]], [0.05, 0.12, 0.03]);
  else if (tail === 'ring') pen.arc(base, 0.035, hx - 0.05, back - girth * 0.5, 0.05, 1, 6);
  else pen.limb(base, [[hx, back - girth * 0.6], [hx - 0.09, back - girth * 0.9]], [0.05, 0.03]);
  const at: Dot = [sx + neck[0], back + neck[1]];
  if (neck[1] < -0.05) pen.limb(base, [[sx - 0.05, back], [sx + neck[0] * 0.55, back + neck[1] * 0.42], at], [girth * 0.82, girth * 0.52, head * 0.62]);
  const body: Dot[] = [[hx - 0.03, back - girth * 0.1], [hx + 0.08, back - girth], [0, back - girth * 0.9], [sx - 0.04, back - girth * 1.02], [sx + 0.08, back - girth * 0.1], [sx - 0.02, back + girth * 0.9], [0, back + girth], [hx + 0.08, back + girth * 0.8]];
  pen.blob(base, body);
  if (over) pen.clip((c) => traceSmooth(c, body), over);
  limb(hx + 0.04, -swing, base, true);
  limb(sx - 0.02, swing, base, false);
  pen.at(at[0], at[1], head, (p) => beastHead(p, coat, face, mood), 0, false, 0.09);
}

const BUILDS: Record<'camel' | 'goat' | 'dog' | 'lion' | 'cow' | 'horse' | 'fox' | 'pig' | 'sheep', Build> = {
  camel: { long: 0.66, girth: 0.17, leg: 0.52, neck: [0.34, -0.42], head: 0.13, thick: 0.042 },
  goat: { long: 0.6, girth: 0.17, leg: 0.36, neck: [0.18, -0.26], head: 0.14, thick: 0.036, tail: 'stub' },
  dog: { long: 0.52, girth: 0.14, leg: 0.26, neck: [0.14, -0.2], head: 0.17, thick: 0.045, tail: 'up' },
  lion: { long: 0.72, girth: 0.18, leg: 0.34, neck: [0.14, -0.14], head: 0.18, thick: 0.06 },
  cow: { long: 0.8, girth: 0.24, leg: 0.36, neck: [0.2, -0.12], head: 0.18, thick: 0.05 },
  horse: { long: 0.74, girth: 0.19, leg: 0.5, neck: [0.24, -0.36], head: 0.15, thick: 0.048 },
  fox: { long: 0.52, girth: 0.13, leg: 0.24, neck: [0.15, -0.14], head: 0.16, thick: 0.038, tail: 'bush' },
  pig: { long: 0.5, girth: 0.21, leg: 0.18, neck: [0.16, -0.04], head: 0.19, thick: 0.05, tail: 'ring' },
  sheep: { long: 0.5, girth: 0.2, leg: 0.24, neck: [0.17, -0.1], head: 0.14, thick: 0.035, tail: 'stub' },
};

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Bears without clothes, about one unit tall, on y = 0 ─────────

interface BearPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  head?: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Leaves out legs and lower body, for bears that stand in something */
  sunk?: boolean;
}

function bear(pen: Pen, coat: Coat, pose: BearPose, seated = false) {
  const { look } = pen;
  const { base, soft } = coat;
  const { hands, feet, face = 0, mood, nod = 0, sunk = false } = pose;
  const drop = seated ? 0 : -0.14;
  const head = pose.head ?? [face * 0.05, -0.74 + drop];
  if (!seated && !sunk) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.1 : -0.1), drop - 0.1], [x, y - 0.05]], [0.11, 0.088]);
    pen.ball(base, x + (face || (i ? 1 : -1)) * 0.03, y - 0.035, 0.1, 0.06);
  }
  if (!sunk) pen.ball(base, -0.25 * (face || 0), drop - 0.12, 0.06);
  pen.blob(base, [[-0.13, drop - 0.58], [0.13, drop - 0.58], [0.25, drop - 0.3], [0.26, drop - 0.06], [0, drop + 0.02], [-0.26, drop - 0.06], [-0.25, drop - 0.3]]);
  pen.disc(soft, face * 0.06, drop - 0.24, 0.155, 0.2);
  if (seated) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.14 : -0.14), -0.08], [x, y - 0.02]], [0.1, 0.085]);
    pen.ball(base, x, y - 0.03, 0.085, 0.1);
    pen.disc(soft, x, y - 0.03, 0.045, 0.055);
  }
  for (const [i, [x, y]] of hands.entries()) {
    const from: Dot = [(i ? 0.17 : -0.17) * (face ? 0.6 : 1), drop - 0.46];
    const mid: Dot = [mix(from[0], x, 0.5) + (i ? 0.045 : -0.045) * (face ? 0 : 1), mix(from[1], y, 0.5) + 0.03];
    pen.limb(i || !face ? base : deep(look, base, 0.14), [from, mid, [x, y]], [0.08, 0.072, 0.062]);
  }
  pen.at(head[0], head[1], 0.24, (p) => beastHead(p, coat, face, mood), nod, false, 0.09);
}/** How bright a colour is between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** At least five clear colours for cloth, all easy to tell from what lies behind */
function clothsOf(look: Look, behind: string): string[] {
  const { brights, single, pale, ink } = look;
  const base = single ? [0.5, 0.78, 0.3, 0.64, 0.9].map((level) => toned(look, brights[0], level)) : brights.length < 5 ? Array.from({ length: 6 }, (_, i) => toned(look, brights[i % brights.length], [0.56, 0.74, 0.42][Math.floor(i / brights.length) % 3])) : brights;
  return base.map((color) => {
    const own = toned(look, color, Math.max(0.42, Math.min(0.84, levelOf(look, color))));
    return distinct(behind, [own, light(look, own, 0.4), deep(look, own, 0.4), pale, ink], 60);
  });
}

/** Clothes for an animal that walks on two legs */
const dressed = (wear: Wear, beast: Coat, change: Partial<Wear> = {}): Wear => ({ ...wear, beast, skin: beast.base, hair: beast.mark, style: 0, ...change });

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

// ── Rings, half a unit in radius, a little foreshortened ─────────

const FLAT = 0.84;
const HOLE = 0.23;

interface River {
  look: Look;
  line: string;
  water: string;
  shine: string;
  cloths: readonly string[];
  /** A palette colour by hue and brightness */
  tone: (hue: number, level: number) => string;
}

const tube = (c: Ctx, r = 0.5) => {
  c.ellipse(0, 0, r, r * FLAT, 0, 0, TAU);
  c.moveTo(HOLE, 0);
  c.ellipse(0, 0, HOLE, HOLE * FLAT, 0, 0, TAU, true);
};
const onRing = (r: number, angle: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r * FLAT];

function plainRing(pen: Pen, color: string) {
  pen.form(color, tube);
}

function gloss(pen: Pen) {
  const { look } = pen;
  pen.stroke(withAlpha(look.ink, 0.16), 0.07, (c) => c.ellipse(0, 0, 0.455, 0.455 * FLAT, 0, 0.15, 1.7));
  pen.stroke(withAlpha(look.pale, 0.75), 0.045, (c) => c.ellipse(0, 0, 0.4, 0.4 * FLAT, 0, Math.PI + 0.25, Math.PI + 0.8));
  pen.stroke(withAlpha(look.pale, 0.75), 0.045, (c) => c.ellipse(0, 0, 0.4, 0.4 * FLAT, 0, Math.PI + 1.02, Math.PI + 1.08));
}

/** Coloured parts across the tube */
function wedges(pen: Pen, color: string, count: number, share = 0.5, turn = 0) {
  for (let i = 0; i < count; i++) {
    const [a, b] = [((i + turn) / count) * TAU, ((i + turn + share) / count) * TAU];
    pen.form(color, (c) => {
      c.ellipse(0, 0, 0.485, 0.485 * FLAT, 0, a, b);
      c.ellipse(0, 0, HOLE + 0.012, (HOLE + 0.012) * FLAT, 0, b, a, true);
      c.closePath();
    }, 0);
  }
}

/** Neck and head of a swimming bird, on the right side of the ring */
function birdNeck(pen: Pen, color: string, beak: string, tip: string) {
  const { look } = pen;
  pen.limb(color, [[0.4, 0.12], [0.62, 0.02], [0.55, -0.28], [0.66, -0.5]], [0.1, 0.085, 0.066, 0.062]);
  pen.limb(beak, [[0.75, -0.52], [0.85, -0.47], [0.88, -0.38]], [0.05, 0.045, 0.02]);
  pen.disc(tip, 0.88, -0.38, 0.03, 0.035);
  pen.ball(color, 0.68, -0.53, 0.1, 0.09);
  pen.disc(look.ink, 0.7, -0.55, 0.02);
}

type Plan = (pen: Pen, river: River, color: string, second: string) => void;

const PLANS: readonly Plan[] = [
  (pen, { look, tone }) => { // Flamingo
    const pink = tone(350, 0.68);
    for (const k of [-1, 0, 1]) pen.limb(light(look, pink, 0.3), [[-0.4, 0.02 + k * 0.05], [-0.64, -0.08 + k * 0.13]], [0.08, 0.03]);
    plainRing(pen, pink);
    gloss(pen);
    pen.blob(light(look, pink, 0.35), [[-0.46, -0.02], [-0.3, -0.12], [-0.24, 0.12], [-0.34, 0.32], [-0.46, 0.2]]);
    birdNeck(pen, pink, look.pale, look.ink);
  },
  (pen, { tone, cloths, look }, color) => { // Doughnut, and somebody has been at it
    pen.form(tone(32, 0.6), tube);
    const icing = distinct(tone(32, 0.6), [toned(look, color, 0.72), tone(330, 0.7), look.pale], 70);
    pen.form(icing, (c) => {
      for (let i = 0; i < 48; i++) c.lineTo(...onRing(0.44 + Math.sin((i / 48) * TAU * 8) * 0.024, (i / 48) * TAU));
      c.closePath();
      c.moveTo(HOLE + 0.03, 0);
      c.ellipse(0, 0, HOLE + 0.03, (HOLE + 0.03) * FLAT, 0, 0, TAU, true);
    }, 0.012);
    for (let i = 0; i < 17; i++) pen.at(...onRing(0.29 + (i % 3) * 0.055, i * 2.4), 1, (p) => p.line(i % 2 ? look.pale : cloths[i % cloths.length], 0.024, [-0.025, 0], [0.025, 0]), i * 1.9);
  },
  (pen, _, color, second) => { // Stripes
    plainRing(pen, color);
    wedges(pen, second, 8);
    gloss(pen);
  },
  (pen, { tone, look }) => { // Watermelon
    plainRing(pen, tone(130, 0.38));
    pen.form(look.pale, (c) => tube(c, 0.45), 0);
    pen.form(tone(4, 0.52), (c) => tube(c, 0.42), 0);
    for (let i = 0; i < 11; i++) pen.disc(look.ink, ...onRing(0.33 + (i % 2) * 0.03, (i / 11) * TAU), 0.02, 0.027, (i / 11) * TAU);
  },
  (pen, { tone, look }) => { // Duck
    const yellow = tone(48, 0.8);
    pen.limb(yellow, [[-0.4, 0], [-0.66, -0.14]], [0.16, 0.04]);
    plainRing(pen, yellow);
    gloss(pen);
    pen.blob(deep(look, yellow, 0.12), [[-0.46, 0.04], [-0.28, -0.06], [-0.22, 0.14], [-0.38, 0.3]]);
    const bill = tone(24, 0.6);
    pen.ball(yellow, 0.46, -0.28, 0.17, 0.16);
    pen.blob(bill, [[0.58, -0.3], [0.78, -0.31], [0.76, -0.22], [0.58, -0.2]]);
    pen.disc(look.ink, 0.5, -0.33, 0.026);
  },
  (pen, { tone, look }) => { // Lemon slice
    const skin = tone(52, 0.72);
    plainRing(pen, skin);
    pen.form(look.pale, (c) => tube(c, 0.45), 0);
    for (let i = 0; i < 9; i++) {
      const [a, b] = [((i + 0.1) / 9) * TAU, ((i + 0.9) / 9) * TAU];
      pen.form(light(look, skin, 0.25), (c) => {
        c.moveTo(...onRing(0.41, a));
        c.ellipse(0, 0, 0.41, 0.41 * FLAT, 0, a, b);
        c.lineTo(...onRing(0.26, (a + b) / 2));
        c.closePath();
      }, 0);
    }
  },
  (pen, _, color, second) => { // Dots
    plainRing(pen, color);
    for (let i = 0; i < 20; i++) pen.disc(second, ...onRing(i % 2 ? 0.42 : 0.31, (i / 20) * TAU), i % 2 ? 0.044 : 0.034);
    gloss(pen);
  },
  (pen, { look, tone }) => { // Swan
    pen.limb(look.pale, [[-0.4, -0.02], [-0.66, -0.2]], [0.17, 0.03]);
    plainRing(pen, look.pale);
    pen.blob(light(look, tone(210, 0.7), 0.45), [[-0.48, 0.04], [-0.3, -0.08], [-0.22, 0.14], [-0.36, 0.34]]);
    birdNeck(pen, look.pale, tone(24, 0.58), look.ink);
    pen.poly(tone(46, 0.74), [[0.6, -0.61], [0.58, -0.74], [0.65, -0.68], [0.69, -0.78], [0.73, -0.68], [0.8, -0.73], [0.77, -0.6]]);
  },
  (pen, _, color, second) => { // Flower
    for (let i = 0; i < 9; i++) pen.ball(color, ...onRing(0.45, (i / 9) * TAU), 0.17, 0.15);
    pen.form(second, (c) => tube(c, 0.36));
    gloss(pen);
  },
  (pen, _, color, second) => { // Zigzag
    plainRing(pen, color);
    pen.stroke(second, 0.055, (c) => {
      for (let i = 0; i <= 26; i++) c.lineTo(...onRing(i % 2 ? 0.43 : 0.3, (i / 26) * TAU));
    });
  },
  (pen, { tone, look }) => { // Crocodile
    const green = tone(130, 0.52);
    pen.limb(green, [[-0.38, 0.06], [-0.62, 0.02], [-0.78, -0.12]], [0.16, 0.09, 0.02]);
    for (let i = 0; i < 9; i++) pen.poly(deep(look, green, 0.25), [onRing(0.46, Math.PI + 0.2 + i * 0.3), onRing(0.6, Math.PI + 0.34 + i * 0.3), onRing(0.46, Math.PI + 0.48 + i * 0.3)]);
    plainRing(pen, green);
    wedges(pen, light(look, green, 0.25), 10, 0.3);
    pen.at(0.5, 0.1, 0.17, (p) => beastHead(p, { species: 'croc', base: green, soft: look.pale, mark: look.ink, pink: look.pale }, 1), 0, false, 0.09);
  },
  (pen, { look }, color) => { // Checks
    plainRing(pen, look.pale);
    const dark = distinct(look.pale, [color, look.ink], 110);
    for (const [from, to, turn] of [[HOLE + 0.01, 0.36, 0], [0.36, 0.49, 0.5]]) for (let i = 0; i < 10; i++) {
      const [a, b] = [((i + turn) / 10) * TAU, ((i + turn + 0.5) / 10) * TAU];
      pen.form(dark, (c) => {
        c.ellipse(0, 0, to, to * FLAT, 0, a, b);
        c.ellipse(0, 0, from, from * FLAT, 0, b, a, true);
        c.closePath();
      }, 0);
    }
  },
];
const [FLAMINGO, DOUGHNUT, STRIPES] = [0, 1, 2];

// ── Who sits in them ─────────

type Doing = 'rest' | 'drink' | 'book' | 'wave' | 'fan' | 'paddle' | 'sleep';
const DOINGS: readonly Doing[] = ['drink', 'rest', 'book', 'wave', 'sleep', 'paddle', 'fan'];

function rider(pen: Pen, river: River, wear: Wear, doing: Doing, mood: Mood, face: -1 | 0 | 1 = 0, head?: (pen: Pen) => void) {
  const { look, tone, line } = river;
  const { skin, top, trim, beast } = wear;
  pen.disc(river.water, 0, 0.01, HOLE - 0.02, (HOLE - 0.02) * FLAT);
  pen.clip((c) => {
    c.rect(-1, -1.4, 2, 1.4);
    c.ellipse(0, 0, HOLE - 0.006, (HOLE - 0.006) * FLAT, 0, 0, Math.PI);
  }, () => {
    const body: Dot[] = [[-0.07, -0.27], [0.07, -0.27], [0.155, -0.21], [0.16, 0.05], [0.15, 0.3], [-0.15, 0.3], [-0.16, 0.05], [-0.155, -0.21]];
    pen.blob(top, body);
    pen.clip((c) => traceSmooth(c, body), () => {
      if (wear.cloth === 1) for (const y of [-0.18, -0.08, 0.02]) pen.flat(trim, -0.3, y, 0.6, 0.045);
      if (wear.cloth === 2) for (let i = 0; i < 12; i++) pen.disc(trim, -0.12 + (i % 4) * 0.08 + (Math.floor(i / 4) % 2) * 0.04, -0.17 + Math.floor(i / 4) * 0.09, 0.02);
      if (wear.cloth === 3) pen.flat(trim, -0.3, -0.1, 0.6, 0.1);
      if (wear.cloth === 4) for (const x of [-0.1, 0, 0.1]) pen.facet(trim, [x, -0.2], [x + 0.045, -0.09], [x, 0.02], [x - 0.045, -0.09]);
    });
  });
  // Feet over the front of the tube
  const foot = beast ? deep(look, skin, 0.1) : skin;
  for (const s of [-1, 1]) {
    pen.limb(skin, [[s * 0.1, 0.13], [s * 0.13, 0.26], [s * 0.15, 0.39]], [0.05, 0.05, 0.036]);
    pen.ball(foot, s * 0.17, 0.41, 0.06, 0.042, s * 0.3);
  }
  const arm = (s: number, elbowAt: Dot, hand: Dot) => {
    pen.limb(skin, [[s * 0.13, -0.19], elbowAt, hand], [0.045, 0.04, 0.034]);
    pen.limb(top, [[s * 0.12, -0.2], [mix(s * 0.13, elbowAt[0], 0.5), mix(-0.19, elbowAt[1], 0.5)]], [0.055, 0.052]);
    pen.ball(skin, hand[0], hand[1], 0.044);
  };
  pen.limb(skin, [[0, -0.22], [0, -0.32]], [0.05, 0.05]);
  const nod = doing === 'sleep' ? 0.35 : 0;
  pen.at(nod * 0.12, -0.45, beast ? 0.185 : 0.172, (p) => {
    if (beast) beastHead(p, beast, face, mood);
    else drawHead(p, wear, face, mood);
    head?.(p);
  }, nod, false, 0.09);
  const left: [Dot, Dot] = [[-0.29, -0.1], [-0.4, 0.06]];
  const right: [Dot, Dot] = [[0.29, -0.1], [0.4, 0.06]];
  if (doing === 'book') {
    for (const s of [-1, 1]) arm(s, [s * 0.25, -0.03], [s * 0.15, 0.02]);
    pen.poly(river.cloths[0], [[-0.2, -0.13], [0, -0.09], [0.2, -0.13], [0.2, 0.09], [0, 0.13], [-0.2, 0.09]]);
    pen.poly(look.pale, [[-0.175, -0.14], [0, -0.1], [0, 0.1], [-0.175, 0.07]], 0.01);
    pen.poly(look.pale, [[0.175, -0.14], [0, -0.1], [0, 0.1], [0.175, 0.07]], 0.01);
    for (const s of [-1, 1]) for (const y of [-0.07, -0.01, 0.045]) pen.line(line, 0.012, [s * 0.04, y + 0.005], [s * 0.14, y - 0.018]);
  } else if (doing === 'wave') {
    arm(-1, ...left);
    arm(1, [0.3, -0.28], [0.34, -0.52]);
  } else if (doing === 'paddle') {
    arm(-1, [-0.32, -0.06], [-0.5, 0.18]);
    arm(1, [0.32, -0.06], [0.5, 0.18]);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(look.pale, 0.025, s * 0.53, 0.2, 0.07 + k * 0.055, s > 0 ? -0.9 : Math.PI - 0.5, s > 0 ? 0.5 : Math.PI + 0.9);
  } else {
    arm(-1, ...left);
    if (doing === 'drink') {
      arm(1, [0.29, -0.06], [0.24, -0.2]);
      const juice = tone(28, 0.62);
      pen.line(look.pale, 0.022, [0.27, -0.26], [0.32, -0.46], [0.37, -0.47]);
      pen.poly(juice, [[0.19, -0.33], [0.36, -0.33], [0.33, -0.12], [0.22, -0.12]]);
      pen.ball(tone(56, 0.8), 0.2, -0.34, 0.05);
    } else if (doing === 'fan') {
      arm(1, [0.3, -0.06], [0.28, -0.24]);
      pen.form(river.cloths[1], (c) => {
        c.moveTo(0.28, -0.24);
        c.arc(0.28, -0.24, 0.24, -Math.PI * 0.9, -Math.PI * 0.15);
        c.closePath();
      });
      for (let i = 0; i < 4; i++) pen.line(look.pale, 0.016, [0.28, -0.24], polar(0.21, -Math.PI * (0.78 - i * 0.17), 0.28, -0.24));
    } else arm(1, ...right);
  }
}

/** A cat that has nothing to do with all this */
function dryCat(pen: Pen, river: River, coat: Coat) {
  const { look, tone, cloths } = river;
  const board = tone(32, 0.62);
  pen.ball(board, 0, -0.04, 0.32, 0.17);
  pen.limb(coat.base, [[-0.12, -0.12], [-0.3, -0.26], [-0.22, -0.48], [-0.34, -0.6]], [0.045, 0.045, 0.04, 0.03]);
  pen.blob(coat.base, [[-0.16, -0.06], [-0.18, -0.24], [0, -0.42], [0.18, -0.24], [0.16, -0.06], [0, -0.02]]);
  pen.disc(coat.soft, 0, -0.16, 0.08, 0.12);
  for (const s of [-1, 1]) pen.limb(coat.base, [[s * 0.07, -0.16], [s * 0.06, -0.03]], [0.042, 0.045]);
  pen.at(0, -0.46, 0.18, (p) => beastHead(p, coat, 0, 'puff'), 0, false, 0.09);
  // Rubber boots and an umbrella, just in case
  for (const s of [-1, 1]) pen.box(tone(4, 0.5), s * 0.075 - 0.05, -0.09, 0.1, 0.11, 0.035);
  const cloth = cloths[2 % cloths.length];
  pen.limb(coat.base, [[0.13, -0.24], [0.27, -0.28]], [0.045, 0.04]);
  pen.line(look.ink, 0.024, [0.27, -0.2], [0.27, -0.95]);
  pen.form(cloth, (c) => {
    c.moveTo(-0.24, -0.78);
    c.bezierCurveTo(-0.16, -1.2, 0.6, -1.2, 0.7, -0.78);
    for (const x of [0.54, 0.23, -0.08]) c.quadraticCurveTo(x, -0.88, x - 0.155, -0.78);
    c.closePath();
  });
  pen.form(light(look, cloth, 0.5), (c) => {
    c.moveTo(0.07, -0.78);
    c.quadraticCurveTo(0.08, -1.05, 0.24, -1.09);
    c.quadraticCurveTo(0.4, -1.05, 0.39, -0.78);
    c.quadraticCurveTo(0.23, -0.88, 0.07, -0.78);
  }, 0);
}

/** Swims and pushes the ice box, with cones in its lid */
function iceSeller(pen: Pen, river: River, wear: Wear) {
  const { look, tone, cloths } = river;
  const red = tone(4, 0.5);
  pen.limb(wear.skin, [[-0.6, 0.13], [-0.42, 0.1]], [0.05, 0.07]);
  for (const [x, y, r] of [[-0.72, 0.1, 0.09], [-0.63, 0.02, 0.07], [-0.82, 0.03, 0.05]]) pen.ball(look.pale, x, y, r);
  pen.limb(wear.top, [[-0.44, 0.14], [-0.2, 0.06]], [0.13, 0.15]);
  pen.at(-0.16, -0.16, 0.19, (p) => drawHead(p, { ...wear, hat: 'cap', hatColor: distinct(wear.hair, [look.pale, red], 80) }, 1, 'open'), 0, false, 0.09);
  pen.poly(tone(200, 0.8), [[0.1, -0.16], [0.66, -0.16], [0.63, 0.22], [0.13, 0.22]]);
  for (const x of [0.2, 0.38, 0.56]) pen.flat(red, x - 0.045, -0.14, 0.09, 0.34);
  pen.box(look.pale, 0.05, -0.22, 0.66, 0.1, 0.04);
  for (const [i, x] of [0.15, 0.38, 0.6].entries()) {
    pen.poly(tone(34, 0.66), [[x - 0.065, -0.36], [x + 0.065, -0.36], [x, -0.17]]);
    pen.ball(i === 1 ? tone(345, 0.72) : cloths[(i + 1) % cloths.length], x, -0.4, 0.09);
    if (i === 1) pen.ball(look.pale, x, -0.51, 0.07);
  }
  pen.limb(wear.skin, [[-0.2, 0.0], [-0.04, 0.12], [0.12, 0.06]], [0.05, 0.045, 0.04]);
  pen.ball(wear.skin, 0.13, 0.05, 0.045);
  pen.stroke(look.pale, 0.035, (c) => c.ellipse(0.0, 0.2, 0.72, 0.1, 0, 0.3, 2.8));
}

// ── The river ─────────

interface Bend {
  x: number;
  y: number;
  angle: number;
}
const LENGTH = 11.2;
const SWING = 1.02;
const STEPS = 112;
/** One bend to each side. A river that turns like this has round, even loops. */
const COURSE: readonly Bend[] = (() => {
  const list: Bend[] = [];
  let [x, y] = [0, 0];
  for (let i = 0; i <= STEPS; i++) {
    const angle = SWING * Math.cos((i / STEPS) * TAU);
    list.push({ x, y, angle });
    x += (Math.cos(angle) * LENGTH) / STEPS;
    y += (Math.sin(angle) * LENGTH) / STEPS;
  }
  return list;
})();
const PERIOD = COURSE[STEPS].x;
const MIDDLE = Math.max(...COURSE.map(({ y }) => y)) / 2;
const TALL = Math.max(...COURSE.map(({ y }) => y));
const bend = (s: number, lane: number): Bend => {
  const at = wrap(s, 1) * STEPS;
  const i = Math.min(STEPS - 1, Math.floor(at));
  const [a, b] = [COURSE[i], COURSE[i + 1]];
  const angle = mix(a.angle, b.angle, at - i);
  return { x: mix(a.x, b.x, at - i) + Math.floor(s) * PERIOD - Math.sin(angle) * lane, y: mix(a.y, b.y, at - i) - MIDDLE + Math.cos(angle) * lane, angle };
};

const WIDTH = 2.3;
const ROWS = 5.5;
/** Rings on one bend to each side */
const SEATS = 20;

// scheme-mode: semantic — bg tints the meadow, foregrounds for water, rings and bathing clothes
export const inflatableRingRiver: PatternGenerator = {
  name: 'inflatable-ring-river',
  displayName: 'Inflatable Ring River',
  description:
    'On the hottest day the winding river is full of rings: a grandmother has the flamingo, a bear eats the doughnut it sits in, a cat has come with boots and umbrella to stay dry, and the ice seller swims beside them all.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ringSize = getParam(options, paramDefs, 'ringSize');
    const floaters = getParam(options, paramDefs, 'floaters');
    const ringPlans = Math.round(getParam(options, paramDefs, 'ringPlans'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 52);
    const [slideX, slideY, side] = rolls(forkRand(rand), 3);
    const planDeck = deckOf(forkRand(rand), PLANS.length);
    const seatAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.018);

    const tone = (hue: number, level: number) => near(look, hue, level);
    const blue = vivid(look, 205, 0.5);
    const water = single ? toned(look, blue, night ? 0.3 : 0.52) : vivid(look, 205, night ? 0.42 : 0.6);
    const grass = single ? toned(look, look.brights[0], night ? 0.1 : 0.88) : vivid(look, 120, night ? 0.2 : 0.74, night ? 34 : 46);
    const river: River = { look, line: lerpColor(ink, blue, 0.1), water, shine: lerpColor(water, pale, 0.5), cloths: clothsOf(look, water), tone };
    const flip = side < 0.5 ? -1 : 1;
    const [offX, offY] = [(slideX - 0.5) * PERIOD, (slideY - 0.5) * 1.5];

    pen.flat(grass, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [r0, r1] = [Math.floor((-halfY - offY - TALL / 2 - WIDTH / 2) / ROWS), Math.ceil((halfY - offY + TALL / 2 + WIDTH / 2 + 0.5) / ROWS)];
    const [p0, p1] = span(halfX, offX, PERIOD, 1);
    const place = (row: number, s: number, lane: number): Bend => {
      const { x, y, angle } = bend(s, lane * flip);
      return { x: x + offX, y: y * flip + offY + row * ROWS, angle: angle * flip };
    };
    const seen = (x: number, y: number, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;

    // Mown bands in the meadow
    const band = lerpColor(grass, night ? pale : ink, 0.055);
    for (let i = Math.floor((-halfX - halfY) / 0.9) - 1; i * 0.9 < halfX + halfY + 1; i += 2) pen.facet(band, [i * 0.9 - halfY, -halfY - 0.1], [(i + 1) * 0.9 - halfY, -halfY - 0.1], [(i + 1) * 0.9 + halfY, halfY + 0.1], [i * 0.9 + halfY, halfY + 0.1]);

    for (let row = r0; row <= r1; row++) {
      const along = (lane: number, from: number, to: number, count: number) => Array.from({ length: count + 1 }, (_, i): Dot => {
        const { x, y } = place(row, mix(from, to, i / count), lane);
        return [x, y];
      });
      const course = along(0, p0, p1 + 1, (p1 + 1 - p0) * 40);
      const flow = (color: string, width: number) => pen.curve(color, width, course);
      flow(deep(look, grass, 0.42), WIDTH + 0.46);
      flow(single ? toned(look, look.brights[0], night ? 0.5 : 0.7) : tone(44, night ? 0.6 : 0.78), WIDTH + 0.4);
      flow(river.line, WIDTH + 0.13);
      flow(pale, WIDTH + 0.09);
      flow(water, WIDTH - 0.05);
      // Broad light bands, and thick curls on top
      const deepWater = lerpColor(water, ink, 0.12);
      for (let p = p0; p <= p1; p++) for (let i = 0; i < 12; i++) {
        const [a, b, c] = rolls(landAt(row, p, 100 + i), 3);
        const [s, lane] = [p + (i + a) / 12, (((i * 5) % 7) / 6 - 0.5) * (WIDTH - 0.5)];
        const from = place(row, s, lane);
        if (!seen(from.x, from.y, 1.6)) continue;
        if (i % 3 === 0) pen.curve(deepWater, 0.17, along(lane, s, s + 0.1 + b * 0.05, 8));
        const long = 0.055 + c * 0.04;
        const start = s + 0.03;
        const way = lane > 0 ? -1 : 1;
        const curl = along(lane + way * 0.12, start, start + long, 6);
        const end = place(row, start + long, lane + way * 0.12);
        const r = 0.13;
        const [cx, cy] = [end.x + Math.sin(end.angle) * r * -way * flip, end.y + Math.cos(end.angle) * r * way * flip];
        const zero = Math.atan2(end.y - cy, end.x - cx);
        for (let k = 1; k <= 9; k++) curl.push(polar(r * (1 - k * 0.075), zero + way * flip * k * 0.55, cx, cy));
        pen.curve(river.shine, 0.075, curl);
      }
    }

    interface Thing {
      y: number;
      draw: () => void;
    }
    const things: Thing[] = [];
    // ── On the meadow ─────────
    const leaves = [tone(130, night ? 0.44 : 0.46), tone(110, night ? 0.52 : 0.56), tone(150, night ? 0.36 : 0.38)];
    const points: Dot[] = [];
    for (let row = r0; row <= r1; row++) for (let p = p0; p <= p1; p++) for (let i = 0; i < 24; i++) {
      const { x, y } = place(row, p + i / 24, 0);
      points.push([x, y]);
    }
    const step = 0.86;
    const zeroX = offX + (landAt(9999, 0)() - 0.5) * step;
    for (let j = Math.floor((-halfY - offY - 1.5) / step); j * step + offY < halfY + 1.5; j++) for (let i = Math.floor((-halfX - zeroX - 1) / step); i * step + zeroX < halfX + 1; i++) {
      const [a, b, c, d] = rolls(landAt(j, i), 4);
      const [x, y] = [i * step + zeroX + (a - 0.5) * 0.3 + wrap(j, 2) * step * 0.5, j * step + offY + (b - 0.5) * 0.3];
      const far = Math.min(...points.map(([px, py]) => Math.hypot(px - x, py - y))) - WIDTH / 2 - 0.2;
      if (far < 0.2) continue;
      const what = wrap(i * 3 + j * 5, 7);
      things.push({ y: y + 0.2, draw: () => {
        if (far > 0.42 && what < 5) {
          const leaf = leaves[Math.floor(c * 3)];
          const size = 0.8 + d * 0.35;
          pen.at(x, y + 0.2, size, (p) => {
            p.disc(withAlpha(ink, 0.18), 0.1, 0.02, 0.36, 0.13);
            p.limb(tone(24, 0.36), [[0, 0], [0, -0.3]], [0.055, 0.04]);
            if (what % 2) p.ball(leaf, 0, -0.5, 0.35, 0.36);
            else p.blob(leaf, [[0, -1], [0.24, -0.62], [0.3, -0.3], [0, -0.18], [-0.3, -0.3], [-0.24, -0.62]]);
            p.disc(light(look, leaf, 0.22), -0.1, -0.58, 0.14, 0.16);
            if (what === 1) for (const [fx, fy] of [[-0.18, -0.4], [0.14, -0.6], [0.16, -0.32], [-0.05, -0.68]]) p.disc(tone(4, 0.5), fx, fy, 0.045);
          });
        } else if (far > 0.42) {
          const beast = coatOf(look, d < 0.5 ? 'sheep' : 'cow', d);
          pen.at(x, y + 0.24, 0.95, (p) => {
            p.disc(withAlpha(ink, 0.18), 0.05, 0.02, 0.4, 0.09);
            beastWalk(p, beast, d < 0.5 ? BUILDS.sheep : { ...BUILDS.cow, long: 0.6, leg: 0.24 }, c, 'shut', d < 0.5 ? () => p.disc(beast.mark, 0, -0.4, 0.6, 0.5) : undefined, 0);
          }, 0, c < 0.5);
        } else {
          pen.at(x, y + 0.1, 1, (p) => {
            for (const k of [-1, 0, 1]) p.limb(leaves[2], [[k * 0.05, 0], [k * 0.13, -0.2 + Math.abs(k) * 0.05]], [0.03, 0.008], 0.01);
            if (c < 0.6) for (const [fx, fy] of [[-0.12, -0.18], [0.02, -0.25], [0.14, -0.17]]) p.ball(d < 0.5 ? pale : tone(48, 0.8), fx, fy, 0.045);
          });
        }
      } });
    }

    // ── On the water ─────────
    const sizes = 0.98 * ringSize;
    for (let row = r0; row <= r1; row++) for (let p = p0; p <= p1; p++) for (let i = 0; i < SEATS; i++) {
      const own = rolls(seatAt(row, p, i), 9);
      const serial = i + p * SEATS + row * 7;
      const lane = (serial % 2 ? 0.55 : -0.55) + (own[0] - 0.5) * 0.12;
      const { x, y } = place(row, p + (i + 0.5 + (own[1] - 0.5) * 0.25) / SEATS, lane);
      if (!seen(x, y, 1.3)) continue;
      const wear = wearOf(look, wearAt(row, p, i), water, river.cloths);
      // The four of the story come round again and again
      const story = wrap(serial, 13);
      const special = story === 1 ? 'granny' : story === 4 ? 'bear' : story === 7 ? 'cat' : story === 11 ? 'ice' : null;
      if (!special && own[2] > floaters) continue;
      const beasts: readonly Species[] = ['pig', 'frog', 'rabbit', 'elephant', 'lion', 'dog', 'fox', 'penguin', 'monkey', 'hen', 'mouse', 'walrus'];
      const kind = dealt(planDeck.slice(0, ringPlans), serial - Math.floor(serial / 13));
      const color = river.cloths[Math.floor(own[3] * river.cloths.length)];
      const second = distinct(color, [own[4] < 0.6 ? pale : river.cloths[Math.floor(own[5] * river.cloths.length)], pale, ink], 100);
      things.push({ y, draw: () => pen.at(x, y, sizes, (q) => {
        q.disc(withAlpha(ink, 0.2), 0.05, 0.12, 0.52, 0.42);
        if (special === 'ice') {
          iceSeller(q, river, { ...wear, style: wear.style === 6 ? 0 : wear.style });
          return;
        }
        if (special === 'granny') {
          PLANS[FLAMINGO](q, river, color, second);
          rider(q, river, { ...wear, style: 2, hair: distinct(wear.skin, [lerpColor(pale, ink, 0.22), pale, ink], 60), cloth: 2, hat: 'none' }, own[6] < 0.5 ? 'drink' : 'fan', 'shut', 0, (h) => {
            const rim = distinct(wear.skin, [tone(4, 0.45), ink, pale], 80);
            for (const s of [-1, 1]) h.arc(rim, 0.09, s * 0.36, 0.02, 0.24, 0, TAU);
            h.line(rim, 0.08, [-0.12, 0], [0.12, 0]);
          });
          return;
        }
        if (special === 'bear') {
          // Bite by bite
          const bites = 1 + Math.floor(own[6] * 3);
          const gap = (c: Ctx) => {
            c.rect(-1.2, -1.6, 2.4, 2.8);
            for (let k = 0; k < bites; k++) for (const turn of [0, 0.3]) {
              const [bx, by] = onRing(0.52, 0.05 + k * 0.62 + turn);
              c.moveTo(bx + 0.13, by);
              c.arc(bx, by, 0.13, 0, TAU, true);
            }
          };
          q.clip(gap, () => PLANS[DOUGHNUT](q, river, color, second));
          const bear = coatOf(look, 'bear', own[8]);
          rider(q, river, dressed(wear, bear, { top: distinct(bear.base, [wear.top, ...river.cloths], 90) }), 'rest', 'laugh');
          const crumb = tone(32, 0.6);
          q.ball(crumb, 0.33, -0.2, 0.09, 0.075);
          q.ball(bear.base, 0.36, -0.15, 0.05);
          for (const [cx, cy] of [[0.58, 0.18], [0.66, 0.3], [0.5, 0.36], [0.72, 0.12]]) q.disc(crumb, cx, cy, 0.028);
          return;
        }
        PLANS[special === 'cat' ? STRIPES : kind](q, river, color, second);
        if (special === 'cat') {
          dryCat(q, river, coatOf(look, 'cat', own[6]));
          return;
        }
        const animal = own[6] < 0.42 ? pick(beasts, own[7]) : null;
        const doing = DOINGS[wrap(serial, DOINGS.length)];
        const mood: Mood = doing === 'sleep' ? 'sleep' : doing === 'wave' ? 'laugh' : doing === 'book' ? 'smile' : own[8] < 0.5 ? 'shut' : 'smile';
        const hat = (['none', 'straw', 'none', 'cap', 'none', 'bow', 'straw'] as const)[wrap(serial, 7)];
        if (animal) {
          const coat = coatOf(look, animal, own[8]);
          rider(q, river, dressed(wear, coat, { top: distinct(coat.base, [wear.top, ...river.cloths, pale], 90) }), doing, mood);
        } else rider(q, river, { ...wear, hat }, doing, mood);
      }) });
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
