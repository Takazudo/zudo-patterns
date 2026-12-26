import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peopleSize', label: 'People Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'squeeze', label: 'Squeeze', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'luggage', label: 'Luggage', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'gown' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** An animal in clothes */
  beast?: Beast;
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

// ── Animals. A head has a radius of one. ─────────

type Kind = 'cat' | 'dog' | 'bear' | 'mouse' | 'rabbit' | 'fox' | 'frog' | 'duck' | 'beaver' | 'otter' | 'lion' | 'pig' | 'sheep' | 'owl' | 'crocodile' | 'hedgehog' | 'mole' | 'goat' | 'elephant' | 'tiger' | 'monkey' | 'horse' | 'zebra' | 'cow' | 'walrus' | 'penguin';

interface Beast {
  kind: Kind;
  fur: string;
  /** Mane, spikes, stripes, wool */
  mark: string;
  /** Muzzle and belly */
  belly: string;
  /** Bill, inner ears, nose of a mole */
  warm: string;
}

/** From the front; `gaze` moves the features to the left (-1) or right (1) */
function drawBeast(pen: Pen, { kind, fur, mark, belly, warm }: Beast, mood: Mood = 'smile', gaze = 0) {
  const { look } = pen;
  const g = gaze * 0.2;
  const dark = distinct(fur, [look.ink, look.pale], 125);
  const inner = lerpColor(warm, fur, 0.25);
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const nose = distinct(belly, [look.ink, look.pale], 90);
  // Behind the head
  if (kind === 'cat' || kind === 'fox') both((s) => {
    pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.5], [s * 0.98, -0.3]]);
    pen.poly(kind === 'fox' ? mark : inner, [[s * 0.45, -0.85], [s * 0.78, -1.2], [s * 0.86, -0.55]], 0);
  });
  else if (kind === 'bear' || kind === 'beaver' || kind === 'otter' || kind === 'lion') both((s) => {
    const [r, y] = kind === 'bear' ? [0.38, -0.76] : kind === 'lion' ? [0.32, -0.98] : [0.24, -0.78];
    if (kind !== 'lion') {
      pen.ball(fur, s * 0.74, y, r);
      pen.disc(inner, s * 0.74, y, r * 0.55);
    }
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.92, -0.78, 0.6);
    pen.disc(inner, s * 0.92, -0.76, 0.4);
  });
  else if (kind === 'rabbit') both((s) => {
    pen.limb(fur, [[s * 0.36, -0.7], [s * 0.42, -1.3], [s * (0.5 + (s > 0 ? 0.24 : 0)), -1.95]], [0.2, 0.27, 0.12]);
    pen.limb(inner, [[s * 0.38, -0.9], [s * 0.43, -1.3], [s * (0.48 + (s > 0 ? 0.2 : 0)), -1.8]], [0.07, 0.13, 0.05], 0);
  });
  else if (kind === 'pig') both((s) => pen.poly(fur, [[s * 0.3, -0.85], [s * 0.95, -1.25], [s * 0.96, -0.4]]));
  else if (kind === 'goat') both((s) => {
    pen.limb(mark, [[s * 0.3, -0.8], [s * 0.46, -1.35], [s * 0.86, -1.6]], [0.17, 0.12, 0.04]);
    pen.limb(fur, [[s * 0.75, -0.35], [s * 1.35, -0.2]], [0.2, 0.1]);
  });
  if (kind === 'elephant') both((s) => {
    pen.blob(fur, [[s * 0.6, -0.8], [s * 1.5, -1.05], [s * 2.05, -0.35], [s * 1.7, 0.6], [s * 1.1, 0.85], [s * 0.7, 0.3]]);
    pen.blob(inner, [[s * 0.8, -0.55], [s * 1.42, -0.75], [s * 1.75, -0.25], [s * 1.5, 0.35], [s * 1.1, 0.5]], 0);
  });
  else if (kind === 'tiger' || kind === 'monkey') both((s) => {
    const [x, y, r] = kind === 'tiger' ? [0.72, -0.78, 0.36] : [1.02, -0.05, 0.36];
    pen.ball(fur, s * x, y, r);
    pen.disc(kind === 'tiger' ? inner : belly, s * x, y, r * 0.58);
  });
  else if (kind === 'horse' || kind === 'zebra') both((s) => pen.at(s * 0.42, -0.7, 1, (p) => {
    p.form(fur, leafPath(0.95, 0.42));
    p.form(inner, leafPath(0.7, 0.22), 0);
  }, -Math.PI / 2 + s * 0.28));
  else if (kind === 'cow') both((s) => {
    pen.limb(lerpColor(look.pale, fur, 0.15), [[s * 0.45, -0.75], [s * 0.95, -1.0], [s * 0.95, -1.5]], [0.17, 0.14, 0.04]);
    pen.blob(fur, [[s * 0.7, -0.45], [s * 1.2, -0.62], [s * 1.55, -0.3], [s * 1.15, -0.08]]);
  });
  if (kind === 'lion') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 13; i++) {
        const a = (i / 13) * TAU;
        if (i) c.quadraticCurveTo(...polar(1.75, a - Math.PI / 13), ...polar(1.36, a));
        else c.moveTo(...polar(1.36, a));
      }
    });
    both((s) => pen.ball(fur, s * 0.8, -0.78, 0.28));
  }
  if (kind === 'hedgehog') pen.form(mark, (c) => {
    for (let i = 0; i <= 38; i++) c.lineTo(...polar(i % 2 ? 1.2 : 1.5, Math.PI * 0.8 + (i / 38) * Math.PI * 1.4, 0, 0));
    c.closePath();
  });
  if (kind === 'sheep') both((s) => pen.limb(fur, [[s * 0.75, -0.25], [s * 1.35, -0.05]], [0.18, 0.12]));
  if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.1, -0.85], [s * 0.85, -1.4], [s * 0.95, -0.4]]));

  // The head itself
  if (kind === 'crocodile') pen.ball(fur, 0, -0.1, 0.92, 0.85);
  else if (kind === 'frog') {
    pen.ball(fur, 0, 0.12, 1.12, 0.8);
    both((s) => pen.ball(fur, s * 0.56, -0.58, 0.38));
  } else if (kind === 'otter' || kind === 'beaver') pen.ball(fur, 0, 0, 1.02, 0.92);
  else if (kind === 'hedgehog') pen.ball(fur, g * 0.6, 0.12, 0.86, 0.84);
  else if (kind === 'goat' || kind === 'sheep') pen.ball(fur, 0, 0.05, 0.74, 0.98);
  else if (kind === 'horse' || kind === 'zebra' || kind === 'cow') {
    const wide = kind === 'cow' ? 0.86 : 0.74;
    const skull = (c: Ctx) => traceSmooth(c, [[0, -0.98], [wide * 0.86, -0.7], [wide, -0.1], [0.58, 0.62], [0.5, 1.0], [0, 1.16], [-0.5, 1.0], [-0.58, 0.62], [-wide, -0.1], [-wide * 0.86, -0.7]]);
    pen.form(fur, skull);
    pen.clip(skull, () => {
      if (kind === 'zebra') both((s) => {
        for (const [k, y] of [-0.75, -0.42, 0.2, 0.46].entries()) pen.limb(mark, [[s * 1, y - 0.1], [s * (k > 1 ? 0.3 : 0.22), y + 0.12]], [0.1, 0.02], 0);
      });
      if (kind === 'cow') pen.blob(mark, [[0.1, -1], [0.9, -0.9], [0.95, 0.1], [0.4, 0.3], [0.1, -0.2]], 0);
      if (kind === 'horse') pen.limb(belly, [[g * 0.5, -0.5], [g, 0.6]], [0.1, 0.14], 0);
    });
    if (kind !== 'cow') pen.blob(mark, [[-0.3, -0.95], [0, -1.3], [0.3, -0.98], [0.16, -0.5], [0, -0.3], [-0.18, -0.52]]);
  }
  else pen.ball(fur, 0, 0, 0.98, 0.95);

  if (kind === 'dog') {
    pen.disc(mark, g + 0.36, -0.14, 0.32, 0.38);
    both((s) => pen.limb(mark, [[s * 0.66, -0.72], [s * 1.08, -0.35], [s * 1.02, 0.4]], [0.2, 0.3, 0.2]));
  }
  if (kind === 'tiger') {
    for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x + g * 0.5, -0.92], [x * 0.7 + g * 0.5, -0.5]], [0.08, 0.02], 0);
    both((s) => {
      for (const y of [-0.02, 0.3]) pen.limb(mark, [[s * 0.94, y], [s * 0.62, y + 0.06]], [0.08, 0.02], 0);
    });
  }
  if (kind === 'monkey') {
    both((s) => pen.disc(belly, s * 0.32 + g, -0.14, 0.4, 0.42));
    pen.disc(belly, g, 0.36, 0.66, 0.46);
  }
  if (kind === 'penguin') {
    both((s) => pen.disc(belly, s * 0.34 + g, -0.06, 0.42, 0.46));
    pen.disc(belly, g, 0.42, 0.5, 0.42);
  }
  if (kind === 'cat') for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + g * 0.5, -0.86], [x * 0.8 + g * 0.5, -0.58]);
  if (kind === 'fox') both((s) => pen.blob(belly, [[s * 0.92, 0.12], [s * 0.4 + g, 0.3], [g * 0.5, 0.86], [s * 0.62, 0.72]], 0));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.5, -0.78, 0.36], [0.5, -0.78, 0.36], [0, -1, 0.42], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, r > 0.41 ? undefined : 0);
  if (kind === 'owl') both((s) => pen.ball(belly, s * 0.42 + g, -0.05, 0.44, 0.46, 0, 0.05));

  // Muzzle, nose, mouth
  const my = 0.42;
  if (kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' || kind === 'tiger') {
    pen.disc(belly, g, my, kind === 'otter' ? 0.62 : 0.5, kind === 'otter' ? 0.36 : 0.4);
    pen.disc(nose, g, my - 0.17, kind === 'dog' ? 0.21 : 0.17, 0.12);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'rabbit' || kind === 'mouse') pen.disc(kind === 'cat' || kind === 'rabbit' ? warm : nose, g, my - 0.2, kind === 'mouse' ? 0.15 : 0.12, 0.09);
  else if (kind === 'pig') {
    pen.ball(deep(look, fur, 0.12), g, 0.26, 0.38, 0.28, 0, 0.06);
    both((s) => pen.disc(dark, g + s * 0.14, 0.26, 0.055, 0.09));
  } else if (kind === 'duck') {
    pen.ball(warm, g * 1.6, 0.36, 0.62, 0.26, 0, 0.07);
    pen.line(deep(look, warm, 0.6), 0.05, [g * 1.6 - 0.5, 0.38], [g * 1.6, 0.46], [g * 1.6 + 0.5, 0.38]);
    pen.limb(fur, [[0, -0.85], [0.12, -1.16], [0.34, -1.2]], [0.13, 0.1, 0.04]);
  } else if (kind === 'elephant') {
    both((s) => pen.limb(look.pale, [[g + s * 0.36, 0.5], [g + s * 0.56, 0.98]], [0.11, 0.05]));
    pen.limb(fur, [[g, 0.12], [g * 1.4, 0.8], [g * 1.6 + 0.08, 1.4], [g * 1.6 + 0.46, 1.62]], [0.34, 0.27, 0.2, 0.15]);
    for (const y of [0.55, 0.82, 1.09]) pen.line(deep(look, fur, 0.3), 0.055, [g * 1.35 - 0.15, y], [g * 1.35 + 0.17, y + 0.02]);
  } else if (kind === 'horse' || kind === 'zebra' || kind === 'cow') {
    pen.disc(kind === 'cow' ? lerpColor(warm, look.pale, 0.35) : kind === 'zebra' ? mark : deep(look, fur, 0.3), g * 0.5, 0.78, 0.54, 0.36);
    both((s) => pen.disc(kind === 'zebra' ? look.pale : dark, g * 0.5 + s * 0.22, 0.7, 0.07, 0.09));
  } else if (kind === 'walrus') {
    both((s) => pen.limb(look.pale, [[g + s * 0.3, 0.55], [g + s * 0.34, 1.5]], [0.13, 0.05]));
    both((s) => {
      pen.ball(belly, g + s * 0.3, 0.42, 0.4, 0.33);
      for (const [x, y] of [[0.2, 0.36], [0.42, 0.34], [0.32, 0.5]]) pen.disc(nose, g + s * x, y, 0.04);
    });
    pen.disc(nose, g, 0.2, 0.17, 0.12);
  } else if (kind === 'monkey') {
    both((s) => pen.disc(dark, g + s * 0.08, 0.22, 0.045, 0.04));
  } else if (kind === 'penguin') pen.poly(warm, [[g * 1.4 - 0.2, 0.16], [g * 1.4 + 0.2, 0.16], [g * 1.6, 0.5]], 0.07);
  else if (kind === 'crocodile') {
    pen.ball(fur, g * 0.7, 0.55, 0.66, 0.56);
    both((s) => {
      pen.ball(fur, s * 0.5, -0.78, 0.33);
      pen.disc(dark, g * 0.7 + s * 0.22, 0.24, 0.07, 0.05);
      for (const k of [0.2, 0.42]) pen.poly(look.pale, [[g * 0.7 + s * (k - 0.09), 0.72], [g * 0.7 + s * (k + 0.09), 0.7], [g * 0.7 + s * k, 0.9]], 0.03);
    });
    pen.arc(dark, 0.07, g * 0.7, 0.5, 0.52, 0.15 * Math.PI, 0.85 * Math.PI);
  } else if (kind === 'owl') pen.poly(warm, [[g - 0.15, 0.08], [g + 0.15, 0.08], [g, 0.46]]);
  else if (kind === 'mole') {
    pen.limb(warm, [[g, 0.1], [g * 2.2, 0.42]], [0.26, 0.2]);
    pen.disc(deep(look, warm, 0.4), g * 2.2, 0.42, 0.1, 0.08);
  } else if (kind === 'hedgehog') {
    pen.ball(fur, g * 1.6, 0.4, 0.34, 0.26);
    pen.disc(nose, g * 2, 0.3, 0.16, 0.13);
  } else if (kind === 'goat' || kind === 'sheep') {
    if (kind === 'goat') pen.poly(mark, [[g - 0.2, 0.86], [g + 0.2, 0.86], [g, 1.5]]);
    both((s) => pen.disc(dark, g + s * 0.13, 0.42, 0.05, 0.07));
  }
  if (kind === 'beaver' || kind === 'rabbit' || kind === 'mouse') pen.box(look.pale, g - 0.13, my + 0.12, 0.26, kind === 'beaver' ? 0.32 : 0.22, 0.04, 0.04);
  if (kind !== 'duck' && kind !== 'owl' && kind !== 'crocodile' && kind !== 'elephant' && kind !== 'walrus' && kind !== 'penguin') {
    const tone = kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' || kind === 'tiger' || kind === 'monkey' ? nose : kind === 'zebra' ? look.pale : dark;
    const y = kind === 'pig' ? 0.52 : kind === 'horse' || kind === 'zebra' || kind === 'cow' ? 0.76 :  kind === 'frog' ? 0.02 : kind === 'goat' || kind === 'sheep' ? 0.5 : kind === 'mole' ? 0.5 : kind === 'hedgehog' ? 0.44 : my - 0.06;
    if (mood === 'open') pen.disc(tone, g, y + 0.2, 0.13, 0.15);
    else if (kind === 'frog') pen.arc(tone, 0.08, g, y - 0.1, 0.66, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (kind === 'pig' || kind === 'horse' || kind === 'zebra' || kind === 'cow' || kind === 'monkey' || kind === 'goat' || kind === 'sheep' || kind === 'mole' || kind === 'hedgehog') pen.arc(tone, 0.07, g, y, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    else both((s) => pen.arc(tone, 0.065, g + s * 0.14, y, 0.15, 0.05 * Math.PI, (s < 0 ? 0.95 : 0.9) * Math.PI));
  }
  if ((kind === 'cat' || kind === 'mouse' || kind === 'otter') && pen.pixel > 9) both((s) => {
    for (const k of [-0.08, 0.1]) pen.line(dark, 0.035, [g + s * 0.55, my - 0.05 + k * 0.6], [g + s * 1.15, my - 0.1 + k * 2]);
  });
  // Eyes
  const [ex, ey] = kind === 'frog' ? [0.56, -0.6] : kind === 'crocodile' ? [0.5, -0.8] : kind === 'owl' ? [0.42, -0.05] : kind === 'goat' || kind === 'sheep' ? [0.34, -0.14] : kind === 'mole' ? [0.44, -0.12] : kind === 'horse' || kind === 'zebra' ? [0.46, -0.16] : kind === 'monkey' || kind === 'penguin' ? [0.32, -0.12] : [0.42, -0.12];
  both((s) => {
    const x = s * ex + g * (kind === 'frog' || kind === 'crocodile' ? 0.5 : 1);
    const tone = kind === 'owl' || kind === 'monkey' || kind === 'penguin' ? nose : kind === 'cow' && s > 0 ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.09, x, ey + (mood === 'sleep' ? -0.06 : 0.07), 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, ey, kind === 'owl' ? 0.17 : 0.115, kind === 'owl' ? 0.19 : 0.15);
  });
}

const heartPath = (r: number) => (c: Ctx) => {
  c.moveTo(0, r);
  c.bezierCurveTo(-r * 1.9, -r * 0.2, -r * 0.9, -r * 1.5, 0, -r * 0.45);
  c.bezierCurveTo(r * 0.9, -r * 1.5, r * 1.9, -r * 0.2, 0, r);
};

/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};

function beastOf(look: Look, kind: Kind): Beast {
  const { ink, pale } = look;
  const brown = lerpColor(near(look, 24, 0.42), ink, 0.12);
  const sand = lerpColor(near(look, 38, 0.72), pale, 0.15);
  const green = near(look, 130, 0.52);
  const fur: Record<Kind, string> = {
    cat: near(look, 26, 0.62),
    dog: sand,
    bear: brown,
    mouse: lerpColor(ink, pale, 0.62),
    rabbit: lerpColor(pale, near(look, 30, 0.7), 0.16),
    fox: near(look, 14, 0.56),
    frog: green,
    duck: lerpColor(pale, near(look, 48, 0.8), 0.2),
    beaver: lerpColor(brown, near(look, 20, 0.5), 0.4),
    otter: lerpColor(brown, pale, 0.18),
    lion: near(look, 42, 0.7),
    pig: near(look, 350, 0.74),
    sheep: lerpColor(ink, pale, 0.34),
    owl: lerpColor(brown, sand, 0.4),
    crocodile: lerpColor(green, near(look, 90, 0.5), 0.5),
    hedgehog: lerpColor(sand, pale, 0.4),
    mole: lerpColor(ink, pale, 0.27),
    goat: lerpColor(ink, pale, 0.86),
    elephant: lerpColor(ink, pale, 0.56),
    tiger: lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5),
    monkey: lerpColor(brown, near(look, 20, 0.5), 0.3),
    horse: lerpColor(near(look, 22, 0.5), brown, 0.35),
    zebra: lerpColor(pale, ink, 0.03),
    cow: lerpColor(pale, ink, 0.05),
    walrus: lerpColor(near(look, 16, 0.5), lerpColor(ink, pale, 0.5), 0.5),
    penguin: lerpColor(ink, pale, 0.16),
  };
  const mark: Partial<Record<Kind, string>> = { lion: near(look, 18, 0.42), sheep: lerpColor(pale, ink, 0.06), hedgehog: lerpColor(brown, ink, 0.25), dog: brown, tiger: ink, zebra: lerpColor(ink, pale, 0.04), cow: lerpColor(ink, pale, 0.14), horse: lerpColor(brown, ink, 0.5) };
  return {
    kind,
    fur: fur[kind],
    mark: mark[kind] ?? deep(look, fur[kind], 0.34),
    belly: lerpColor(fur[kind], pale, 0.66),
    warm: kind === 'duck' || kind === 'penguin' ? near(look, 32, 0.66) : near(look, 356, 0.66),
  };
}

/** An animal as a person: same body, own head and tail */
function dressed(look: Look, rand: Rand, behind: string, kind: Kind, colors?: readonly string[]): Wear {
  const beast = beastOf(look, kind);
  const wear = wearOf(look, rand, behind, colors);
  const top = distinct(beast.fur, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 85);
  return { ...wear, beast, skin: beast.fur, top, low: distinct(top, [wear.low, look.ink, look.pale], 85), hat: 'none', hatColor: wear.top };
}

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** A person or, with the given chance, one of the animals. Draws one number from `rand`. */
function castOf(look: Look, rand: Rand, behind: string, colors: readonly string[], chance: number, kinds: readonly Kind[]): Wear {
  const own = forkRand(rand);
  const [animal, which] = [own(), own()];
  return animal < chance ? dressed(look, own, behind, pick(kinds, which), colors) : wearOf(look, own, behind, colors);
}

/** Ornament for cloth and clay over the square from -0.5 to 0.5 across and 0 to 1 down. The ground is painted already. */
type Print = (pen: Pen, a: string, b: string) => void;

const PRINTS: readonly Print[] = [
  (pen, a) => { // Bars across
    for (let k = 0; k < 5; k++) pen.flat(a, -0.6, 0.08 + k * 0.2, 1.2, 0.09);
  },
  (pen, a) => { // Dots
    for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) pen.disc(a, -0.5 + i * 0.2 + (j % 2) * 0.1, 0.06 + j * 0.18, 0.045);
  },
  (pen, a, b) => { // Zigzag
    for (let k = 0; k < 4; k++) pen.stroke(k % 2 ? b : a, 0.07, (c) => {
      for (let i = 0; i <= 8; i++) c.lineTo(-0.6 + i * 0.15, 0.06 + k * 0.26 + (i % 2) * 0.12);
    });
  },
  (pen, a, b) => { // Diamonds
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const [x, y] = [-0.45 + i * 0.3, 0.14 + j * 0.27];
      pen.facet((i + j) % 2 ? a : b, [x - 0.11, y], [x, y - 0.13], [x + 0.11, y], [x, y + 0.13]);
    }
  },
  (pen, a, b) => { // Lines that cross
    for (let k = 0; k < 4; k++) pen.flat(a, -0.47 + k * 0.27, 0, 0.08, 1);
    for (let k = 0; k < 4; k++) pen.flat(b, -0.6, 0.12 + k * 0.27, 1.2, 0.05);
  },
  (pen, a, b) => { // Flowers
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const [x, y] = [-0.45 + i * 0.32 + (j % 2) * 0.16, 0.12 + j * 0.26];
      for (let k = 0; k < 5; k++) pen.disc(a, ...polar(0.055, k * 1.257 + i, x, y), 0.038);
      pen.disc(b, x, y, 0.032);
    }
  },
  (pen, a) => { // Upright bars
    for (let k = 0; k < 6; k++) pen.flat(a, -0.5 + k * 0.19, -0.05, 0.08, 1.1);
  },
  (pen, a, b) => { // Triangles
    for (let j = 0; j < 4; j++) for (let i = 0; i < 5; i++) {
      const [x, y] = [-0.6 + i * 0.26 + (j % 2) * 0.13, 0.04 + j * 0.26];
      pen.facet((i + j) % 3 ? a : b, [x, y + 0.18], [x + 0.11, y], [x + 0.22, y + 0.18]);
    }
  },
  (pen, a, b) => { // Waves
    for (let k = 0; k < 5; k++) pen.curve(k % 2 ? a : b, 0.055, [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6].map((x, i): Dot => [x, 0.08 + k * 0.2 + (i % 2 ? 0.05 : -0.05)]));
  },
];

const KINDS = ['bear', 'rabbit', 'owl', 'pig', 'frog', 'mouse', 'lion', 'elephant', 'crocodile', 'horse'] as const;

/** One of the squeezed: the shoulders at (x, y), the sides at `left` and `right` */
interface Squeezed {
  x: number;
  y: number;
  left: number;
  right: number;
  wear: Wear;
  tilt: number;
  mood: Mood;
  gaze: -1 | 0 | 1;
  print: number;
  roll: number;
}

/** The side that two neighbours share: it bulges, as both push. */
const seam = (x: number, bend: number, y: number, deepTo: number): Dot[] => [[x, y], [x + bend, y + (deepTo - y) * 0.35], [x - bend * 0.7, y + (deepTo - y) * 0.7], [x, deepTo]];

function weddingCake(pen: Pen, cream: string, pink: string) {
  for (const [w, y] of [[0.27, 0], [0.19, -0.16], [0.11, -0.3]]) {
    pen.box(cream, -w, y - 0.16, w * 2, 0.16, 0.02);
    for (let k = 0, n = Math.round(w * 26); k < n; k++) pen.disc(pink, -w + ((k + 0.5) * w * 2) / n, y - 0.145, 0.03, 0.04);
  }
  pen.at(0, -0.53, 1, (p) => p.form(near(pen.look, 4, 0.52), heartPath(0.07), 0.015));
  pen.ball(lerpColor(pen.look.ink, pen.look.pale, 0.7), 0, 0.01, 0.34, 0.035);
}

function snake(pen: Pen, a: string, b: string, points: readonly Dot[]) {
  pen.limb(a, points, points.map((_, i) => (i ? 0.06 : 0.055)));
  const spots = sampleLimb(points, [0.06], 4);
  for (let i = 1; i < spots.length - 1; i += 2) pen.disc(b, spots[i][0], spots[i][1], 0.034);
  const [x, y] = points[points.length - 1];
  pen.ball(a, x + 0.04, y - 0.01, 0.105, 0.08);
  for (const s of [0, 0.075]) pen.disc(pen.look.ink, x + 0.03 + s, y - 0.035, 0.014, 0.02);
  pen.stroke(near(pen.look, 2, 0.5), 0.016, (c) => {
    c.moveTo(x + 0.14, y + 0.01);
    c.lineTo(x + 0.2, y + 0.02);
    c.moveTo(x + 0.24, y - 0.01);
    c.lineTo(x + 0.2, y + 0.02);
    c.lineTo(x + 0.24, y + 0.05);
  });
}

function newspaper(pen: Pen, picture: string) {
  const { look } = pen;
  const shade = lerpColor(look.pale, look.ink, 0.1);
  for (const s of [-1, 1]) {
    pen.poly(s < 0 ? look.pale : shade, [[0, 0.03], [s * 0.44, -0.03], [s * 0.44, 0.44], [0, 0.5]]);
    pen.poly(s < 0 ? picture : deep(look, picture, 0.25), [[s * 0.06, 0.09], [s * 0.38, 0.05], [s * 0.38, 0.24], [s * 0.06, 0.28]], 0);
    for (const y of [0.32, 0.38]) pen.line(lerpColor(look.ink, look.pale, 0.5), 0.016, [s * 0.07, y + 0.01], [s * 0.37, y - 0.03]);
  }
  pen.disc(look.pale, -0.22, 0.165, 0.06);
  pen.disc(look.pale, 0.22, 0.165, 0.045);
}

function dogFace(pen: Pen, puff: number) {
  const { look } = pen;
  const dog = beastOf(look, 'dog');
  pen.at(0, 0, 0.25, (head) => {
    drawBeast(head, dog, 'shut', 0.3);
    head.blob(near(look, 356, 0.6), [[-0.08, 0.56], [0.22, 0.56], [0.24, 0.9], [0.07, 1.02], [-0.08, 0.88]], 0.07);
  }, 0, false, 0.12);
  // What the others notice
  const breath = lerpColor(look.pale, near(look, 95, 0.7), 0.35);
  for (const [x, y, r] of [[0.32, -0.02, 0.07], [0.43, -0.1, 0.09], [0.55, -0.02, 0.075], [0.45, 0.06, 0.07]]) pen.ball(breath, x * puff, y, r, r, 0, 0.022);
  for (const [x, y, r] of [[0.32, -0.02, 0.065], [0.43, -0.1, 0.085], [0.55, -0.02, 0.07], [0.45, 0.06, 0.065], [0.45, 0, 0.09]]) pen.disc(breath, x * puff, y, r);
}

function tuba(pen: Pen, brass: string) {
  const dark = deep(pen.look, brass, 0.35);
  pen.stroke(deep(pen.look, brass, 0.72), 0.19, (c) => c.ellipse(0, 0.12, 0.19, 0.26, 0, 0, TAU));
  pen.stroke(brass, 0.15, (c) => c.ellipse(0, 0.12, 0.19, 0.26, 0, 0, TAU));
  pen.form(brass, (c) => {
    c.moveTo(0.1, 0.1);
    c.bezierCurveTo(0.12, -0.2, 0.02, -0.36, -0.12, -0.5);
    c.lineTo(0.48, -0.5);
    c.bezierCurveTo(0.32, -0.36, 0.27, -0.2, 0.27, 0.12);
    c.closePath();
  });
  pen.ball(dark, 0.18, -0.5, 0.3, 0.085);
  for (const y of [0.02, 0.12, 0.22]) pen.ball(pen.look.pale, -0.02, y, 0.035);
}

const suitcase = (pen: Pen, a: string, b: string) => {
  pen.stroke(pen.look.ink, 0.04, (c) => c.arc(0, -0.36, 0.1, Math.PI, TAU));
  pen.box(a, -0.28, -0.36, 0.56, 0.37, 0.05);
  for (const x of [-0.2, 0.13]) pen.flat(b, x, -0.36, 0.07, 0.37);
};

// scheme-mode: semantic — bg tints the walls, foregrounds for the clothes, a warm light in the cabins
export const crowdedLiftPeople: PatternGenerator = {
  name: 'crowded-lift-people',
  displayName: 'Crowded Lift People',
  description:
    'Eighteen people in a lift for eight: a man with a ladder, a bride, a boy with a snake in his bag, a cake held over all heads, two who read the same paper, one who has pressed every button, and a dog that breathes out.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const P = getParam(options, paramDefs, 'peopleSize');
    const squeeze = getParam(options, paramDefs, 'squeeze');
    const luggage = getParam(options, paramDefs, 'luggage');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY, unit } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.21, 34, 0.022);
    /** People of a few pixels need no necks and fewer prints */
    const far = unit < 40;
    const [slideX, slideY, firstTale, firstHue] = rolls(forkRand(rand), 4);
    const cabinAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    const [W, H] = [2.72, 2.62];
    const [across, down] = [W + 0.62, H + 0.5];
    const [offX, offY] = [(slideX - 0.5) * across * 0.8, H / 2 + (slideY - 0.5) * 0.9];
    const colors = single ? [0.36, 0.54, 0.74].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const cloths = colors.flatMap((color) => [toned(look, color, 0.5), toned(look, color, 0.68)]);
    const wall = night ? toned(look, colors[Math.floor(firstHue * colors.length)], 0.2) : lerpColor(bg, colors[Math.floor(firstHue * colors.length)], single ? 0.24 : 0.3);
    const steel = lerpColor(ink, pale, night ? 0.5 : 0.7);
    const gold = near(look, 44, 0.76);
    const cabinLight = lerpColor(pale, gold, single ? 0.12 : 0.3);
    const red = near(look, 4, 0.5);

    pen.flat(wall, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let row = Math.floor((-halfY - offY) / down); (row - 1) * down + offY < halfY + 0.3; row++) {
      const floor = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      pen.flat(lerpColor(wall, ink, 0.4), -halfX - 1, floor + 0.02, halfX * 2 + 2, 0.12);
      pen.flat(lerpColor(wall, ink, 0.16), -halfX - 1, floor - 0.42, halfX * 2 + 2, 0.44);
      pen.flat(lerpColor(wall, ink, 0.4), -halfX - 1, floor - 0.45, halfX * 2 + 2, 0.035);
      for (let col = Math.floor((-halfX - shift) / across) - 1; (col - 1) * across + shift < halfX; col++) {
        const x0 = shift + col * across;
        if (x0 - W / 2 - 0.3 > halfX || x0 + W / 2 + 0.6 < -halfX) continue;
        const [a, b, e, f] = rolls(cabinAt(row, col), 4);
        const tale = wrap(col + row * 2 + Math.floor(firstTale * 6), 6);
        const carries = (k: number) => cabinAt(row, col, k)() * 0.999 < luggage;

        // Steel frame and the lamps above it: this lift is for eight
        pen.box(steel, x0 - W / 2 - 0.13, floor - H - 0.13, W + 0.26, H + 0.15, 0.05);
        pen.box(lerpColor(ink, pale, 0.16), x0 - 0.62, floor - H - 0.36, 1.24, 0.2, 0.06);
        for (let k = 0; k < 8 && floor - H < halfY + 0.4; k++) {
          const lx = x0 - 0.5 + k * 0.143;
          pen.disc(gold, lx, floor - H - 0.295, 0.028);
          pen.form(gold, (c) => {
            c.arc(lx, floor - H - 0.19, 0.045, Math.PI, TAU);
            c.closePath();
          }, 0);
        }
        // Buttons
        const px = x0 + W / 2 + 0.31;
        const all = tale === 5 || tale === 2;
        pen.box(lerpColor(ink, pale, 0.2), px - 0.13, floor - 1.72, 0.26, 0.8, 0.05);
        for (let k = 0; k < 10; k++) pen.ball(all || wrap(k * 7 + col, 5) === 0 ? gold : lerpColor(steel, ink, 0.25), px + (k % 2 ? 0.055 : -0.055), floor - 1.61 + Math.floor(k / 2) * 0.145, 0.043);

        // Who is in: rows from the back to the front
        const inside = (c: Ctx) => c.rect(x0 - W / 2, floor - H, W, H);
        pen.form(cabinLight, inside, 0.03, ink);
        const rows: Squeezed[][] = [];
        const rowHigh = 0.5 * P;
        const lines = Math.max(3, Math.round(1.24 / rowHigh) + 1);
        const slot = (0.76 - squeeze * 0.24) * P;
        const count = Math.max(3, Math.round(W / slot));
        const headR = 0.225 * P;
        for (let j = 0; j < lines; j++) {
          const y = floor - 0.76 * P - (lines - 1 - j) * ((H - 0.16 - 1.24 * P) / (lines - 1));
          const n = count + (j % 2 ? 1 : 0);
          const cut = (i: number) => (i <= 0 ? x0 - W / 2 - 0.04 : i >= n ? x0 + W / 2 + 0.04 : x0 - W / 2 + ((i - (j % 2 ? 0.5 : 0) * 0) / n) * W + (wearAt(row, col, j, i, 7)() - 0.5) * slot * 0.24);
          rows.push(Array.from({ length: n }, (_, i): Squeezed => {
            const own = wearAt(row, col, j, i);
            const [t, m, g, p, r] = rolls(own, 5);
            const [left, right] = [cut(i), cut(i + 1)];
            return {
              x: mix((left + right) / 2, x0, 0.02),
              y: y + (t - 0.5) * 0.12 * P,
              left,
              right,
              wear: castOf(look, own, ink, cloths, 0.24, KINDS),
              tilt: (m - 0.5) * (0.1 + squeeze * 0.62),
              mood: pick(['smile', 'puff', 'shut', 'open', 'smile', 'sleep', 'laugh', 'puff'] as const, r),
              gaze: pick([-1, 0, 0, 1] as const, g),
              print: Math.floor(p * (PRINTS.length + 1)),
              roll: r,
            };
          }));
        }
        const body = (s: Squeezed, to: number, wear = s.wear) => {
          const { x, y } = s;
          const w = s.right - s.left;
          const lift = 0.13 * P;
          const [l, r] = [seam(s.left, Math.sin(s.left * 9) * 0.05 * squeeze, y + lift, to), seam(s.right, Math.sin(s.right * 9) * 0.05 * squeeze, y + lift, to)];
          const shape = (c: Ctx) => {
            c.moveTo(...l[3]);
            c.bezierCurveTo(l[2][0], l[2][1], l[1][0], l[1][1], l[0][0], l[0][1]);
            c.bezierCurveTo(s.left + w * 0.02, y - 0.02 * P, x - w * 0.24, y - 0.01 * P, x - 0.07 * P, y - 0.05 * P);
            c.lineTo(x + 0.07 * P, y - 0.05 * P);
            c.bezierCurveTo(x + w * 0.24, y - 0.01 * P, s.right - w * 0.02, y - 0.02 * P, r[0][0], r[0][1]);
            c.bezierCurveTo(r[1][0], r[1][1], r[2][0], r[2][1], r[3][0], r[3][1]);
            c.closePath();
          };
          pen.form(wear.top, shape);
          const printed = s.print < PRINTS.length && (!far || s.roll > 0.55);
          if (printed) pen.clip(shape, () => pen.at(x, y - 0.02, 0.86 * P, (p) => PRINTS[s.print](p, wear.trim, distinct(wear.top, [lerpColor(wear.trim, wear.top, 0.4), pale], 40))));
          if (printed) pen.stroke(deep(look, wear.top, 0.72), 0.022, shape);
        };
        const face = (s: Squeezed, mood = s.mood, wear = s.wear, size = 1, more?: (p: Pen) => void) => {
          const r = headR * size * (wear.beast ? 1.08 : 1);
          const [hx, hy] = [s.x + Math.sin(s.tilt) * r * 0.9, s.y - Math.cos(s.tilt) * r * 0.86];
          if (!far) pen.limb(wear.skin, [[s.x, s.y + 0.03 * P], [hx, hy]], [0.07 * P, 0.07 * P]);
          pen.at(hx, hy, r, (head) => {
            // Cheek to cheek
            head.ctx.scale(1 - squeeze * 0.1, 1 + squeeze * 0.05);
            if (wear.beast) {
              drawBeast(head, wear.beast, mood, s.gaze);
              drawHat(head, wear.hat, wear.hatColor, true);
            } else drawHead(head, wear, s.gaze, mood);
            more?.(head);
          }, s.tilt, false, 0.11);
        };
        const arm = (wear: Wear, from: Dot, to: Dot, side: number) => {
          const joint = elbow(from, to, 0.34 * P, 0.32 * P, side);
          pen.limb(wear.top, [from, joint, between(joint, to, 0.86)], [0.075 * P, 0.066 * P, 0.055 * P]);
          pen.ball(wear.skin, to[0], to[1], 0.062 * P);
        };

        pen.clip(inside, () => {
          pen.flat(lerpColor(cabinLight, pale, 0.5), x0 - 0.7, floor - H, 1.4, 0.08);
          for (const k of [-0.9, 0, 0.9]) pen.line(lerpColor(cabinLight, ink, 0.2), 0.016, [x0 + k, floor - H + 0.08], [x0 + k, floor]);
          const top = floor - H;
          // Balloons that went up first
          if (tale === 4 && carries(1)) for (const k of [0, 1, 2]) {
            const at: Dot = [x0 - 0.72 + k * 0.34, top + 0.2 + (k % 2) * 0.09];
            pen.line(ink, 0.014, at, [x0 - 0.4, top + 0.9]);
            pen.ball(cloths[wrap(k * 3 + col, cloths.length)], at[0], at[1], 0.17, 0.2);
            pen.disc(pale, at[0] - 0.06, at[1] - 0.07, 0.035, 0.05);
          }
          for (const [j, line] of rows.entries()) {
            const next = j < lines - 1 ? rows[j + 1][0].y : floor;
            const last = j === lines - 1;
            const hero = Math.min(line.length - 2, 1 + Math.floor(a * (line.length - 2)));
            if (line[0].y - 0.9 * P > halfY || next + 0.6 * P < -halfY) continue;
            for (const s of line) if (s.right > -halfX && s.left < halfX) {
              if (last) {
                // Legs of the front row
                const [w, base] = [s.right - s.left, floor - 0.3 * P];
                pen.flat(lerpColor(ink, s.wear.low, 0.2), s.left, base - 0.1, w + 0.01, 0.6);
                for (const k of [-0.22, 0.22]) {
                  pen.limb(s.wear.legs === 'trousers' ? s.wear.low : s.wear.skin, [[s.x + k * w * 0.95, base - 0.06], [s.x + k * w, floor - 0.06]], [w * 0.2, w * 0.15]);
                  pen.ball(s.wear.shoe, s.x + k * w * 1.06, floor - 0.03, w * 0.2, 0.05);
                }
              }
              body(s, last ? floor - 0.28 * P : next + 0.5 * P);
            }
            for (const [i, s] of line.entries()) {
              if (s.right < -halfX - 0.3 || s.left > halfX + 0.3) continue;
              const old = s.wear.hair;
              // A few carry the story
              if (j === 0 && i === hero && tale === 0 && carries(2)) {
                face(s, 'open');
                for (const side of [-1, 1]) arm(s.wear, [s.x + side * 0.17 * P, s.y + 0.06], [s.x + side * 0.22, top + 0.63], side);
                pen.at(s.x, top + 0.63, 0.92, (p) => weddingCake(p, pale, single ? toned(look, colors[0], 0.7) : near(look, 350, 0.72)));
              } else if (last && i === hero && tale === 1) continue;
              else if (last && i === hero && tale === 2) {
                face(s, 'laugh', { ...s.wear, beast: undefined, child: true, skin: s.wear.beast ? pick(look.skins, s.roll) : s.wear.skin, hair: s.wear.beast ? pick(look.hairs, s.roll) : old, hat: 'cap' }, 0.95);
              } else if (j === 1 && tale === 3 && (i === hero || i === hero + 1) && carries(3)) {
                face({ ...s, tilt: i === hero ? 0.22 : -0.22, gaze: i === hero ? 1 : -1 }, i === hero ? 'smile' : 'puff', s.wear, 1, s.wear.beast ? undefined : (head) => {
                  for (const side of [-1, 1]) head.stroke(red, 0.1, (c) => c.arc((i === hero ? 0.5 : -0.5) + side * 0.25, 0, 0.27, 0, TAU));
                });
              } else {
                face(s);
                // Hands need something to hold on to
                if (s.roll > 0.72 && unit > 50) {
                  const side = s.x < x0 ? 1 : -1;
                  const to: Dot = [s.x + side * 0.05, s.y + 0.22 * P];
                  arm(s.wear, [s.x - side * 0.2 * P, s.y + 0.1 * P], to, side);
                  if (s.roll > 0.86) pen.at(to[0], to[1] - 0.07, P, (p) => { // Coffee
                    p.poly(pale, [[-0.06, -0.09], [0.06, -0.09], [0.045, 0.08], [-0.045, 0.08]]);
                    p.box(red, -0.07, -0.12, 0.14, 0.04, 0.01);
                  });
                  else pen.at(to[0], to[1] - 0.06, P, (p) => p.box(ink, -0.05, -0.09, 0.1, 0.17, 0.02), 0.15);
                }
              }
            }
            // Things that go over a whole row
            const h = line[hero];
            if (tale === 3 && j === 1 && carries(3)) {
              const m = line[hero + 1] ?? h;
              pen.at((h.x + m.x) / 2, Math.max(h.y, m.y) + 0.0, P * 0.86, (p) => {
                newspaper(p, cloths[wrap(col * 3 + 1, cloths.length)]);
                for (const s of [-1, 1]) p.ball(s < 0 ? h.wear.skin : m.wear.skin, s * 0.43, 0.26, 0.062);
              });
            }
            if (tale === 2 && j === 0 && carries(4)) {
              // The ladder goes everywhere he goes
              const wood = lerpColor(near(look, 34, 0.66), pale, 0.1);
              pen.at(x0 + 0.1, h.y + 0.02, 1, (p) => {
                for (const y of [-0.09, 0.09]) p.box(wood, -1.7, y - 0.028, 3.4, 0.056, 0.02);
                for (let k = -6; k <= 6; k++) p.box(wood, k * 0.25 - 0.022, -0.09, 0.044, 0.18, 0);
              }, f < 0.5 ? 0.13 : -0.13);
              pen.ball(h.wear.skin, h.x, h.y + 0.06, 0.07 * P);
            }
            if (tale === 4 && j === lines - 2 && carries(5)) {
              pen.at(h.x, h.y + 0.34 * P, P * 0.95, (p) => tuba(p, gold));
              pen.ball(h.wear.skin, h.x - 0.2 * P, h.y + 0.44 * P, 0.062 * P);
            }
          }
          // The front
          const front = rows[lines - 1];
          const h = front[Math.min(front.length - 2, 1 + Math.floor(a * (front.length - 2)))];
          if (tale === 1) {
            // She is late for her own wedding
            const bride: Wear = { ...wearOf(look, wearAt(row, col, 99), ink, cloths), hat: 'none', style: 2 };
            const s = { ...h, y: h.y - 0.03, tilt: 0.06, gaze: 0 as const };
            const veil = lerpColor(pale, colors[0], 0.1);
            pen.blob(veil, [[s.x, s.y - 0.62 * P], [s.x + 0.33 * P, s.y - 0.34 * P], [s.x + 0.52 * P, s.y + 0.3 * P], [s.x + 0.7, floor - 0.04], [s.x - 0.7, floor - 0.04], [s.x - 0.52 * P, s.y + 0.3 * P], [s.x - 0.33 * P, s.y - 0.34 * P]]);
            const gown = (c: Ctx) => {
              c.moveTo(s.x - 0.12 * P, s.y);
              c.quadraticCurveTo(s.x - 0.2 * P, s.y + 0.18, s.x - 0.14 * P, s.y + 0.3 * P);
              c.bezierCurveTo(s.x - 0.5, s.y + 0.36 * P, s.x - 0.66, floor - 0.3, s.x - 0.64, floor);
              c.lineTo(s.x + 0.64, floor);
              c.bezierCurveTo(s.x + 0.66, floor - 0.3, s.x + 0.5, s.y + 0.36 * P, s.x + 0.14 * P, s.y + 0.3 * P);
              c.quadraticCurveTo(s.x + 0.2 * P, s.y + 0.18, s.x + 0.12 * P, s.y);
              c.closePath();
            };
            pen.form(pale, gown);
            for (const k of [-0.36, -0.12, 0.12, 0.36]) pen.curve(lerpColor(pale, ink, 0.18), 0.02, [[s.x + k * 0.4, s.y + 0.36 * P], [s.x + k * 1.1, floor - 0.02]]);
            face(s, 'puff', bride, 1.05, (head) => {
              for (const k of [-0.6, -0.2, 0.2, 0.6]) head.ball(red, k, -0.92 + Math.abs(k) * 0.4, 0.22, 0.22, 0, 0.07);
            });
            for (const side of [-1, 1]) {
              const to: Dot = [s.x + side * 0.05, s.y + 0.24 * P];
              const joint = elbow([s.x + side * 0.13 * P, s.y + 0.06], to, 0.2 * P, 0.18 * P, -side);
              pen.limb(bride.skin, [[s.x + side * 0.13 * P, s.y + 0.06], joint, to], [0.05 * P, 0.045 * P, 0.04 * P]);
            }
            for (let k = 0; k < 7; k++) pen.ball(k % 3 ? red : gold, ...polar(k ? 0.1 : 0, k * 1.047, s.x, s.y + 0.2 * P), 0.055);
          }
          if (tale === 2 && carries(6)) {
            // The snake wants to see who else is in
            const way = h.x < x0 ? 1 : -1;
            pen.at(h.x + way * 0.02, h.y + 0.36 * P, 1, (p) => {
              p.box(red, -0.24, -0.1, 0.48, 0.42, 0.1);
              p.box(deep(look, red, 0.2), -0.15, 0.08, 0.3, 0.17, 0.05);
              snake(p, near(look, 130, 0.5), gold, [[0.05, -0.04], [0.2, -0.2], [0.5, -0.14], [0.66, -0.34], [0.5, -0.56], [0.66, -0.74]]);
            }, 0, way < 0);
          }
          if (tale === 0 || tale === 3 || tale === 5) {
            const s = front[Math.min(front.length - 1, Math.floor(e * front.length))];
            const way = s.x < x0 ? 1 : -1;
            pen.at((s.left + s.right) / 2, floor - 0.4, 1.05, (p) => p.at(0, 0, 1, (q) => {
              q.blob(beastOf(look, 'dog').fur, [[0, 0.02], [0.2, 0.2], [0.23, 0.39], [-0.23, 0.39], [-0.2, 0.2]]);
              for (const k of [-0.08, 0.09]) q.ball(pale, k, 0.36, 0.07, 0.04);
              dogFace(q, 1);
            }, 0, way < 0));
          }
          if ((tale === 1 || tale === 4 || tale === 5) && carries(7)) {
            const s = front[b < 0.5 ? 0 : front.length - 1];
            pen.at(mix(s.x, x0, 0.08), floor, 1, (p) => suitcase(p, cloths[wrap(col + 2, cloths.length)], gold));
          }
          if (tale === 5) {
            // The one who has pressed them all
            const s = rows[Math.max(1, lines - 2)][rows[Math.max(1, lines - 2)].length - 1];
            arm(s.wear, [s.x, s.y + 0.1 * P], [x0 + W / 2 - 0.06, s.y - 0.12], -1);
          }
        });
        // The doors would like to close
        for (const s of [-1, 1]) pen.box(lerpColor(steel, pale, 0.25), s < 0 ? x0 - W / 2 - 0.02 : x0 + W / 2 - 0.07, floor - H, 0.09, H, 0);
        pen.flat(gold, x0 - W / 2 - 0.13, floor - 0.005, W + 0.26, 0.03);
      }
    }
    ctx.restore();
  },
};
