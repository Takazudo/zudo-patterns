import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beardSize', label: 'Beard Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knotPlans', label: 'Knot Plans', min: 3, max: 11, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'contestants', label: 'Contestants (roomy to crowded)', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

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

// ── Cloth ─────────

const CLOTHS = ['stripes', 'bands', 'dots', 'checks', 'zigzag', 'diamonds', 'scales', 'gingham', 'waves', 'flowers', 'stars', 'triangles', 'slant', 'rings', 'plaid', 'leaves', 'bricks', 'hearts'] as const;
type Cloth = (typeof CLOTHS)[number];

/** Fills an area with a woven or printed pattern. Clip first. `s` is the size of one repeat. */
function drawCloth(pen: Pen, kind: Cloth, [base, mark, extra]: readonly [string, string, string], [x0, y0, x1, y1]: Area, size: number) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 5 / pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const odd = (n: number) => wrap(n, 2) === 1;
  const rows = (color: string, width: number, trace: (y: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) trace(j * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.stroke();
  };
  if (kind === 'stripes') for (let i = i0; i <= i1; i++) {
    pen.flat(mark, i * s, y0, s * 0.5, y1 - y0);
    pen.flat(extra, i * s + s * 0.68, y0, s * 0.12, y1 - y0);
  }
  else if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(odd(j) ? mark : extra, x0, j * s, x1 - x0, s * 0.5);
  else if (kind === 'dots') {
    each(mark, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.27));
  } else if (kind === 'checks') each(mark, (x, y, i, j) => {
    if (odd(i + j)) ctx.rect(x, y, s, s);
  });
  else if (kind === 'zigzag') for (const [color, shift] of [[mark, 0], [extra, 0.5]] as const) rows(color, s * 0.26, (y) => {
    for (let i = 0; i <= (i1 - i0) * 2; i++) ctx[i ? 'lineTo' : 'moveTo']((i0 + i / 2) * s, y + shift * s + (odd(i) ? -s * 0.22 : s * 0.22));
  });
  else if (kind === 'diamonds') {
    for (const [color, r] of [[mark, 0.5], [extra, 0.2]] as const) each(color, (x, y) => {
      ctx.moveTo(x, y - s * r);
      ctx.lineTo(x + s * r, y);
      ctx.lineTo(x, y + s * r);
      ctx.lineTo(x - s * r, y);
      ctx.closePath();
    });
  } else if (kind === 'scales') for (let j = j0; j <= j1 * 2; j++) {
    if (j * s * 0.5 > y1 + s) break;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) dot(i * s + (odd(j) ? s / 2 : 0), y1 - (j - j0) * s * 0.5 + s * 0.2, s * 0.5);
    ctx.fillStyle = odd(j) ? mark : base;
    ctx.fill();
    ctx.strokeStyle = extra;
    ctx.lineWidth = s * 0.09;
    ctx.stroke();
  }
  else if (kind === 'gingham') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.5), i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.6), x0, j * s, x1 - x0, s * 0.5);
  } else if (kind === 'waves') for (const [color, shift, w] of [[mark, 0, 0.32], [extra, 0.5, 0.12]] as const) rows(color, s * w, (y) => {
    ctx.moveTo(i0 * s, y + shift * s);
    for (let i = i0; i <= i1; i++) ctx.quadraticCurveTo((i + 0.5) * s, y + shift * s + (odd(i) ? -s * 0.42 : s * 0.42), (i + 1) * s, y + shift * s);
  });
  else if (kind === 'flowers') {
    each(mark, (x, y, _, j) => {
      const cx = x + (odd(j) ? s / 2 : 0);
      for (let k = 0; k < 5; k++) dot(...polar(s * 0.2, (k / 5) * TAU, cx, y), s * 0.15);
    });
    each(extra, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.12));
  } else if (kind === 'stars') each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    for (let k = 0; k < 10; k++) {
      const [a, b] = polar(s * (k % 2 ? 0.15 : 0.36), (k / 10) * TAU - Math.PI / 2, cx, y);
      if (k) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
    }
    ctx.closePath();
  });
  else if (kind === 'triangles') for (const [color, turn] of [[mark, 0], [extra, 1]] as const) each(color, (x, y, i, j) => {
    if (turn && odd(i + j)) return;
    const flip = turn ? 1 : 0;
    ctx.moveTo(x + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.lineTo(x + s * 0.5 + flip * s * 0.5, y + (flip ? s : 0));
    ctx.lineTo(x + s + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.closePath();
  });
  else if (kind === 'slant') {
    ctx.beginPath();
    const drop = y1 - y0;
    for (let x = x0 - drop - s; x < x1 + s; x += s) {
      ctx.moveTo(x, y1);
      ctx.lineTo(x + drop, y0);
      ctx.lineTo(x + drop + s * 0.48, y0);
      ctx.lineTo(x + s * 0.48, y1);
      ctx.closePath();
    }
    ctx.fillStyle = mark;
    ctx.fill();
  } else if (kind === 'rings') for (const [color, r] of [[mark, 0.44], [base, 0.3], [extra, 0.17]] as const) each(color, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * r));
  else if (kind === 'plaid') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.62), i * s, y0, s * 0.42, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.62), x0, j * s, x1 - x0, s * 0.42);
    for (let i = i0; i <= i1; i++) pen.flat(extra, i * s + s * 0.66, y0, s * 0.08, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(extra, x0, j * s + s * 0.66, x1 - x0, s * 0.08);
  } else if (kind === 'leaves') each(mark, (x, y, i, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const lean = odd(i + j) ? 1 : -1;
    ctx.moveTo(cx - lean * s * 0.32, y + s * 0.32);
    ctx.quadraticCurveTo(cx - lean * s * 0.34, y - s * 0.3, cx + lean * s * 0.32, y - s * 0.32);
    ctx.quadraticCurveTo(cx + lean * s * 0.34, y + s * 0.3, cx - lean * s * 0.32, y + s * 0.32);
  });
  else if (kind === 'bricks') each(mark, (x, y, _, j) => ctx.rect(x + (odd(j) ? s * 0.5 : 0) + s * 0.06, y + s * 0.1, s * 0.88, s * 0.8));
  else each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const r = s * 0.3;
    ctx.moveTo(cx, y + r);
    ctx.bezierCurveTo(cx - r * 1.9, y - r * 0.2, cx - r * 0.9, y - r * 1.5, cx, y - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.9, y - r * 1.5, cx + r * 1.9, y - r * 0.2, cx, y + r);
  });
}

/** Three colours of one cloth that can be told apart */
function clothColors(look: Look, paints: readonly string[], a: number, b: number, c: number): [string, string, string] {
  const base = pick([...paints, look.pale], a);
  const rest = [...paints.slice(Math.floor(b * paints.length)), ...paints, look.pale, look.ink];
  const mark = distinct(base, rest, 95);
  const third = distinct(mark, [pick([...paints, look.pale], c), look.pale, look.ink, base].filter((color) => color !== base), 80);
  return [base, mark, third];
}

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

// ── Poses for people ─────────

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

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

// ── Mice ─────────

interface MouseWear {
  fur: string;
  belly: string;
  pink: string;
  top: string;
  extra: string;
  style: number;
}

function mouseWear(look: Look, dress: number, colors: readonly string[]): MouseWear {
  const [furRoll, topRoll, extraRoll, style] = rolls(forkRand(() => dress), 4);
  const furs = look.single ? [0.92, 0.62, 0.36].map((level) => toned(look, look.brights[0], level)) : hasWarmth(look.brights) ? ['#cfc6ba', '#a58d78', '#8b8a90', '#e9dcc6', '#7a5a48'] : [0.86, 0.6, 0.4].map((level) => lerpColor(look.ink, look.pale, level));
  const fur = pick(furs, furRoll);
  const top = distinct(fur, [toned(look, pick(colors, topRoll), 0.44), toned(look, pick(colors, topRoll + 0.37), 0.4), look.pale, look.ink], 95);
  return {
    fur,
    belly: light(look, fur, 0.55),
    pink: look.single ? light(look, fur, 0.45) : lerpColor(near(look, 355, 0.68), look.pale, 0.2),
    top,
    extra: distinct(top, [toned(look, pick(colors, extraRoll), 0.6), look.pale, toned(look, pick(colors, extraRoll + 0.5), 0.4)], 95),
    style: Math.floor(style * 6),
  };
}

function mouseHead(pen: Pen, wear: MouseWear, asleep = false) {
  const { fur, pink, extra, style } = wear;
  const ink = pen.look.ink;
  pen.ball(deep(pen.look, fur, 0.18), 0.02, -0.2, 0.115, 0.12);
  pen.disc(deep(pen.look, pink, 0.2), 0.03, -0.19, 0.07, 0.075);
  pen.blob(fur, [[-0.17, 0], [-0.09, -0.15], [0.08, -0.13], [0.2, -0.03], [0.28, 0.05], [0.2, 0.11], [0.04, 0.15], [-0.11, 0.12]]);
  pen.disc(wear.belly, 0.13, 0.075, 0.09, 0.05, 0.1);
  pen.ball(fur, -0.12, -0.15, 0.135, 0.14);
  pen.disc(pink, -0.11, -0.14, 0.085, 0.09);
  pen.ball(pink, 0.275, 0.035, 0.036, 0.032);
  if (asleep) pen.arc(ink, 0.022, 0.09, -0.02, 0.035, 0.2, 2.9);
  else {
    pen.disc(ink, 0.095, -0.025, 0.031, 0.036);
    pen.disc(pen.look.pale, 0.105, -0.038, 0.01);
  }
  pen.arc(ink, 0.016, 0.17, 0.06, 0.05, 0.5, 2.2);
  pen.line(ink, 0.008, [0.2, 0.05], [0.33, 0.12]);
  pen.line(ink, 0.008, [0.2, 0.065], [0.3, 0.17]);
  if (style === 1) { // A thimble makes a good helmet
    pen.poly(lerpColor(ink, pen.look.pale, 0.7), [[-0.06, -0.13], [-0.03, -0.32], [0.09, -0.31], [0.13, -0.09]]);
    pen.line(lerpColor(ink, pen.look.pale, 0.4), 0.018, [-0.06, -0.14], [0.13, -0.1]);
    for (const [x, y] of [[0, -0.26], [0.05, -0.25], [0.01, -0.2], [0.07, -0.19]]) pen.disc(lerpColor(ink, pen.look.pale, 0.4), x, y, 0.01);
  } else if (style === 2) { // Knitted cap
    pen.form(extra, (c) => {
      c.moveTo(-0.07, -0.12);
      c.quadraticCurveTo(-0.02, -0.32, 0.07, -0.26);
      c.quadraticCurveTo(0.16, -0.2, 0.15, -0.07);
      c.closePath();
    });
    pen.ball(pen.look.pale, 0.05, -0.29, 0.042);
  } else if (style === 3) { // Spectacles
    pen.disc(withAlpha(near(pen.look, 205, 0.75), 0.45), 0.1, -0.025, 0.062);
    pen.stroke(ink, 0.017, (c) => c.arc(0.1, -0.025, 0.062, 0, TAU));
    pen.line(ink, 0.015, [0.04, -0.03], [-0.05, -0.05]);
  } else if (style === 4) { // Bow
    pen.poly(extra, [[-0.02, -0.17], [-0.1, -0.28], [-0.14, -0.17]]);
    pen.poly(extra, [[-0.02, -0.17], [0.08, -0.27], [0.1, -0.15]]);
    pen.ball(extra, -0.02, -0.18, 0.03);
  }
}

// ── Birds ─────────

/** Looks to the right and stands on y = 0, one unit high */
function bird(pen: Pen, { base, wing, beak, kind = 'pigeon', mood = 'awake' }: { base: string; wing: string; beak: string; kind?: 'pigeon' | 'gull' | 'hen'; mood?: 'awake' | 'sleep' }) {
  const { look } = pen;
  for (const x of [-0.08, 0.1]) pen.line(beak, 0.05, [x, -0.3], [x, -0.02], [x + 0.12, 0]);
  if (kind === 'hen') pen.blob(wing, [[-0.4, -0.5], [-0.85, -1.02], [-0.6, -1.05], [-0.5, -0.92], [-0.3, -0.96], [-0.1, -0.6]]);
  else pen.poly(wing, [[-0.3, -0.52], [-0.92, -0.34], [-0.86, -0.24], [-0.2, -0.28]]);
  const body: Dot[] = [[0.4, -0.96], [0.56, -0.78], [0.46, -0.46], [0.16, -0.24], [-0.24, -0.26], [-0.5, -0.5], [-0.1, -0.64], [0.12, -0.84], [0.2, -0.95]];
  pen.blob(base, body);
  pen.blob(wing, [[0.1, -0.58], [0.12, -0.4], [-0.2, -0.32], [-0.62, -0.44], [-0.3, -0.58]]);
  pen.poly(beak, [[0.53, -0.88], [0.76, -0.78], [0.52, -0.72]]);
  if (kind === 'hen') {
    for (const x of [0.22, 0.34, 0.46]) pen.ball(near(look, 4, 0.5), x, -0.99, 0.08);
    pen.ball(near(look, 4, 0.5), 0.54, -0.64, 0.06, 0.09);
  }
  const eye = distinct(base, [look.ink, look.pale], 95);
  if (mood === 'sleep') pen.arc(eye, 0.035, 0.4, -0.84, 0.06, 0.1, Math.PI);
  else pen.disc(eye, 0.4, -0.82, 0.045);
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

// ── Knots ─────────

/** One line of a knot. The box of a knot is one unit wide around x = 0 and one unit high from y = 0. */
interface Strand {
  points: readonly Dot[];
  closed: boolean;
}

interface Knot {
  strands: readonly Strand[];
  /** Width of a strand */
  thick: number;
  /** The short pieces that lie on top: which strand, and the middle of the piece */
  overs: readonly (readonly [number, number])[];
}

const STEPS = 150;

const lineOf = (at: (t: number) => Dot, closed = true): Strand => ({
  points: Array.from({ length: closed ? STEPS : STEPS + 1 }, (_, i) => at(i / STEPS)),
  closed,
});

/** Finds where the strands cross and lets each of them go over and under in turn */
function tie(thick: number, strands: readonly Strand[]): Knot {
  interface Visit {
    strand: number;
    at: number;
    other: number;
    over?: boolean;
  }
  const visits: Visit[] = [];
  const edge = ({ points }: Strand, i: number): [Dot, Dot] => [points[i], points[(i + 1) % points.length]];
  const edges = ({ points, closed }: Strand) => points.length - (closed ? 0 : 1);
  strands.forEach((one, s) => {
    for (let r = s; r < strands.length; r++) for (let i = 0; i < edges(one); i++) for (let j = r === s ? i + 2 : 0; j < edges(strands[r]); j++) {
      if (r === s && one.closed && i === 0 && j === edges(one) - 1) continue;
      const [[a, b], [c, d]] = [edge(one, i), edge(strands[r], j)];
      const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
      const cross = ux * vy - uy * vx;
      if (Math.abs(cross) < 1e-9) continue;
      const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / cross;
      const w = ((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / cross;
      if (t < 0 || t >= 1 || w < 0 || w >= 1) continue;
      visits.push({ strand: s, at: i + t, other: visits.length + 1 }, { strand: r, at: j + w, other: visits.length });
    }
  });
  const along = strands.map((_, s) => visits.filter((visit) => visit.strand === s).sort((a, b) => a.at - b.at));
  for (const first of visits) {
    if (first.over !== undefined) continue;
    first.over = true;
    const open = [first];
    for (let visit = open.pop(); visit; visit = open.pop()) {
      const row = along[visit.strand];
      const place = row.indexOf(visit);
      const next = [visits[visit.other]];
      if (strands[visit.strand].closed || place + 1 < row.length) next.push(row[(place + 1) % row.length]);
      if (strands[visit.strand].closed || place > 0) next.push(row[(place - 1 + row.length) % row.length]);
      for (const near of next) if (near.over === undefined) {
        near.over = !visit.over;
        open.push(near);
      }
    }
  }
  return { strands, thick, overs: visits.filter((visit) => visit.over).map((visit) => [visit.strand, visit.at] as const) };
}

/** Wide below the chin, narrow at the end */
const taper = (x: number, y: number, by = 0.42): Dot => [x * (1 - by * y), y];

const weave = (a: number, b: number, thick: number, phase = 0.25) => () =>
  tie(thick, [lineOf((t) => taper(0.5 * Math.sin(TAU * (a * t + phase / b)), 0.5 - 0.5 * Math.cos(TAU * b * t)))]);

const wheel = (turns: number, lobes: number, thick: number, depth = 0.5) => () =>
  tie(thick, [lineOf((t) => {
    const r = (0.5 * (1 + depth * Math.cos(TAU * lobes * t))) / (1 + depth);
    return polar(r, TAU * turns * t + Math.PI / 2, 0, 0.5);
  })]);

const plait = (x: (t: number) => number, turns: number, wide: number, long = 1): Strand[] =>
  [0, 1, 2].map((i) => lineOf((t) => [x(t) + wide * (1 - 0.35 * t) * Math.sin(TAU * (turns * t + i / 3)), t * long], false));

const PLANS: readonly (() => Knot)[] = [
  weave(3, 2, 0.13),
  wheel(2, 5, 0.12),
  () => tie(0.17, plait(() => 0, 1.5, 0.24)),
  weave(4, 3, 0.095, 0),
  // Rings that hold each other
  () => tie(0.1, [[0.21, 0.3], [0.5, 0.32], [0.79, 0.22]].map(([y, r]) => lineOf((t) => polar(r * 0.92, TAU * t, 0, y))).concat(lineOf((t) => [0.13 * Math.sin(TAU * t), 0.5 - 0.46 * Math.cos(TAU * t)]))),
  wheel(3, 8, 0.085, 0.42),
  // Two plaits that part
  () => tie(0.1, [...plait((t) => -0.12 - 0.22 * Math.sin(t * 1.6), 1.5, 0.13), ...plait((t) => 0.12 + 0.22 * Math.sin(t * 1.6), 1.5, 0.13)]),
  weave(5, 3, 0.08, 0),
  // A heart in a ring
  () => tie(0.11, [
    lineOf((t) => [0.42 * Math.sin(TAU * t) ** 3, 0.42 - (0.35 * Math.cos(TAU * t) - 0.14 * Math.cos(TAU * 2 * t) - 0.05 * Math.cos(TAU * 3 * t))]),
    lineOf((t) => polar(0.29, TAU * t, 0, 0.42)),
    lineOf((t) => [0.13 * Math.sin(TAU * t), 0.48 - 0.42 * Math.cos(TAU * t)]),
  ]),
  wheel(2, 3, 0.15, 0.46),
  weave(5, 4, 0.066),
];

/** Which of the plans end in loose hair that needs a ring */
const LOOSE = new Set([2]);

const TWINS = 6;
const EEL_PLAN = () => tie(0.17, plait(() => 0, 1.5, 0.24));

/** Three lines in three colours, one for each brother */
const BROTHERS = () => tie(0.085, [0, 1, 2].map((i) => lineOf((t) => {
  const [x, y] = [0.5 * Math.cos(TAU * t), 0.23 * Math.sin(TAU * t)];
  const turn = (i * TAU) / 6;
  return [x * Math.cos(turn) - y * Math.sin(turn), 0.5 + x * Math.sin(turn) + y * Math.cos(turn)];
})));

/** Draws a knot in a box. `colors` go round for the strands. */
function drawKnot(pen: Pen, knot: Knot, wide: number, high: number, colors: readonly string[], line: string) {
  const { ctx, pixel, look } = pen;
  const thick = knot.thick * Math.sqrt(wide * high);
  const rim = Math.max(0.014, 1.1 / pixel);
  const spots = knot.strands.map(({ points }) => points.map(([x, y]): Dot => [x * wide, y * high]));
  const step = pixel * wide > 90 ? 1 : 2;
  const trace = (list: readonly Dot[], closed: boolean) => {
    ctx.beginPath();
    list.forEach((point, i) => {
      if (i % step === 0 || i === list.length - 1) ctx.lineTo(...point);
    });
    if (closed) ctx.closePath();
  };
  const hairs = (color: string) => {
    if (pixel * thick < 7) return;
    const [shine, shade] = [lerpColor(color, look.pale, 0.34), deep(look, color, 0.26)];
    // Hair is a wide shade with the lock's own colour inside, and one light line
    for (const [tone, w] of [[shade, 0.56], [color, 0.4], [shine, 0.13]] as const) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = thick * w;
      ctx.stroke();
    }
  };
  ctx.lineJoin = 'round';
  const coat = (color: string) => {
    for (const [tone, w] of [[line, thick + rim * 2], [color, thick]] as const) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = w;
      ctx.stroke();
    }
    hairs(color);
  };
  ctx.lineCap = 'round';
  knot.strands.forEach((strand, s) => {
    trace(spots[s], strand.closed);
    coat(colors[s % colors.length]);
  });
  ctx.lineCap = 'butt';
  for (const [s, at] of knot.overs) {
    const list = spots[s];
    const n = list.length;
    const { closed } = knot.strands[s];
    const place = (i: number) => (closed ? list[wrap(i, n)] : list[Math.max(0, Math.min(n - 1, i))]);
    const middle = Math.round(at);
    let [from, to] = [middle, middle];
    for (let run = 0; run < thick * 0.95 && middle - from < 20; from--) run += Math.hypot(place(from)[0] - place(from - 1)[0], place(from)[1] - place(from - 1)[1]) || 1;
    for (let run = 0; run < thick * 0.95 && to - middle < 20; to++) run += Math.hypot(place(to)[0] - place(to + 1)[0], place(to)[1] - place(to + 1)[1]) || 1;
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(...place(i));
    coat(colors[s % colors.length]);
  }
}

// ── Contestants ─────────

interface Champion {
  skin: string;
  hair: string;
  coat: readonly [string, string, string];
  cloth: Cloth;
  trousers: string;
  boots: string;
  hat: Hat;
  hatColor: string;
  style: number;
  mood: Mood;
  build: number;
  /** How far the head sits above the usual place */
  tall: number;
}

/** Head, shoulders and lap, from the front. The seat is at y = -0.4 and the floor at 0. */
function sitter(pen: Pen, who: Champion) {
  const { look } = pen;
  const { build, tall, coat, trousers, boots } = who;
  const w = 0.27 * build;
  for (const s of [-1, 1]) {
    pen.limb(trousers, [[s * w * 0.4, -0.42], [s * w * 0.72, -0.36], [s * w * 0.68, -0.08]], [0.1, 0.1, 0.07]);
    pen.box(boots, s * w * 0.68 - 0.085 + s * 0.02, -0.12, 0.17, 0.12, [0.05, 0.05, 0.015, 0.015]);
  }
  const top = -0.98 - tall;
  const body: Dot[] = [[-0.09, top], [-w * 0.92, top + 0.08], [-w * 1.12, -0.6], [-w * 1.05, -0.36], [0, -0.33], [w * 1.05, -0.36], [w * 1.12, -0.6], [w * 0.92, top + 0.08], [0.09, top]];
  clothForm(pen, (c) => traceSmooth(c, body), who.cloth, coat, [-w * 1.3, top - 0.05, w * 1.3, -0.3], 0.12);
  for (const s of [-1, 1]) {
    const [from, to]: [Dot, Dot] = [[s * w * 0.95, top + 0.14], [s * w * 0.92, -0.42]];
    const joint: Dot = [s * (w * 1.18 + 0.07), -0.62 - tall * 0.4];
    pen.limb(coat[0], [from, joint, between(joint, to, 0.7)], [0.085, 0.075, 0.06]);
    pen.limb(coat[1], [between(joint, to, 0.62), between(joint, to, 0.72)], [0.066, 0.066]);
    pen.ball(who.skin, to[0], to[1], 0.06);
    for (const k of [-1, 0, 1]) pen.line(deep(look, who.skin, 0.4), 0.01, [to[0] + k * 0.022, to[1] + 0.01], [to[0] + k * 0.026, to[1] + 0.05]);
  }
}

function champHead(pen: Pen, who: Champion, x: number, y: number, size = 0.2, turn = 0) {
  pen.at(x, y, size, (p) => drawHead(p, { ...who, style: who.style === 6 ? 0 : who.style }, 0, who.mood), turn, false, 0.09);
}

/** The beard on the face, from ear to ear, with a moustache. The mouth stays free. */
function collar(pen: Pen, who: Champion, x: number, y: number, size = 0.2) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    p.form(who.hair, (c) => {
      c.moveTo(-1.02, -0.02);
      c.bezierCurveTo(-1.3, 0.9, -0.9, 1.75, 0, 1.8);
      c.bezierCurveTo(0.9, 1.75, 1.3, 0.9, 1.02, -0.02);
      c.quadraticCurveTo(0.84, 0.42, 0.5, 0.4);
      c.quadraticCurveTo(0, 0.24, -0.5, 0.4);
      c.quadraticCurveTo(-0.84, 0.42, -1.02, -0.02);
    });
    const shade = deep(look, who.hair, 0.3);
    if (pen.pixel > 70) for (const s of [-1, 1]) for (const k of [0, 1, 2]) p.curve(shade, 0.06, [[s * (0.98 - k * 0.24), 0.5 + k * 0.16], [s * (0.86 - k * 0.24), 1 + k * 0.1], [s * (0.5 - k * 0.16), 1.5 + k * 0.04]]);
    const mouth = distinct(who.hair, [look.ink, look.pale], 60);
    if (who.mood === 'laugh' || who.mood === 'open') p.disc(mouth, 0, 0.82, 0.26, who.mood === 'open' ? 0.24 : 0.16);
    else p.arc(mouth, 0.1, 0, 0.62, 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
    for (const s of [-1, 1]) p.blob(light(look, who.hair, 0.22), [[0, 0.34], [s * 0.4, 0.28], [s * 0.86, 0.5], [s * 1.12, 0.36], [s * 0.94, 0.74], [s * 0.4, 0.7], [0, 0.52]]);
    p.ball(lerpColor(who.skin, look.ink, 0.1), 0, 0.22, 0.2, 0.17);
  }, 0, false, 0.08);
}

function ringOn(pen: Pen, x: number, y: number, wide: number, gold: string) {
  pen.box(gold, x - wide / 2, y - 0.03, wide, 0.06, 0.02);
  pen.line(light(pen.look, gold, 0.6), 0.01, [x - wide * 0.36, y - 0.008], [x + wide * 0.36, y - 0.008]);
}

function bowOn(pen: Pen, x: number, y: number, size: number, color: string) {
  for (const s of [-1, 1]) {
    pen.poly(color, [[x, y], [x + s * size * 0.7, y + size * 0.9], [x + s * size * 0.2, y + size]]);
    pen.blob(color, [[x, y], [x + s * size, y - size * 0.55], [x + s * size * 1.1, y + size * 0.4]]);
  }
  pen.ball(light(pen.look, color, 0.3), x, y, size * 0.24);
}

function rosette(pen: Pen, x: number, y: number, r: number, color: string, pale: string) {
  for (const s of [-1, 1]) pen.poly(color, [[x, y], [x + s * r * 0.9, y + r * 2.2], [x + s * r * 0.4, y + r * 1.9], [x + s * r * 0.05, y + r * 2.3]]);
  pen.form(color, starAt(x, y, r * 1.15, 11, 0.82));
  pen.ball(pale, x, y, r * 0.62);
  pen.form(color, starAt(x, y, r * 0.42), 0);
}

// scheme-mode: semantic — bg tints the hall, foregrounds for beards and coats, warm tones for wood
export const knottedBeardContest: PatternGenerator = {
  name: 'knotted-beard-contest',
  displayName: 'Knotted Beard Contest',
  description:
    'Every year the finest beard is judged, and every year there is a scandal: one is plaited with a live eel, one belongs to three brothers, a baby wins the small class, and the jury is caught in the first prize.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beardSize = getParam(options, paramDefs, 'beardSize');
    const planCount = Math.round(getParam(options, paramDefs, 'knotPlans'));
    const crowd = getParam(options, paramDefs, 'contestants');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf({ ...options, width, height }, getParam(options, paramDefs, 'granularity'), 0.3, 74);
    const [slideX, slideY, firstPlan, firstHair, firstCoat, firstSlot] = rolls(forkRand(rand), 6);
    const seatAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.014);

    const by = (level: number) => lerpColor(ink, pale, level);
    const wall = single ? by(night ? 0.2 : 0.9) : night ? lerpColor(bg, near(look, 220, 0.3), 0.4) : lerpColor(bg, near(look, 160, 0.7), 0.3);
    const wood = single ? by(night ? 0.42 : 0.5) : near(look, 26, night ? 0.36 : 0.44);
    const woodLight = lerpColor(wood, pale, 0.3);
    const gold = single ? by(0.86) : near(look, 44, 0.68);
    const hairs = single ? [by(0.3), by(0.72), by(0.12), by(0.55), by(0.88)] : [near(look, 16, 0.5), near(look, 42, 0.68), lerpColor(ink, pale, 0.16), lerpColor(pale, near(look, 220, 0.6), 0.2), near(look, 24, 0.32), lerpColor(near(look, 28, 0.6), pale, 0.15), by(0.55)];
    const beards = hairs.map((hair) => (contrastRatio(hair, wall) < 1.25 ? lerpColor(hair, night ? pale : ink, 0.3) : hair));
    const knots = new Map<() => Knot, Knot>();
    const knotOf = (plan: () => Knot) => {
      const made = knots.get(plan) ?? plan();
      knots.set(plan, made);
      return made;
    };

    const [across, down] = [0.9 / crowd, 1.66];
    const offY = (slideY - 0.5) * 0.3 + 0.7;
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const champion = (own: readonly number[], serial: number): Champion => {
      const hair = cycle(beards, serial * 3, firstHair);
      const coat = clothColors(look, paints, wrap(serial * 0.37 + firstCoat, 1), own[1], own[2]);
      if (Math.abs(contrastRatio(coat[0], hair) - 1) < 0.25) coat[0] = distinct(hair, [...paints, pale, ink], 120);
      const skin = distinct(coat[0], [pick(look.skins, own[3]), ...look.skins], 50);
      return {
        skin,
        hair,
        coat,
        cloth: pick(['stripes', 'bands', 'diamonds', 'dots', 'zigzag', 'checks', 'stars'] as const, own[4]),
        trousers: distinct(coat[0], [pick([deep(look, paints[0], 0.4), by(0.3), wood], own[5]), by(0.15), by(0.7)], 60),
        boots: distinct(wood, [by(0.1), by(0.8)], 80),
        hat: pick(['none', 'bobble', 'helmet', 'cap', 'none', 'scarf', 'crown', 'straw', 'band', 'top'] as const, own[6]),
        hatColor: distinct(hair, [pick(paints, own[7]), ...paints, pale], 85),
        style: Math.floor(own[8] * 8),
        mood: pick(['smile', 'laugh', 'shut', 'smile', 'puff', 'open'] as const, own[9]),
        build: 0.86 + own[10] * 0.4,
        tall: own[11] * 0.1,
      };
    };

    // The stories come round every eight seats. Brothers take two.
    const STORIES = ['plain', 'baby', 'plain', 'eel', 'brothers', 'taken', 'winner', 'plain'] as const;
    for (let row = Math.floor((-halfY - offY) / down); (row - 1) * down + offY < halfY; row++) {
      const floor = offY + row * down;
      // Bench, floor and the carved band below
      const [x0, x1] = [-halfX - 0.1, halfX + 0.1];
      pen.box(wood, x0, floor - 0.44, x1 - x0, 0.11);
      pen.flat(woodLight, x0, floor - 0.44, x1 - x0, 0.03);
      pen.flat(lerpColor(wall, ink, night ? 0.35 : 0.16), x0, floor - 0.33, x1 - x0, 0.32);
      pen.box(wood, x0, floor - 0.01, x1 - x0, 0.26);
      pen.flat(woodLight, x0, floor - 0.01, x1 - x0, 0.035);
      pen.flat(woodLight, x0, floor + 0.215, x1 - x0, 0.035);
      const wave = 0.44;
      const shiftX = wrap((slideX - 0.5) * across, wave * 2);
      for (let i = Math.floor((x0 - shiftX) / wave) - 1; i * wave + shiftX < x1; i++) for (const s of wrap(i, 2) ? [1, -1] : [-1, 1]) {
        const x = i * wave + shiftX;
        const lane = (c: Ctx) => {
          c.moveTo(x, floor + 0.12 + s * 0.055);
          c.bezierCurveTo(x + wave * 0.36, floor + 0.12 + s * 0.055, x + wave * 0.64, floor + 0.12 - s * 0.055, x + wave, floor + 0.12 - s * 0.055);
        };
        pen.stroke(deep(look, wood, 0.6), 0.058, lane);
        pen.stroke(woodLight, 0.034, lane);
      }

      const shift = (slideX - 0.5) * across + (wrap(row, 2) ? across * 0.5 : 0);
      const turnOf = Math.floor(firstSlot * 8) + row * 3;
      const last = Math.ceil((halfX - shift) / across) + 1;
      const fronts: (() => void)[] = [];
      for (let col = Math.floor((-halfX - shift) / across) - 2; col <= last; col++) {
        const story = STORIES[wrap(col + turnOf, 8)];
        if (story === 'taken') continue;
        const own = rolls(seatAt(row, col), 20);
        const serial = col + row * 5;
        const x = shift + col * across + (story === 'brothers' ? across / 2 : 0);
        const who = champion(own, serial);
        const at = (draw: (p: Pen) => void) => pen.at(x, floor, 1, draw);
        if (story === 'baby') at((p) => {
          // A high chair, and a very small beard with a very large bow
          const small: Champion = { ...who, build: 0.62, tall: 0, hat: 'none', style: 0, mood: 'laugh' };
          for (const s of [-1, 1]) p.limb(woodLight, [[s * 0.2, -0.62], [s * 0.32, -0.02]], [0.026, 0.026]);
          p.line(deep(look, wood, 0.3), 0.03, [-0.27, -0.26], [0.27, -0.26]);
          for (const s of [-1, 1]) {
            p.limb(small.coat[0], [[s * 0.1, -0.62], [s * 0.15, -0.42]], [0.07, 0.055]);
            p.ball(small.skin, s * 0.17, -0.37, 0.055, 0.045);
          }
          const body: Dot[] = [[0, -0.98], [-0.17, -0.9], [-0.2, -0.62], [0, -0.58], [0.2, -0.62], [0.17, -0.9]];
          clothForm(p, (c) => traceSmooth(c, body), 'dots', small.coat, [-0.2, -1, 0.2, -0.56], 0.09);
          p.box(woodLight, -0.27, -0.68, 0.54, 0.05, 0.015);
          for (const s of [-1, 1]) {
            p.limb(small.coat[0], [[s * 0.15, -0.86], [s * 0.3, -0.92], [s * 0.36, -1.06]], [0.05, 0.045, 0.04]);
            p.ball(small.skin, s * 0.36, -1.1, 0.045);
          }
          champHead(p, small, 0, -1.13, 0.18);
          p.at(0, -0.99, 1, (q) => drawKnot(q, knotOf(PLANS[9]), 0.27 * beardSize, 0.27 * beardSize, [small.hair], line));
          collar(p, small, 0, -1.13, 0.13);
          bowOn(p, 0, -0.71, 0.09, distinct(small.coat[0], [cycle(paints, serial, 0.4), ...paints, pale], 80));
          rosette(p, 0.24, -0.8, 0.065, gold, pale);
          p.poly(gold, [[-0.13, -1.29], [-0.16, -1.45], [-0.07, -1.38], [0, -1.49], [0.07, -1.38], [0.16, -1.45], [0.13, -1.29]]);
        });
        else if (story === 'brothers') at((p) => {
          const trio = [-1, 1, 0].map((s) => ({ s, one: { ...champion(own.map((value, i) => wrap(value + s * 0.31 + i * 0.1 * s, 1)), serial + s * 2 + 7), hair: cycle(beards, serial * 3 + s, firstHair), build: 0.8, tall: s ? 0 : 0.13 } }));
          for (const { s, one } of trio) p.at(s * 0.52, 0, 1, (q) => sitter(q, one));
          for (const { s, one } of trio) champHead(p, one, s * 0.52, -1.17 - one.tall, 0.2);
          p.at(0, -0.97, 1, (q) => drawKnot(q, knotOf(BROTHERS), Math.min(1.42, across * 1.6) * beardSize, 0.8 * beardSize, trio.map(({ one }) => one.hair), line));
          for (const { s, one } of trio) collar(p, one, s * 0.52, -1.17 - one.tall, 0.19);
          for (const s of [-1, 1]) ringOn(p, s * 0.36 * beardSize, -0.58, 0.14, gold);
        });
        else at((p) => {
          sitter(p, who);
          const chin = -1.18 - who.tall;
          champHead(p, who, 0, chin);
          const eel = story === 'eel';
          const chosen = wrap(serial * 4 + Math.floor(firstPlan * planCount), planCount);
          const plan = eel ? EEL_PLAN : PLANS[chosen];
          const loose = eel || LOOSE.has(chosen);
          const [w, h] = [(loose ? 0.58 : 0.74) * beardSize * Math.min(1, across / 0.84), (loose ? 0.74 : 0.8) * beardSize];
          const start = chin + 0.23;
          const slick = single ? by(night ? 0.9 : 0.06) : distinct(who.hair, [near(look, 165, 0.42), near(look, 220, 0.4), pale], 90);
          p.at(0, start, 1, (q) => {
            drawKnot(q, knotOf(plan), w, h, eel ? [who.hair, slick, who.hair] : [who.hair], line);
            if (loose) {
              q.blob(who.hair, [[-0.09, h - 0.02], [0.09, h - 0.02], [0.13, h + 0.1], [0.03, h + 0.2], [-0.1, h + 0.12]]);
              q.line(deep(look, who.hair, 0.3), 0.012, [0, h + 0.03], [0.02, h + 0.14]);
              ringOn(q, 0, h, 0.24, gold);
            } else if (chosen === TWINS) for (const s of [-1, 1]) {
              q.blob(who.hair, [[s * w * 0.34 - 0.05, h - 0.02], [s * w * 0.34 + 0.05, h - 0.02], [s * w * 0.36 + 0.02, h + 0.1]]);
              bowOn(q, s * w * 0.34, h, 0.075, distinct(who.hair, [who.coat[1], ...paints, pale], 80));
            } else if (own[12] < 0.4) bowOn(q, 0, h * 0.99, 0.09, distinct(who.hair, [cycle(paints, serial, 0.2), ...paints, pale], 80));
            else if (own[12] < 0.75) for (const s of [-1, 0, 1]) q.ball(gold, s * w * 0.3, h * (s ? 0.42 : 0.97), 0.04);
            if (eel) {
              // It looks out below and is not amused
              q.limb(slick, [[0.06, h - 0.02], [0.26, h + 0.06], [0.36, h - 0.1], [0.33, h - 0.24]], [0.05, 0.055, 0.06, 0.065]);
              q.at(0.33, h - 0.28, 0.09, (e) => {
                e.blob(slick, [[-0.9, 0.4], [-0.7, -0.6], [0.3, -0.8], [1.5, -0.2], [1.4, 0.3], [0.4, 0.7]]);
                e.disc(pale, 0.3, -0.24, 0.24);
                e.disc(ink, 0.36, -0.22, 0.12);
                e.curve(distinct(slick, [ink, pale], 80), 0.1, [[1.36, 0.16], [0.9, 0.1], [0.5, 0.3]]);
              }, -0.3, false, 0.14);
              q.poly(slick, [[-0.05, 0.02], [-0.3, -0.06], [-0.24, 0.07]]);
            }
          });
          collar(p, who, 0, chin);
          if (story === 'plain' && own[13] < 0.7) {
            // Small lodgers
            if (own[13] < 0.35) p.at(w * 0.34, start + h * 0.14, 0.22, (b) => bird(b, { base: distinct(who.hair, [cycle(paints, serial, 0.6), ...paints, pale], 90), wing: distinct(who.hair, [pale, ...paints], 80), beak: gold }), 0, own[14] < 0.5, 0.05);
            else p.at(-w * 0.2, start + h * 0.62, 0.42, (m) => mouseHead(m, mouseWear(look, own[15], paints)), 0, own[14] < 0.5, 0.03);
          }
          if (story === 'winner') {
            rosette(p, -0.3, start + 0.12, 0.085, gold, pale);
            const coat = pick(catCoats(look).filter(({ base }) => contrastRatio(base, who.hair) > 1.7), own[16]) ?? catCoats(look)[2];
            fronts.push(() => pen.at(x + across * 0.52, floor + 0.07, 0.78, (j) => {
              cat(j, look, coat, 'sit', 'awake', single ? by(0.7) : near(look, 355, 0.66));
              // A judge wears a hat and a bow tie
              j.at(0, -0.8, 0.19, (h) => drawHat(h, 'top', distinct(wall, [by(0.1), pale], 90), true), 0.12, false, 0.09);
              // The first prize holds the jury
              const lock = (points: readonly Dot[], thin = 1) => {
                j.limb(who.hair, points, points.map((_, i) => (i === points.length - 1 ? thin : 1) * 0.044));
                j.curve(light(look, who.hair, 0.34), 0.012, points);
              };
              lock([[-across * 0.52 + 0.24, -0.5], [-0.32, -0.52], [-0.16, -0.42], [0.18, -0.44]]);
              lock([[-0.24, -0.29], [0, -0.26], [0.24, -0.31]]);
              lock([[-0.24, -0.16], [0, -0.13], [0.24, -0.18], [0.36, -0.12], [0.36, 0.02], [0.26, 0.02]], 0.4);
            }));
          }
        });
      }
      for (const draw of fronts) draw();
    }
    ctx.restore();
  },
};
