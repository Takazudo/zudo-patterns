import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stepSize', label: 'Step Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'disputes', label: 'Disputes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'thinkers', label: 'Thinkers', min: 0.45, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Thinkers. One unit is the height of a grown-up who stands on y = 0. ─────────

interface Sage {
  skin: string;
  hair: string;
  robe: string;
  wrap: string;
  style: number;
  build: number;
  laurel: boolean;
  child: boolean;
}

interface Tones {
  line: string;
  /** The top of a step, its front and the shadow on it */
  tread: string;
  riser: string;
  shade: string;
  dust: string;
  clay: string;
  leaf: string;
  gold: string;
  leather: string;
  cloths: readonly string[];
}

function sageOf(look: Look, rand: Rand, { cloths, tread }: Tones): Sage {
  const [a, b, c, d, e, f, g, h] = rolls(rand, 8);
  const skin = pick(look.skins, a);
  const start = Math.floor(b * cloths.length);
  const robe = distinct(skin, [...cloths.slice(start), ...cloths, look.ink, look.pale].filter((color) => contrastRatio(color, tread) >= 1.5).concat(look.ink), 80);
  return {
    skin,
    hair: distinct(skin, [c < 0.36 ? lerpColor(look.ink, look.pale, 0.86) : pick(look.hairs, d), ...look.hairs, look.pale, look.ink], 70),
    robe,
    wrap: distinct(robe, [e < 0.34 ? look.pale : cloths[(start + 1 + Math.floor(e * 4)) % cloths.length], ...cloths, look.pale, look.ink], 90),
    style: f < 0.4 ? 6 : Math.floor(g * 8),
    build: 0.92 + h * 0.3,
    laurel: h > 0.6,
    child: false,
  };
}

function sageHead(pen: Pen, sage: Sage, tones: Tones, x: number, y: number, face: -1 | 0 | 1, mood: Mood, nod = 0) {
  pen.at(x, y, sage.child ? 0.118 : 0.108, (head) => {
    drawHead(head, { ...sage, hat: 'none', hatColor: sage.wrap }, face, mood);
    if (sage.laurel) for (let i = 0; i < 7; i++) {
      const angle = Math.PI * (1.08 + i * 0.14);
      head.at(...polar(1.02, angle, 0, -0.16), 1, (leaf) => leaf.ball(tones.leaf, 0, 0, 0.27, 0.12, 0, 0.07), angle + (i < 3 ? -0.9 : i > 3 ? 0.9 : 1.57) + Math.PI / 2);
    }
  }, nod, false, 0.13);
}

function arm(pen: Pen, { skin, robe, build }: Sage, from: Dot, hand: Dot, bend: number, far = false, sleeve = 0.55) {
  const joint = elbow(from, hand, 0.17, 0.165, bend);
  pen.limb(far ? deep(pen.look, skin, 0.14) : skin, [from, joint, hand], [0.036, 0.031, 0.024]);
  pen.limb(far ? deep(pen.look, robe, 0.22) : robe, [from, between(from, joint, sleeve + 0.2)], [0.054 * build, 0.062]);
  pen.ball(far ? deep(pen.look, skin, 0.14) : skin, hand[0], hand[1], 0.033);
}

/** A hand with one finger that means something */
const finger = (pen: Pen, skin: string, [x, y]: Dot, angle: number) => pen.limb(skin, [[x, y], polar(0.075, angle, x, y)], [0.02, 0.013]);
/** The hand again, so that the finger grows out of it */
const palm = (pen: Pen, skin: string, [x, y]: Dot) => pen.disc(skin, x, y, 0.028);

interface Draped {
  neck: Dot;
  hip: Dot;
  knee: Dot;
  hem: Dot;
  hands: readonly [Dot, Dot];
  bends?: readonly [number, number];
  feet: readonly [Dot, Dot];
  mood?: Mood;
  nod?: number;
  face?: -1 | 1;
  /** Fingers that point, with their angle */
  points?: readonly [number | null, number | null];
  held?: (pen: Pen) => void;
}

/** Somebody from the side in a long robe with a second cloth over one shoulder */
function drawDraped(pen: Pen, sage: Sage, tones: Tones, pose: Draped) {
  const { look } = pen;
  const { robe, wrap: cloth, build, skin } = sage;
  const { neck, hip, knee, hem, hands, bends = [1, 1], feet, mood = 'smile', nod = 0, points } = pose;
  const shoulder: Dot = [neck[0], neck[1] + 0.075];
  arm(pen, sage, shoulder, hands[0], bends[0], true);
  if (points?.[0] != null) finger(pen, deep(look, skin, 0.14), hands[0], points[0]);
  const kneels = hip[1] > -0.4;
  if (kneels) pen.limb(skin, [[feet[0][0] + 0.1, -0.05], [feet[0][0] - 0.02, -0.04], [feet[0][0] - 0.05, -0.1]], [0.034, 0.034, 0.024]);
  else for (const [x, y] of feet) {
    pen.limb(skin, [[x - 0.02, y - 0.09], [x - 0.01, y - 0.025]], [0.03, 0.026]);
    pen.limb(skin, [[x - 0.02, y - 0.022], [x + 0.07, y - 0.016]], [0.026, 0.019]);
    pen.line(tones.leather, 0.02, [x - 0.045, y + 0.004], [x + 0.092, y + 0.004]);
    pen.line(tones.leather, 0.014, [x + 0.02, y - 0.044], [x + 0.045, y]);
  }
  const wide = [0.07, 0.112 * build, 0.128 * build, 0.118, 0.125];
  const path = [neck, between(neck, hip, 0.45), hip, knee, hem].map(([x, y], i): Dot => [x, i === 0 ? y + 0.06 : y]);
  // A straight hem with waves shows below the round end of the robe
  if (!kneels) pen.form(robe, (c) => {
    const [x, y] = hem;
    c.moveTo(x - 0.1, y - 0.2);
    c.lineTo(x - 0.15, y + 0.055);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(x - 0.11 + i * 0.075, y + 0.085, x - 0.075 + i * 0.075, y + 0.055);
    c.lineTo(x + 0.1, y - 0.2);
    c.closePath();
  });
  pen.limb(robe, path, kneels ? wide : [...wide.slice(0, 4), 0.1]);
  // Folds: long wedges that open towards the hem
  const dark = deep(look, robe, 0.36);
  const shift = (points: readonly Dot[], by: number) => points.map(([x, y]): Dot => [x + by, y]);
  const lower = [between(hip, knee, 0.25), knee, hem];
  for (const by of [-0.055, 0.02, 0.085]) pen.limb(dark, shift(lower, by * build), [0.004, 0.011, 0.018], 0);
  // The second cloth: around the hip, up over the shoulder and down the back
  const front: Dot = [hip[0] + 0.1 * build, hip[1] - 0.02];
  pen.blob(cloth, [
    [neck[0] - 0.055, neck[1] + 0.03], [neck[0] + 0.06, neck[1] + 0.05], [mix(neck[0], hip[0], 0.5) + 0.03, mix(neck[1], hip[1], 0.5)],
    [front[0] + 0.03, front[1] - 0.03], [front[0] + 0.03, front[1] + 0.06], [mix(hip[0], knee[0], 0.4), mix(hip[1], knee[1], 0.4) + 0.075],
    [hip[0] - 0.13 * build, hip[1] + 0.09], [mix(neck[0], hip[0], 0.6) - 0.125 * build, mix(neck[1], hip[1], 0.6)],
  ]);
  const crease = deep(look, cloth, 0.34);
  pen.limb(crease, [[neck[0] - 0.02, neck[1] + 0.09], [mix(neck[0], hip[0], 0.6) - 0.03, mix(neck[1], hip[1], 0.6)], [front[0] - 0.02, front[1] + 0.02]], [0.004, 0.013, 0.006], 0);
  pen.limb(crease, [[neck[0] - 0.05, neck[1] + 0.13], [mix(neck[0], hip[0], 0.8) - 0.06, mix(neck[1], hip[1], 0.8)], [front[0] - 0.05, front[1] + 0.065]], [0.004, 0.014, 0.006], 0);
  // Head
  const tilt = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]) * 0.5;
  pen.limb(skin, [[neck[0], neck[1] + 0.03], [neck[0] + Math.sin(tilt) * 0.05, neck[1] - 0.04]], [0.036, 0.034]);
  sageHead(pen, sage, tones, neck[0] + Math.sin(tilt) * 0.12 + 0.015, neck[1] - 0.125, pose.face ?? 1, mood, tilt * 0.6 + nod);
  if (pose.held) pose.held(pen);
  arm(pen, sage, shoulder, hands[1], bends[1]);
  if (points?.[1] != null) {
    finger(pen, skin, hands[1], points[1]);
    palm(pen, skin, hands[1]);
  }
}

/** Somebody who sits on the edge of a step and looks at us; the feet stand `drop` lower */
function drawSitter(pen: Pen, sage: Sage, tones: Tones, drop: number, hands: readonly [Dot, Dot], mood: Mood, face: -1 | 0 | 1 = 0, nod = 0, points: readonly [number | null, number | null] = [null, null]) {
  const { look } = pen;
  const { robe, wrap: cloth, skin, build } = sage;
  const k = sage.child ? 0.74 : 1;
  for (const s of [-1, 1]) {
    pen.limb(skin, [[s * 0.1, drop - 0.12], [s * 0.1, drop - 0.03]], [0.034, 0.03]);
    pen.ball(skin, s * 0.115, drop - 0.012, 0.046, 0.026);
    pen.line(tones.leather, 0.022, [s * 0.115 - 0.05, drop + 0.012], [s * 0.115 + 0.05, drop + 0.012]);
  }
  const w = build * k;
  pen.form(robe, (c) => {
    c.moveTo(-0.17 * w, -0.08);
    c.bezierCurveTo(-0.3 * w, -0.06, -0.27 * w, 0.06, -0.24 * w, drop - 0.08);
    c.quadraticCurveTo(-0.16 * w, drop - 0.03, -0.1 * w, drop - 0.08);
    c.quadraticCurveTo(-0.04 * w, drop - 0.03, 0.02 * w, drop - 0.08);
    c.quadraticCurveTo(0.08 * w, drop - 0.03, 0.14 * w, drop - 0.08);
    c.quadraticCurveTo(0.19 * w, drop - 0.03, 0.24 * w, drop - 0.08);
    c.bezierCurveTo(0.27 * w, 0.06, 0.3 * w, -0.06, 0.17 * w, -0.08);
    c.closePath();
  });
  const dark = deep(look, robe, 0.36);
  pen.limb(dark, [[0, -0.02], [0.01, drop - 0.09]], [0.03, 0.05], 0);
  for (const s of [-1, 1]) pen.limb(dark, [[s * 0.13 * w, 0.05], [s * 0.15 * w, drop - 0.09]], [0.004, 0.017], 0);
  const top = -0.44 * k;
  const body: readonly Dot[] = [[-0.05, top - 0.01], [0.05, top - 0.01], [0.135 * w, top + 0.06], [0.14 * w, top + 0.22], [0.19 * w, -0.04], [0, 0], [-0.19 * w, -0.04], [-0.14 * w, top + 0.22], [-0.135 * w, top + 0.06]];
  pen.blob(robe, body);
  // Over one shoulder, across the lap and down over one knee
  pen.form(cloth, (c) => {
    c.moveTo(0.03, top);
    c.quadraticCurveTo(0.12 * w, top + 0.02, 0.145 * w, top + 0.09);
    c.quadraticCurveTo(0.13 * w, -0.16, 0.22 * w, -0.06);
    c.quadraticCurveTo(0.29 * w, 0.02, 0.26 * w, drop * 0.62);
    c.quadraticCurveTo(0.17 * w, drop * 0.72, 0.09 * w, drop * 0.56);
    c.quadraticCurveTo(0.08, 0.06, -0.18 * w, 0.04);
    c.quadraticCurveTo(-0.24 * w, -0.03, -0.17 * w, -0.08);
    c.quadraticCurveTo(-0.02, -0.12, 0.03, top);
  });
  const crease = deep(look, cloth, 0.34);
  pen.limb(crease, [[0.07, top + 0.05], [0.07, -0.16], [-0.1, -0.05]], [0.004, 0.014, 0.005], 0);
  pen.limb(crease, [[0.11 * w, -0.05], [0.18 * w, 0.03], [0.17 * w, drop * 0.55]], [0.004, 0.013, 0.016], 0);
  pen.limb(skin, [[0, top + 0.02], [0, top - 0.05]], [0.036, 0.034]);
  const chin = hands.some(([, y]) => y < top + 0.02 && y > top - 0.1);
  if (!chin) for (const i of [0, 1] as const) arm(pen, sage, [(i ? 1 : -1) * 0.115 * w, top + 0.075], hands[i], i ? -1 : 1);
  sageHead(pen, sage, tones, nod * 0.1, top - 0.13, face, mood, nod);
  if (chin) for (const i of [0, 1] as const) arm(pen, sage, [(i ? 1 : -1) * 0.115 * w, top + 0.075], hands[i], i ? -1 : 1);
  points.forEach((angle, i) => {
    if (angle == null) return;
    finger(pen, skin, hands[i as 0 | 1], angle);
    palm(pen, skin, hands[i as 0 | 1]);
  });
}

// ── Things on the steps ─────────

function drawSnail(pen: Pen, tones: Tones) {
  const { look } = pen;
  const flesh = lerpColor(tones.gold, look.pale, 0.35);
  pen.form(flesh, (c) => {
    c.moveTo(-0.17, 0);
    c.quadraticCurveTo(-0.06, -0.07, 0.07, -0.05);
    c.quadraticCurveTo(0.1, -0.16, 0.16, -0.14);
    c.quadraticCurveTo(0.22, -0.1, 0.17, -0.02);
    c.quadraticCurveTo(0.15, 0.01, -0.17, 0);
  });
  for (const x of [0.03, 0.075]) {
    pen.line(tones.line, 0.016, [0.14, -0.12], [0.12 + x, -0.22]);
    pen.disc(tones.line, 0.12 + x, -0.225, 0.017);
  }
  pen.ball(tones.clay, -0.03, -0.12, 0.105);
  pen.curve(deep(look, tones.clay, 0.6), 0.018, Array.from({ length: 12 }, (_, i): Dot => polar(0.09 - i * 0.0072, i * 0.95, -0.03, -0.12)));
}

function drawJar(pen: Pen, sage: Sage, tones: Tones, peeks: number) {
  const { look } = pen;
  // A huge jar on its side with its mouth to the right
  pen.blob(tones.clay, [[-0.72, -0.3], [-0.6, -0.56], [-0.2, -0.68], [0.18, -0.6], [0.36, -0.5], [0.36, -0.1], [0.18, -0.02], [-0.2, 0.02], [-0.6, -0.06]]);
  const band = deep(look, tones.clay, 0.55);
  pen.clip((c) => c.rect(-0.64, -0.68, 0.98, 0.72), () => {
    for (const [x, w] of [[-0.46, 0.022], [-0.08, 0.022], [0.2, 0.02]]) pen.stroke(band, w, (c) => c.ellipse(x, -0.31, 0.07, 0.35, 0, -Math.PI / 2, Math.PI / 2));
    for (let i = 0; i < 7; i++) {
      const y = -0.57 + i * 0.088;
      pen.facet(band, [-0.36 + Math.cos((i - 3) * 0.42) * 0.03, y - 0.035], [-0.16 + Math.cos((i - 3) * 0.42) * 0.04, y], [-0.36 + Math.cos((i - 3) * 0.42) * 0.03, y + 0.035]);
    }
  });
  pen.ball(lerpColor(tones.clay, look.pale, 0.25), 0.38, -0.3, 0.1, 0.27);
  pen.disc(deep(look, tones.clay, 0.8), 0.39, -0.3, 0.07, 0.22);
  sageHead(pen, sage, tones, 0.4 + peeks * 0.05, -0.29, 1, 'puff');
  // One hand on the rim, and a bowl nobody has filled
  pen.ball(sage.skin, 0.38, -0.12, 0.034);
  pen.form(tones.leather, (c) => c.ellipse(0.62, -0.05, 0.09, 0.055, 0, 0, Math.PI));
}

function drawDog(pen: Pen, fur: string, tones: Tones) {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 90);
  pen.limb(fur, [[-0.2, -0.06], [-0.32, -0.12], [-0.34, -0.22]], [0.028, 0.022, 0.014]);
  pen.blob(fur, [[-0.2, 0], [-0.24, -0.14], [-0.1, -0.3], [0.06, -0.42], [0.14, -0.36], [0.13, -0.14], [0.16, 0]]);
  pen.line(deep(look, fur, 0.4), 0.014, [0.04, 0], [0.05, -0.14]);
  pen.blob(fur, [[0.02, -0.52], [0.13, -0.56], [0.22, -0.47], [0.34, -0.43], [0.33, -0.37], [0.2, -0.35], [0.05, -0.38]]);
  pen.blob(deep(look, fur, 0.45), [[0.03, -0.54], [0.1, -0.52], [0.09, -0.4], [0.03, -0.34], [-0.02, -0.42]]);
  pen.disc(dark, 0.33, -0.42, 0.022);
  pen.disc(dark, 0.19, -0.465, 0.014);
  pen.curve(tones.leather, 0.028, [[0.02, -0.36], [0.09, -0.33], [0.15, -0.35]]);
}

const olives = (pen: Pen, tones: Tones, x: number, y: number) => {
  for (const [dx, dy] of [[-0.05, -0.035], [0.0, -0.06], [0.05, -0.035], [0.02, -0.03]]) pen.ball(tones.leaf, x + dx, y + dy, 0.026, 0.022);
  pen.form(tones.clay, (c) => c.ellipse(x, y - 0.03, 0.11, 0.065, 0, 0, Math.PI));
};

/** A line drawn into the dust with a stick */
const inDust = (pen: Pen, tones: Tones, trace: (ctx: Ctx) => void, width = 0.022) => {
  pen.stroke(tones.dust, width, trace);
};

function drawColumn(pen: Pen, tones: Tones, high: number, kind: number) {
  const { look } = pen;
  const stone = lerpColor(tones.tread, look.pale, look.night ? 0.24 : 0.5);
  const dark = deep(look, tones.riser, look.night ? 0.3 : 0.16);
  pen.form(withAlpha(tones.line, 0.2), (c) => c.ellipse(0.14, 0.03, 0.4, 0.07, 0, 0, TAU), 0);
  pen.box(tones.riser, -0.28, -0.08, 0.56, 0.12, 0.01);
  pen.box(stone, -0.24, -0.15, 0.48, 0.08, 0.04);
  const [low, top] = [0.19, 0.155];
  const end = -high;
  const shaft: readonly Dot[] = kind === 1 ? [[-low, -0.15], [-top, end], [-0.06, end - 0.1], [0.02, end + 0.02], [0.1, end - 0.06], [top, end + 0.08], [low, -0.15]] : [[-low, -0.15], [-top, end], [top, end], [low, -0.15]];
  pen.poly(stone, shaft);
  for (let i = -2; i <= 2; i++) pen.facet(dark, [i * 0.075 - 0.014, -0.17], [i * 0.062 - 0.012, end + 0.12], [i * 0.062 + 0.012, end + 0.12], [i * 0.075 + 0.014, -0.17]);
  pen.facet(withAlpha(tones.line, 0.16), [low * 0.45, -0.15], [top * 0.45, end + (kind === 1 ? 0.02 : 0)], [top, end + (kind === 1 ? 0.08 : 0)], [low, -0.15]);
  if (kind === 1) return;
  for (const s of [-1, 1]) {
    pen.ball(stone, s * 0.2, end - 0.03, 0.085);
    pen.curve(dark, 0.02, Array.from({ length: 9 }, (_, i): Dot => {
      const [x, y] = polar(0.066 - i * 0.007, i * 0.85, 0, 0);
      return [s * (0.2 + x), end - 0.03 + y];
    }));
  }
  pen.box(stone, -0.19, end - 0.1, 0.38, 0.08, 0.03);
  pen.box(tones.riser, -0.3, end - 0.17, 0.6, 0.08, 0.01);
}

// ── Scenes on one step. They reach from about -0.8 to 0.8; the feet of those who sit are `drop` lower. ─────────

interface Scene {
  tones: Tones;
  sages: readonly Sage[];
  drop: number;
  /** Everybody is here */
  full: boolean;
  /** They really argue */
  heated: boolean;
}

const UP: Draped = { neck: [0, -0.77], hip: [0, -0.46], knee: [0.01, -0.24], hem: [0, -0.1], hands: [[0.14, -0.5], [0.2, -0.56]], feet: [[-0.05, 0], [0.06, 0]] };
const SCENES: readonly ((pen: Pen, scene: Scene) => void)[] = [
  // A circle around a snail
  (pen, { tones, sages, full, heated }) => {
    inDust(pen, tones, (c) => c.ellipse(0.3, 0.0, 0.42, 0.125, 0, 0.12, TAU));
    pen.at(0.34, 0.03, 0.92, (p) => drawSnail(p, tones));
    pen.at(-0.42, 0.02, 1, (p) => drawDraped(p, sages[0], tones, {
      neck: [0.2, -0.56], hip: [-0.06, -0.3], knee: [0.12, -0.1], hem: [-0.06, -0.08], hands: [[0.24, -0.26], [0.42, -0.3]], bends: [1, -1], feet: [[-0.26, 0], [-0.2, 0.01]], nod: 0.25, mood: 'puff',
      held: (q) => q.line(tones.leather, 0.026, [0.4, -0.42], [0.46, 0.02]),
    }));
    if (full) pen.at(0.86, 0, 0.98, (p) => drawDraped(p, sages[1], tones, { ...UP, hands: heated ? [[0.2, -0.66], [0.26, -0.44]] : [[0.1, -0.5], [0.12, -0.52]], points: [null, heated ? 0.9 : null], nod: 0.2, mood: 'open' }), 0, true);
  },
  // The one in the jar, and a dog that waits
  (pen, { tones, sages, full, heated }) => {
    pen.at(-0.14, 0.04, 1.1, (p) => drawJar(p, sages[0], tones, heated ? 1 : 0));
    if (full) pen.at(0.78, 0.06, 0.92, (p) => drawDog(p, distinct(tones.tread, [lerpColor(tones.gold, tones.leather, 0.4), tones.leather, tones.line], 90), tones), 0, true);
  },
  // He walks backwards to prove a point
  (pen, { tones, sages, full, heated }) => {
    for (let i = 0; i < 5; i++) pen.disc(tones.dust, 0.62 - i * 0.2, 0.05 + (i % 2) * 0.05, 0.05, 0.02);
    inDust(pen, tones, (c) => {
      c.moveTo(0.66, 0.15);
      c.lineTo(-0.5, 0.15);
      c.moveTo(-0.36, 0.1);
      c.lineTo(-0.52, 0.15);
      c.lineTo(-0.36, 0.2);
    });
    pen.at(-0.36, 0.02, 1.02, (p) => drawDraped(p, sages[0], tones, { neck: [-0.07, -0.77], hip: [0, -0.45], knee: [0.02, -0.25], hem: [-0.02, -0.11], hands: [[0.2, -0.86], [-0.02, -1.02]], bends: [1, -1], feet: [[-0.2, 0], [0.12, 0]], points: [null, -1.5], mood: 'shut' }));
    if (full) pen.at(0.62, 0, 1, (p) => drawDraped(p, sages[1], tones, { ...UP, hands: [[0.24, -0.6], heated ? [0.08, -1.0] : [0.14, -0.5]], bends: [1, -1], mood: 'open' }), 0, true);
  },
  // A boy asks why, and all are silent
  (pen, { tones, sages, drop, full }) => {
    pen.at(-0.42, -0.02, 1.04, (p) => drawSitter(p, sages[0], tones, drop, [[-0.12, -0.07], [0.05, -0.45]], 'puff', 0, 0.06));
    if (full) pen.at(0.72, -0.02, 1, (p) => drawSitter(p, sages[1], tones, drop, [[-0.05, -0.43], [0.13, -0.08]], 'shut', 0, -0.1));
    pen.at(0.14, 0.06, 0.76, (p) => drawDraped(p, { ...sages[2], hair: distinct(sages[2].skin, pen.look.hairs, 70), style: sages[2].style === 6 ? 0 : sages[2].style, laurel: false, child: true }, tones, { ...UP, hands: [[0.24, -0.8], [0.14, -1.08]], bends: [1, -1], points: [null, -1.5], mood: 'open' }), 0, true);
  },
  // Two sit and argue about it
  (pen, { tones, sages, drop, full, heated }) => {
    pen.at(-0.36, -0.02, 1.04, (p) => drawSitter(p, sages[0], tones, drop, [[-0.14, -0.08], heated ? [0.33, -0.5] : [0.2, -0.2]], heated ? 'open' : 'smile', 1, 0.05, [null, heated ? -0.3 : null]));
    if (full) pen.at(0.44, -0.02, 1.04, (p) => drawSitter(p, sages[1], tones, drop, [heated ? [-0.2, -0.76] : [-0.2, -0.2], [0.16, -0.1]], heated ? 'open' : 'shut', -1, -0.05, [heated ? -1.4 : null, null]));
    olives(pen, tones, 0.05, 0.03);
  },
  // Lying down one thinks best, with olives
  (pen, { tones, sages, full }) => {
    const { look } = pen;
    pen.box(tones.cloths[1 % tones.cloths.length], -0.56, -0.17, 0.36, 0.19, 0.08);
    const [sage] = sages;
    for (const [y, x] of [[-0.05, 0.7], [-0.09, 0.64]]) pen.limb(sage.skin, [[x - 0.12, y], [x + 0.04, y]], [0.03, 0.026]);
    pen.limb(sage.robe, [[-0.34, -0.36], [-0.2, -0.2], [0.14, -0.15], [0.4, -0.15], [0.58, -0.08]], [0.09, 0.12, 0.14, 0.12, 0.07]);
    pen.blob(sage.wrap, [[-0.38, -0.44], [-0.24, -0.4], [-0.02, -0.28], [0.26, -0.28], [0.42, -0.2], [0.34, -0.06], [0.06, -0.04], [-0.14, -0.14]]);
    for (const x of [0, 0.14]) pen.limb(deep(look, sage.wrap, 0.34), [[x - 0.14, -0.28], [x + 0.04, -0.18], [x + 0.1, -0.07]], [0.004, 0.014, 0.008], 0);
    arm(pen, sage, [-0.36, -0.36], [-0.38, -0.5], 1);
    sageHead(pen, sage, tones, -0.36, -0.58, 1, 'shut', 0.1);
    arm(pen, sage, [-0.28, -0.36], [-0.04, -0.44], -1);
    pen.ball(tones.leaf, -0.03, -0.49, 0.026, 0.03);
    olives(pen, tones, 0.14, 0.08);
    if (full) pen.at(0.82, 0.05, 0.86, (p) => drawDog(p, distinct(tones.tread, [tones.line, tones.leather], 90), tones), 0, true);
  },
  // A long scroll with nothing but drawings
  (pen, { tones, sages, drop, full }) => {
    const { look } = pen;
    const paper = lerpColor(look.pale, tones.gold, 0.16);
    pen.at(-0.2, -0.02, 1.04, (p) => {
      drawSitter(p, sages[0], tones, drop, [[-0.2, -0.24], [0.2, -0.24]], 'open', 0, 0.04);
      p.poly(paper, [[-0.19, -0.3], [0.19, -0.3], [0.2, 0.16], [0.3, drop + 0.02], [-0.06, drop + 0.02], [-0.17, 0.16]]);
      const ink = distinct(paper, [tones.line, look.pale], 90);
      p.arc(ink, 0.018, 0, -0.17, 0.075, 0, TAU);
      p.stroke(ink, 0.018, (c) => {
        c.moveTo(-0.09, 0.06);
        c.lineTo(0.09, 0.06);
        c.lineTo(0.02, -0.06);
        c.closePath();
      });
      p.stroke(ink, 0.018, (c) => c.rect(-0.03, 0.13, 0.13, 0.1));
      for (const [y, x] of [[-0.31, 0], [drop + 0.02, 0.12]]) p.limb(tones.leather, [[x - 0.22, y], [x + 0.22, y]], [0.026, 0.026]);
      for (const s of [-1, 1]) p.ball(sages[0].skin, s * 0.2, -0.27, 0.032);
    });
    if (full) pen.at(0.6, 0, 1, (p) => drawDraped(p, sages[1], tones, { ...UP, neck: [0.09, -0.74], hands: [[0.2, -0.5], [0.12, -0.72]], bends: [1, 1], nod: 0.25, mood: 'puff' }), 0, true);
  },
  // Three shapes in the dust, and a cat on the most important one
  (pen, { tones, sages, full }) => {
    inDust(pen, tones, (c) => {
      c.moveTo(-0.5, 0.13);
      c.lineTo(0.04, 0.13);
      c.lineTo(-0.16, -0.06);
      c.closePath();
      c.moveTo(0.7, 0.03);
      c.ellipse(0.46, 0.03, 0.24, 0.085, 0, 0, TAU);
    });
    const fur = distinct(tones.tread, [lerpColor(tones.line, pen.look.pale, 0.2), tones.gold], 90);
    pen.at(-0.2, 0.08, 0.4, (p) => drawCat(p, fur, distinct(fur, [pen.look.pale, pen.look.ink], 90), 'sit'));
    pen.at(-0.72, 0, 1.02, (p) => drawDraped(p, sages[0], tones, { ...UP, neck: [0.08, -0.75], hands: [[0.2, -0.86], [0.3, -0.46]], bends: [1, 1], points: [null, 0.7], nod: 0.2, mood: 'open' }));
    if (full) pen.at(0.84, 0, 1, (p) => drawDraped(p, sages[1], tones, { neck: [0.18, -0.56], hip: [-0.06, -0.3], knee: [0.1, -0.1], hem: [-0.06, -0.08], hands: [[0.22, -0.26], [0.36, -0.26]], bends: [1, -1], feet: [[-0.26, 0], [-0.2, 0.01]], nod: 0.2, held: (q) => q.line(tones.leather, 0.024, [0.32, -0.36], [0.44, 0.02]) }), 0, true);
  },
  // One points up, one points down
  (pen, { tones, sages, full }) => {
    pen.at(-0.3, 0.01, 1.05, (p) => drawDraped(p, sages[0], tones, { ...UP, hands: [[0.24, -0.62], [0.12, -1.06]], bends: [1, -1], points: [null, -1.5], mood: 'open' }));
    if (full) pen.at(0.38, 0.01, 1.05, (p) => drawDraped(p, { ...sages[1], build: 1.2 }, tones, { ...UP, hands: [[0.2, -0.7], [0.3, -0.4]], bends: [1, 1], points: [null, 1.5], mood: 'open' }), 0, true);
  },
  // He weighs a feather against a stone
  (pen, { tones, sages, drop, full }) => {
    pen.at(-0.3, -0.02, 1.04, (p) => {
      drawSitter(p, sages[0], tones, drop, [[-0.34, -0.42], [0.34, -0.3]], 'shut', 0, 0.12);
      p.limb(p.look.pale, [[-0.36, -0.47], [-0.4, -0.62], [-0.34, -0.74]], [0.012, 0.045, 0.008]);
      p.blob(deep(p.look, tones.riser, 0.45), [[0.24, -0.35], [0.27, -0.5], [0.4, -0.52], [0.47, -0.4], [0.42, -0.33]]);
    });
    if (full) pen.at(0.56, -0.02, 1, (p) => drawSitter(p, sages[1], tones, drop, [[-0.08, -0.08], [0.06, -0.43]], 'puff', -1, -0.1));
  },
];

const DOWN = 1;
const ACROSS = 1.92;

// scheme-mode: semantic — bg tints the stone, foregrounds for robes, jars and leaves
export const philosopherStaircase: PatternGenerator = {
  name: 'philosopher-staircase',
  displayName: 'Philosopher Staircase',
  description:
    'Thinkers in bold robes sit and argue on a great pale staircase: one draws a circle around a snail, one lives in a jar, one walks backwards to prove a point, and a boy asks why while everybody is silent.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stepSize = getParam(options, paramDefs, 'stepSize');
    const disputes = getParam(options, paramDefs, 'disputes');
    const thinkers = getParam(options, paramDefs, 'thinkers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.292, 76);
    const [slideX, slideY, first, stride, hue, tilt] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const sageAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.24, 0.46, 0.66].map((level) => toned(look, look.brights[0], night ? level + 0.16 : level - 0.04)) : look.brights;
    const stone = lerpColor(lerpColor(near(look, 38, 0.8), pale, single ? 0.4 : 0.55), bg, night ? 0 : 0.3);
    const accent = colors[Math.floor(hue * colors.length)];
    const tread = toned(look, lerpColor(stone, accent, single ? 0 : 0.07), night ? 0.44 : 0.9);
    const tones: Tones = {
      line: lerpColor(ink, colors[0], 0.06),
      tread,
      riser: toned(look, lerpColor(stone, accent, single ? 0 : 0.2), night ? 0.29 : 0.7),
      shade: withAlpha(ink, night ? 0.3 : 0.16),
      dust: night ? lerpColor(tread, pale, 0.6) : deep(look, tread, 0.5),
      clay: near(look, 16, night ? 0.6 : 0.5),
      leaf: near(look, 135, night ? 0.56 : 0.42),
      gold: near(look, 44, 0.72),
      leather: near(look, 24, 0.34),
      cloths: single ? colors : colors.map((color, i) => toned(look, color, (night ? 0.68 : 0.42) + [0, 0.1, -0.08][i % 3])),
    };

    const down = DOWN * stepSize;
    const drop = 0.36 * stepSize;
    const offY = (slideY - 0.5) * down + down * 0.6;
    const offX = (slideX - 0.5) * ACROSS;
    const step = pick([3, 7, 1, 9], stride);
    const way = tilt < 0.5 ? 1 : -1;
    const [r0, r1] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY + 1.5) / down) + 1];
    /** Every third row has columns, each of them two steps high */
    const hasColumn = (row: number, col: number) => wrap(row + way * col * 3, 8) === 0;
    const shiftOf = (row: number) => offX + wrap(row * way, 3) * ACROSS * 0.36;
    /** Nobody sits behind a column of the step below */
    const hidden = (row: number, x: number) => [-1, 0, 1].some((k) => {
      const col = Math.round((x - shiftOf(row + 1)) / ACROSS) + k;
      return hasColumn(row + 1, col) && Math.abs(shiftOf(row + 1) + col * ACROSS - x) < 0.92;
    });
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * down;
      const shift = shiftOf(row);
      // The top of this step lies between the riser above and the one below
      const back = y - (down - drop) * 0.62;
      const edge = y + (down - drop) * 0.38;
      pen.flat(tones.tread, -halfX - 0.1, back, halfX * 2 + 0.2, edge - back);
      pen.flat(tones.shade, -halfX - 0.1, back, halfX * 2 + 0.2, 0.07);
      pen.flat(tones.riser, -halfX - 0.1, edge, halfX * 2 + 0.2, drop + 0.02);
      pen.flat(lerpColor(tones.tread, pale, 0.5), -halfX - 0.1, edge - 0.022, halfX * 2 + 0.2, 0.05);
      pen.flat(tones.shade, -halfX - 0.1, edge + 0.03, halfX * 2 + 0.2, 0.045);
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      // Joints between the slabs, cracks and grass
      for (let col = from; col <= to; col++) {
        const [a, b, c, d] = rolls(placeAt(row, col, 1), 4);
        const joint = deep(look, tones.riser, night ? 0.4 : 0.24);
        for (const k of [0, 1]) {
          const x = shift + (col + k * 0.5 + a * 0.24) * ACROSS;
          pen.line(joint, 0.012, [x, back + 0.07], [x + 0.03, edge - 0.03]);
          pen.line(joint, 0.014, [x + 0.03, edge + 0.075], [x + 0.03, edge + drop]);
        }
        if (b < 0.5) {
          const x = shift + (col + c) * ACROSS;
          for (const s of [-1, 0, 1]) pen.limb(tones.leaf, [[x, edge + drop], [x + s * 0.05, edge + drop - 0.1 - d * 0.05]], [0.018, 0.005], 0);
        }
      }
    }
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * down;
      const edge = y + (down - drop) * 0.38;
      const shift = shiftOf(row);
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        const [flip, more, heat, kind, high] = rolls(placeAt(row, col), 5);
        const serial = wrap(col * step + row * 4 + Math.floor(first * SCENES.length), SCENES.length);
        if (hasColumn(row, col)) {
          pen.at(x, y - 0.03, 1.1, (p) => drawColumn(p, tones, (kind < 0.3 ? 0.8 + high * 0.4 : 1.5) * stepSize, kind < 0.3 ? 1 : 0));
          continue;
        }
        if (hidden(row, x)) continue;
        if (x < -halfX - 1.3 || x > halfX + 1.3) continue;
        const sages = [0, 1, 2].map((i) => sageOf(look, sageAt(row, col, i), tones));
        // Two who talk never wear the same
        if (sages[1].robe === sages[0].robe) sages[1] = { ...sages[1], robe: sages[1].wrap, wrap: sages[1].robe };
        const sitting = [3, 4, 6, 9].includes(serial);
        pen.form(tones.shade, (c) => c.ellipse(x + 0.05, sitting ? edge - 0.03 : y + 0.03, 0.8, 0.05, 0, 0, TAU), 0);
        pen.at(x, sitting ? edge : y, 0.98, (p) => SCENES[serial](p, { tones, sages, drop: drop + 0.02, full: more < thinkers, heated: heat < disputes }), 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
