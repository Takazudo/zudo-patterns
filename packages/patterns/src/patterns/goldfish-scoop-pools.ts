import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'poolSize', label: 'Pool Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fish', label: 'Fish', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'festival', label: 'Festival', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

interface Fair {
  look: Look;
  red: string;
  orange: string;
  gold: string;
  green: string;
  blue: string;
  pink: string;
  plum: string;
  cream: string;
  wood: string;
  water: string;
  shadow: string;
  robes: readonly string[];
}

// ── Goldfish from above. The nose is at 0.5, 0 and the tail streams to the left. ─────────

interface Breed {
  /** Width of the body */
  fat: number;
  /** Length and spread of the tail */
  veil: number;
  spread: number;
  eyes: 'small' | 'pop' | 'bubble';
  /** A bumpy hood */
  hood?: boolean;
  coat: 'red' | 'patched' | 'black' | 'calico' | 'gold' | 'white';
}

const BREEDS: readonly Breed[] = [
  { fat: 0.8, veil: 0.55, spread: 0.7, eyes: 'small', coat: 'red' },
  { fat: 1.2, veil: 1.05, spread: 1.15, eyes: 'small', coat: 'patched' },
  { fat: 1.15, veil: 1, spread: 1.2, eyes: 'pop', coat: 'black' },
  { fat: 1.35, veil: 0.6, spread: 1, eyes: 'small', hood: true, coat: 'gold' },
  { fat: 0.95, veil: 1.1, spread: 0.9, eyes: 'small', coat: 'calico' },
  { fat: 1.2, veil: 0.8, spread: 1.3, eyes: 'bubble', coat: 'white' },
];

function drawFish(pen: Pen, fair: Fair, k: number, sway: number, crown: boolean) {
  const { look, red, orange, gold, blue, cream, pink } = fair;
  const { fat, veil, spread, eyes, hood, coat } = nth(BREEDS, k);
  const body = { red, patched: cream, black: lerpColor(look.ink, fair.plum, 0.2), calico: light(look, blue, 0.5), gold: orange, white: cream }[coat];
  const spot = { red: orange, patched: red, black: body, calico: red, gold, white: orange }[coat];
  const fin = coat === 'black' ? light(look, body, 0.3) : lerpColor(coat === 'calico' || coat === 'patched' || coat === 'white' ? spot : body, look.pale, 0.42);
  const lobes = (s: number, reach: number, out: number, color: string) => {
    pen.form(color, (c) => {
      c.moveTo(-0.14, s * 0.03);
      c.bezierCurveTo(-0.3, s * 0.05 + sway * 0.1, -0.45 * reach - 0.2, s * 0.02 + sway * 0.3, -0.3 - reach * 0.72, s * out * 0.12 + sway * 0.45);
      c.quadraticCurveTo(-0.2 - reach * 0.52, s * out * 0.22 + sway * 0.36, -0.26 - reach * 0.6, s * out * 0.36 + sway * 0.4);
      c.quadraticCurveTo(-0.16 - reach * 0.42, s * out * 0.36 + sway * 0.24, -0.18 - reach * 0.36, s * out * 0.46 + sway * 0.2);
      c.bezierCurveTo(-0.24, s * out * 0.36, -0.18, s * 0.16, -0.1, s * 0.08);
      c.closePath();
    });
    if (pen.pixel > 50) for (const t of [0.14, 0.27, 0.38]) pen.curve(deep(look, color, 0.24), 0.012, [[-0.18, s * 0.05], [-0.22 - reach * 0.3, s * out * t * 0.8 + sway * 0.16], [-0.24 - reach * 0.46, s * out * t * 1.05 + sway * 0.32]]);
  };
  for (const s of [-1, 1]) lobes(s, veil, spread, fin);
  for (const s of [-1, 1]) pen.blob(fin, [[0.2, s * 0.12 * fat], [0.14, s * 0.3 * fat], [0.0, s * 0.36 * fat], [0.06, s * 0.14 * fat]]);
  const shape: Dot[] = [[0.5, 0], [0.42, 0.1 * fat], [0.2, 0.18 * fat], [-0.04, 0.13 * fat], [-0.2, 0.03], [-0.2, -0.03], [-0.04, -0.13 * fat], [0.2, -0.18 * fat], [0.42, -0.1 * fat]];
  if (eyes === 'pop') for (const s of [-1, 1]) {
    pen.ball(body, 0.36, s * 0.16, 0.075, 0.09);
    pen.disc(gold, 0.37, s * 0.19, 0.045);
    pen.disc(look.ink, 0.37, s * 0.2, 0.024);
  }
  if (eyes === 'bubble') for (const s of [-1, 1]) {
    pen.ball(light(look, pink, 0.3), 0.36, s * 0.17, 0.1, 0.12);
    pen.disc(look.pale, 0.39, s * 0.2, 0.026);
  }
  pen.blob(body, shape);
  pen.clip((c) => traceSmooth(c, shape), () => {
    if (coat === 'patched') {
      pen.disc(spot, 0.42, 0, 0.14, 0.2);
      pen.disc(spot, 0.06, 0.08, 0.13, 0.12);
    } else if (coat === 'calico') for (const [x, y, r] of [[0.36, 0.04, 0.09], [0.12, -0.08, 0.08], [-0.02, 0.06, 0.06], [0.2, 0.1, 0.05]]) pen.disc(r > 0.07 ? spot : look.ink, x, y, r);
    else if (coat === 'white') pen.disc(spot, 0.12, 0, 0.1, 0.3);
    else pen.disc(spot, 0.3, 0, 0.1, 0.09);
    pen.line(withAlpha(look.pale, 0.55), 0.035, [0.3, -0.07 * fat], [0.06, -0.08 * fat]);
  });
  if (hood) for (const [x, y] of [[0.44, 0], [0.38, 0.1], [0.38, -0.1], [0.3, 0.14], [0.3, -0.14], [0.31, 0.02]]) pen.ball(red, x, y * 1.1, 0.07);
  if (!hood) pen.limb(deep(look, spot, 0.2), [[0.16, 0], [0.04, sway * 0.03], [-0.12, 0]], [0.012, 0.024, 0.008], 0);
  if (eyes === 'small') for (const s of [-1, 1]) pen.disc(coat === 'black' ? gold : look.ink, 0.37, s * 0.12 * fat, 0.026);
  if (crown) pen.at(0.22, 0, 1, (p) => {
    p.poly(gold, Array.from({ length: 12 }, (_, i) => polar(i % 2 ? 0.1 : 0.17, (i / 12) * TAU)));
    p.ball(red, 0, 0, 0.08);
    p.disc(gold, 0, 0, 0.03);
  });
}

// ── Visitors from above. The head is at 0, 0, the pool is up, the feet are down. ─────────

interface Guest {
  robe: string;
  print: string;
  sash: string;
  skin: string;
  hair: string;
  kind: number;
  style: number;
  size: number;
}

function printRobe(pen: Pen, { print, kind }: Guest, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  if (pen.pixel < 26) return;
  const step = 0.11;
  for (let j = 0; y0 + j * step < y1; j++) for (let i = 0; x0 + i * step < x1; i++) {
    const [x, y] = [x0 + (i + (j % 2) / 2) * step, y0 + j * step];
    if (kind === 0) pen.disc(print, x, y, 0.024);
    else if (kind === 1) { // Waves
      pen.arc(print, 0.014, x, y, 0.05, Math.PI, TAU);
      pen.arc(print, 0.012, x, y, 0.022, Math.PI, TAU);
    } else if (kind === 2) { // Morning glories
      if ((i + j) % 2) continue;
      for (let k = 0; k < 5; k++) pen.disc(print, ...polar(0.03, k * 1.257 + i, x, y), 0.022);
    } else if (kind === 3) { // Stars of hemp leaves
      for (let k = 0; k < 3; k++) pen.line(print, 0.013, polar(0.045, k * 1.047, x, y), polar(-0.045, k * 1.047, x, y));
    } else if (kind === 4) { // Arrow feathers
      pen.line(print, 0.02, [x - 0.03, y - 0.03], [x, y], [x + 0.03, y - 0.03]);
    }
  }
  if (kind === 5) for (let i = 0; i < 9; i++) pen.flat(print, x0 + i * 0.09, y0, 0.035, y1 - y0);
}

const HEAD = 0.155;

function headTop(pen: Pen, fair: Fair, { hair, skin, style }: Guest, looksUp: boolean) {
  const { look, red, gold, cream, blue } = fair;
  if (looksUp) {
    pen.at(0, -0.01, HEAD, (p) => drawHead(p, { skin, hair, style: 7, hat: 'none', hatColor: red }, 0, 'laugh'), Math.PI, false, 0.13);
    return;
  }
  for (const s of [-1, 1]) pen.ball(skin, s * HEAD * 0.98, -0.02, 0.03, 0.045);
  pen.ball(skin, 0, -HEAD * 0.95, 0.03, 0.035);
  if (style === 2) for (const s of [-1, 1]) pen.ball(hair, s * 0.12, 0.08, 0.075);
  if (style === 3) pen.limb(hair, [[0, 0.1], [0.05, 0.22], [0.0, 0.34]], [0.06, 0.06, 0.015]);
  pen.ball(hair, 0, 0, HEAD, HEAD * 1.06);
  const shine = lerpColor(hair, look.pale, 0.24);
  if (style === 0) { // Whorl of short hair
    for (let i = 0; i < 7; i++) pen.arc(shine, 0.014, ...polar(0.07, i * 0.9, 0, 0.03), 0.05, i * 0.9, i * 0.9 + 1.2);
  } else if (style === 1) { // Headband with a knot
    pen.arc(deep(look, cream, 0.5), 0.06, 0, 0.01, HEAD * 0.98, 0, TAU);
    pen.arc(cream, 0.038, 0, 0.01, HEAD * 0.98, 0, TAU);
    for (let i = 0; i < 5; i++) pen.disc(blue, ...polar(HEAD * 0.98, i * 1.257, 0, 0.01), 0.013);
    for (const s of [-1, 1]) pen.poly(cream, [[0.0, 0.16], [s * 0.07, 0.24], [s * 0.02, 0.26]], 0.014);
  } else if (style === 4) { // Straw hat
    pen.ball(gold, 0, 0, 0.25);
    for (const r of [0.21, 0.17]) pen.arc(deep(look, gold, 0.24), 0.01, 0, 0, r, 0, TAU);
    pen.ball(gold, 0, 0, 0.12);
    pen.arc(red, 0.03, 0, 0, 0.13, 0, TAU);
  } else { // Parting, and a flower or a comb
    pen.line(lerpColor(hair, skin, 0.5), 0.014, [0, -HEAD], [0, style === 5 ? 0 : 0.1]);
    for (const s of [-1, 1]) pen.arc(shine, 0.014, s * 0.04, 0.0, 0.08, s > 0 ? -0.9 : Math.PI - 0.7, s > 0 ? 0.7 : Math.PI + 0.9);
    if (style === 5) {
      pen.ball(hair, 0, 0.09, 0.085);
      pen.arc(shine, 0.014, 0, 0.09, 0.05, 0, 4);
    }
    const [fx, fy] = [0.11, style === 5 ? 0.06 : -0.02];
    for (let i = 0; i < 5; i++) pen.disc(red, ...polar(0.034, i * 1.257, fx, fy), 0.026);
    pen.disc(gold, fx, fy, 0.02);
  }
}

/** Kneels at the edge. The hands reach over the water. */
function kneeler(pen: Pen, fair: Fair, guest: Guest, hands: readonly [Dot, Dot], held: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null], extra: { fan: number; looksUp: boolean }) {
  const { look, wood, cream, red, gold } = fair;
  const { robe, sash, skin } = guest;
  pen.disc(fair.shadow, 0.05, 0.3, 0.34, 0.4);
  for (const s of [-1, 1]) { // Soles of bare feet, and sandals next to them
    pen.ball(skin, s * 0.09, 0.62, 0.045, 0.085, s * 0.15);
    if (extra.fan > 0.55) {
      pen.ball(wood, s * 0.075 + 0.3, 0.62, 0.05, 0.095);
      pen.line(red, 0.016, [s * 0.075 + 0.26, 0.62], [s * 0.075 + 0.3, 0.57], [s * 0.075 + 0.34, 0.62]);
    }
  }
  const back = (c: Ctx) => {
    c.moveTo(-0.15, 0.02);
    c.bezierCurveTo(-0.3, 0.04, -0.31, 0.14, -0.27, 0.28);
    c.bezierCurveTo(-0.33, 0.44, -0.3, 0.58, -0.2, 0.61);
    c.quadraticCurveTo(0, 0.65, 0.2, 0.61);
    c.bezierCurveTo(0.3, 0.58, 0.33, 0.44, 0.27, 0.28);
    c.bezierCurveTo(0.31, 0.14, 0.3, 0.04, 0.15, 0.02);
    c.closePath();
  };
  pen.form(robe, back);
  pen.clip(back, () => {
    printRobe(pen, guest, [-0.33, 0.02, 0.36, 0.66]);
    pen.line(deep(look, robe, 0.3), 0.018, [0, 0.4], [0.02, 0.65]);
    pen.flat(sash, -0.4, 0.23, 0.8, 0.13);
    for (const y of [0.225, 0.365]) pen.line(deep(look, sash, 0.5), 0.016, [-0.4, y], [0.4, y]);
  });
  // The bow, or a fan pushed into the sash
  if (extra.fan < 0.36) pen.at(0.1, 0.32, 1, (p) => {
    p.line(wood, 0.026, [0, 0.0], [0.05, 0.12]);
    p.ball(cream, 0.09, 0.22, 0.13);
    p.clip((c) => c.ellipse(0.09, 0.22, 0.13, 0.13, 0, 0, TAU), () => {
      p.disc(guest.kind % 2 ? red : fair.blue, 0.13, 0.26, 0.08);
      p.line(gold, 0.02, [0, 0.16], [0.2, 0.14]);
    });
  }, -0.3);
  else for (const s of [-1, 1]) {
    pen.blob(sash, [[0, 0.29], [s * 0.12, 0.2], [s * 0.2, 0.26], [s * 0.17, 0.37], [s * 0.05, 0.36]]);
    pen.limb(sash, [[s * 0.02, 0.33], [s * 0.08, 0.46]], [0.03, 0.045]);
  }
  if (extra.fan >= 0.36) pen.ball(sash, 0, 0.3, 0.045);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const shoulder: Dot = [s * 0.2, 0.09];
    const joint = elbow(shoulder, hands[i], 0.24, 0.26, s);
    pen.limb(skin, [joint, hands[i]], [0.045, 0.034]);
    pen.limb(robe, [shoulder, joint, between(joint, hands[i], 0.42)], [0.085, 0.085, 0.115]);
    if (pen.pixel > 40) pen.disc(guest.print, ...between(shoulder, joint, 0.7), 0.026);
    const end = between(joint, hands[i], 0.42);
    pen.line(deep(look, robe, 0.5), 0.02, polar(0.1, Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]) + 1.57, ...end), polar(-0.1, Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]) + 1.57, ...end));
    pen.ball(skin, hands[i][0], hands[i][1], 0.046);
    const thing = held[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, thing);
  }
  pen.ball(skin, 0, 0.06, 0.09, 0.07, 0, 0);
  headTop(pen, fair, guest, extra.looksUp);
}

// ── What they hold ─────────

/** Paper hoop. Torn ones have a hole. */
function hoop(pen: Pen, { look, cream }: Fair, color: string, torn: boolean, turn: number) {
  pen.at(0, 0, 1, (p) => {
    p.line(deep(look, color, 0.6), 0.055, [0, 0.03], [0, -0.14]);
    p.line(color, 0.032, [0, 0.03], [0, -0.14]);
    const hole = Array.from({ length: 11 }, (_, i) => polar((i % 2 ? 0.04 : 0.09) + (i % 3) * 0.012, (i / 11) * TAU, 0.015, -0.27));
    p.form(withAlpha(cream, 0.85), (c) => {
      c.arc(0, -0.27, 0.13, 0, TAU);
      if (torn) {
        c.moveTo(...hole[0]);
        for (const point of [...hole].reverse()) c.lineTo(...point);
        c.closePath();
      }
    }, 0);
    if (torn) p.poly(cream, [[0.06, -0.2], [0.1, -0.12], [0.02, -0.17]], 0.012);
    p.arc(deep(look, color, 0.6), 0.055, 0, -0.27, 0.135, 0, TAU);
    p.arc(color, 0.032, 0, -0.27, 0.135, 0, TAU);
  }, turn);
}

function bowl(pen: Pen, fair: Fair, color: string, catch_: number) {
  const { look, water } = fair;
  pen.ball(color, 0, -0.08, 0.16);
  pen.disc(light(look, water, 0.4), 0, -0.08, 0.12);
  for (let i = 0; i < catch_; i++) pen.at(i ? -0.03 : 0.02, i ? -0.04 : -0.12, 0.15, (p) => {
    p.blob(i ? fair.gold : fair.red, [[0.5, 0], [0.2, 0.24], [-0.2, 0.08], [-0.6, 0.3], [-0.5, 0], [-0.6, -0.3], [-0.2, -0.08], [0.2, -0.24]], 0.06);
  }, i ? 2.4 : 0.4);
}

// ── Between the pools ─────────

function lantern(pen: Pen, { look, red, gold, cream }: Fair, k: number) {
  const color = nth([red, cream, gold], k);
  pen.disc(withAlpha(gold, look.night ? 0.16 : 0.24), 0, 0, 0.78);
  pen.disc(withAlpha(gold, look.night ? 0.2 : 0.28), 0, 0, 0.56);
  pen.ball(color, 0, 0, 0.33);
  for (const r of [0.28, 0.225, 0.17]) pen.arc(deep(look, color, 0.24), 0.014, 0, 0, r, 0, TAU);
  for (let i = 0; i < 10; i++) pen.line(light(look, color, 0.5), 0.014, polar(0.14, (i / 10) * TAU), polar(0.31, (i / 10) * TAU));
  pen.ball(look.ink, 0, 0, 0.12, undefined, 0, 0);
  pen.disc(light(look, gold, 0.5), 0, 0, 0.07);
}

function paperUmbrella(pen: Pen, { look, cream, shadow, wood }: Fair, color: string) {
  pen.disc(shadow, 0.06, 0.08, 0.6);
  const edge = (r: number) => Array.from({ length: 20 }, (_, i) => polar(r, (i / 20) * TAU));
  pen.poly(color, edge(0.6));
  pen.stroke(cream, 0.12, (c) => {
    for (const point of edge(0.42)) c.lineTo(...point);
    c.closePath();
  });
  for (const [x, y] of edge(0.6)) pen.line(withAlpha(look.ink, 0.45), 0.012, [0, 0], [x, y]);
  pen.ball(wood, 0, 0, 0.07);
}

function balloonTub(pen: Pen, { look, water, shadow, robes }: Fair, color: string, own: readonly number[]) {
  pen.disc(shadow, 0.05, 0.07, 0.52);
  pen.ball(color, 0, 0, 0.5);
  pen.ball(water, 0, 0, 0.42);
  pen.arc(light(look, water, 0.6), 0.016, 0, 0, 0.35, 0.3, 2.2);
  for (let i = 0; i < 7; i++) {
    const [x, y] = i ? polar(0.26, (i / 6) * TAU + own[0]) : [0, 0];
    const tint = nth(robes, i + Math.floor(own[1] * 6));
    pen.ball(tint, x, y, 0.115);
    pen.stroke(light(look, tint, 0.6), 0.018, (c) => {
      c.ellipse(x, y, 0.1, 0.04, i, 0, TAU);
      c.moveTo(x + Math.cos(i + 1.4) * 0.1, y + Math.sin(i + 1.4) * 0.1);
      c.ellipse(x, y, 0.1, 0.04, i + 1.4, 0, TAU);
    });
    pen.disc(light(look, tint, 0.7), x - 0.035, y - 0.045, 0.018);
  }
}

function snacks(pen: Pen, { look, red, green, gold, pink, blue, cream, wood, shadow }: Fair) {
  pen.disc(shadow, 0.04, 0.06, 0.52);
  pen.ball(wood, 0, 0, 0.5);
  pen.arc(light(look, wood, 0.3), 0.02, 0, 0, 0.44, 0, TAU);
  // Shaved ice in three flavours
  for (const [x, y, color] of [[-0.22, -0.16, red], [0.05, -0.27, green], [-0.27, 0.12, blue]] as const) {
    pen.ball(cream, x, y, 0.13);
    pen.disc(light(look, color, 0.2), x, y, 0.1);
    pen.disc(look.pale, x - 0.02, y - 0.02, 0.045);
    pen.line(pink, 0.024, [x + 0.05, y + 0.02], [x + 0.17, y + 0.1]);
  }
  // Dumplings on a stick
  for (const [i, x] of [0.08, 0.24].entries()) {
    pen.line(cream, 0.026, [x, 0.38], [x, -0.1]);
    for (const [j, y] of [-0.04, 0.09, 0.22].entries()) pen.ball(nth([pink, look.pale, green, gold], i * 3 + j), x, y, 0.072);
  }
}

function cat(pen: Pen, { look, cream, pink, shadow }: Fair, coat: string, asleep: boolean) {
  const mark = deep(look, coat, 0.4);
  if (asleep) { // Curled up like a bun
    pen.disc(shadow, 0.04, 0.05, 0.36, 0.32);
    pen.ball(coat, 0, 0, 0.34, 0.3);
    for (const a of [-2.4, -2, -1.6, -1.2]) pen.line(mark, 0.034, polar(0.3, a), polar(0.2, a));
    pen.limb(coat, [[0.26, -0.12], [0.36, 0.1], [0.18, 0.28], [-0.06, 0.28]], [0.06, 0.06, 0.06, 0.05]);
    pen.at(-0.08, 0.1, 1, (p) => {
      for (const s of [-1, 1]) p.poly(coat, [[s * 0.05, -0.09], [s * 0.14, -0.2], [s * 0.15, -0.03]]);
      p.ball(coat, 0, 0, 0.15, 0.13);
      for (const s of [-1, 1]) p.arc(look.ink, 0.016, s * 0.06, 0.0, 0.03, 0.2, Math.PI - 0.2);
      p.poly(pink, [[-0.018, 0.04], [0.018, 0.04], [0, 0.06]], 0.008);
    }, 0.4);
    return;
  }
  // Very close to the water, one paw is out
  pen.disc(shadow, 0.05, 0.32, 0.22, 0.34);
  pen.limb(coat, [[0.02, 0.56], [0.24, 0.66], [0.34, 0.48], [0.26, 0.36]], [0.05, 0.045, 0.045, 0.03]);
  pen.blob(coat, [[0, 0.06], [0.16, 0.16], [0.2, 0.42], [0.1, 0.6], [-0.1, 0.6], [-0.2, 0.42], [-0.16, 0.16]]);
  for (const y of [0.26, 0.36, 0.46]) pen.line(mark, 0.036, [-0.1, y], [0, y - 0.02], [0.1, y]);
  pen.limb(coat, [[-0.1, 0.16], [-0.11, -0.04]], [0.05, 0.045]);
  pen.limb(coat, [[0.1, 0.16], [0.16, -0.1], [0.12, -0.34]], [0.05, 0.045, 0.05]);
  for (const s of [-1, 1]) {
    pen.poly(coat, [[s * 0.03, -0.0], [s * 0.15, 0.09], [s * 0.15, -0.07]]);
    pen.facet(pink, [s * 0.08, 0.0], [s * 0.13, 0.05], [s * 0.13, -0.03]);
  }
  pen.ball(coat, 0, -0.04, 0.14, 0.13);
  for (const x of [-0.05, 0, 0.05]) pen.line(mark, 0.022, [x, 0.07], [x, 0.0]);
  for (const s of [-1, 1]) for (const a of [0, 0.3]) pen.line(cream, 0.01, [s * 0.08, -0.13], [s * 0.24, -0.2 + a * 0.2]);
  pen.ball(pink, 0, -0.165, 0.022, 0.016, 0, 0.01);
}

/** Somebody on the way, with a cloud of sugar or with a fish in a bag */
function stroller(pen: Pen, fair: Fair, guest: Guest, bag: boolean) {
  const { look, pink, cream, red, water, wood } = fair;
  pen.disc(fair.shadow, 0.08, 0.12, 0.34, 0.24);
  for (const [x, y] of [[-0.09, -0.17], [0.09, 0.15]]) pen.ball(wood, x, y, 0.05, 0.09);
  const hands: readonly [Dot, Dot] = [[-0.3, 0.12], [0.26, -0.28]];
  for (const [i, hand] of hands.entries()) {
    const s = i ? 1 : -1;
    const start: Dot = [s * 0.17, 0];
    const joint = elbow(start, hand, 0.17, 0.17, s);
    pen.limb(guest.skin, [joint, hand], [0.04, 0.034]);
    pen.limb(guest.robe, [start, joint, between(joint, hand, 0.45)], [0.08, 0.08, 0.1]);
    pen.ball(guest.skin, hand[0], hand[1], 0.044);
  }
  const back = (c: Ctx) => c.ellipse(0, 0.02, 0.29, 0.17, 0, 0, TAU);
  pen.form(guest.robe, back);
  pen.clip(back, () => printRobe(pen, guest, [-0.3, -0.16, 0.32, 0.2]));
  pen.ball(guest.sash, 0, 0.18, 0.09, 0.045);
  headTop(pen, fair, guest, false);
  if (bag) {
    pen.line(red, 0.018, [0.26, -0.28], [0.27, -0.36]);
    pen.ball(withAlpha(light(look, water, 0.4), 0.92), 0.28, -0.48, 0.14, 0.15);
    pen.at(0.27, -0.47, 0.17, (p) => p.blob(red, [[0.5, 0], [0.2, 0.24], [-0.2, 0.08], [-0.6, 0.3], [-0.5, 0], [-0.6, -0.3], [-0.2, -0.08], [0.2, -0.24]], 0.05), 0.8);
    pen.arc(look.pale, 0.018, 0.28, -0.48, 0.1, 3.4, 4.6);
  } else {
    pen.line(cream, 0.03, [0.26, -0.26], [0.29, -0.4]);
    for (const [x, y, r] of [[0.22, -0.5, 0.11], [0.38, -0.5, 0.11], [0.3, -0.6, 0.12], [0.3, -0.48, 0.13]]) pen.ball(light(look, pink, 0.35), x, y, r);
    pen.arc(pink, 0.02, 0.3, -0.52, 0.07, 0.4, 4);
  }
}

const ACROSS = 3.4;
const DOWN = 2.8;

// scheme-mode: semantic
export const goldfishScoopPools: PatternGenerator = {
  name: 'goldfish-scoop-pools',
  displayName: 'Goldfish Scoop Pools',
  description:
    'A summer festival from above: children in light cotton robes kneel round the pools and scoop goldfish with paper hoops. One hoop is torn, one fish wears a crown, and the cat is very close to the water.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const poolSize = getParam(options, paramDefs, 'poolSize');
    const fishShare = getParam(options, paramDefs, 'fish');
    const festival = getParam(options, paramDefs, 'festival');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.232, 48);
    const scene = rolls(forkRand(rand), 10);
    const poolAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const gapAt = forkPlaces(rand);
    const fishAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const [red, gold, green, blue, pink, plum] = [at(6, 0.52), at(46, 0.78), at(150, 0.46), at(212, 0.42), at(345, 0.72), at(285, 0.44)];
    const water = night ? toned(look, at(205, 0.5), 0.42) : lerpColor(lerpColor(at(205, 0.62), at(168, 0.62), 0.34), pale, single ? 0.5 : 0.2);
    const cream = night ? lerpColor(pale, ink, 0.06) : pale;
    const fair: Fair = {
      look, red, gold, green, blue, pink, plum, cream, water,
      orange: lerpColor(red, gold, single ? 0.4 : 0.5),
      wood: lerpColor(at(28, 0.5), at(10, 0.42), 0.4),
      shadow: withAlpha(ink, night ? 0.4 : 0.2),
      robes: [red, gold, green, plum, pink, blue],
    };
    const ground = night ? toned(look, lerpColor(bg, plum, 0.5), 0.15) : lerpColor(lerpColor(bg, pale, 0.3), nth([gold, pink, green], scene[0] * 3), single ? 0.12 : 0.3);
    const [slideX, slideY] = [(scene[1] - 0.5) * ACROSS, (scene[2] - 0.5) * DOWN];

    // Paving in fans of small stones
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const tile = 0.62;
    const joint = night ? lerpColor(ground, pale, 0.09) : deep(look, ground, 0.12);
    for (let j = Math.floor(-halfY / (tile / 2)) - 1; j * (tile / 2) < halfY + tile; j++) for (let i = Math.floor(-halfX / tile) - 1; i * tile < halfX + tile; i++) {
      const [x, y] = [(i + wrapIndex(j, 2) / 2) * tile, j * (tile / 2)];
      pen.disc(stoneAt(i, j)() < 0.3 ? lerpColor(ground, joint, 0.4) : ground, x, y, tile / 2);
      for (const r of [0.5, 0.34, 0.17]) pen.arc(joint, 0.016, x, y, r * tile, 0, TAU);
    }

    interface Pool { u: number; row: number; x: number; y: number; r: number; own: number[] }
    const pools: Pool[] = [];
    for (let row = Math.floor((-halfY - slideY) / DOWN) - 1; (row - 1) * DOWN + slideY < halfY; row++) for (let col = Math.floor((-halfX - slideX) / ACROSS) - 1; (col - 1) * ACROSS + slideX < halfX; col++) {
      const u = col * 2 + wrapIndex(row, 2);
      const own = rolls(poolAt(u, row), 12);
      pools.push({ u, row, x: (u / 2) * ACROSS + slideX + (own[0] - 0.5) * 0.16, y: row * DOWN + slideY + (own[1] - 0.5) * 0.16, r: (0.94 + own[2] * 0.16) * poolSize, own });
    }
    /** What lies in the gap between three pools: nothing, so that people can kneel there, or something round */
    const gap = (u: number, row: number, kind: number) => {
      const own = rolls(gapAt(u, row, kind), 8);
      return { own, full: own[0] < 0.52 };
    };

    const guestOf = (own: readonly number[], k: number): Guest => {
      const robe = nth(fair.robes, k * 5 + Math.floor(own[0] * 2) + scene[3] * 6);
      const pale_ = own[1] < 0.4;
      const cloth = pale_ ? lerpColor(cream, robe, 0.1) : robe;
      const skin = pick(look.skins, own[2]);
      return {
        robe: distinct(ground, [cloth, robe, cream], 60),
        print: pale_ ? robe : distinct(robe, [cream, gold, ink], 100),
        sash: distinct(cloth, [nth(fair.robes, k * 3 + 2), nth(fair.robes, k * 3 + 4), cream, ink], 110),
        skin,
        hair: distinct(skin, [pick(look.hairs, own[3] ** 1.6), ...look.hairs, ink], 60),
        kind: wrapIndex(k + Math.floor(own[4] * 6), 6),
        style: wrapIndex(k * 2 + Math.floor(own[5] * 6), 6),
        size: 0.9 + own[6] * 0.2,
      };
    };

    for (const { u, row, x, y, r, own } of pools) {
      if (Math.abs(x) - r - 1.1 > halfX || Math.abs(y) - r - 1.1 > halfY) continue;
      pen.at(x, y, 1, (p) => {
        const rim = nth([red, blue, cream, gold, green], u * 2 + row + scene[4] * 5);
        p.disc(fair.shadow, 0.06, 0.09, r + 0.1);
        p.ball(rim, 0, 0, r + 0.09);
        p.arc(light(look, rim, 0.45), 0.03, 0, 0, r + 0.05, 0, TAU);
        p.ball(water, 0, 0, r);
        const pool = (c: Ctx) => c.arc(0, 0, r, 0, TAU);
        p.clip(pool, () => {
          p.disc(light(look, water, night ? 0.14 : 0.26), -r * 0.06, -r * 0.08, r * 0.84);
          p.disc(light(look, water, night ? 0.06 : 0.12), -r * 0.1, -r * 0.12, r * 0.6);
          p.disc(light(look, water, night ? 0.2 : 0.38), -r * 0.14, -r * 0.16, r * 0.34);
          // Rings of light from the lanterns
          for (let k = 0; k < 2; k++) {
            const [lx, ly] = polar(r * (0.42 + own[3 + k] * 0.3), (own[5] + k * 0.45) * TAU);
            p.disc(withAlpha(gold, night ? 0.3 : 0.42), lx, ly, 0.3);
            p.disc(light(look, gold, 0.4), lx, ly, 0.07);
            for (const [n, size] of [0.12, 0.2, 0.29].entries()) for (let i = 0; i < 4; i++) p.arc(withAlpha(gold, night ? 0.75 : 0.85), 0.042 - n * 0.008, lx, ly, size, i * 1.57 + n * 0.5 + 0.2, i * 1.57 + n * 0.5 + 1.1);
          }
        });
      });

      // Fish: one in the middle, the others round it
      const most = 6;
      const turn = own[7] * TAU;
      for (let k = 0; k <= most; k++) {
        const each = rolls(fishAt(u, row, k), 5);
        if (k > 0 && (k - 0.5) / most > fishShare * 1.05) continue;
        const [fx, fy] = k === 0 ? [0, 0] : polar(r * (0.5 + each[0] * 0.1), turn + (k / most) * TAU + (each[1] - 0.5) * 0.3);
        const size = (k === 0 ? 0.66 : 0.42 + each[2] * 0.12) * (0.9 + r * 0.1);
        const heading = k === 0 ? own[8] * TAU : turn + (k / most) * TAU + (wrapIndex(u + row, 2) ? 1 : -1) * (Math.PI / 2 + (each[3] - 0.5) * 0.9);
        const [px, py] = [x + fx, y + fy];
        pen.at(px + 0.04, py + 0.06, size, (p) => p.disc(withAlpha(ink, 0.16), 0, 0, 0.46, 0.17), heading);
        pen.at(px, py, size, (p) => drawFish(p, fair, u + row * 2 + k, (each[4] - 0.5) * 1.6, k === 0 && wrapIndex(u + row * 3, 3) === 0), heading);
        // Rings round the nose
        const nose = polar(size * 0.6, heading, px, py);
        pen.at(x, y, 1, (p) => p.clip((c) => c.arc(0, 0, r, 0, TAU), () => {
          for (const wave of [0.1, 0.18]) p.arc(withAlpha(look.pale, 0.7), 0.014, nose[0] - x, nose[1] - y, wave * size * 2, heading - 0.9, heading + 0.9);
        }));
      }
      pen.arc(withAlpha(look.pale, 0.75), 0.03, x, y, r * 0.93, 3.5, 4.5);
      pen.arc(withAlpha(look.pale, 0.75), 0.03, x, y, r * 0.93, 4.62, 4.76);
    }

    // Round things between the pools
    for (const { u, row } of pools) for (const kind of [0, 1]) {
      const { own, full } = gap(u, row, kind);
      if (!full) continue;
      const [x, y] = kind ? [((u + 1) / 2) * ACROSS + slideX, (row + 0.35) * DOWN + slideY] : [(u / 2) * ACROSS + slideX, (row + 0.65) * DOWN + slideY];
      if (Math.abs(x) > halfX + 0.9 || Math.abs(y) > halfY + 0.9 || own[1] > festival * 1.12) continue;
      const what = wrapIndex(u * 2 + row * 3 + kind * 3 + Math.floor(scene[5] * 7), 7);
      pen.at(x, y, 1, (p) => {
        if (what === 0 || what === 4) lantern(p, fair, u + kind);
        else if (what === 1) paperUmbrella(p, fair, nth([red, plum, blue], u + row));
        else if (what === 2) balloonTub(p, fair, nth([cream, gold, green], row + kind), own.slice(2));
        else if (what === 3) snacks(p, fair);
        else if (what === 5) cat(p, fair, nth([cream, light(look, fair.orange, 0.2), lerpColor(ink, pale, 0.5)], u + row), true);
        else p.at(0, 0, 1.05, (q) => stroller(q, fair, guestOf(own, u * 3 + row * 7 + kind), own[3] < 0.5), own[4] * TAU);
      }, what === 3 ? own[5] * TAU : 0);
    }

    // People round the pools. Towards a neighbour only one of two pools has a seat.
    for (const { u, row, x, y, r } of pools) {
      const seats: readonly [number, boolean][] = [
        [0, false], [Math.PI / 3, false], [(Math.PI * 2) / 3, false],
        [Math.PI / 6, gap(u, row, 1).full], [Math.PI / 2, gap(u, row, 0).full], [(Math.PI * 5) / 6, gap(u - 2, row, 1).full],
        [(Math.PI * 7) / 6, gap(u - 1, row - 1, 0).full], [Math.PI * 1.5, gap(u - 1, row - 1, 1).full], [(Math.PI * 11) / 6, gap(u + 1, row - 1, 0).full],
      ];
      seats.forEach(([angle, taken], i) => {
        const own = rolls(seatAt(u, row, i), 14);
        if (taken || own[0] > 0.2 + festival * 0.76) return;
        const a = angle + (own[1] - 0.5) * 0.1;
        const [px, py] = polar(r + 0.2, a, x, y);
        if (Math.abs(px) > halfX + 0.8 || Math.abs(py) > halfY + 0.8) return;
        const order = u * 4 + row * 11 + i;
        pen.at(px, py, 0.95, (p) => {
          if (wrapIndex(order, 13) === 0) {
            cat(p, fair, nth([light(look, fair.orange, 0.2), cream, lerpColor(ink, pale, 0.45)], u + i), false);
            return;
          }
          const guest = guestOf(own.slice(2), order);
          const color = nth([red, green, gold, plum], order);
          const torn = wrapIndex(order, 6) === 2;
          const rests = wrapIndex(order, 5) === 1;
          const left: Dot = [-0.17 - own[9] * 0.05, rests ? -0.17 : -0.27 - own[10] * 0.08];
          const right: Dot = [0.12 + own[11] * 0.08, -0.3 - own[12] * 0.12];
          const tools = [rests ? null : (q: Pen) => bowl(q, fair, nth([cream, red, blue], order), Math.floor(own[13] * 3)), (q: Pen) => hoop(q, fair, color, torn, 0.1 + own[9] * 0.4)] as const;
          const swap = own[10] < 0.3;
          kneeler(p, fair, guest, [left, right], swap ? [(q) => hoop(q, fair, color, torn, -0.3), tools[0]] : tools, { fan: own[8], looksUp: torn && own[11] < 0.7 });
        }, a - Math.PI / 2);
      });
    }
    ctx.restore();
  },
};
