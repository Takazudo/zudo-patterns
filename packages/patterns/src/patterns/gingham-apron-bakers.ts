import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'checkSize', label: 'Check Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bakers', label: 'Bakers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'breadKinds', label: 'Bread Kinds', min: 2, max: 8, step: 1, defaultValue: 8 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'crown' | 'paper';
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
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1, -1.5], [-0.5, -1.04], [0, -1.66], [0.5, -1.04], [1, -1.5], [0.86, -0.5]]);
    for (const x of [-1, 0, 1]) pen.disc(light(look, color, 0.6), x, x ? -1.5 : -1.66, 0.14);
  } else if (hat === 'paper') {
    pen.poly(color, [[-1.4, -0.5], [0, -1.8], [1.4, -0.5]]);
    pen.facet(deep(look, color, 0.14), [0, -1.8], [1.4, -0.5], [0.2, -0.5]);
    pen.poly(light(look, color, 0.5), [[-1.4, -0.42], [-1.15, -0.8], [1.15, -0.8], [1.4, -0.42]]);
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

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Poses for people ─────────

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}

type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: Coat, mood: Doze, pink: string) {
  for (const s of [-1, 1]) {
    const ear = kind === 'mask' || (kind === 'patches' && s < 0) || kind === 'cap' ? mark : kind === 'patches' ? second : base;
    pen.poly(ear, [[s * 0.18, -0.72], [s * 0.82, -1.42], [s * 1, -0.2]]);
    pen.facet(pink, [s * 0.44, -0.78], [s * 0.76, -1.12], [s * 0.82, -0.52]);
  }
  const skull: Dot[] = [[0, -0.88], [0.62, -0.76], [1.02, -0.2], [1.04, 0.24], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0.24], [-1.02, -0.2], [-0.62, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.6, 0.64, 0.4);
      pen.disc(second, 0.8, -0.58, 0.48, 0.5);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.6], [0, -0.68], [0.3, -0.6], [-0.84, 0.2], [0.84, 0.2]]) pen.disc(mark, x, y, 0.11, 0.09);
    if (kind === 'mask') pen.disc(mark, 0, 0.16, 0.7, 0.62);
    if (kind === 'cap') pen.blob(mark, [[-1.2, -0.1], [-0.4, -0.3], [0, -0.6], [0.4, -0.3], [1.2, -0.1], [0.8, -1.2], [-0.8, -1.2]], 0);
    if (kind === 'bib') pen.facet(belly, [0, -0.56], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.28) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.45, -0.04];
    const under = kind === 'mask' || (kind === 'patches' && s < 0) ? mark : base;
    if (mood === 'awake') {
      pen.ball(eye, x, y, 0.24, 0.25, 0, 0.08);
      pen.disc(look.ink, x, y + 0.01, 0.11, 0.21);
      pen.disc(look.pale, x - 0.06, y - 0.09, 0.055);
    } else pen.arc(distinct(under, [look.ink, look.pale], 95), 0.11, x, y + (mood === 'happy' ? 0.1 : -0.08), 0.21, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.disc(pink, 0, 0.22, 0.14, 0.1);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.5, 0.38 + k * 0.07], [s * 1.08, 0.36 + k * 0.17]);
}

/** Marks inside a body outline */
function furOf(pen: Pen, { mark, second, belly, kind }: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  const w = x1 - x0;
  pen.clip(trace, () => {
    if (kind === 'tabby') for (let i = 0; i < 5; i++) pen.limb(mark, [at(0.14 + i * 0.18, -0.1), at(0.16 + i * 0.18, 0.45)], [w * 0.035, w * 0.006], 0);
    if (kind === 'patches') {
      pen.disc(mark, ...at(0.25, 0.2), w * 0.2, w * 0.18);
      pen.disc(second, ...at(0.8, 0.5), w * 0.2, w * 0.24);
    }
    if (kind === 'spots') for (let i = 0; i < 12; i++) pen.disc(mark, ...at(0.1 + (i % 4) * 0.26 + (Math.floor(i / 4) % 2) * 0.12, 0.1 + Math.floor(i / 4) * 0.3), w * 0.05, w * 0.04);
    if (kind === 'bib') pen.disc(belly, ...at(0.5, 0.6), w * 0.22, w * 0.3);
    if (kind === 'cap') pen.disc(mark, ...at(0.7, 0.1), w * 0.34, w * 0.2);
  });
}

type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';

/** Rests on y = 0; a sitting cat is one unit high */
function cat(pen: Pen, look: Look, coat: Coat, rest: Rest, mood: Doze, pink: string) {
  const { base, mark, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? coat.belly : base;
  const crease = lerpColor(base, look.ink, 0.45);
  if (rest === 'sit') {
    pen.limb(end, [[0.2, -0.07], [0.44, -0.06], [0.54, -0.24], [0.46, -0.42]], [0.06, 0.06, 0.055, 0.045]);
    const body: Dot[] = [[-0.15, -0.6], [0.15, -0.6], [0.28, -0.26], [0.28, -0.02], [0, 0.02], [-0.28, -0.02], [-0.28, -0.26]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.28, -0.6, 0.28, 0]);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.09, -0.02, 0.08, 0.05);
    pen.line(crease, 0.02, [0, -0.26], [0, -0.06]);
    pen.at(0, -0.72, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'loaf') {
    const body: Dot[] = [[-0.34, -0.36], [0.1, -0.42], [0.46, -0.3], [0.5, -0.06], [0.1, 0.02], [-0.36, 0.01], [-0.48, -0.14]];
    pen.limb(end, [[0.44, -0.08], [0.3, 0.02], [0, 0.03]], [0.06, 0.06, 0.05]);
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.42, 0.5, 0]);
    pen.at(-0.26, -0.36, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'curl') {
    const body: Dot[] = [[-0.4, -0.2], [-0.1, -0.38], [0.28, -0.36], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.38, 0.46, 0]);
    pen.at(-0.22, -0.15, 0.22, (p) => catHead(p, look, coat, 'sleep', pink), -0.35, false, 0.11);
    pen.limb(end, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02], [-0.2, 0.02]], [0.06, 0.065, 0.06, 0.04]);
  } else if (rest === 'peek') {
    pen.at(0, -0.12, 0.27, (p) => catHead(p, look, coat, mood, pink), 0.12, false, 0.09);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.32, 0.08, 0.075, 0.095);
  } else {
    pen.limb(end, [[0.42, -0.46], [0.6, -0.6], [0.56, -0.86], [0.68, -0.96]], [0.055, 0.05, 0.045, 0.035]);
    for (const [x, dx] of [[-0.26, -0.08], [0.3, 0.1]] as const) pen.limb(lerpColor(base, look.ink, 0.16), [[x, -0.28], [x + dx, -0.02]], [0.07, 0.05]);
    const body: Dot[] = [[-0.36, -0.5], [0.1, -0.48], [0.42, -0.52], [0.48, -0.3], [0.3, -0.2], [-0.2, -0.2], [-0.42, -0.3]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.36, -0.52, 0.48, -0.2]);
    for (const [x, dx] of [[-0.32, 0.06], [0.36, -0.06]] as const) {
      pen.limb(base, [[x, -0.3], [x + dx, -0.03]], [0.08, 0.05]);
      pen.ball(paw, x + dx - 0.02, -0.03, 0.065, 0.04);
    }
    pen.at(-0.44, -0.62, 0.24, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  }
}

// ── Coats of cats ─────────

/** Ten different cats */
function catCoats(look: Look): Coat[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
  const cream = single ? by(0.86) : lerpColor(near(look, 40, 0.84), white, 0.4);
  const [ginger, grey, brown] = single ? [by(0.66), by(0.46), by(0.3)] : [near(look, 26, 0.6), by(0.52), near(look, 22, 0.36)];
  const [lime, sky] = single ? [white, by(0.75)] : [near(look, 70, 0.72), near(look, 195, 0.74)];
  return [
    { base: ginger, mark: lerpColor(ginger, ink, 0.34), second: white, belly: cream, eye: lime, kind: 'tabby' },
    { base: lerpColor(ink, brown, 0.3), mark: ink, second: grey, belly: white, eye: lime, kind: 'bib' },
    { base: white, mark: lerpColor(ink, brown, 0.35), second: ginger, belly: white, eye: sky, kind: 'patches' },
    { base: grey, mark: lerpColor(grey, ink, 0.4), second: white, belly: lerpColor(grey, white, 0.55), eye: lime, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, eye: sky, kind: 'mask' },
    { base: lerpColor(ginger, cream, 0.5), mark: brown, second: brown, belly: cream, eye: sky, kind: 'spots' },
    { base: white, mark: ginger, second: ginger, belly: white, eye: sky, kind: 'cap' },
    { base: brown, mark: lerpColor(brown, ink, 0.45), second: cream, belly: lerpColor(brown, cream, 0.55), eye: lime, kind: 'tabby' },
  ];
}

/** A coat that can be seen in front of a wall */
const distinctCoat = (coats: readonly Coat[], roll: number, behind: string): Coat => {
  const shown = coats.filter(({ base }) => contrastRatio(base, behind) >= 1.5);
  return pick(shown.length > 0 ? shown : coats, roll);
};

// ── The check that hides everything ─────────

type Trace = (ctx: Ctx) => void;

/** An arm as an outline, so that it can be filled with the check */
const sleeveForm = (points: readonly Dot[], widths: readonly number[]): Trace => {
  const spots = sampleLimb(points, widths, 5);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => Math.atan2(spots[Math.min(last, i + 1)][1] - spots[Math.max(0, i - 1)][1], spots[Math.min(last, i + 1)][0] - spots[Math.max(0, i - 1)][0]));
  return (c) => {
    spots.forEach(([x, y, w], i) => c.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w));
    for (let i = last; i >= 0; i--) c.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
    c.closePath();
  };
};

/** Fills a form with the check of the wall, exactly where the wall has it, and draws a thin seam around it */
type Hide = (pen: Pen, trace: Trace, seam?: number) => void;

// ── Bread. It lies on y = 0 and is about 0.4 wide. ─────────

interface Oven {
  crust: string;
  dark: string;
  crumb: string;
  sugar: string;
  jam: string;
}

const BREADS: readonly ((pen: Pen, oven: Oven) => void)[] = [
  // A round loaf
  (pen, { crust, crumb }) => {
    pen.form(crust, (c) => {
      c.moveTo(-0.22, -0.02);
      c.bezierCurveTo(-0.26, -0.3, 0.26, -0.3, 0.22, -0.02);
      c.quadraticCurveTo(0, 0.03, -0.22, -0.02);
    });
    for (const x of [-0.1, 0, 0.1]) pen.limb(crumb, [[x - 0.035, -0.07], [x + 0.035, -0.18]], [0.012, 0.018], 0);
  },
  // Two long ones
  (pen, { crust, dark, crumb }) => {
    for (const [y, x, color] of [[-0.13, 0.04, dark], [-0.05, 0, crust]] as const) {
      pen.limb(color, [[x - 0.27, y], [x, y - 0.012], [x + 0.27, y]], [0.03, 0.052, 0.03]);
      for (const dx of [-0.17, -0.06, 0.05, 0.16]) pen.limb(crumb, [[x + dx - 0.025, y + 0.022], [x + dx + 0.035, y - 0.03]], [0.008, 0.013], 0);
    }
  },
  // A pretzel
  (pen, { crust, dark, sugar }) => {
    const loop: Dot[] = [[-0.1, -0.035], [0.05, -0.15], [0.16, -0.24], [0.21, -0.12], [0.1, -0.03], [0, -0.03], [-0.1, -0.03], [-0.21, -0.12], [-0.16, -0.24], [-0.05, -0.15], [0.1, -0.035]];
    pen.curve(dark, 0.09, loop);
    pen.curve(crust, 0.064, loop);
    for (const [x, y] of [[-0.19, -0.18], [0.19, -0.18], [-0.05, -0.03], [0.06, -0.035], [0.16, -0.07], [-0.16, -0.07]]) pen.disc(sugar, x, y, 0.012);
  },
  // A croissant
  (pen, { crust, dark }) => {
    for (const [i, a] of [-1, 1, -0.55, 0.55, 0].entries()) pen.ball(i % 2 || i === 4 ? crust : lerpColor(crust, dark, 0.35), a * 0.2, -0.09 + Math.abs(a) ** 2 * 0.05, 0.075 - Math.abs(a) * 0.03, 0.105 - Math.abs(a) * 0.055, a * 0.75);
  },
  // A plait
  (pen, { crust, dark, sugar }) => {
    for (let i = 0; i < 6; i++) pen.ball(i % 2 ? crust : lerpColor(crust, dark, 0.3), -0.2 + i * 0.08, -0.085, 0.045, 0.1, i % 2 ? 0.65 : -0.65);
    for (let i = 0; i < 6; i++) pen.disc(sugar, -0.19 + i * 0.077, -0.1 - (i % 2) * 0.03, 0.01);
  },
  // A ring cake with icing
  (pen, { dark, sugar, jam }) => {
    pen.form(dark, (c) => {
      c.moveTo(-0.21, 0);
      c.bezierCurveTo(-0.25, -0.3, -0.1, -0.31, -0.05, -0.24);
      c.lineTo(0.05, -0.24);
      c.bezierCurveTo(0.1, -0.31, 0.25, -0.3, 0.21, 0);
      c.closePath();
    });
    pen.form(sugar, (c) => {
      c.moveTo(-0.215, -0.14);
      c.bezierCurveTo(-0.2, -0.3, -0.1, -0.31, -0.05, -0.24);
      c.lineTo(0.05, -0.24);
      c.bezierCurveTo(0.1, -0.31, 0.2, -0.3, 0.215, -0.14);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.16 - i * 0.1075, -0.05 - (i % 2) * 0.04, 0.1075 - i * 0.1075, -0.14);
      c.closePath();
    });
    pen.ball(jam, 0, -0.26, 0.035);
  },
  // Buns
  (pen, { crust, dark, sugar }) => {
    for (const [x, y, color] of [[-0.12, -0.07, crust], [0.12, -0.07, crust], [0, -0.17, lerpColor(crust, dark, 0.3)]] as const) {
      pen.ball(color, x, y, 0.115, 0.075);
      for (const dx of [-0.045, 0, 0.045]) pen.disc(sugar, x + dx, y - 0.03 + Math.abs(dx) * 0.4, 0.01);
    }
  },
  // A pie with jam
  (pen, { crust, dark, jam }) => {
    pen.poly(dark, [[-0.24, -0.1], [0.24, -0.1], [0.19, 0], [-0.19, 0]]);
    pen.ball(jam, 0, -0.11, 0.23, 0.055);
    for (const x of [-0.12, 0, 0.12]) pen.line(crust, 0.026, [x - 0.04, -0.15 + Math.abs(x) * 0.12], [x + 0.04, -0.07 - Math.abs(x) * 0.12]);
    for (let i = 0; i < 9; i++) pen.ball(crust, -0.23 + i * 0.0575, -0.095 + Math.sin((i / 8) * Math.PI) * 0.035, 0.034, 0.028);
  },
];

// ── Bakers. They stand behind a table with its top at y = 0. ─────────

interface Job {
  hands: readonly [Dot, Dot];
  face: -1 | 0 | 1;
  mood: Mood;
  prop: 'dough' | 'pin' | 'tray' | 'none';
  nod?: number;
}

const JOBS: readonly Job[] = [
  { hands: [[-0.13, -0.12], [0.13, -0.12]], face: 0, mood: 'smile', prop: 'dough' },
  { hands: [[-0.3, -0.1], [0.3, -0.1]], face: 0, mood: 'puff', prop: 'pin' },
  { hands: [[-0.17, -0.07], [0.35, -0.62]], face: 1, mood: 'laugh', prop: 'tray' },
  // Where is everybody?
  { hands: [[-0.2, -0.06], [0.31, -0.74]], face: 1, mood: 'open', prop: 'none', nod: 0.08 },
  { hands: [[-0.36, -0.7], [0.2, -0.06]], face: 0, mood: 'laugh', prop: 'none', nod: -0.1 },
];

function baker(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, job: Job, hide: Hide, seam: string, load?: (pen: Pen) => void) {
  const { look } = pen;
  const { hands, face, mood, prop, nod = 0 } = job;
  pen.limb(wear.skin, [[0, -0.38], [0, -0.52]], [0.045, 0.042]);
  hide(pen, (c) => {
    c.moveTo(-0.06, -0.45);
    c.bezierCurveTo(-0.16, -0.45, -0.19, -0.38, -0.175, -0.24);
    c.lineTo(-0.2, 0.02);
    c.lineTo(0.2, 0.02);
    c.lineTo(0.175, -0.24);
    c.bezierCurveTo(0.19, -0.38, 0.16, -0.45, 0.06, -0.45);
    c.quadraticCurveTo(0, -0.4, -0.06, -0.45);
    c.closePath();
  });
  // The apron, for those who look closely
  for (const s of [-1, 1]) pen.line(seam, 0.009, [s * 0.075, -0.44], [s * 0.095, -0.3], [s * 0.18, -0.16]);
  pen.line(seam, 0.009, [-0.095, -0.3], [0.095, -0.3]);
  if (prop === 'dough') hide(pen, (c) => {
    c.moveTo(-0.2, 0);
    c.bezierCurveTo(-0.27, -0.2, -0.08, -0.12, 0, -0.15);
    c.bezierCurveTo(0.08, -0.12, 0.27, -0.2, 0.2, 0);
    c.closePath();
  }, 0.014);
  if (prop === 'pin') {
    hide(pen, (c) => c.ellipse(0, -0.02, 0.27, 0.03, 0, 0, TAU), 0.014);
    pen.limb(near(look, 30, 0.6), [[-0.31, -0.085], [0.31, -0.085]], [0.016, 0.016]);
    pen.box(near(look, 32, 0.74), -0.21, -0.135, 0.42, 0.1, 0.03);
  }
  pen.at(0, -0.62, 0.135, (h) => drawHead(h, wear, face, mood), nod, false, 0.09);
  hands.forEach((hand, i) => {
    const side = i ? 1 : -1;
    const start: Dot = [side * 0.14, -0.385];
    const joint = elbow(start, hand, 0.2, 0.19, hand[1] < -0.4 ? -side : -side);
    const wrist = between(joint, hand, 0.8);
    if (i && prop === 'tray') {
      pen.limb(near(look, 215, 0.7), [[hand[0] - 0.24, hand[1] - 0.045], [hand[0] + 0.24, hand[1] - 0.045]], [0.014, 0.014]);
      if (load) pen.at(hand[0], hand[1] - 0.055, 0.95, load);
    }
    hide(pen, sleeveForm([start, joint, wrist], [0.058, 0.05, 0.045]));
    pen.ball(wear.skin, hand[0], hand[1], 0.046);
    pen.limb(wear.skin, [[hand[0] - side * 0.02, hand[1] - 0.02], [hand[0] - side * 0.05, hand[1] - 0.035]], [0.017, 0.014]);
  });
}

/** Only flour, but it has eyes */
function flourGhost(pen: Pen, flour: string, shade: string, ink: string) {
  pen.form(flour, (c) => {
    c.moveTo(-0.21, -0.03);
    c.bezierCurveTo(-0.24, -0.78, 0.24, -0.78, 0.21, -0.03);
    for (let i = 0; i < 3; i++) c.quadraticCurveTo(0.14 - i * 0.14, i % 2 ? 0.05 : -0.1, 0.07 - i * 0.14, -0.03);
    c.closePath();
  });
  for (const s of [-1, 1]) {
    pen.limb(flour, [[s * 0.17, -0.34], [s * 0.3, -0.42]], [0.05, 0.036]);
    pen.disc(ink, s * 0.065, -0.43, 0.026, 0.04);
    pen.disc(shade, s * 0.115, -0.35, 0.03, 0.018);
  }
  pen.disc(flour, 0.18, -0.35, 0.04);
  pen.disc(flour, -0.18, -0.35, 0.04);
  pen.disc(ink, 0, -0.335, 0.03, 0.036);
  for (const [x, y, r] of [[-0.34, -0.2, 0.03], [-0.28, -0.56, 0.022], [0.31, -0.6, 0.03], [0.36, -0.24, 0.024], [-0.38, -0.34, 0.018]]) pen.ball(flour, x, y, r);
}

// scheme-mode: semantic — one foreground makes the check, the others are bread, bows and faces
export const ginghamApronBakers: PatternGenerator = {
  name: 'gingham-apron-bakers',
  displayName: 'Gingham Apron Bakers',
  description:
    'The apron, the dough and the wall have the same check, so nobody finds the baker: one roll wears a bow, an apprentice has rolled himself in, the flour has made a ghost, and only the cat has stripes.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const checkSize = getParam(options, paramDefs, 'checkSize');
    const crowd = getParam(options, paramDefs, 'bakers');
    const kinds = Math.round(getParam(options, paramDefs, 'breadKinds'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 84);
    const [slideX, slideY, firstColor, firstBread, firstStory, firstJob] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, paints } = openStage(ctx, options, look, unit, 0.011);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    // Three tones: paper, half and full
    const full = single ? by(night ? 0.2 : 0.62) : toned(look, cycle(look.brights, 0, firstColor), night ? 0.36 : 0.56);
    const paper = single ? by(night ? 0.42 : 0.96) : night ? lerpColor(toned(look, full, 0.2), ink, 0.2) : lerpColor(white, full, 0.04);
    const half = lerpColor(paper, full, 0.48);
    const seam = deep(look, full, night ? 0.55 : 0.4);
    const oven: Oven = {
      crust: single ? by(0.8) : distinct(full, [near(look, 36, 0.64), near(look, 45, 0.8), near(look, 24, 0.4)], 60),
      dark: single ? by(0.3) : near(look, 24, 0.44),
      crumb: single ? by(0.95) : lerpColor(near(look, 45, 0.86), white, 0.4),
      sugar: white,
      jam: single ? by(0.12) : distinct(full, [near(look, 350, 0.4), near(look, 280, 0.3), near(look, 200, 0.4)], 80),
    };

    const c = 0.2 * checkSize;
    const [checkX, checkY] = [slideX * c * 2, slideY * c * 2];
    /** The check, always in the same places of the picture */
    const gingham = (p: Pen, x0: number, y0: number, x1: number, y1: number) => {
      p.flat(paper, x0, y0, x1 - x0, y1 - y0);
      const [i0, i1] = [Math.floor((x0 - checkX) / (c * 2)), Math.ceil((x1 - checkX) / (c * 2))];
      const [j0, j1] = [Math.floor((y0 - checkY) / (c * 2)), Math.ceil((y1 - checkY) / (c * 2))];
      p.form(half, (d) => {
        for (let i = i0; i <= i1; i++) d.rect(checkX + i * c * 2, y0, c, y1 - y0);
      }, 0);
      p.form(half, (d) => {
        for (let j = j0; j <= j1; j++) d.rect(x0, checkY + j * c * 2, x1 - x0, c);
      }, 0);
      p.form(full, (d) => {
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) d.rect(checkX + i * c * 2, checkY + j * c * 2, c, c);
      }, 0);
    };
    gingham(pen, -halfX - 0.1, -halfY - 0.1, halfX + 0.1, halfY + 0.1);
    /** For a pen that stands at (x, y) with this size */
    const hider = (x: number, y: number, size: number, mirror: boolean): Hide => (p, trace, width = 0.011) => {
      p.clip(trace, () => p.at(mirror ? x / size : -x / size, -y / size, 1 / size, (q) => gingham(q, x - 0.62 * size, y - 1 * size, x + 0.62 * size, y + 0.16 * size), 0, mirror));
      p.stroke(seam, width, trace);
    };

    const across = 0.86;
    const down = 1.06;
    const offX = (slideX - 0.5) * across * 0.9;
    const offY = (slideY - 0.5) * down * 0.7 + 0.42;
    for (let row = Math.floor((-halfY - offY) / down); (row - 1) * down + offY < halfY; row++) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across);
      const to = Math.ceil((halfX - shift) / across);
      for (const layer of [0, 1]) {
        if (layer) {
          // The table has a cloth, of course in the same check
          if (y > halfY + 0.1) continue;
          pen.line(seam, 0.016, [-halfX - 0.1, y], [halfX + 0.1, y]);
          pen.stroke(seam, 0.011, (d) => {
            const wave = c / 2;
            const start = Math.floor((-halfX - checkX) / wave) * wave + checkX - wave;
            d.moveTo(start, y + 0.12);
            for (let x = start; x < halfX + wave; x += wave) d.quadraticCurveTo(x + wave / 2, y + 0.17, x + wave, y + 0.12);
          });
        }
        for (let col = from; col <= to; col++) {
          const x = shift + col * across;
          const own = rolls(placeAt(row, col), 16);
          const serial = col + row * 3 + Math.floor(firstStory * 9);
          const story = wrap(serial, 9);
          const mirror = story !== 6 && own[0] < 0.5;
          const goods = (n: number) => BREADS[wrap(col * 3 + row * 2 + n + Math.floor(firstBread * 8), kinds)];
          const wear = wearOf(look, placeAt(row, col, 1), half, paints);
          const face = { ...wear, skin: distinct(half, [wear.skin, ...look.skins], 45), hat: 'baker' as const, hatColor: distinct(paper, [white, single ? ink : near(look, 215, 0.9)], 0) };
          if (!layer) {
            if (story === 2) pen.at(x, y - 0.02, 1.12, (p) => flourGhost(p, white, single ? by(0.75) : near(look, 5, 0.74), ink), own[1] * 0.1 - 0.05);
            else if (story !== 6 && own[2] < crowd) {
              const job = JOBS[wrap(col + row * 2 + Math.floor(firstJob * JOBS.length), JOBS.length)];
              pen.at(x, y, 1.02, (p) => baker(p, face, job, hider(x, y, 1.02, mirror), seam, (q) => goods(1)(q, oven)), 0, mirror);
            }
          } else {
            const bx = x + across / 2;
            if (story === 6) {
              // Rolled up like a cake, only the ends look out
              pen.at(x, y - 0.14, 0.84, (p) => {
                for (const dy of [-0.05, 0.06]) {
                  p.limb(paints[0], [[-0.34, dy], [-0.44, dy - 0.01]], [0.036, 0.034]);
                  p.limb(oven.dark, [[-0.455, dy + 0.03], [-0.465, dy - 0.07]], [0.032, 0.026]);
                }
                hider(x, y - 0.14, 0.84, mirror)(p, (d) => {
                  d.moveTo(-0.34, -0.15);
                  d.lineTo(0.2, -0.15);
                  d.ellipse(0.2, 0, 0.09, 0.15, 0, -Math.PI / 2, Math.PI / 2);
                  d.lineTo(-0.34, 0.15);
                  d.ellipse(-0.34, 0, 0.06, 0.15, 0, Math.PI / 2, Math.PI * 1.5);
                }, 0.016);
                for (const dx of [-0.22, -0.02]) p.stroke(seam, 0.012, (d) => d.ellipse(dx, 0, 0.07, 0.15, 0, -Math.PI / 2, Math.PI / 2));
                p.at(0.33, -0.02, 0.135, (h) => drawHead(h, { ...face, style: 4, hat: 'none' }, 0, 'open'), 0.35, false, 0.09);
              }, 0, mirror);
            }
            if (story === 4) pen.at(bx, y, 0.42, (p) => {
              const coats = catCoats(look).filter((coat) => coat.kind === 'tabby');
              cat(p, look, distinctCoat(coats.length ? coats : catCoats(look), own[3], half), 'sit', 'happy', single ? by(0.7) : near(look, 355, 0.66));
            }, 0, mirror, 0.024);
            else if (story === 6 || story === 1) {
              // Dressed up for the shop window
              pen.at(bx + (story === 6 ? 0.1 : 0), y, 0.84, (p) => {
                p.ball(oven.crust, 0, -0.1, 0.17, 0.115);
                p.arc(ink, 0.014, 0, -0.1, 0.045, 0.4, Math.PI - 0.4);
                for (const s of [-1, 1]) p.disc(ink, s * 0.065, -0.115, 0.013, 0.018);
                for (const s of [-1, 1]) p.poly(oven.jam, [[0, -0.21], [s * 0.12, -0.28], [s * 0.12, -0.15]]);
                p.ball(oven.jam, 0, -0.21, 0.032);
              });
            } else pen.at(bx, y, 0.78 + own[5] * 0.1, (p) => goods(0)(p, oven), 0, mirror);
          }
        }
      }
    }
    ctx.restore();
  },
};
