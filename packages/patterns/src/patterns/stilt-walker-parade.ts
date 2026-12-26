import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stiltHeight', label: 'Stilt Height', min: 0.7, max: 1.08, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'stripes', label: 'Stripes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'parade', label: 'Parade', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.85 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Very long trousers ─────────

interface Street {
  look: Look;
  red: string;
  gold: string;
  green: string;
  blue: string;
  pink: string;
  plum: string;
  cream: string;
  wood: string;
  metal: string;
  brights: readonly string[];
  /** 0.2 has few and wide stripes, 1 many narrow ones */
  stripes: number;
}

/** Fills the box from -w to w and from 0 to h. Ten kinds, most of them stripes. */
function weave(pen: Pen, w: number, h: number, kind: number, [a, b, c]: readonly string[], fine: number) {
  const step = 0.2 / (0.55 + fine * 0.75);
  const rows = Math.ceil(h / step);
  if (kind === 0) { // Down
    const n = fine > 0.6 ? 3 : 2;
    for (let i = 0; i < n; i++) pen.flat(i % 2 && n > 2 ? c : a, -w + ((i + 0.25) / n) * w * 2, 0, (w / n) * (n > 2 ? 0.9 : 1), h);
  } else if (kind === 1) for (let j = 0; j < rows; j += 1) pen.flat(j % 2 ? c : a, -w, j * step, w * 2, step * 0.5); // Rings
  else if (kind === 2) for (let j = -2; j < rows + 1; j++) pen.facet(j % 2 ? c : a, [-w, j * step], [w, j * step + w * 1.7], [w, j * step + w * 1.7 + step * 0.52], [-w, j * step + step * 0.52]); // Round and round
  else if (kind === 3) for (let j = 0; j < rows; j++) for (const x of j % 2 ? [-0.5, 0.5] : [0, 1, -1]) pen.disc(j % 3 ? a : c, x * w * 0.95, j * step * 0.8 + 0.06, Math.min(w * 0.3, step * 0.3)); // Dots
  else if (kind === 4) for (let j = 0; j < rows * 0.8; j++) { // Lozenges
    const [y, half] = [j * step * 1.4, step * 0.7];
    pen.facet(j % 2 ? c : a, [0, y], [w, y + half], [0, y + half * 2], [-w, y + half]);
    pen.facet(b, [0, y + half * 0.7], [w * 0.3, y + half], [0, y + half * 1.3], [-w * 0.3, y + half]);
  } else if (kind === 5) for (let j = 0; j < rows * 1.6; j++) for (let i = 0; i < 3; i++) { // Checks
    if ((i + j) % 2 === 0) pen.flat(j % 4 < 2 ? a : c, -w + (i * w * 2) / 3, j * step * 0.62, (w * 2) / 3, step * 0.62);
  } else if (kind === 6) for (let j = -1; j < rows; j++) pen.stroke(j % 2 ? c : a, step * 0.36, (t) => { // Up and down
    for (let i = 0; i <= 4; i++) t.lineTo(-w * 1.1 + (i / 4) * w * 2.2, j * step + (i % 2 ? step * 0.55 : 0) + step * 0.3);
  });
  else if (kind === 7) for (let j = 0; j < rows * 0.8; j++) for (const x of j % 2 ? [-0.55] : [0.5]) { // Flowers
    for (let k = 0; k < 5; k++) pen.disc(a, ...polar(w * 0.3, k * 1.257 + j, x * w, j * step * 1.1 + 0.1), w * 0.22);
    pen.disc(c, x * w, j * step * 1.1 + 0.1, w * 0.17);
  } else if (kind === 8) { // A wide band and two narrow ones
    for (let j = 0; j < rows * 0.6; j++) {
      const y = j * step * 1.8;
      pen.flat(a, -w, y, w * 2, step * 0.8);
      for (const dy of [1.02, 1.3]) pen.flat(c, -w, y + step * dy, w * 2, step * 0.13);
    }
  } else for (let i = 0; i < 5; i++) if (i % 2 === 0) pen.stroke(i === 2 ? c : a, w * 0.24, (t) => { // Waves
    for (let k = 0; k <= h / 0.08; k++) t.lineTo(-w * 0.86 + i * w * 0.43 + Math.sin(k * 0.62) * w * 0.17, k * 0.08);
  });
}

/** One trouser leg from the hip down to the shoe */
function trouser(pen: Pen, street: Street, from: Dot, foot: Dot, wide: number, flare: number, kind: number, colors: readonly string[]) {
  const [dx, dy] = [foot[0] - from[0], foot[1] - from[1]];
  const long = Math.hypot(dx, dy);
  pen.at(from[0], from[1], 1, (p) => {
    const cut = long - 0.05;
    const outline = (c: Ctx) => {
      c.moveTo(-wide, 0);
      c.bezierCurveTo(-wide * 0.9, cut * 0.5, -flare * 0.8, cut * 0.8, -flare, cut);
      c.quadraticCurveTo(0, cut + 0.04, flare, cut);
      c.bezierCurveTo(flare * 0.8, cut * 0.8, wide * 0.9, cut * 0.5, wide, 0);
      c.closePath();
    };
    p.form(colors[1], outline);
    p.clip(outline, () => {
      weave(p, Math.max(wide, flare), long, kind, colors, street.stripes);
      p.flat(withAlpha(street.look.ink, 0.14), wide * 0.45, 0, flare, long);
    });
  }, Math.atan2(dy, dx) - Math.PI / 2);
}

function shoe(pen: Pen, { look, gold, cream }: Street, x: number, y: number, size: number, kind: number, color: string) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.13, 0);
      c.lineTo(-0.14, -0.2);
      c.lineTo(0.06, -0.2);
      c.quadraticCurveTo(0.12, -0.13, 0.26, kind === 1 ? -0.16 : -0.12);
      if (kind === 1) c.bezierCurveTo(0.36, -0.14, 0.42, -0.24, 0.36, -0.28);
      c.bezierCurveTo(kind === 1 ? 0.52 : 0.38, kind === 1 ? -0.24 : -0.08, 0.4, 0, 0.3, 0);
      c.closePath();
    });
    p.flat(deep(look, color, 0.5), -0.13, -0.035, 0.46, 0.035, 0.01);
    if (kind === 0) p.box(gold, 0.02, -0.17, 0.11, 0.09, 0.02);
    else if (kind === 1) p.ball(cream, 0.36, -0.28, 0.05);
    else if (kind === 2) for (const k of [0, 1]) p.line(cream, 0.026, [0.03 + k * 0.06, -0.18 + k * 0.03], [0.1 + k * 0.05, -0.12 + k * 0.01]);
  }, 0, false, 0.03);
}

// ── People from the hips up. The hip is 0, 0 and the head is at about -0.46. ─────────

interface Bust {
  hands: readonly [Dot, Dot];
  arms?: readonly [number, number];
  lean?: number;
  nod?: number;
  face?: -1 | 0 | 1;
  mood?: Mood;
  back?: (pen: Pen) => void;
  chest?: (pen: Pen) => void;
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

function drawBust(pen: Pen, wear: Wear, { hands, arms = [1, 1], lean = 0.03, nod = 0, face = 1, mood = 'smile', back, chest, head, held }: Bust) {
  const { look } = pen;
  const { skin, top, trim, build, cloth, sleeve } = wear;
  const front = face === 0;
  back?.(pen);
  const arm = (i: 0 | 1) => {
    const start: Dot = [lean * 0.85 + (front ? (i ? 0.075 : -0.075) : i ? -0.02 : 0.03), -0.28];
    const joint = elbow(start, hands[i], 0.17, 0.165, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.18);
    pen.limb(skin, [start, joint, hands[i]], [0.036, 0.03, 0.024]);
    pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], 0.8)] : [start, between(start, joint, 0.8)], [0.048, 0.042, 0.038]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.033);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, thing);
  };
  arm(0);
  pen.limb(skin, [[lean, -0.3], [lean * 1.2, -0.38]], [0.034, 0.032]);
  const w = (front ? 1 : 0.9) * build;
  const body: Dot[] = [[lean - 0.05, -0.335], [lean * 0.9 - 0.092 * w, -0.29], [lean * 0.5 - 0.078 * w, -0.16], [-0.1 * w, 0.02], [0, 0.05], [0.1 * w, 0.02], [lean * 0.5 + 0.08 * w, -0.16], [lean * 0.9 + 0.092 * w, -0.29], [lean + 0.05, -0.335], [lean, -0.31]];
  pen.blob(top, body);
  if (pen.pixel > 50 && cloth > 0) pen.clip((c) => traceSmooth(c, body), () => {
    if (cloth === 1) for (const y of [-0.27, -0.19, -0.11, -0.03]) pen.line(trim, 0.03, [-0.2, y], [0.2, y]);
    else if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, -0.08 + (i % 3) * 0.075 + (Math.floor(i / 3) % 2) * 0.035, -0.29 + Math.floor(i / 3) * 0.07, 0.015);
    else if (cloth === 3) pen.flat(trim, lean * 0.5 - 0.03, -0.4, 0.06, 0.5);
    else for (const y of [-0.22, -0.1]) for (const x of [-0.07, 0.0, 0.07]) pen.facet(trim, [x, y - 0.05], [x + 0.028, y], [x, y + 0.05], [x - 0.028, y]);
  });
  chest?.(pen);
  const size = wear.child ? 0.125 : 0.11;
  pen.at(lean * 1.25 + Math.sin(nod) * size, -0.36 - size * 0.95, size, (h) => {
    drawHead(h, wear, face, mood);
    head?.(h);
  }, nod, false, 0.13);
  arm(1);
}

// ── Who is in the parade ─────────

interface Turn {
  street: Street;
  /** Colours of one's own trousers: figure, ground and second figure */
  colors: readonly string[];
  wear: (k: number, more?: Partial<Wear>) => Wear;
  /** From the hip down to the street, in the pen's units */
  down: number;
  own: readonly number[];
}

interface Walker {
  wide?: number;
  /** A long dress and not trousers */
  dress?: boolean;
  draw: (pen: Pen, turn: Turn) => void;
}

const FLAT = { cloth: 0 } as const;

const WALKERS: readonly Walker[] = [
  { // Lady with a parasol
    dress: true,
    draw: (pen, { street, colors, wear }) => {
      const { gold, cream, wood } = street;
      drawBust(pen, { ...wear(0, { hat: 'none', style: 2 }), top: colors[0], trim: colors[2], sleeve: 0.95 }, {
        hands: [[0.24, -0.08], [0.1, -0.2]], mood: 'shut', nod: -0.08,
        back: (p) => {
          p.line(wood, 0.024, [0.12, -0.16], [-0.26, -0.7]);
          p.at(-0.26, -0.7, 1, (q) => {
            const dome = (c: Ctx) => {
              c.moveTo(-0.38, 0.1);
              c.bezierCurveTo(-0.3, -0.2, 0.3, -0.2, 0.38, 0.1);
              for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.317 - i * 0.127, 0.04, 0.253 - i * 0.127, 0.1);
              c.closePath();
            };
            q.form(colors[1], dome);
            q.clip(dome, () => {
              for (const s of [-0.38, -0.127, 0.127]) q.facet(colors[0], [0, -0.16], [s, 0.14], [s + 0.127, 0.14]);
            });
            q.ball(gold, 0, -0.14, 0.024);
          }, -0.5);
        },
        head: (h) => { for (const [x, y] of [[-0.7, -0.9], [-0.3, -1.15], [0.12, -1.18]]) h.ball(cream, x, y, 0.24); },
      });
    },
  },
  { // The waiter brings the soup
    draw: (pen, { street, wear }) => {
      const { look, cream, metal, red, gold } = street;
      drawBust(pen, { ...wear(0, { hat: 'none', style: 0, ...FLAT }), top: cream }, {
        hands: [[0.2, -0.1], [0.27, -0.44]], arms: [1, 1], mood: 'shut', nod: -0.1,
        chest: (p) => {
          p.poly(look.ink, [[-0.07, -0.3], [0.0, -0.2], [0.09, -0.31], [0.1, 0.04], [-0.1, 0.04]]);
          for (const s of [-1, 1]) p.poly(red, [[0.045, -0.31], [0.045 + s * 0.05, -0.34], [0.045 + s * 0.05, -0.28]], 0.012);
        },
        held: [(p) => p.poly(cream, [[-0.05, -0.02], [0.05, -0.02], [0.06, 0.18], [-0.04, 0.16]]), (p) => {
          p.ball(metal, 0.02, -0.04, 0.22, 0.03);
          p.form(red, (c) => {
            c.moveTo(-0.13, -0.19);
            c.bezierCurveTo(-0.12, -0.02, 0.16, -0.02, 0.17, -0.19);
            c.closePath();
          });
          p.ball(gold, 0.02, -0.19, 0.15, 0.025);
          p.limb(gold, [[0.18, -0.17], [0.23, -0.09], [0.25, -0.02]], [0.012, 0.014, 0.02], 0.01);
          for (const x of [-0.04, 0.07]) p.curve(withAlpha(look.pale, 0.9), 0.022, [[x, -0.25], [x + 0.03, -0.31], [x, -0.36], [x + 0.03, -0.42]]);
        }],
      });
    },
  },
  { // Juggler
    draw: (pen, { street, wear }) => {
      drawBust(pen, wear(0, { hat: 'band' }), { hands: [[-0.24, -0.26], [0.26, -0.28]], arms: [1, -1], face: 0, mood: 'laugh', lean: 0 });
      for (let i = 0; i < 6; i++) pen.ball(nth(street.brights, i), ...polar(0.38, Math.PI * (1.1 + i * 0.16), 0, -0.42), 0.05);
    },
  },
  { // Trumpet
    draw: (pen, { street, wear }) => {
      const { gold, look, red } = street;
      drawBust(pen, wear(0, { hat: 'cap' }), {
        hands: [[0.26, -0.42], [0.2, -0.4]], mood: 'puff', nod: -0.12, lean: 0,
        held: [null, (p) => {
          p.limb(gold, [[-0.07, -0.02], [0.24, -0.07]], [0.018, 0.018]);
          p.stroke(deep(look, gold, 0.6), 0.05, (c) => c.ellipse(0.06, 0.01, 0.075, 0.045, -0.15, 0, TAU));
          p.stroke(gold, 0.028, (c) => c.ellipse(0.06, 0.01, 0.075, 0.045, -0.15, 0, TAU));
          p.poly(gold, [[0.22, -0.09], [0.36, -0.2], [0.4, 0.04], [0.22, -0.045]]);
          p.poly(red, [[0.1, 0.02], [0.22, 0.0], [0.23, 0.16], [0.17, 0.12], [0.12, 0.17]], 0.014);
          p.ball(look.ink, 0.0, -0.05, 0.02);
        }],
      });
    },
  },
  { // Drum
    draw: (pen, { street, wear }) => {
      const { cream, red, gold, wood } = street;
      drawBust(pen, wear(0, { hat: 'helmet' }), {
        hands: [[0.32, -0.26], [0.16, -0.2]], mood: 'open', lean: -0.02,
        chest: (p) => {
          p.line(gold, 0.03, [-0.06, -0.3], [0.12, -0.08]);
          p.box(red, 0.02, -0.12, 0.32, 0.22, 0.01);
          for (let i = 0; i < 4; i++) p.line(cream, 0.018, [0.02 + i * 0.08, -0.09], [0.06 + i * 0.08, 0.07], [0.1 + i * 0.08, -0.09]);
          p.ball(cream, 0.18, -0.12, 0.16, 0.034);
          for (const y of [-0.095, 0.095]) p.line(gold, 0.026, [0.02, y], [0.34, y]);
        },
        held: [(p) => p.limb(wood, [[0, 0], [-0.05, 0.12]], [0.012, 0.02], 0.014), (p) => p.limb(wood, [[0, 0], [0.04, -0.14]], [0.012, 0.02], 0.014)],
      });
    },
  },
  { // The baker balances the bread
    draw: (pen, { street, wear }) => {
      const { gold, wood, cream, look } = street;
      const crust = lerpColor(gold, wood, 0.4);
      drawBust(pen, { ...wear(0, { hat: 'baker', ...FLAT }), hatColor: cream }, {
        hands: [[0.3, -0.24], [0.22, -0.2]], mood: 'open', nod: 0.05,
        chest: (p) => p.box(cream, -0.03, -0.24, 0.13, 0.28, 0.02),
        held: [(p) => {
          p.box(wood, -0.14, 0.0, 0.32, 0.035, 0.01);
          for (const [x, y] of [[-0.06, -0.05], [0.1, -0.05], [0.02, -0.13], [0.03, -0.22]]) {
            p.ball(crust, x, y, 0.085, 0.05);
            for (const dx of [-0.03, 0.02]) p.line(light(look, crust, 0.5), 0.014, [x + dx, y - 0.03], [x + dx + 0.02, y]);
          }
          p.stroke(deep(look, crust, 0.5), 0.05, (c) => { c.arc(0, -0.33, 0.045, 0, TAU); c.moveTo(0.12, -0.33); c.arc(0.075, -0.33, 0.045, 0, TAU); });
          p.stroke(crust, 0.028, (c) => { c.arc(0, -0.33, 0.045, 0, TAU); c.moveTo(0.12, -0.33); c.arc(0.075, -0.33, 0.045, 0, TAU); });
        }, null],
      });
    },
  },
  { // Walks in his sleep
    draw: (pen, { street, wear }) => {
      const { gold, cream, metal } = street;
      drawBust(pen, { ...wear(0, { hat: 'bobble', cloth: 1, sleeve: 0.95 }) }, {
        hands: [[0.34, -0.3], [0.33, -0.25]], mood: 'sleep', nod: 0.12,
        held: [(p) => {
          p.disc(withAlpha(gold, 0.35), 0.03, -0.17, 0.14);
          p.ball(metal, 0.02, 0.0, 0.08, 0.02);
          p.box(cream, 0.0, -0.12, 0.045, 0.12, 0.01);
          p.blob(gold, [[0.022, -0.22], [0.046, -0.16], [0.022, -0.12], [-0.002, -0.16]], 0.012);
        }, null],
      });
    },
  },
  { // Knits the next pair of trousers
    draw: (pen, { street, wear, colors }) => {
      const { metal, look } = street;
      drawBust(pen, { ...wear(0, { style: 2, hat: 'none' }), hair: lerpColor(look.ink, look.pale, 0.78) }, {
        hands: [[0.25, -0.2], [0.2, -0.17]], mood: 'smile', nod: 0.14,
        head: (h) => {
          for (const x of [0.26, 0.74]) h.ball(withAlpha(look.pale, 0.55), x, 0, 0.2, undefined, 0, 0.07);
        },
        back: (p) => {
          p.at(0.24, -0.16, 1, (q) => {
            const piece = (c: Ctx) => {
              c.moveTo(-0.07, 0);
              c.lineTo(0.07, 0);
              c.bezierCurveTo(0.05, 0.3, 0.12, 0.6, 0.08, 0.95);
              c.lineTo(-0.06, 0.93);
              c.bezierCurveTo(-0.02, 0.6, -0.1, 0.3, -0.07, 0);
            };
            q.form(colors[2], piece);
            q.clip(piece, () => { for (let i = 0; i < 9; i++) q.flat(i % 2 ? colors[0] : colors[1], -0.2, i * 0.11, 0.4, 0.055); });
          });
        },
        held: [(p) => p.line(metal, 0.02, [-0.1, 0.05], [0.12, -0.12]), (p) => p.line(metal, 0.02, [-0.06, -0.12], [0.14, 0.05])],
      });
    },
  },
  { // Greets the neighbours on their balcony
    wide: 1.24,
    draw: (pen, { street, wear, colors }) => {
      const { look, cream, green, red, gold } = street;
      pen.at(0.72, 0.02, 1, (p) => {
        p.box(deep(look, cream, 0.3), -0.18, -0.68, 0.5, 0.72, [0.25, 0.25, 0, 0]);
        p.flat(look.ink, -0.12, -0.62, 0.38, 0.62, [0.18, 0.18, 0, 0]);
        drawBust(p, wear(3, { hat: 'none' }), { hands: [[-0.34, -0.26], [-0.1, -0.02]], arms: [-1, -1], face: -1, mood: 'laugh', lean: -0.05 });
        p.at(0.2, -0.02, 0.9, (q) => drawBust(q, { ...wear(4, { hat: 'none' }), child: true }, { hands: [[-0.12, -0.36], [0.1, -0.1]], face: -1, mood: 'smile', lean: 0 }));
        p.box(cream, -0.26, 0.0, 0.68, 0.06, 0.01);
        p.box(cream, -0.3, 0.28, 0.76, 0.07, 0.01);
        for (let i = 0; i < 7; i++) p.line(cream, 0.034, [-0.22 + i * 0.1, 0.04], [-0.22 + i * 0.1, 0.3]);
        for (let i = 0; i < 4; i++) {
          p.ball(green, -0.16 + i * 0.16, 0.32, 0.09, 0.05);
          p.disc(i % 2 ? red : gold, -0.18 + i * 0.16, 0.29, 0.03);
        }
      });
      drawBust(pen, { ...wear(0, { hat: 'none' }), trim: colors[2] }, {
        hands: [[0.38, -0.24], [-0.02, -0.52]], arms: [1, -1], mood: 'laugh', lean: 0.05,
        held: [null, (p) => {
          p.box(look.ink, -0.1, -0.16, 0.18, 0.17, [0.02, 0.02, 0, 0]);
          p.box(look.ink, -0.17, -0.01, 0.32, 0.035, 0.015);
          p.flat(red, -0.1, -0.05, 0.18, 0.04);
        }],
      });
    },
  },
  { // Father, and the child sees most
    draw: (pen, { street, wear }) => {
      const child = { ...wear(2, { hat: 'none' }), child: true };
      const { red, look } = street;
      drawBust(pen, wear(0, { hat: 'none', style: 6 }), {
        hands: [[0.12, -0.2], [0.03, -0.2]], mood: 'laugh',
        back: (p) => {
          p.line(look.ink, 0.012, [0.26, -0.86], [0.34, -1.12]);
          p.ball(red, 0.36, -1.22, 0.09, 0.11);
          p.poly(red, [[0.33, -1.09], [0.38, -1.09], [0.35, -1.12]], 0.01);
          p.at(-0.1, -0.48, 0.86, (q) => {
            q.limb(child.low, [[0.0, 0.0], [0.12, 0.08], [0.13, 0.24]], [0.055, 0.045, 0.035]);
            drawBust(q, child, { hands: [[0.35, -0.42], [0.16, 0.02]], mood: 'open' });
          });
        },
      });
      pen.limb(child.low, [[-0.12, -0.44], [-0.02, -0.34], [-0.02, -0.18]], [0.05, 0.04, 0.032]);
      pen.ball(child.shoe, 0.01, -0.155, 0.05, 0.03);
    },
  },
  { // Lifts his hat, and there is a rabbit
    draw: (pen, { street, wear }) => {
      const { look, plum, gold, cream, pink } = street;
      drawBust(pen, { ...wear(0, { hat: 'none', style: 0, cloth: 3 }) }, {
        hands: [[0.24, -0.16], [0.2, -0.62]], arms: [1, 1], mood: 'smile', nod: -0.05,
        head: (h) => {
          for (const s of [0.05, 0.4]) {
            h.limb(cream, [[s - 0.2, -1.5], [s - 0.28, -2.3]], [0.16, 0.12]);
            h.line(pink, 0.1, [s - 0.21, -1.6], [s - 0.26, -2.15]);
          }
          h.ball(cream, 0.02, -1.32, 0.5, 0.42);
          h.disc(look.ink, 0.22, -1.42, 0.07);
          h.disc(pink, 0.48, -1.28, 0.08, 0.06);
        },
        held: [null, (p) => p.at(0.06, -0.06, 1, (q) => {
          q.box(plum, -0.11, -0.2, 0.22, 0.2, [0.02, 0.02, 0, 0]);
          q.box(plum, -0.19, -0.01, 0.38, 0.04, 0.015);
          q.flat(gold, -0.11, -0.06, 0.22, 0.045);
        }, 0.7)],
      });
    },
  },
  { // Reads the map and not the street
    draw: (pen, { street, wear }) => {
      const { cream, green, blue, red, gold } = street;
      drawBust(pen, wear(0, { hat: 'straw' }), { hands: [[0.36, -0.3], [0.12, -0.18]], mood: 'puff', nod: 0.2 });
      pen.at(0.24, -0.26, 1, (p) => {
        p.poly(cream, [[-0.17, -0.12], [-0.06, -0.15], [0.06, -0.12], [0.17, -0.15], [0.17, 0.12], [0.06, 0.15], [-0.06, 0.12], [-0.17, 0.15]]);
        p.facet(green, [-0.17, -0.02], [-0.06, 0.02], [-0.06, 0.12], [-0.17, 0.15]);
        p.facet(blue, [0.06, -0.12], [0.17, -0.15], [0.17, 0.02], [0.06, -0.02]);
        p.curve(red, 0.02, [[-0.14, -0.06], [-0.04, -0.04], [0.03, 0.05], [0.13, 0.06]]);
        p.disc(gold, 0.13, 0.06, 0.026);
      }, -0.12);
      const skin = wear(0).skin;
      pen.ball(skin, 0.12, -0.17, 0.034);
    },
  },
  { // Fishes for the small dog with a sausage
    draw: (pen, { street, wear, down }) => {
      const { wood, look, red } = street;
      const tip: Dot = [0.52, -0.52];
      const low = down - 0.42;
      pen.line(look.ink, 0.012, tip, [tip[0], low]);
      for (const [x, y, a] of [[0.0, 0.06, 0.5], [0.1, 0.13, 0.2]]) pen.ball(red, tip[0] + x, low + y, 0.075, 0.036, a);
      drawBust(pen, wear(0, { hat: 'straw' }), {
        hands: [[0.26, -0.24], [0.17, -0.18]], mood: 'laugh', nod: 0.16,
        held: [null, (p) => p.limb(wood, [[-0.08, 0.08], [0.35, -0.34]], [0.018, 0.008], 0.016)],
      });
    },
  },
  { // A dog in four long socks
    wide: 1.05,
    draw: (pen, { street, own }) => {
      const { look, red, gold, pink } = street;
      const coat = own[1] < 0.5 ? lerpColor(gold, look.pale, 0.35) : lerpColor(street.wood, look.pale, 0.3);
      const ear = deep(look, coat, 0.4);
      pen.at(0, -0.06, 1, (p) => {
        p.limb(coat, [[-0.3, -0.06], [-0.42, -0.2], [-0.38, -0.34]], [0.045, 0.035, 0.015]);
        p.blob(coat, [[-0.34, -0.14], [-0.1, -0.2], [0.16, -0.2], [0.34, -0.16], [0.36, 0.06], [0.1, 0.1], [-0.2, 0.08], [-0.36, 0.08]]);
        p.limb(coat, [[0.28, -0.08], [0.4, -0.3]], [0.11, 0.09]);
        p.blob(coat, [[0.3, -0.44], [0.46, -0.52], [0.58, -0.42], [0.74, -0.36], [0.74, -0.26], [0.54, -0.24], [0.36, -0.24]]);
        p.blob(ear, [[0.36, -0.48], [0.44, -0.44], [0.4, -0.2], [0.3, -0.14], [0.24, -0.3]]);
        p.ball(look.ink, 0.74, -0.34, 0.036, 0.03);
        p.disc(look.ink, 0.54, -0.4, 0.024, 0.032);
        p.limb(pink, [[0.62, -0.24], [0.63, -0.16]], [0.028, 0.024], 0.014);
        p.line(red, 0.06, [0.28, -0.22], [0.44, -0.16]);
        p.ball(gold, 0.42, -0.13, 0.034);
      });
    },
  },
  { // A heron. Nobody has noticed.
    wide: 0.66,
    draw: (pen, { street, down }) => {
      const { look, blue, gold, cream } = street;
      const grey = lerpColor(lerpColor(look.ink, look.pale, 0.62), blue, 0.35);
      for (const [x, foot] of [[-0.03, -0.06], [0.05, 0.12]]) {
        pen.line(deep(look, gold, 0.6), 0.06, [x, 0], [(x + foot) / 2 - 0.05, down * 0.5], [foot, down - 0.02]);
        pen.line(gold, 0.034, [x, 0], [(x + foot) / 2 - 0.05, down * 0.5], [foot, down - 0.02]);
        for (const dx of [-0.08, 0.04, 0.12]) pen.line(gold, 0.03, [foot, down - 0.03], [foot + dx, down]);
      }
      pen.limb(cream, [[0.14, -0.14], [0.24, -0.34], [0.08, -0.54], [0.14, -0.78]], [0.07, 0.045, 0.04, 0.04]);
      pen.blob(grey, [[-0.36, 0.08], [-0.2, -0.14], [0.08, -0.24], [0.24, -0.12], [0.12, 0.04], [-0.1, 0.08]]);
      for (const k of [0, 1, 2]) pen.line(deep(look, grey, 0.4), 0.02, [0.06 - k * 0.07, -0.1 + k * 0.02], [-0.16 - k * 0.06, 0.04]);
      pen.poly(gold, [[0.2, -0.84], [0.56, -0.76], [0.2, -0.75]]);
      pen.ball(cream, 0.15, -0.82, 0.085, 0.07);
      pen.limb(look.ink, [[0.16, -0.88], [0.02, -0.86], [-0.1, -0.78]], [0.028, 0.024, 0.008], 0);
      pen.disc(look.ink, 0.19, -0.82, 0.016);
    },
  },
];

const NEIGHBOURS = WALKERS.findIndex((walker) => walker.wide === 1.24);
const HERON = WALKERS.length - 1;
const DOG = WALKERS.length - 2;

// ── Down in the street ─────────

function smallDog(pen: Pen, { look, red, pink }: Street, coat: string, own: number) {
  const ear = deep(look, coat, 0.42);
  pen.limb(coat, [[-0.2, -0.08], [-0.34, -0.14], [-0.38, -0.28]], [0.04, 0.035, 0.012]);
  pen.blob(coat, [[-0.24, 0], [-0.26, -0.18], [-0.08, -0.32], [0.08, -0.42], [0.18, -0.34], [0.16, -0.12], [0.18, 0]]);
  pen.limb(coat, [[0.12, -0.22], [0.14, -0.02]], [0.05, 0.036]);
  pen.at(0.08, -0.46, 1, (p) => { // It looks up
    p.blob(coat, [[-0.14, 0.02], [-0.1, -0.14], [0.06, -0.16], [0.24, -0.16], [0.26, -0.07], [0.1, 0.02], [0.02, 0.1]]);
    p.blob(ear, [[-0.08, -0.12], [-0.02, -0.04], [-0.12, 0.14], [-0.22, 0.12], [-0.18, -0.04]]);
    p.ball(look.ink, 0.25, -0.15, 0.03, 0.026);
    p.disc(look.ink, 0.06, -0.09, 0.018, 0.024);
    if (own > 0.4) p.limb(pink, [[0.14, 0.0], [0.13, 0.07]], [0.024, 0.02], 0.012);
  }, -0.75);
  pen.line(red, 0.045, [-0.02, -0.34], [0.15, -0.34]);
}

function pigeon(pen: Pen, { look, green, red, gold }: Street) {
  const grey = lerpColor(look.ink, look.pale, 0.6);
  for (const x of [-0.02, 0.05]) pen.line(red, 0.018, [x, -0.06], [x, 0]);
  pen.blob(grey, [[-0.24, -0.1], [-0.06, -0.18], [0.08, -0.22], [0.12, -0.1], [0.02, -0.04]]);
  pen.ball(green, 0.1, -0.22, 0.045, 0.05);
  pen.ball(grey, 0.12, -0.27, 0.045);
  pen.poly(gold, [[0.155, -0.28], [0.21, -0.26], [0.155, -0.25]], 0.01);
  pen.disc(look.ink, 0.13, -0.28, 0.011);
}

/** One floor of a house front: windows with shutters */
function front(pen: Pen, street: Street, w: number, h: number, wall: string, k: number) {
  const { look } = street;
  const line = deep(look, wall, 0.2);
  pen.flat(wall, 0, -h, w, h);
  pen.line(line, 0.03, [0, -h], [0, 0]);
  const glass = look.night ? toned(look, street.gold, 0.42) : lerpColor(wall, street.blue, 0.3);
  const shutter = lerpColor(nth([street.green, street.red, street.blue, street.plum], k), wall, 0.55);
  for (let j = 0; j < 4; j++) {
    const y = -0.5 - j * 1.02;
    pen.flat(line, 0, y + 0.1, w, 0.035);
    for (const x of w > 1.5 ? [0.27, 0.73] : [0.5]) {
      pen.flat(line, x * w - 0.17, y - 0.72, 0.34, 0.6, j === 3 ? [0.17, 0.17, 0, 0] : 0.02);
      pen.flat(glass, x * w - 0.14, y - 0.69, 0.28, 0.54, j === 3 ? [0.14, 0.14, 0, 0] : 0);
      pen.line(line, 0.022, [x * w, y - 0.69], [x * w, y - 0.15]);
      pen.line(line, 0.022, [x * w - 0.14, y - 0.45], [x * w + 0.14, y - 0.45]);
      for (const s of [-1, 1]) {
        pen.flat(shutter, x * w + s * 0.25 - 0.075, y - 0.71, 0.15, 0.58, 0.01);
        for (let i = 0; i < 4; i++) pen.line(line, 0.012, [x * w + s * 0.25 - 0.05, y - 0.62 + i * 0.13], [x * w + s * 0.25 + 0.05, y - 0.62 + i * 0.13]);
      }
    }
  }
}

const DOWN = 4.36;

/** People are drawn larger than the street, so that their faces can be seen */
const BODY = 1.34;

/** How far down each one's legs reach, so that neighbours never have their heads at the same height */
const LEVELS = [1, 0.16, 0.66, 0.92, 0, 0.5, 0.8, 0.26] as const;

// scheme-mode: semantic
export const stiltWalkerParade: PatternGenerator = {
  name: 'stilt-walker-parade',
  displayName: 'Stilt Walker Parade',
  description:
    'A parade on very long stilts, with striped trousers down to the street: a waiter with soup, ladies with parasols, a dog on four stilts and herons nobody has noticed. Neighbours shake hands from their balconies.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stiltHeight = getParam(options, paramDefs, 'stiltHeight');
    const stripes = getParam(options, paramDefs, 'stripes');
    const parade = getParam(options, paramDefs, 'parade');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.236, 44);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const slotAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const houseAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const street: Street = {
      look,
      red: at(6, 0.5),
      gold: at(46, 0.76),
      green: at(145, 0.46),
      blue: at(208, 0.46),
      pink: at(345, 0.7),
      plum: at(285, 0.42),
      cream: night ? lerpColor(pale, ink, 0.08) : pale,
      wood: lerpColor(at(28, 0.5), at(10, 0.42), 0.4),
      metal: lerpColor(ink, pale, 0.7),
      brights: [at(6, 0.5), at(46, 0.76), at(208, 0.44), at(145, 0.46), at(345, 0.68), at(285, 0.42)],
      stripes,
    };
    const { brights, cream } = street;
    const walls = [at(46, 0.8), at(345, 0.76), at(208, 0.7), at(20, 0.72), at(145, 0.7)].map((color) => (night ? toned(look, lerpColor(bg, color, 0.45), 0.17) : lerpColor(lerpColor(bg, pale, 0.4), color, single ? 0.14 : 0.32)));
    const ground = night ? toned(look, lerpColor(bg, ink, 0.4), 0.12) : lerpColor(lerpColor(ink, pale, 0.66), at(30, 0.6), single ? 0 : 0.3);
    const water = night ? toned(look, street.blue, 0.4) : lerpColor(street.blue, pale, 0.5);

    const shuffle = <T,>(list: readonly T[]) => list.map((item) => ({ item, order: deck() })).sort((a, b) => a.order - b.order).map(({ item }) => item);
    // The dog walks next to its people, and there is a second heron further on
    const crowd = shuffle(WALKERS.map((_, i) => i).filter((i) => i !== DOG && i !== HERON));
    const programme = [...crowd.slice(0, 3), HERON, ...crowd.slice(3, 7), DOG, ...crowd.slice(7, 11), HERON, ...crowd.slice(11)];
    const wideOf = (i: number) => (WALKERS[i].wide ?? 0.6) * 1.0;
    const total = programme.reduce((sum, i) => sum + wideOf(i), 0);
    const kinds = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const drop = 1.8 + (scene[0] - 0.5) * 0.1;
    for (let row = Math.floor((-halfY - drop) / DOWN); (row - 1) * DOWN + drop < halfY + 0.4; row++) {
      const y = row * DOWN + drop;
      const mirror = wrapIndex(row, 2) === 1;
      // Houses
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX - 0.1, y - DOWN + 0.32, halfX * 2 + 0.2, DOWN);
      ctx.clip();
      const block = 7.4;
      const houseShift = (scene[1] + row * 0.41) * 2;
      for (let b = Math.floor((-halfX - houseShift) / block) - 1; b * block + houseShift < halfX; b++) {
        let x = b * block + houseShift;
        for (const [i, w] of [2.1, 1.3, 2.2, 1.8].entries()) {
          const own = rolls(houseAt(row, b, i), 3);
          if (x < halfX + 0.1 && x + w > -halfX - 0.1) pen.at(x, y - 0.1 - own[0] * 0.12, 1, (p) => front(p, street, w, DOWN, nth(walls, b * 4 + i + row * 2 + scene[2] * 5), Math.floor(own[1] * 4)));
          x += w;
        }
      }
      ctx.restore();
      // Pennants from house to house
      for (let i = Math.floor((-halfX - 0.4) / 0.2) - 1; i * 0.2 < halfX + 0.4; i++) {
        const sag = (x: number) => y - DOWN + 0.62 + Math.abs(Math.sin((x + houseShift) * 0.9)) * 0.3;
        const x = i * 0.2;
        pen.line(ink, 0.014, [x, sag(x)], [x + 0.2, sag(x + 0.2)]);
        pen.poly(nth(brights, i), [[x + 0.02, sag(x + 0.02)], [x + 0.18, sag(x + 0.18)], [x + 0.1, sag(x + 0.1) + 0.17]], 0.014);
      }
      // Paving and puddles
      pen.flat(ground, -halfX - 0.1, y - 0.16, halfX * 2 + 0.2, 0.52);
      pen.line(deep(look, ground, 0.4), 0.024, [-halfX - 0.1, y - 0.16], [halfX + 0.1, y - 0.16]);
      for (let j = 0; j < 4; j++) for (let i = Math.floor((-halfX - 0.3) / 0.26) - 1; i * 0.26 < halfX + 0.3; i++) {
        const own = rolls(stoneAt(row, i, j), 2);
        pen.flat(own[0] < 0.5 ? light(look, ground, 0.16 + own[1] * 0.1) : deep(look, ground, 0.08 + own[1] * 0.08), (i + (j % 2) / 2) * 0.26 + 0.012, y - 0.145 + j * 0.126, 0.236, 0.104, 0.03);
      }

      const start = -(((((row * 0.382 + scene[3]) % 1) + 1) % 1) * total);
      const visit: { x: number; key: number; who: number; level: number; own: number[] }[] = [];
      for (let lap = Math.floor((-halfX - 2 - start) / total); start + lap * total < halfX + 2; lap++) {
        let x = start + lap * total;
        programme.forEach((who, i) => {
          const middle = x + wideOf(who) / 2;
          x += wideOf(who);
          const key = lap * programme.length + i;
          if (Math.abs(middle) > halfX + 1.3) return;
          const own = rolls(slotAt(row, key), 10);
          visit.push({ x: middle, key, who, level: who === NEIGHBOURS ? 0.98 : who === DOG || nth(programme, i - 1) === NEIGHBOURS || nth(programme, i - 2) === NEIGHBOURS ? 0.04 + own[0] * 0.18 : nth(LEVELS, key + row), own });
        });
      }
      // Puddles show the stripes again
      for (const { x, key, own } of visit) if (own[1] < 0.42) pen.at(mirror ? -x : x, y + 0.16, 1, (p) => {
        const pool = (c: Ctx) => c.ellipse(0, 0, 0.34 + own[2] * 0.16, 0.075 + own[3] * 0.03, 0, 0, TAU);
        p.form(water, pool, 0.018, light(look, water, 0.4));
        p.clip(pool, () => {
          for (let k = 0; k < 4; k++) p.flat(withAlpha(nth(brights, key + (k % 2) * 2), 0.6), -0.2 + k * 0.1, -0.1, 0.05, 0.2);
        });
      });

      // Tall ones walk behind
      visit.sort((a, b) => b.level - a.level || a.x - b.x);
      for (const { x, key, who, level, own } of visit) {
        const walker = WALKERS[who];
        if (who !== HERON && own[4] > parade * 1.3 + 0.1) continue;
        const foot = y + 0.14 - level * 0.16;
        const long = who === HERON ? 1.3 + own[5] * 0.7 : mix(1.22, 2.74, level * 0.94 + own[5] * 0.06) * stiltHeight;
        const base = nth([cream, brights[1], ink, brights[4], cream, brights[2]], key * 5 + row);
        const first = distinct(base, [nth(brights, key * 5 + 1), nth(brights, key * 5 + 2), ...brights, cream], 110);
        const second = distinct(first, [distinct(base, [nth(brights, key * 5 + 3), ...brights, cream], 90), base], 60);
        const colors = [first, base, second];
        const scale = who === HERON ? BODY * 0.8 : BODY;
        const plain = own[6] > stripes * 1.5 + 0.1;
        const kind = nth(kinds, key * 3 + row);
        pen.at(mirror ? -x : x, foot - long, 1, (p) => {
          const phase = own[7] * TAU;
          const stride = 0.1 + Math.abs(Math.cos(phase)) * 0.16;
          const lift = [Math.max(0, Math.sin(phase)) * 0.16, Math.max(0, -Math.sin(phase)) * 0.16];
          const boot = distinct(ground, [nth(brights, key * 5 + 4), ink, cream], 80);
          const leg = (dx: number, tx: number, up: number, far: boolean, wide = 0.1) => {
            const end: Dot = [tx, long - up];
            const hem = [0.13, 0.13, 0.4, 0.2][wrapIndex(key, 4)];
            const tint = far ? colors.map((color) => deep(look, color, 0.16)) : colors;
            p.line(street.wood, 0.05, [between([dx, 0], end, 0.8)[0], mix(0, end[1], 0.8)], [end[0], end[1] - 0.08]);
            shoe(p, street, end[0], end[1], far ? 0.8 : 0.86, wrapIndex(key, 3), far ? deep(look, boot, 0.16) : boot);
            trouser(p, street, [dx, -0.02], [mix(dx, end[0], 1 - hem / long), end[1] - hem], wide, wide * (1.02 + (wrapIndex(key, 3)) * 0.16), plain ? 0 : kind, tint);
          };
          if (who === DOG) {
            for (const [dx, tx, far] of [[0.36, 0.3 + stride * 0.5, true], [-0.3, -0.44 + stride * 0.5, true], [0.28, 0.52 - stride, false], [-0.36, -0.2 - stride, false]] as const) leg(dx, tx, far ? lift[0] * 0.6 : lift[1] * 0.6, far, 0.07);
          } else if (walker.dress) {
            shoe(p, street, 0.12, long, 0.8, 1, boot);
            const gown = (c: Ctx) => {
              c.moveTo(-0.13, -0.02);
              c.bezierCurveTo(-0.2, long * 0.4, -0.3, long * 0.8, -0.4, long - 0.1);
              c.quadraticCurveTo(0, long - 0.02, 0.36, long - 0.1);
              c.bezierCurveTo(0.26, long * 0.8, 0.2, long * 0.4, 0.13, -0.02);
              c.closePath();
            };
            p.form(base, gown);
            p.clip(gown, () => {
              const tiers = 3 + Math.round(stripes * 5);
              for (let k = 0; k < tiers; k++) {
                const [top, low] = [(k / tiers) ** 0.9 * long, ((k + 0.56) / tiers) ** 0.9 * long];
                p.form(k % 2 ? second : first, (c) => {
                  c.moveTo(-0.6, top);
                  c.quadraticCurveTo(0, top + 0.1, 0.6, top);
                  c.lineTo(0.6, low);
                  c.quadraticCurveTo(0, low + 0.1, -0.6, low);
                  c.closePath();
                }, 0);
              }
              for (const s of [-0.5, 0.1, 0.6]) p.line(withAlpha(ink, 0.16), 0.02, [s * 0.1, 0], [s * 0.5, long]);
            });
          } else if (who !== HERON) {
            leg(0.04, stride, lift[0], true);
            leg(-0.04, -stride, lift[1], false);
          }
          p.at(0, 0, scale, (q) => walker.draw(q, {
            street,
            colors,
            own,
            down: long / scale,
            wear: (k, more = {}) => {
              const wear = wearOf(look, wearAt(row, key, k), walls[0], brights);
              return { ...wear, style: wear.style === 6 ? 7 : wear.style, hat: (['none', 'cap', 'top', 'none', 'straw', 'bow'] as const)[wrapIndex(key * 5 + k * 2 + row, 6)], ...more };
            },
          }));
        }, 0, mirror);
      }
      // Small dogs and pigeons in front
      for (const { x, key, who, own } of visit) {
        const px = (mirror ? -1 : 1) * (x + 0.3);
        if (WALKERS[who].wide === undefined && own[8] < parade * 0.36) pen.at(px, y + 0.27, 0.92, (p) => smallDog(p, street, nth([lerpColor(street.wood, pale, 0.25), cream, lerpColor(ink, pale, 0.3), lerpColor(street.gold, pale, 0.3)], key), own[9]), 0, own[9] < 0.5);
        else if (own[8] > 1 - parade * 0.24) for (const [k, dx] of [0, 0.3].entries()) pen.at(px + dx, y + 0.26 - k * 0.07, 0.78, (p) => pigeon(p, street), 0, (own[9] < 0.5) !== (k > 0));
      }
    }
    ctx.restore();
  },
};
