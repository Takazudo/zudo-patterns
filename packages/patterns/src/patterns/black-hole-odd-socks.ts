import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'holeSize', label: 'Hole Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'socks', label: 'Socks', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'pull', label: 'Pull', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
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

// ── Socks ─────────

interface Tube {
  spots: [number, number, number][];
  /** A place on the tube: 0 to 1 along it, -1 to 1 across it */
  at: (along: number, side: number) => Dot;
}

function tubeOf(points: readonly Dot[], widths: readonly number[], steps = 6): Tube {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  return {
    spots,
    at: (along, side) => {
      const place = Math.max(0, Math.min(1, along)) * last;
      const i = Math.min(last - 1, Math.floor(place));
      const [a, b] = [spots[i], spots[i + 1]];
      const f = place - i;
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const w = mix(a[2], b[2], f) * side;
      return [mix(a[0], b[0], f) + Math.sin(turn) * w, mix(a[1], b[1], f) - Math.cos(turn) * w];
    },
  };
}

interface Yarn {
  main: string;
  trim: string;
  third: string;
  kind: number;
}
const KINDS = 16;

/** A sock along a tube that ends in its toe. `heel` is the place of the heel, `side` is the edge on which the foot bends. */
function knit(pen: Pen, tube: Tube, { main, trim, third, kind }: Yarn, heel: number, side: number) {
  const { ctx, look, pixel } = pen;
  const { at, spots } = tube;
  const count = 26;
  const outline = (c: Ctx, more = 0) => {
    for (let i = 0; i <= count; i++) c.lineTo(...at(i / count, -1 - more));
    // Round toe
    const [x, y, w] = spots[spots.length - 1];
    const [px, py] = spots[spots.length - 2];
    const turn = Math.atan2(y - py, x - px);
    c.arc(x, y, w * (1 + more), turn + Math.PI / 2, turn - Math.PI / 2, true);
    for (let i = count; i >= 0; i--) c.lineTo(...at(i / count, 1 + more));
    c.closePath();
  };
  pen.form(main, (c) => outline(c));
  const half = spots[0][2] * pixel;
  const cell = (a: number, b: number, from: number, to: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) ctx.lineTo(...at(mix(a, b, i / 4), from));
    for (let i = 4; i >= 0; i--) ctx.lineTo(...at(mix(a, b, i / 4), to));
    ctx.closePath();
    ctx.fill();
  };
  const ringAt = (a: number, b: number, color: string) => cell(a, b, -1.1, 1.1, color);
  const dot = (a: number, s: number, r: number, color: string) => pen.disc(color, ...at(a, s), r * spots[0][2]);
  pen.clip((c) => outline(c), () => {
    if (half > 2.6) {
      const k = kind % KINDS;
      if (k === 0) for (let i = 0; i < 5; i++) ringAt(0.18 + i * 0.16, 0.26 + i * 0.16, trim);
      if (k === 1) for (let i = 0; i < 11; i++) ringAt(0.16 + i * 0.075, 0.185 + i * 0.075, i % 2 ? trim : third);
      if (k === 2) for (let i = 0; i < 18; i++) dot(0.2 + Math.floor(i / 2) * 0.085, (i % 2 ? 0.5 : -0.5) + (Math.floor(i / 2) % 2 ? 0.25 : -0.25), 0.26, trim);
      if (k === 3) for (let j = 0; j < 4; j++) {
        ctx.beginPath();
        for (let i = 0; i <= 6; i++) ctx.lineTo(...at(0.24 + j * 0.17 + (i % 2 ? 0.07 : 0), -1.1 + (i * 2.2) / 6));
        ctx.lineWidth = spots[0][2] * 0.42;
        ctx.strokeStyle = j % 2 ? third : trim;
        ctx.lineJoin = 'miter';
        ctx.stroke();
      }
      if (k === 4) for (let i = 0; i < 6; i++) for (const s of [-1, 1]) {
        const a = 0.24 + i * 0.125;
        pen.facet(i % 2 === (s > 0 ? 1 : 0) ? trim : third, at(a - 0.062, s * 0.52), at(a, s * 0.52 + 0.5), at(a + 0.062, s * 0.52), at(a, s * 0.52 - 0.5));
      }
      if (k === 5) for (let i = 0; i < 6; i++) {
        // Hearts
        const [x, y] = at(0.24 + i * 0.12, i % 2 ? 0.34 : -0.34);
        const r = spots[0][2] * 0.4;
        pen.form(trim, (c) => {
          c.moveTo(x, y + r);
          c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.4, x, y - r * 0.4);
          c.bezierCurveTo(x + r * 0.9, y - r * 1.4, x + r * 1.9, y - r * 0.2, x, y + r);
        }, 0);
      }
      if (k === 6) for (let i = 0; i < 11; i++) for (let s = 0; s < 4; s++) if ((i + s) % 2) cell(0.17 + i * 0.075, 0.245 + i * 0.075, -1.1 + s * 0.55, -0.55 + s * 0.55, trim);
      if (k === 7) cell(0.14, 1, 0, 1.1, trim);
      if (k === 8) for (const s of [-0.62, 0, 0.62]) cell(0.14, 1, s - 0.13, s + 0.13, trim);
      if (k === 9) for (let i = 0; i < 5; i++) {
        // Flowers
        const [x, y] = at(0.26 + i * 0.145, i % 2 ? 0.3 : -0.3);
        const r = spots[0][2] * 0.3;
        for (let p = 0; p < 5; p++) pen.disc(trim, ...polar(r, (p / 5) * TAU, x, y), r * 0.72);
        pen.disc(third, x, y, r * 0.6);
      }
      if (k === 10) {
        // Tartan
        for (let i = 0; i < 5; i++) ringAt(0.2 + i * 0.16, 0.24 + i * 0.16, trim);
        for (const s of [-0.5, 0.5]) cell(0.14, 1, s - 0.12, s + 0.12, trim);
        for (let i = 0; i < 5; i++) ringAt(0.275 + i * 0.16, 0.29 + i * 0.16, third);
      }
      if (k === 11) for (let i = 0; i < 4; i++) {
        // Small clouds
        const [x, y] = at(0.27 + i * 0.18, i % 2 ? 0.26 : -0.26);
        const r = spots[0][2] * 0.34;
        for (const [dx, dy, s] of [[-1, 0.1, 0.8], [0, -0.3, 1], [1, 0.1, 0.8]]) pen.disc(third, x + dx * r, y + dy * r, r * s);
      }
      if (k === 12) {
        // Mended with a patch
        cell(0.3, 0.46, -0.55, 0.65, trim);
        for (let i = 0; i < 4; i++) for (const a of [0.29, 0.47]) pen.line(look.ink, 0.006, at(a - 0.018, -0.4 + i * 0.32), at(a + 0.018, -0.4 + i * 0.32));
        ringAt(0.62, 0.68, trim);
        ringAt(0.74, 0.8, trim);
      }
      if (k === 13) for (let i = 0; i < 3; i++) {
        // Moons, open to one side
        const [x, y] = at(0.28 + i * 0.22, i % 2 ? 0.2 : -0.2);
        pen.disc(third, x, y, spots[0][2] * 0.52);
        pen.disc(main, x + spots[0][2] * 0.26, y - spots[0][2] * 0.12, spots[0][2] * 0.42);
      }
      if (k === 14) for (let i = 0; i < 4; i++) {
        ringAt(0.18 + i * 0.2, 0.28 + i * 0.2, trim);
        ringAt(0.28 + i * 0.2, 0.31 + i * 0.2, third);
      }
      if (k === 15) for (let i = 0; i < 5; i++) {
        // Fish
        const [a, s] = [0.26 + i * 0.14, i % 2 ? 0.36 : -0.36];
        pen.facet(trim, at(a - 0.05, s), at(a, s + 0.34), at(a + 0.045, s), at(a, s - 0.34));
        pen.facet(trim, at(a + 0.03, s), at(a + 0.075, s + 0.28), at(a + 0.075, s - 0.28));
      }
    }
    // Heel, toe and cuff
    const [hx, hy] = at(heel, side * -0.9);
    pen.disc(trim, hx, hy, spots[0][2] * 1.05);
    ringAt(0.89, 1, trim);
    pen.disc(trim, spots[spots.length - 1][0], spots[spots.length - 1][1], spots[spots.length - 1][2] * 1.02);
    ringAt(0, 0.12, third);
    if (half > 5) for (const s of [-0.66, -0.33, 0, 0.33, 0.66]) pen.line(deep(look, third, 0.4), 0.006, at(0.01, s), at(0.11, s));
  });
}

/** A sock at rest: hangs from (0, 0) downwards, one unit high, the toe to the right */
const restingSock = (pen: Pen, yarn: Yarn, fat = 1) => knit(pen, tubeOf([[0, 0], [0.02, 0.3], [0.02, 0.62], [0.12, 0.84], [0.44, 0.92]], [0.17 * fat, 0.155 * fat, 0.16 * fat, 0.17 * fat, 0.13 * fat], 6), yarn, 0.68, 1);

/** A sock on its way into the hole. It is pulled along the spiral. */
function fallingSock(pen: Pen, yarn: Yarn, angle: number, radius: number, long: number, wide: number, slope: number, way: number, flat: number) {
  const steep = slope / Math.hypot(1, slope);
  const along = Math.sqrt(1 - steep * steep);
  const spot = (u: number, v: number): Dot => {
    const r = Math.max(0.1, radius - u * steep);
    const turn = angle + (way * Math.log(radius / r)) / slope;
    // Outwards from the spiral, square to its direction
    const [ox, oy] = [Math.cos(turn) * along + Math.cos(turn + (way * Math.PI) / 2) * steep, Math.sin(turn) * along + Math.sin(turn + (way * Math.PI) / 2) * steep];
    return [Math.cos(turn) * r + ox * v, Math.sin(turn) * r + oy * v];
  };
  const foot = wide * 2.3 * (1 - flat * 0.9);
  const thin = 1 - flat * 0.45;
  const points = [spot(0, 0), spot(long * 0.26, wide * 0.1), spot(long * 0.52, 0), spot(long * 0.72, foot * 0.3), spot(long * 0.84, foot * 0.8), spot(long * 0.98, foot * 1.25)];
  knit(pen, tubeOf(points, [wide, wide * 0.94, wide * mix(1, 0.86, flat), wide * mix(1.05, 0.76, flat), wide * thin, wide * 0.8 * thin], 5), yarn, 0.6, way);
}

// ── What floats around ─────────

interface Space {
  look: Look;
  line: string;
  sky: string;
  steel: string;
  enamel: string;
  glass: string;
  glow: string;
  wood: string;
  colors: readonly string[];
  yarn: (k: number) => Yarn;
  wear: readonly Wear[];
}
type Thing = (pen: Pen, space: Space) => void;

function washer(pen: Pen, { look, line, steel, enamel, glass, yarn, colors }: Space, open: boolean, tone: number) {
  const body = tone % 2 ? lerpColor(enamel, colors[tone % colors.length], 0.4) : enamel;
  pen.box(deep(look, body, 0.3), -0.34, -0.42, 0.72, 0.88, 0.05);
  pen.box(body, -0.4, -0.44, 0.7, 0.88, 0.05);
  for (const x of [-0.32, 0.2]) pen.box(line, x, 0.43, 0.08, 0.05, 0.01, 0);
  pen.line(deep(look, body, 0.3), 0.016, [-0.39, -0.24], [0.29, -0.24]);
  pen.box(deep(look, body, 0.14), -0.34, -0.39, 0.22, 0.1, 0.02, 0.012);
  pen.ball(steel, 0.18, -0.34, 0.055);
  pen.line(line, 0.018, [0.18, -0.34], [0.2, -0.385]);
  for (const [x, k] of [[-0.03, 0], [0.05, 1]]) pen.disc(colors[k % colors.length], x, -0.34, 0.024);
  pen.ball(steel, -0.05, 0.08, 0.27);
  pen.ball(lerpColor(look.ink, glass, 0.3), -0.05, 0.08, 0.2);
  pen.clip((c) => c.arc(-0.05, 0.08, 0.2, 0, TAU), () => {
    for (let i = 0; i < 12; i++) pen.disc(withAlpha(look.pale, 0.35), ...polar(0.16, (i / 12) * TAU, -0.05, 0.08), 0.014);
    if (!open) {
      pen.flat(glass, -0.3, 0.1, 0.5, 0.24);
      for (const [x, y, r] of [[-0.14, 0.1, 0.05], [-0.05, 0.08, 0.06], [0.04, 0.11, 0.05]]) pen.disc(look.pale, x, y, r);
      pen.at(-0.12, -0.04, 0.26, (p) => restingSock(p, yarn(3)), 0.5);
    }
  });
  if (!open) return pen.arc(look.pale, 0.02, -0.05, 0.08, 0.16, 3.5, 4.4);
  // The door is open and a sock leaves
  pen.ball(steel, -0.5, 0.1, 0.1, 0.27, 0.06);
  pen.ball(lerpColor(glass, look.pale, 0.3), -0.51, 0.1, 0.065, 0.2, 0.06);
  pen.at(-0.02, 0.06, 1, (p) => knit(p, tubeOf([[0, 0.04], [0.12, 0.02], [0.28, -0.08], [0.36, -0.2], [0.52, -0.2]], [0.08, 0.075, 0.07, 0.075, 0.05], 5), yarn(5), 0.62, -1));
}

interface Suit {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  mood: Mood;
  nod?: number;
}
/** An astronaut from the front, about one unit tall, the belt at (0, 0) */
function astronaut(pen: Pen, { look, line, enamel, steel, glass, colors }: Space, wear: Wear, { hands, feet, mood, nod = 0 }: Suit, front?: (pen: Pen) => void) {
  const accent = colors[0];
  pen.box(steel, -0.2, -0.36, 0.4, 0.38, 0.06);
  feet.forEach((foot, i) => {
    const s = i ? 1 : -1;
    const knee = elbow([s * 0.09, 0.04], foot, 0.2, 0.2, -s);
    pen.limb(enamel, [[s * 0.09, 0.04], knee, foot], [0.085, 0.075, 0.07]);
    pen.limb(accent, [between(knee, foot, 0.4), between(knee, foot, 0.56)], [0.078, 0.078], 0.012);
    pen.ball(accent, foot[0] + s * 0.02, foot[1] + 0.03, 0.09, 0.065);
  });
  pen.blob(enamel, [[-0.13, -0.34], [0.13, -0.34], [0.18, -0.12], [0.15, 0.09], [-0.15, 0.09], [-0.18, -0.12]]);
  pen.box(steel, -0.075, -0.2, 0.15, 0.11, 0.015, 0.012);
  for (const [x, k] of [[-0.035, 0], [0.035, 1]]) pen.disc(colors[(k + 1) % colors.length], x, -0.145, 0.02);
  pen.at(nod * 0.1, -0.5, 1, (head) => {
    head.ball(enamel, 0, 0, 0.19);
    head.ball(lerpColor(glass, look.pale, 0.4), 0, 0.01, 0.15, 0.13);
    head.clip((c) => c.ellipse(0, 0.01, 0.15, 0.13, 0, 0, TAU), () => head.at(0, 0.03, 0.105, (h) => drawHead(h, { ...wear, hat: 'none' }, 0, mood), 0, false, 0.12));
    head.arc(look.pale, 0.016, 0, 0.0, 0.165, 3.6, 4.6);
    head.line(line, 0.014, [0.15, -0.11], [0.2, -0.24]);
    head.ball(accent, 0.2, -0.25, 0.024);
  }, nod);
  front?.(pen);
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    const joint = elbow([s * 0.13, -0.27], hand, 0.18, 0.17, s);
    pen.limb(enamel, [[s * 0.13, -0.27], joint, hand], [0.07, 0.062, 0.055]);
    pen.limb(accent, [between(joint, hand, 0.3), between(joint, hand, 0.45)], [0.062, 0.06], 0.012);
    pen.ball(accent, hand[0], hand[1], 0.055);
  });
}

const peg = (pen: Pen, wood: string, line: string) => {
  pen.poly(wood, [[-0.16, -0.5], [-0.02, -0.5], [-0.03, 0.1], [-0.1, 0.5], [-0.2, 0.5], [-0.14, 0.06]]);
  pen.poly(wood, [[0.16, -0.5], [0.02, -0.5], [0.03, 0.1], [0.1, 0.5], [0.2, 0.5], [0.14, 0.06]]);
  pen.line(line, 0.07, [-0.17, -0.14], [0.17, -0.14]);
};

const THINGS: readonly Thing[] = [
  // Tries to find a pair
  (pen, space) => {
    const { yarn } = space;
    pen.at(-0.56, -0.44, 0.44, (p) => restingSock(p, yarn(1)), 0.1);
    pen.at(0.44, -0.46, 0.44, (p) => restingSock(p, yarn(6)), -0.1);
    astronaut(pen, space, space.wear[0], { hands: [[-0.46, -0.42], [0.46, -0.44]], feet: [[-0.16, 0.38], [0.2, 0.32]], mood: 'open', nod: 0.2 });
  },
  (pen, space) => washer(pen, space, true, 0),
  // A small planet with three feet and three socks
  (pen, space) => {
    const { look, line, colors, yarn } = space;
    const ground = lerpColor(colors[1 % colors.length], look.pale, 0.3);
    [[-0.24, 0.2, 0.34], [0.02, 0.3, 0], [0.27, 0.18, -0.34]].forEach(([x, y, turn], i) => pen.at(x, y, 0.5, (p) => restingSock(p, yarn(i * 3 + 2), 1.1), turn));
    pen.stroke(line, 0.075, (c) => c.ellipse(0, -0.06, 0.62, 0.15, -0.22, Math.PI, TAU));
    pen.stroke(space.glow, 0.045, (c) => c.ellipse(0, -0.06, 0.62, 0.15, -0.22, Math.PI, TAU));
    pen.ball(ground, 0, -0.06, 0.38);
    pen.clip((c) => c.arc(0, -0.06, 0.38, 0, TAU), () => {
      pen.limb(deep(look, ground, 0.2), [[-0.5, 0.18], [0, 0.24], [0.5, 0.1]], [0.07, 0.08, 0.06], 0);
      for (const [x, y, r] of [[-0.22, -0.3, 0.07], [0.2, -0.32, 0.05], [0.28, 0.02, 0.04]]) pen.disc(deep(look, ground, 0.2), x, y, r, r * 0.8);
    });
    pen.stroke(line, 0.075, (c) => c.ellipse(0, -0.06, 0.62, 0.15, -0.22, 0.02, Math.PI - 0.02));
    pen.stroke(space.glow, 0.045, (c) => c.ellipse(0, -0.06, 0.62, 0.15, -0.22, 0, Math.PI));
    const eye = distinct(ground, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) pen.arc(eye, 0.026, s * 0.12, -0.13, 0.045, Math.PI, TAU);
    pen.arc(eye, 0.022, 0, -0.1, 0.05, 0.3, 2.84);
  },
  // The basket
  (pen, space) => {
    const { look, line, wood, yarn } = space;
    [[-0.34, -0.42, 0.5, 0], [0.2, -0.5, -0.5, 4], [-0.06, -0.58, 0.1, 9]].forEach(([x, y, turn, k]) => pen.at(x, y, 0.6, (p) => restingSock(p, yarn(k)), turn + Math.PI * 0.9));
    const cane = lerpColor(wood, look.pale, 0.35);
    const shape = (c: Ctx) => {
      c.moveTo(-0.5, -0.3);
      c.lineTo(0.5, -0.3);
      c.lineTo(0.38, 0.36);
      c.lineTo(-0.38, 0.36);
      c.closePath();
    };
    pen.form(cane, shape);
    pen.clip(shape, () => {
      for (let j = 0; j < 5; j++) for (let i = 0; i < 8; i++) if ((i + j) % 2) pen.flat(deep(look, cane, 0.28), -0.5 + i * 0.125, -0.24 + j * 0.12, 0.125, 0.1, 0.03);
    });
    pen.limb(cane, [[-0.52, -0.3], [0.52, -0.3]], [0.045, 0.045]);
    for (const s of [-1, 1]) pen.arc(line, 0.05, s * 0.5, -0.12, 0.09, s < 0 ? 1.6 : -1.6, s < 0 ? 4.7 : 1.6);
  },
  (pen, space) => washer(pen, space, false, 1),
  // A line with pegs between two small rocks
  (pen, space) => {
    const { look, line, yarn, wood } = space;
    const rock = lerpColor(look.ink, look.pale, 0.55);
    for (const s of [-1, 1]) {
      pen.blob(rock, [[s * 0.68, 0.1], [s * 0.86, 0.12], [s * 0.96, 0.26], [s * 0.84, 0.42], [s * 0.64, 0.4], [s * 0.54, 0.26]]);
      pen.disc(deep(look, rock, 0.25), s * 0.78, 0.26, 0.05, 0.035);
      pen.line(line, 0.045, [s * 0.74, 0.14], [s * 0.78, -0.42]);
      pen.line(wood, 0.024, [s * 0.74, 0.14], [s * 0.78, -0.42]);
    }
    const cord: Dot[] = [[-0.78, -0.4], [-0.3, -0.3], [0.2, -0.29], [0.78, -0.4]];
    pen.curve(line, 0.018, cord);
    [-0.46, -0.1, 0.28].forEach((x, i) => {
      const y = -0.33 + (i === 1 ? 0.04 : 0);
      pen.at(x, y, 0.46, (p) => restingSock(p, yarn(i * 4 + 1)), 0.05 - i * 0.05);
      pen.at(x, y - 0.01, 0.13, (p) => peg(p, wood, line), 0, false, 0.08);
    });
    pen.at(0.8, 0.12, 0.3, (p) => {
      // A robot that counts to one
      p.box(space.steel, -0.24, -0.5, 0.48, 0.42, 0.06, 0.04);
      p.box(space.enamel, -0.18, -0.9, 0.36, 0.32, 0.06, 0.04);
      for (const s of [-1, 1]) p.disc(look.ink, s * 0.08, -0.74, 0.04);
      p.line(line, 0.05, [0, -0.9], [0, -1.1]);
      p.ball(space.colors[0], 0, -1.14, 0.06, undefined, 0, 0.03);
      for (const s of [-1, 1]) p.line(line, 0.07, [s * 0.12, -0.08], [s * 0.12, 0.06]);
    });
  },
  // Holds on to a sock with all its strength
  (pen, space) => {
    pen.at(0.5, -0.12, 1, (p) => knit(p, tubeOf([[-0.16, 0], [0.1, -0.02], [0.38, 0.04], [0.56, 0.16], [0.72, 0.36]], [0.1, 0.075, 0.06, 0.05, 0.035], 6), space.yarn(8), 0.66, -1));
    pen.at(-0.1, 0, 1, (p) => astronaut(p, space, space.wear[1], { hands: [[0.42, -0.2], [0.46, -0.06]], feet: [[-0.42, 0.26], [-0.2, 0.42]], mood: 'laugh', nod: 0.12 }), -0.3);
  },
  // The drum of a machine, still turning
  (pen, space) => {
    const { look, line, steel, yarn } = space;
    pen.at(0.32, -0.14, 0.62, (p) => restingSock(p, yarn(7)), -1.2);
    pen.form(steel, (c) => {
      c.ellipse(-0.28, 0, 0.2, 0.42, 0, Math.PI / 2, Math.PI * 1.5);
      c.ellipse(0.24, 0, 0.2, 0.42, 0, -Math.PI / 2, Math.PI / 2);
      c.closePath();
    });
    for (let j = 0; j < 7; j++) for (let i = 0; i < 6; i++) pen.disc(deep(look, steel, 0.5), -0.36 + i * 0.09 - Math.sin((j / 6) * Math.PI) * 0.02, -0.3 + j * 0.1, 0.018, 0.022);
    pen.ball(lerpColor(look.ink, steel, 0.24), 0.24, 0, 0.17, 0.37);
    for (const k of [0, 1]) pen.stroke(line, 0.022, (c) => c.ellipse(0, 0, 0.62 + k * 0.1, 0.62 + k * 0.1, 0, 3.6 + k * 0.1, 4.4));
    pen.at(0.14, 0.08, 0.6, (p) => restingSock(p, yarn(11)), -0.9);
  },
  // Somebody small from another planet has found a hat
  (pen, space) => {
    const { look, line, colors, yarn, steel } = space;
    const green = lerpColor(near(look, 130, 0.62), look.pale, 0.1);
    pen.form(withAlpha(lerpColor(space.glass, look.pale, 0.4), 0.7), (c) => c.arc(0, -0.08, 0.34, Math.PI, TAU));
    pen.at(0, -0.02, 1, (p) => {
      p.blob(green, [[-0.12, 0.06], [-0.13, -0.12], [0, -0.22], [0.13, -0.12], [0.12, 0.06]]);
      p.at(0.05, -0.17, 0.3, (q) => restingSock(q, yarn(10)), Math.PI - 0.2);
      for (const s of [-1, 1]) p.disc(look.ink, s * 0.05, -0.08, 0.022, 0.03);
      p.arc(look.ink, 0.016, 0, -0.05, 0.04, 0.3, 2.84);
    });
    pen.blob(steel, [[-0.66, 0.06], [-0.34, -0.08], [0.34, -0.08], [0.66, 0.06], [0.34, 0.24], [-0.34, 0.24]]);
    for (let i = 0; i < 5; i++) pen.ball(colors[i % colors.length], -0.44 + i * 0.22, 0.07 + Math.sin((i / 4) * Math.PI) * 0.03, 0.05);
    for (const x of [-0.26, 0.26]) pen.line(line, 0.04, [x, 0.22], [x * 1.3, 0.38]);
  },
];

/** Bent light around a dark middle */
function hole(pen: Pen, space: Space, r: number, tilt: number, front: boolean, rings: readonly string[], dark: string) {
  const { look } = space;
  const { ctx } = pen;
  ctx.save();
  ctx.rotate(tilt);
  const disc = (from: number, to: number) => {
    for (let i = 7; i >= 0; i--) {
      const at = r * (1.4 + i * 0.155);
      const color = rings[i % rings.length];
      pen.stroke(color, r * (0.125 - i * 0.004), (c) => c.ellipse(0, 0, at, at * 0.25, 0, from + (i % 3) * 0.05, to - (i % 2) * 0.05));
      if (i % 2) pen.stroke(lerpColor(color, look.pale, 0.55), r * 0.025, (c) => c.ellipse(0, 0, at * 1.012, at * 0.254, 0, from + 0.5 + i * 0.14, to - 0.5 - (i % 3) * 0.3));
    }
  };
  if (front) disc(0, Math.PI);
  else {
    disc(Math.PI, TAU);
    // The far side of the disc, bent over the top and under the bottom
    for (let i = 5; i >= 0; i--) {
      const at = r * (1.12 + i * 0.125);
      const color = rings[(i + 1) % rings.length];
      pen.stroke(color, r * 0.115, (c) => c.ellipse(0, -r * 0.05, at, at * (1 + i * 0.012), 0, Math.PI - 0.12 + i * 0.03, TAU + 0.12 - i * 0.03));
      if (i < 3) pen.stroke(color, r * 0.08, (c) => c.arc(0, 0, r * (1.1 + i * 0.09), 0.1, Math.PI - 0.1));
      if (i % 2) pen.stroke(lerpColor(color, look.pale, 0.6), r * 0.025, (c) => c.arc(0, -r * 0.05, at * 1.01, Math.PI * 1.1 + i * 0.12, Math.PI * 1.7 - i * 0.05));
    }
    pen.disc(dark, 0, 0, r);
    pen.arc(lerpColor(rings[0], look.pale, 0.7), r * 0.05, 0, 0, r * 1.02, 0, TAU);
  }
  ctx.restore();
}

// scheme-mode: semantic — bg for space, foregrounds for bent light, yarn and machines
export const blackHoleOddSocks: PatternGenerator = {
  name: 'black-hole-odd-socks',
  displayName: 'Black Hole Odd Socks',
  description:
    'Now it is known where the socks go: a black hole pulls single striped, dotted and checked socks out of floating washing machines, an astronaut tries to match a pair and a small planet wears three of them.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const holeSize = getParam(options, paramDefs, 'holeSize');
    const socks = getParam(options, paramDefs, 'socks');
    const pull = getParam(options, paramDefs, 'pull');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34, 66);
    const [slideX, slideY, firstThing, firstHue, thingStep, firstYarn] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const sockAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [4.2, 2.24];
    const [offX, offY] = [(slideX - 0.5) * across * 0.7, (slideY - 0.5) * 0.7];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single
      ? [0.3, 0.72, 0.5, 0.16].map((level) => toned(look, look.brights[0], night ? Math.max(0.3, level + 0.1) : level))
      : look.brights.map((color, i) => toned(look, color, (night ? 0.6 : 0.52) + [0, 0.1, -0.1][i % 3]));
    const hue = colors[Math.floor(firstHue * colors.length)];
    const sky = night ? lerpColor(bg, hue, 0.08) : bg;
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const mixed = night ? [pale, ...colors] : [pale, ink, ...colors];
    const yarnOf = (k: number): Yarn => {
      const main = distinct(sky, [mixed[wrap(k * 3 + 1, mixed.length)], mixed[wrap(k * 3 + 2, mixed.length)], ...colors, ink, pale], 60);
      const trim = distinct(main, [mixed[wrap(k * 5 + 3, mixed.length)], mixed[wrap(k + 2, mixed.length)], pale, ink], 100);
      return { main, trim, third: distinct(main, [mixed[wrap(k * 7 + 4, mixed.length)], trim, pale, ink].filter((color) => color !== trim || look.single), 90), kind: wrap(k, KINDS) };
    };
    const glow = near(look, 46, 0.78);
    const rings = look.single ? [toned(look, colors[0], 0.7), toned(look, colors[0], night ? 0.85 : 0.5), toned(look, colors[0], night ? 0.5 : 0.36)] : [glow, near(look, 28, 0.64), near(look, 6, 0.52), lerpColor(glow, pale, 0.5)];

    const cells: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) cells.push({ row, col, x: shift + col * across, y: offY + row * down });
    }
    // Space turns around every hole
    for (const { row, col, x, y } of cells) {
      const [turn, tint, flip] = rolls(cellAt(row, col), 3);
      const way = flip < 0.5 ? 1 : -1;
      const tone = colors[Math.floor(tint * colors.length)];
      for (let arm = 0; arm < 5; arm++) pen.form(lerpColor(sky, tone, (arm % 2 ? 0.14 : 0.26) * (look.single ? 0.8 : 1)), (c) => {
        const start = turn * TAU + (arm / 5) * TAU;
        const steps = 60;
        const spot = (t: number, more: number) => polar(1.8 * 0.3 ** t, start + way * (t * 3.4 + more * 0.72 * Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.6)), x, y);
        for (let i = 0; i <= steps; i++) c.lineTo(...spot(i / steps, 0));
        for (let i = steps; i >= 0; i--) c.lineTo(...spot(i / steps, 1));
        c.closePath();
      }, 0);
    }
    // Soap bubbles, stars and pegs
    const wood = lerpColor(near(look, 32, 0.56), pale, 0.2);
    const step = 0.42;
    for (let j = Math.floor(-halfY / step) - 1; j * step < halfY + step; j++) for (let i = Math.floor(-halfX / step) - 1; i * step < halfX + step; i++) {
      const [dx, dy, kind, size, turn] = rolls(airAt(j, i), 5);
      const [x, y] = [(i + dx) * step, (j + dy) * step];
      if (cells.some((cell) => Math.hypot(cell.x - x, cell.y - y) < 0.95 * holeSize)) continue;
      const tone = night ? lerpColor(sky, pale, 0.7) : lerpColor(sky, hue, 0.8);
      if (kind < 0.34) pen.disc(tone, x, y, 0.012 + size * 0.012);
      else if (kind < 0.46) pen.poly(night ? glow : hue, Array.from({ length: 8 }, (_, k): Dot => polar(k % 2 ? 0.018 : 0.055 + size * 0.02, (k / 8) * TAU, x, y)), 0);
      else if (kind < 0.58) {
        pen.form(withAlpha(pale, night ? 0.14 : 0.6), (c) => c.arc(x, y, 0.045 + size * 0.045, 0, TAU), 0);
        pen.arc(lerpColor(sky, near(look, 200, 0.5), 0.7), 0.012, x, y, 0.045 + size * 0.045, 0, TAU);
        pen.disc(pale, x - 0.02, y - 0.02, 0.012);
      } else if (kind < 0.64) pen.at(x, y, 0.15, (p) => peg(p, wood, line), turn * TAU, false, 0.08);
    }

    const spaceAt = (row: number, col: number, k: number): Space => ({
      look,
      line,
      sky,
      steel: lerpColor(ink, pale, 0.74),
      enamel: lerpColor(pale, ink, 0.04),
      glass: near(look, 200, 0.6),
      glow,
      wood,
      colors,
      yarn: (n) => yarnOf(n + row * 5 + col * 3 + k + Math.floor(firstYarn * 40)),
      wear: [0, 1].map((n) => wearOf(look, wearAt(row, col, k * 2 + n), sky, colors)),
    });
    const stride = pick([1, 2, 4, 5], thingStep);
    for (const { row, col, x, y } of cells) {
      if (x - 2.4 > halfX || x + 2.4 + across * 0.5 < -halfX || y - 2 > halfY || y + 2 + down * 0.5 < -halfY) continue;
      const [turn, , flip, tilt] = rolls(cellAt(row, col), 4);
      const way = flip < 0.5 ? 1 : -1;
      const r = 0.36 * holeSize;
      const slope = mix(0.34, 0.6, pull);
      const inner: (() => void)[] = [];
      const outer: (() => void)[] = [];
      pen.at(x, y, 1, (spot) => {
        for (let ring = 0; ring < 3; ring++) {
          const count = [10, 7, 4][ring];
          const radius = [1.5, 1.06, 0.74][ring];
          for (let i = 0; i < count; i++) {
            const [there, jitterA, jitterR, fat, kind] = rolls(sockAt(row, col, ring * 20 + i), 5);
            if (there > socks + (ring === 1 ? 0.05 : 0)) continue;
            const angle = turn * TAU + ((i + ring * 0.42 + (jitterA - 0.5) * 0.3) / count) * TAU;
            const far = radius * mix(1, holeSize, ring ? 0.7 : 0.3) + (jitterR - 0.5) * 0.1;
            // Closer means longer and thinner
            const strain = pull * [0.05, 0.75, 1.5][ring];
            const long = [0.52, 0.5, 0.42][ring] * (1 + strain * 0.8);
            const wide = (0.074 + fat * 0.014) / (1 + strain * 0.62);
            const yarn = yarnOf(i * 5 + ring * 3 + Math.floor(kind * 3) + col * 7 + row * 11 + Math.floor(firstYarn * 40));
            (ring === 2 ? inner : outer).push(() => fallingSock(spot, yarn, angle, far, long, wide, slope, way, Math.min(0.95, strain * 0.75)));
          }
        }
        hole(spot, spaceAt(row, col, 0), r, (tilt - 0.5) * 0.9, false, rings, night ? lerpColor(ink, '#000000', 0.5) : ink);
        hole(spot, spaceAt(row, col, 0), r, (tilt - 0.5) * 0.9, true, rings, ink);
        // Their toes are already gone
        spot.ctx.save();
        spot.ctx.beginPath();
        spot.ctx.rect(-3, -3, 6, 6);
        spot.ctx.arc(0, 0, r * 1.02, 0, TAU);
        spot.ctx.clip('evenodd');
        for (const draw of inner) draw();
        spot.ctx.restore();
        for (const draw of outer) draw();
      });
    }
    for (const { row, col, x, y } of cells) {
      const [lean, lean2, flip, flip2, dx, dy] = rolls(cellAt(row, col, 1), 6);
      const serial = col * 2 + row * 3;
      const thing = (k: number) => THINGS[wrap(k * stride + Math.floor(firstThing * THINGS.length), THINGS.length)];
      pen.at(x + across * 0.5 + (dx - 0.5) * 0.16, y + (dy - 0.5) * 0.14, 0.78, (p) => thing(serial)(p, spaceAt(row, col, 1)), (lean - 0.5) * 0.5, flip < 0.5, 0.019);
    }
    ctx.restore();
  },
};
