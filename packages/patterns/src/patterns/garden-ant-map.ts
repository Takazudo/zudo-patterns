import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gardenSize', label: 'Garden Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'roads', label: 'Roads', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'ants', label: 'Ants', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole';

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
  bear: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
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
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** A closed wavy outline around a place */
const blobAt = (x: number, y: number, rx: number, ry: number, wave: number, turn: number, points = 11): Dot[] =>
  Array.from({ length: points }, (_, i) => {
    const a = (i / points) * TAU + turn;
    const r = 1 + Math.sin(i * 2.4 + turn * 3) * wave;
    return [x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r];
  });

/** Dots of an even size along a line */
function dotted(pen: Pen, color: string, points: readonly Dot[], size: number, gap: number) {
  const spots = sampleLimb(points, [0], 14);
  let left = 0;
  pen.ctx.fillStyle = color;
  pen.ctx.beginPath();
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < long; left += gap) {
      const [x, y] = [mix(a[0], b[0], left / long), mix(a[1], b[1], left / long)];
      pen.ctx.moveTo(x + size, y);
      pen.ctx.arc(x, y, size, 0, TAU);
    }
    left -= long;
  }
  pen.ctx.fill();
}

/** A place on a smooth line, `t` from 0 to 1 */
function placeOn(points: readonly Dot[], t: number): Dot {
  const spots = sampleLimb(points, [0], 14);
  const at = Math.max(0, Math.min(spots.length - 1.001, t * (spots.length - 1)));
  const [a, b] = [spots[Math.floor(at)], spots[Math.floor(at) + 1]];
  return [mix(a[0], b[0], at % 1), mix(a[1], b[1], at % 1)];
}

/** A five-petalled flower */
function bloom(pen: Pen, petal: string, heart: string, x: number, y: number, r: number, petals = 6, turn = 0) {
  pen.form(petal, (c) => {
    for (let i = 0; i < petals; i++) {
      const [px, py] = polar(r * 0.62, (i / petals) * TAU + turn, x, y);
      c.moveTo(px + r * 0.42, py);
      c.arc(px, py, r * 0.42, 0, TAU);
    }
  });
  pen.disc(petal, x, y, r * 0.6);
  pen.ball(heart, x, y, r * 0.3, undefined, 0, pen.rim * 0.5);
}

/** Speed or wonder strokes around a place */
function sparks(pen: Pen, color: string, x: number, y: number, r: number, count: number, from = 0, to = TAU, width = 0.02) {
  for (let i = 0; i < count; i++) {
    const a = mix(from, to, count > 1 ? i / (count - (to - from >= TAU ? 0 : 1)) : 0.5);
    pen.line(color, width, polar(r, a, x, y), polar(r * 1.35, a, x, y));
  }
}

// ── The ants, about one unit long, standing on y = 0 and looking to the right ─────────

interface Garden {
  look: Look;
  line: string;
  lawn: string;
  mown: string;
  leaf: string;
  soil: string;
  water: string;
  sand: string;
  gold: string;
  red: string;
  pink: string;
  brights: string[];
  bodies: string[];
}

type Tool = (pen: Pen, garden: Garden, k: number) => void;

interface Job {
  hands: readonly [Dot, Dot];
  /** Drawn at the hands, before or behind the ant */
  tool?: Tool;
  behind?: Tool;
  hat?: number;
}

const flagOn = (pen: Pen, garden: Garden, x: number, y: number, h: number, k: number) => {
  pen.line(garden.line, h * 0.05, [x, y], [x, y - h]);
  const color = garden.brights[wrap(k, garden.brights.length)];
  pen.blob(color, [[x + 0.02, y - h], [x + h * 0.3, y - h * 0.94], [x + h * 0.6, y - h * 1.02], [x + h * 0.55, y - h * 0.62], [x + h * 0.28, y - h * 0.56], [x + 0.02, y - h * 0.62]]);
  pen.disc(distinct(color, [garden.look.pale, garden.look.ink], 80), x + h * 0.3, y - h * 0.79, h * 0.09);
};

const JOBS: readonly Job[] = [
  { hands: [[0.5, -0.6], [0.58, -0.5]], tool: (p, g, k) => flagOn(p, g, 0.56, -0.15, 1.2, k) },
  { hands: [[0.62, -0.72], [0.74, -0.7]], hat: 1, tool: (p, g) => { // Surveyor with a telescope on legs
    for (const x of [0.62, 0.86, 1.06]) p.line(g.line, 0.04, [0.86, -0.68], [x, 0]);
    p.limb(g.gold, [[0.6, -0.68], [1.16, -0.84]], [0.05, 0.1]);
  } },
  { hands: [[-0.14, -0.9], [0.22, -1.0]], tool: (p, g, k) => { // Carries a lump of sugar or cake
    if (k % 2) p.box(g.look.pale, -0.24, -1.42, 0.52, 0.44, 0.05);
    else {
      p.poly(g.gold, [[-0.4, -1.0], [0.42, -1.0], [0.3, -1.46], [-0.3, -1.38]]);
      p.facet(g.red, [-0.37, -1.16], [0.38, -1.16], [0.35, -1.27], [-0.34, -1.27]);
    }
  } },
  { hands: [[0.56, -0.54], [0.58, -0.44]], hat: 2, tool: (p, g) => { // Reads the map and turns it round
    p.poly(g.look.pale, [[0.36, -0.86], [0.62, -0.78], [0.88, -0.88], [0.92, -0.36], [0.64, -0.26], [0.4, -0.36]]);
    p.line(g.line, 0.03, [0.63, -0.76], [0.65, -0.28]);
    p.curve(g.red, 0.045, [[0.46, -0.42], [0.6, -0.5], [0.84, -0.52]]);
    p.disc(g.red, 0.78, -0.68, 0.05);
  } },
  { hands: [[0.5, -0.36], [0.56, -0.3]], hat: 1, tool: (p, g) => { // Paints the dots of the road
    p.box(g.brights[0], 0.5, -0.24, 0.3, 0.26, 0.04);
    p.arc(g.line, 0.035, 0.65, -0.24, 0.14, Math.PI, TAU);
    p.disc(g.look.pale, 0.65, -0.24, 0.13, 0.04);
  } },
  { hands: [[-0.42, -0.62], [-0.5, -0.56]], behind: (p, g, k) => { // Pulls a berry on a rope
    p.curve(g.look.pale, 0.05, [[0.1, -0.44], [-0.6, -0.5], [-1.02, -0.34]]);
    p.ball(g.brights[wrap(k, g.brights.length)], -1.22, -0.3, 0.3);
    p.poly(g.leaf, [[-1.36, -0.56], [-1.22, -0.48], [-1.06, -0.58], [-1.14, -0.68], [-1.3, -0.68]]);
  } },
  { hands: [[0.5, -0.62], [0.6, -0.56]], tool: (p, g) => { // Wheelbarrow with soil
    p.line(g.line, 0.05, [0.5, -0.56], [0.86, -0.36]);
    p.blob(g.soil, [[0.78, -0.5], [1.04, -0.78], [1.34, -0.52]]);
    p.poly(g.red, [[0.72, -0.52], [1.42, -0.52], [1.24, -0.2], [0.9, -0.2]]);
    p.ball(g.line, 1.18, -0.1, 0.11);
  } },
  { hands: [[0.46, -0.72], [0.52, -0.66]], hat: 3, tool: (p, g) => { // Lantern and rope
    p.line(g.line, 0.04, [0.5, -0.7], [0.7, -1.02], [0.86, -0.94]);
    p.box(g.gold, 0.76, -0.92, 0.2, 0.28, 0.05);
  } },
  { hands: [[0.44, -0.78], [0.54, -0.58]], tool: (p, g) => { // The band
    p.poly(g.gold, [[0.5, -0.72], [0.9, -0.72], [1.18, -0.98], [1.18, -0.36], [0.9, -0.62], [0.5, -0.62]]);
  } },
  { hands: [[0.12, -1.0], [0.42, -0.96]], tool: (p, g, k) => { // Leaf as an umbrella
    p.line(g.line, 0.045, [0.3, -0.5], [0.24, -1.2]);
    p.form(k % 2 ? g.leaf : g.pink, (c) => {
      c.moveTo(-0.5, -1.12);
      c.bezierCurveTo(-0.3, -1.7, 0.8, -1.7, 0.98, -1.12);
      c.quadraticCurveTo(0.24, -1.3, -0.5, -1.12);
    });
  } },
  { hands: [[0.56, -0.5], [0.6, -0.4]], hat: 2, tool: (p, g) => { // Rolls out the measuring tape
    p.box(g.gold, 0.56, -0.05, 1.0, 0.07);
    for (let i = 0; i < 6; i++) p.line(g.line, 0.025, [0.66 + i * 0.15, -0.04], [0.66 + i * 0.15, 0.0]);
    p.ball(g.red, 0.6, -0.22, 0.22);
    p.disc(g.look.pale, 0.6, -0.22, 0.09);
  } },
  { hands: [[0.34, -1.02], [0.6, -0.86]], hat: 3 }, // Waves
];

function ant(pen: Pen, garden: Garden, x: number, y: number, size: number, k: number, step: number, mirror: boolean, job: Job = JOBS[wrap(k, JOBS.length)]) {
  const body = garden.bodies[wrap(k * 5, garden.bodies.length)];
  pen.at(x, y, size, (p) => {
    const { look } = p;
    const far = deep(look, body, 0.25);
    const small = p.pixel < 26;
    job.behind?.(p, garden, k);
    const pace = (n: number) => Math.sin(step * TAU + n * 2.4) * 0.07;
    const leg = (hip: number, foot: number, n: number, color: string) => p.limb(color, [[hip, -0.3], [mix(hip, foot, 0.7), -0.4], [foot + pace(n), 0]], [0.045, 0.036, 0.03], small ? 0 : 0.03);
    leg(-0.02, -0.34, 0, far);
    leg(0.1, 0.36, 1, far);
    p.limb(far, [[0.16, -0.46], [mix(0.16, job.hands[0][0], 0.5) + 0.04, mix(-0.46, job.hands[0][1], 0.5) + 0.1], job.hands[0]], [0.045, 0.036, 0.034], small ? 0 : 0.03);
    p.ball(body, -0.42, -0.38, 0.31, 0.23, 0.12);
    if (!small) {
      for (const dx of [-0.52, -0.36]) p.stroke(far, 0.035, (c) => c.ellipse(dx, -0.38, 0.07, 0.19, 0, -Math.PI / 2, Math.PI / 2));
      p.disc(light(look, body, 0.4), -0.5, -0.5, 0.1, 0.035, -0.3);
    }
    p.ball(body, 0.05, -0.4, 0.2, 0.14, -0.5);
    leg(-0.06, -0.16, 2, body);
    leg(0.08, 0.16, 3, body);
    const [hx, hy] = [0.32, -0.7];
    for (const [dx, dy] of [[0.02, -0.38], [0.2, -0.34]]) {
      p.curve(body, 0.045, [[hx, hy - 0.12], [hx + dx, hy + dy], [hx + dx + 0.16, hy + dy + 0.02]]);
      p.disc(body, hx + dx + 0.17, hy + dy + 0.03, 0.045);
    }
    p.ball(body, hx, hy, 0.24, 0.215);
    for (const dx of [0.01, 0.15]) {
      p.disc(look.pale, hx + dx, hy - 0.05, 0.062, 0.075);
      p.disc(look.ink, hx + dx + 0.02, hy - 0.04, 0.034, 0.042);
    }
    if (!small) p.arc(distinct(body, [look.pale, look.ink], 90), 0.028, hx + 0.1, hy + 0.05, 0.08, 0.3, 2.3);
    if (job.hat === 1) {
      p.form(garden.gold, (c) => c.ellipse(hx - 0.01, hy - 0.15, 0.2, 0.17, 0, Math.PI, TAU));
      p.box(garden.gold, hx - 0.23, hy - 0.17, 0.52, 0.05, 0.02);
    } else if (job.hat === 2) {
      p.poly(look.pale, [[hx - 0.2, hy - 0.15], [hx + 0.2, hy - 0.17], [hx + 0.02, hy - 0.46]]);
      p.disc(garden.red, hx + 0.02, hy - 0.46, 0.05);
    } else if (job.hat === 3) p.limb(garden.red, [[-0.02 + 0.1, -0.52], [0.22, -0.46], [0.34, -0.48]], [0.05, 0.06, 0.04], 0.03);
    p.limb(body, [[0.14, -0.42], [mix(0.14, job.hands[1][0], 0.5) + 0.04, mix(-0.42, job.hands[1][1], 0.5) + 0.12], job.hands[1]], [0.048, 0.04, 0.038], small ? 0 : 0.03);
    job.tool?.(p, garden, k);
  }, 0, mirror, 0.045);
}

// ── What lies in the garden. A place is about 1.4 units wide, its middle is the origin. ─────────

interface Place {
  /** The ground around it: half its width and height, and its colour */
  land: readonly [number, number, 'water' | 'sand' | 'soil' | 'stone'];
  draw: (pen: Pen, garden: Garden, own: readonly number[]) => void;
  /** Ants with a fixed task here: x, y, size, job, mirrored */
  crew: readonly (readonly [number, number, number, number, boolean])[];
}

const wave = (pen: Pen, color: string, x: number, y: number, w: number) => pen.curve(color, 0.014, [[x - w, y], [x - w / 2, y - 0.022], [x, y], [x + w / 2, y + 0.022], [x + w, y]]);

const PLACES: readonly Place[] = [
  { // The hose is a mountain range, with snow on top
    land: [0.72, 0.5, 'stone'],
    draw: (pen, garden) => {
      const { look, line, leaf, water } = garden;
      const path: Dot[] = [[-0.64, 0.3], [-0.5, -0.02], [-0.2, 0.18], [0.02, 0.36], [0.22, 0.08], [0.0, -0.2], [-0.26, -0.24], [-0.1, -0.4], [0.3, -0.34], [0.5, -0.08], [0.6, 0.24]];
      const tone = distinct(leaf, [garden.brights[1 % garden.brights.length], garden.brights[0], look.pale], 70);
      pen.limb(tone, path, [0.075], 0.03);
      pen.curve(light(look, tone, 0.55), 0.028, path.map(([x, y]): Dot => [x - 0.012, y - 0.03]));
      for (const t of [0.06, 0.17, 0.28, 0.4, 0.5, 0.62, 0.73, 0.84, 0.94]) {
        const [x, y] = placeOn(path, t);
        const h = 0.17 + ((t * 100) % 3) * 0.035;
        pen.poly(tone, [[x - 0.13, y + 0.03], [x - 0.02, y - h], [x + 0.13, y + 0.03]]);
        pen.facet(deep(look, tone, 0.3), [x - 0.02, y - h], [x + 0.13, y + 0.03], [x + 0.02, y + 0.03]);
        pen.facet(look.pale, [x - 0.02, y - h], [x + 0.045, y - h * 0.55], [x + 0.005, y - h * 0.64], [x - 0.04, y - h * 0.52], [x - 0.066, y - h * 0.6]);
      }
      pen.at(0.62, 0.3, 1, (p) => {
        p.box(garden.gold, -0.05, -0.05, 0.1, 0.13, 0.02);
        p.poly(garden.red, [[-0.045, 0.08], [0.045, 0.08], [0.025, 0.18], [-0.025, 0.18]]);
        p.limb(water, [[0, 0.21], [0.02, 0.32]], [0.02, 0.035], 0);
      });
      pen.line(line, 0.012, [0.22, -0.02], [0.3, -0.16], [0.4, -0.1]);
    },
    crew: [[-0.22, -0.34, 0.2, 0, false], [0.24, -0.1, 0.19, 7, false], [0.48, 0.44, 0.2, 9, true]],
  },
  { // The cake has been claimed
    land: [0.6, 0.46, 'sand'],
    draw: (pen, garden) => {
      const { look, gold, red, pink } = garden;
      pen.ball(look.pale, 0, 0.16, 0.6, 0.27);
      pen.stroke(garden.brights[1 % garden.brights.length], 0.02, (c) => c.ellipse(0, 0.16, 0.52, 0.22, 0, 0, TAU));
      const side: Dot[] = [[-0.42, 0.12], [0.36, 0.26], [0.36, -0.12], [-0.42, -0.24]];
      pen.poly(gold, side);
      pen.facet(red, [-0.42, -0.02], [0.36, 0.12], [0.36, 0.05], [-0.42, -0.09]);
      pen.poly(lerpColor(pink, look.pale, 0.45), [[-0.42, -0.24], [0.36, -0.12], [0.36, -0.2], [0.18, -0.42], [-0.42, -0.34]]);
      for (const [x, y, h] of [[-0.3, -0.2, 0.09], [-0.12, -0.17, 0.13], [0.06, -0.14, 0.08], [0.24, -0.12, 0.12]]) pen.limb(lerpColor(pink, look.pale, 0.45), [[x, y], [x, y + h]], [0.045, 0.035], 0);
      pen.ball(red, -0.12, -0.4, 0.1, 0.09);
      for (const [x, y] of [[-0.15, -0.42], [-0.09, -0.39], [-0.12, -0.36]]) pen.disc(look.pale, x, y, 0.011);
      for (const [x, y] of [[0.5, 0.2], [0.44, 0.34], [-0.5, 0.26]]) pen.ball(gold, x, y, 0.04, 0.03);
      flagOn(pen, garden, 0.12, -0.24, 0.42, 0);
    },
    crew: [[0.28, -0.2, 0.2, 11, false], [-0.34, 0.36, 0.21, 2, false], [0.1, 0.42, 0.2, 2, true], [-0.62, -0.02, 0.18, 1, false]],
  },
  { // An island that moves: the old place is only dotted now
    land: [0.74, 0.52, 'sand'],
    draw: (pen, garden, own) => {
      const { look, line, water } = garden;
      const coat = coatOf(look, 'dog', own[0]);
      for (const r of [1.2, 1.42]) dotted(pen, water, blobAt(0.02, 0.02, 0.44 * r, 0.31 * r, 0.03, 1, 16), 0.012, 0.05);
      dotted(pen, line, blobAt(-0.22, 0.04, 0.42, 0.29, 0.03, 1, 16), 0.011, 0.042);
      pen.limb(coat.base, [[0.4, 0.16], [0.52, 0.02], [0.5, -0.18]], [0.06, 0.05, 0.03]);
      pen.blob(coat.base, [[-0.4, 0.06], [-0.3, -0.24], [0.04, -0.34], [0.36, -0.24], [0.48, 0.04], [0.34, 0.27], [0, 0.31], [-0.3, 0.26]]);
      pen.blob(coat.mark, [[0.06, -0.3], [0.3, -0.24], [0.4, -0.04], [0.2, 0.0], [0.04, -0.12]], 0);
      pen.curve(deep(look, coat.base, 0.4), 0.018, [[0.14, 0.24], [0.08, 0.08], [0.24, -0.02], [0.4, 0.06]]);
      pen.limb(coat.base, [[0.1, 0.24], [-0.12, 0.29], [-0.34, 0.26]], [0.06, 0.05, 0.05]);
      pen.at(-0.26, 0.06, 0.2, (p) => beastHead(p, coat, 0, 'sleep'), -0.18, false, 0.08);
      for (const [i, r] of [0.022, 0.034, 0.05].entries()) pen.ball(look.pale, -0.42 - i * 0.07, -0.2 - i * 0.1, r);
      for (const [x, y] of [[0.3, -0.27], [0.44, -0.06]]) {
        pen.line(deep(look, coat.base, 0.5), 0.016, [x, y], [x + 0.01, y - 0.08]);
        pen.poly(garden.leaf, blobAt(x + 0.01, y - 0.11, 0.06, 0.05, 0.1, 0, 6));
      }
      pen.line(line, 0.022, [0.56, 0.34], [0.76, 0.34]);
      pen.facet(line, [0.74, 0.28], [0.86, 0.34], [0.74, 0.4]);
    },
    crew: [[0.14, -0.3, 0.2, 0, false], [-0.66, 0.4, 0.2, 1, false], [0.52, -0.36, 0.18, 3, true]],
  },
  { // Sugar: all roads lead here
    land: [0.42, 0.34, 'stone'],
    draw: (pen, garden) => {
      const { look, line } = garden;
      const cube = (x: number, y: number, s: number) => {
        pen.poly(look.pale, [[x - s, y - s * 0.5], [x, y - s], [x + s, y - s * 0.5], [x + s, y + s * 0.5], [x, y + s], [x - s, y + s * 0.5]]);
        pen.facet(lerpColor(look.pale, line, 0.32), [x, y], [x + s, y - s * 0.5], [x + s, y + s * 0.5], [x, y + s]);
        pen.facet(lerpColor(look.pale, line, 0.14), [x - s, y - s * 0.5], [x, y], [x, y + s], [x - s, y + s * 0.5]);
        for (const [dx, dy] of [[-0.6, 0.1], [-0.3, 0.5], [0.4, 0.3], [0.7, -0.1], [0, -0.6]]) pen.disc(look.pale, x + dx * s, y + dy * s, s * 0.08);
      };
      cube(-0.2, 0.1, 0.17);
      cube(0.2, 0.1, 0.17);
      cube(0, 0.18, 0.17);
      cube(0, -0.14, 0.2);
      sparks(pen, garden.gold, 0, -0.12, 0.34, 9, Math.PI * 1.12, Math.PI * 1.88, 0.022);
      flagOn(pen, garden, 0, -0.32, 0.3, 3);
    },
    crew: [[-0.42, 0.34, 0.2, 2, true], [0.44, 0.32, 0.2, 2, false], [0.02, 0.5, 0.2, 5, false]],
  },
  { // The lawn mower, drawn by somebody who has met it
    land: [0.68, 0.42, 'soil'],
    draw: (pen, garden) => {
      const { look, line, red, gold, leaf } = garden;
      pen.curve(line, 0.045, [[0.32, -0.14], [0.6, -0.42], [0.74, -0.46]]);
      for (const s of [-1, 1]) pen.poly(deep(look, red, 0.2), [[-0.1 + s * 0.24, -0.3], [-0.04 + s * 0.26, -0.52], [0.04 + s * 0.24, -0.28]]);
      pen.blob(red, [[-0.5, 0.16], [-0.5, -0.12], [-0.28, -0.32], [0.14, -0.34], [0.42, -0.14], [0.44, 0.18]]);
      pen.box(deep(look, red, 0.35), -0.02, -0.42, 0.24, 0.12, 0.03);
      for (let i = 0; i < 3; i++) pen.limb(line, [[0.12 + i * 0.05, -0.44], [0.1 + i * 0.09, -0.56 - i * 0.05]], [0.014, 0.03 + i * 0.01], 0);
      for (const x of [-0.34, -0.1]) {
        pen.ball(gold, x, -0.12, 0.11, 0.12);
        pen.disc(look.ink, x - 0.03, -0.1, 0.045, 0.065);
        pen.limb(deep(look, red, 0.6), [[x - 0.12, -0.26], [x + 0.1, -0.2 - (x > -0.2 ? 0.06 : 0)]], [0.025], 0);
      }
      const mouth: Dot[] = [[-0.54, 0.08], [0.3, 0.06], [0.24, 0.27], [-0.48, 0.28]];
      pen.poly(look.ink, mouth);
      for (let i = 0; i < 7; i++) {
        pen.facet(look.pale, [-0.5 + i * 0.11, 0.08], [-0.39 + i * 0.11, 0.08], [-0.445 + i * 0.11, 0.17]);
        pen.facet(look.pale, [-0.46 + i * 0.1, 0.28], [-0.36 + i * 0.1, 0.28], [-0.41 + i * 0.1, 0.19]);
      }
      for (const x of [-0.38, 0.34]) {
        pen.ball(line, x, 0.3, 0.11);
        pen.disc(gold, x, 0.3, 0.045);
      }
      for (let i = 0; i < 8; i++) pen.limb(leaf, [polar(0.56, 2.7 + i * 0.13, 0, 0.12), polar(0.66 + (i % 3) * 0.05, 2.72 + i * 0.13, 0, 0.12)], [0.022, 0.006], 0);
    },
    crew: [[0.62, 0.34, 0.21, 11, false], [0.46, -0.36, 0.17, 7, false]],
  },
  { // The pond, crossed in leaves and half a nut
    land: [0.78, 0.52, 'water'],
    draw: (pen, garden) => {
      const { look, leaf, pink, gold } = garden;
      const foam = light(look, garden.water, 0.55);
      for (const [x, y, w] of [[-0.42, -0.28, 0.12], [0.36, -0.34, 0.1], [0.02, 0.02, 0.12], [-0.5, 0.2, 0.09], [0.52, 0.12, 0.1], [0.1, 0.38, 0.12]]) wave(pen, foam, x, y, w);
      for (const [x, y, r] of [[-0.18, -0.3, 0.15], [0.56, -0.12, 0.12], [-0.56, 0.02, 0.1]]) {
        pen.form(leaf, (c) => {
          c.moveTo(x, y);
          c.ellipse(x, y, r, r * 0.6, 0, 0.5, TAU + 0.1);
          c.closePath();
        });
      }
      bloom(pen, pink, gold, -0.18, -0.35, 0.09);
      pen.at(0.56, -0.16, 0.13, (p) => beastHead(p, coatOf(look, 'frog'), 0, 'smile'), 0, false, 0.08);
      for (const [x, y, way] of [[-0.24, 0.14, 1], [0.28, 0.24, -1]]) {
        pen.line(garden.line, 0.018, [x + way * 0.02, y], [x + way * 0.02, y - 0.38]);
        pen.poly(way > 0 ? look.pale : garden.red, [[x + way * 0.04, y - 0.37], [x + way * 0.23, y - 0.1], [x + way * 0.04, y - 0.08]]);
        pen.form(way > 0 ? garden.soil : gold, (c) => {
          c.moveTo(x - 0.25, y - 0.04);
          c.quadraticCurveTo(x, y + 0.03, x + 0.25, y - 0.04);
          c.quadraticCurveTo(x + 0.15, y + 0.13, x, y + 0.13);
          c.quadraticCurveTo(x - 0.15, y + 0.13, x - 0.25, y - 0.04);
        });
      }
    },
    crew: [[-0.36, 0.12, 0.17, 1, false], [0.4, 0.22, 0.17, 11, true]],
  },
  { // A shoe with a rope down from the edge: a cave to rent
    land: [0.66, 0.4, 'stone'],
    draw: (pen, garden) => {
      const { look, brights, line } = garden;
      const cloth = brights[2 % brights.length];
      pen.blob(cloth, [[-0.52, -0.34], [-0.3, -0.4], [-0.06, -0.34], [0.12, -0.12], [0.42, -0.04], [0.56, 0.14], [0.5, 0.26], [-0.5, 0.26], [-0.56, 0]]);
      pen.ball(look.ink, -0.3, -0.33, 0.2, 0.07, 0.04);
      pen.form(look.pale, (c) => c.roundRect(-0.56, 0.18, 1.13, 0.13, 0.06));
      pen.line(garden.red, 0.022, [-0.5, 0.245], [0.52, 0.245]);
      pen.form(look.pale, (c) => {
        c.moveTo(0.3, 0.18);
        c.quadraticCurveTo(0.32, -0.02, 0.46, 0);
        c.quadraticCurveTo(0.56, 0.08, 0.55, 0.18);
        c.closePath();
      });
      for (let i = 0; i < 4; i++) {
        pen.line(look.pale, 0.03, [-0.05 + i * 0.09, -0.28 + i * 0.075], [-0.1 + i * 0.09, -0.12 + i * 0.06]);
        pen.disc(line, -0.1 + i * 0.09, -0.12 + i * 0.06, 0.016);
      }
      pen.curve(look.pale, 0.024, [[-0.06, -0.3], [0.1, -0.46], [0.2, -0.32], [0.04, -0.3]]);
      pen.curve(garden.gold, 0.02, [[-0.46, -0.32], [-0.5, -0.1], [-0.46, 0.36]]);
      const door = [-0.3, 0.06] as const;
      pen.form(garden.gold, (c) => {
        c.moveTo(door[0] - 0.09, 0.18);
        c.lineTo(door[0] - 0.09, 0.02);
        c.arc(door[0], 0.02, 0.09, Math.PI, TAU);
        c.lineTo(door[0] + 0.09, 0.18);
        c.closePath();
      });
      pen.box(garden.gold, -0.12, 0.0, 0.11, 0.1, 0.02);
    },
    crew: [[-0.34, -0.36, 0.18, 7, true], [-0.4, 0.42, 0.2, 10, false], [0.4, 0.42, 0.19, 9, false]],
  },
  { // The flower bed is a forest
    land: [0.7, 0.46, 'soil'],
    draw: (pen, garden) => {
      const { look, leaf, soil, brights, gold } = garden;
      for (let j = 0; j < 4; j++) wave(pen, deep(look, soil, 0.3), -0.1 + (j % 2) * 0.2, -0.24 + j * 0.18, 0.4);
      for (const [i, [x, y, h]] of ([[-0.44, 0.0, 0.32], [0.0, -0.06, 0.38], [0.42, 0.0, 0.32], [-0.22, 0.3, 0.36], [0.24, 0.32, 0.36], [0.56, 0.3, 0.26], [-0.56, 0.32, 0.24]] as const).entries()) {
        pen.limb(leaf, [[x, y], [x + 0.02, y - h * 0.5], [x, y - h]], [0.02, 0.018, 0.015]);
        for (const s of [-1, 1]) pen.blob(leaf, [[x, y - h * 0.12], [x + s * 0.12, y - h * 0.46], [x + s * 0.15, y - h * 0.2]]);
        const color = distinct(soil, [brights[i % brights.length], look.pale], 60);
        if (i % 3 === 1) pen.poly(color, [[x - 0.1, y - h - 0.1], [x - 0.045, y - h - 0.03], [x, y - h - 0.13], [x + 0.045, y - h - 0.03], [x + 0.1, y - h - 0.1], [x + 0.075, y - h + 0.07], [x - 0.075, y - h + 0.07]]);
        else bloom(pen, color, distinct(color, [gold, look.pale], 70), x, y - h, 0.13, i % 2 ? 5 : 8);
      }
    },
    crew: [[0.0, 0.2, 0.2, 6, false], [-0.4, 0.44, 0.2, 3, true], [0.46, 0.46, 0.19, 9, true]],
  },
  { // The watering can is the source of the great river
    land: [0.66, 0.44, 'sand'],
    draw: (pen, garden) => {
      const { look, brights, water } = garden;
      const tin = distinct(water, [brights[1 % brights.length], brights[0], look.pale], 60);
      pen.limb(water, [[-0.56, -0.06], [-0.62, 0.1], [-0.4, 0.26], [-0.1, 0.36], [0.36, 0.44], [0.78, 0.5]], [0.03, 0.05, 0.055, 0.06, 0.06, 0.065], 0.024);
      pen.stroke(tin, 0.05, (c) => c.ellipse(0.42, -0.08, 0.16, 0.2, 0, -1.6, 1.6));
      pen.limb(tin, [[-0.02, 0.06], [-0.3, -0.12], [-0.48, -0.3]], [0.07, 0.045, 0.035]);
      pen.at(-0.5, -0.32, 1, (p) => p.poly(tin, [[-0.03, 0.06], [0.03, -0.06], [-0.1, -0.12], [-0.17, 0.04]]), 0.1);
      for (let i = 0; i < 4; i++) pen.limb(water, [[-0.6 - i * 0.012, -0.34 + i * 0.045], [-0.6 + i * 0.01, -0.12]], [0.012, 0.014], 0);
      pen.poly(tin, [[-0.04, -0.28], [0.4, -0.28], [0.46, 0.22], [-0.1, 0.22]]);
      pen.ball(deep(look, tin, 0.5), 0.18, -0.28, 0.22, 0.05);
      pen.facet(look.pale, [-0.065, -0.08], [0.425, -0.08], [0.435, 0.02], [-0.075, 0.02]);
      for (let i = 0; i < 5; i++) pen.disc(garden.red, -0.01 + i * 0.095, -0.03, 0.025);
      pen.arc(tin, 0.04, 0.18, -0.29, 0.2, Math.PI, TAU);
    },
    crew: [[0.1, -0.3, 0.18, 1, true], [-0.24, 0.5, 0.2, 5, true], [0.5, 0.38, 0.19, 11, false]],
  },
  { // The gnome is an old king, nobody knows of which people
    land: [0.5, 0.42, 'stone'],
    draw: (pen, garden) => {
      const { look, red, brights, gold } = garden;
      pen.box(lerpColor(look.pale, look.ink, 0.3), -0.36, 0.22, 0.72, 0.14, 0.02);
      pen.blob(brights[1 % brights.length], [[-0.26, 0.24], [-0.3, 0.0], [-0.16, -0.14], [0.16, -0.14], [0.3, 0.0], [0.26, 0.24]]);
      pen.flat(look.ink, -0.28, 0.08, 0.56, 0.05);
      pen.box(gold, -0.05, 0.065, 0.1, 0.08, 0.01);
      for (const s of [-1, 1]) pen.ball(look.skins[0], s * 0.14, 0.02, 0.055);
      pen.at(0, -0.2, 0.17, (p) => drawHead(p, { skin: look.skins[0], hair: look.pale, style: 6, hat: 'none', hatColor: red }, 0, 'shut'), 0, false, 0.1);
      pen.form(red, (c) => {
        c.moveTo(-0.2, -0.25);
        c.quadraticCurveTo(-0.1, -0.56, 0.08, -0.68);
        c.quadraticCurveTo(0.14, -0.46, 0.2, -0.25);
        c.quadraticCurveTo(0, -0.33, -0.2, -0.25);
      });
      pen.line(gold, 0.018, [0.28, 0.02], [0.36, -0.42]);
      pen.ball(gold, 0.36, -0.45, 0.05);
    },
    crew: [[-0.5, 0.32, 0.2, 3, false], [0.52, 0.34, 0.2, 7, true], [0.06, 0.52, 0.19, 8, false]],
  },
  { // The terrace has the wind rose, and a mug that may be a lighthouse
    land: [0.62, 0.48, 'stone'],
    draw: (pen, garden) => {
      const { look, red, gold, line, brights } = garden;
      pen.ball(look.pale, -0.12, 0.04, 0.4);
      pen.stroke(line, 0.014, (c) => c.arc(-0.12, 0.04, 0.34, 0, TAU));
      for (const [turn, r, color] of [[Math.PI / 4, 0.27, gold], [0, 0.4, red]] as const) for (let i = 0; i < 4; i++) {
        const a = turn + (i / 4) * TAU;
        const [tip, l, m] = [polar(r, a, -0.12, 0.04), polar(r * 0.24, a - Math.PI / 4, -0.12, 0.04), polar(r * 0.24, a + Math.PI / 4, -0.12, 0.04)];
        pen.poly(color, [tip, l, [-0.12, 0.04], m]);
        pen.facet(deep(look, color, 0.35), tip, [-0.12, 0.04], m);
      }
      pen.ball(look.pale, -0.12, 0.04, 0.045);
      const mug = brights[2 % brights.length];
      pen.stroke(mug, 0.045, (c) => c.arc(0.58, -0.14, 0.08, -1.5, 1.5));
      pen.box(mug, 0.32, -0.32, 0.27, 0.34, [0.01, 0.01, 0.06, 0.06]);
      pen.flat(look.pale, 0.32, -0.2, 0.27, 0.05);
      pen.ball(deep(look, gold, 0.6), 0.455, -0.32, 0.125, 0.035);
      for (const x of [0.4, 0.5]) pen.curve(look.pale, 0.02, [[x, -0.38], [x + 0.04, -0.45], [x - 0.02, -0.52], [x + 0.02, -0.6]]);
    },
    crew: [[-0.42, -0.24, 0.19, 1, true], [0.12, 0.46, 0.2, 10, false], [0.52, 0.32, 0.2, 4, true]],
  },
];

const WIDE = 1.86;
const HIGH = 1.36;

// scheme-mode: semantic — bg tints the lawn, foregrounds colour water, soil, flowers and flags
export const gardenAntMap: PatternGenerator = {
  name: 'garden-ant-map',
  displayName: 'Garden Ant Map',
  description:
    'The garden as the ants have mapped it: the hose is a mountain range, the cake is claimed with a flag, a sleeping dog is an island that moves, nine dotted roads meet at the sugar, and the lawn mower is drawn as a monster.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gardenSize = getParam(options, paramDefs, 'gardenSize');
    const roads = getParam(options, paramDefs, 'roads');
    const ants = getParam(options, paramDefs, 'ants');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 62);
    const [slideX, slideY, first, stepRoll, tilt] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const roadAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.018);

    const tone = toner(look);
    const line = lerpColor(ink, brights[0], 0.08);
    const lawn = single ? toned(look, brights[0], night ? 0.2 : 0.86) : lerpColor(tone(115, 0.76, 0.24), night ? bg : pale, night ? 0.3 : 0.25);
    const garden: Garden = {
      look,
      line,
      lawn,
      mown: lerpColor(lawn, night ? ink : pale, night ? 0.22 : 0.22),
      leaf: single ? toned(look, brights[0], night ? 0.6 : 0.42) : tone(125, 0.46, 0.5),
      soil: single ? toned(look, brights[0], night ? 0.36 : 0.62) : lerpColor(tone(24, 0.5, 0.42), ink, 0.12),
      water: single ? toned(look, brights[0], night ? 0.44 : 0.54) : tone(205, 0.6, 0.5),
      sand: single ? toned(look, brights[0], night ? 0.3 : 0.74) : lerpColor(tone(42, 0.84, 0.5), pale, night ? 0 : 0.3),
      gold: single ? toned(look, brights[0], 0.8) : near(look, 44, 0.78),
      red: single ? toned(look, brights[0], 0.34) : near(look, 6, 0.48),
      pink: single ? toned(look, brights[0], 0.68) : near(look, 350, 0.66),
      brights: brights.map((color) => toned(look, color, single ? 0.4 : 0.54)),
      bodies: night ? [lerpColor(ink, pale, 0.42), toned(look, brights[0], 0.4), lerpColor(ink, pale, 0.3)] : [lerpColor(ink, pale, 0.12), toned(look, near(look, 10, 0.3), 0.26), lerpColor(ink, brights[0], 0.3)],
    };

    // The lawn, mown in stripes
    const reach = halfX + halfY + 1;
    pen.flat(lawn, -halfX, -halfY, halfX * 2, halfY * 2);
    ctx.save();
    ctx.rotate(tilt < 0.5 ? -0.62 : 0.62);
    for (let i = -Math.ceil(reach / 0.6); i <= reach / 0.6; i++) pen.flat(garden.mown, i * 0.6, -reach, 0.3, reach * 2);
    ctx.restore();

    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const [c0, c1] = span(halfX, offX, WIDE);
    const [r0, r1] = span(halfY, offY, HIGH);
    const stride = pick([1, 5, 7], stepRoll);
    const kindOf = (col: number, row: number) => wrap(col * stride + row * 3 + Math.floor(first * PLACES.length), PLACES.length);
    const middle = (col: number, row: number): Dot => {
      const [dx, dy] = rolls(cellAt(col, row, 1), 2);
      return [offX + (col + (wrap(row, 2) ? 0.5 : 0)) * WIDE + (dx - 0.5) * 0.2, offY + row * HIGH + (dy - 0.5) * 0.2];
    };
    const eachCell = (draw: (col: number, row: number, x: number, y: number) => void, more = 1.2) => {
      for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
        const [x, y] = middle(col, row);
        if (Math.abs(x) < halfX + more && Math.abs(y) < halfY + more) draw(col, row, x, y);
      }
    };

    // Tufts on the lawn
    if (unit > 90) for (let j = Math.floor(-halfY / 0.34); j <= halfY / 0.34; j++) for (let i = Math.floor(-halfX / 0.44); i <= halfX / 0.44; i++) {
      const [dx, dy, kind] = rolls(roadAt(i, j, 9), 3);
      const [x, y] = [(i + dx) * 0.44, (j + dy) * 0.34];
      if (kind < 0.7) for (const s of [-1, 0, 1]) pen.line(lerpColor(lawn, garden.leaf, 0.6), 0.016, [x + s * 0.018, y], [x + s * 0.042, y - 0.06 + Math.abs(s) * 0.015]);
      else if (kind < 0.8) bloom(pen, pale, garden.gold, x, y, 0.035, 5);
    }

    // A coast line around each place, as on a map
    eachCell((col, row, x, y) => {
      const { land: [rx, ry] } = PLACES[kindOf(col, row)];
      const [turn] = rolls(cellAt(col, row, 2), 1);
      pen.blob(lerpColor(lawn, line, 0.24), blobAt(x, y + 0.06, (rx + 0.1) * gardenSize, (ry + 0.1) * gardenSize, 0.06, turn * 6), 0);
    });

    // Dotted roads between the places, and nine to the sugar
    const dust = night ? garden.sand : light(look, garden.sand, 0.5);
    const walks: { path: Dot[]; key: number }[] = [];
    const road = (path: Dot[], key: number, busy: boolean) => {
      if (path.every(([x, y]) => Math.abs(x) > halfX + 0.4 || Math.abs(y) > halfY + 0.4)) return;
      pen.curve(lerpColor(lawn, line, 0.55), 0.1, path);
      pen.curve(dust, 0.072, path);
      dotted(pen, distinct(dust, [garden.red, ink], 90), path, 0.017, 0.075);
      if (busy) walks.push({ path, key });
    };
    for (let row = r0 - 1; row <= r1; row++) for (let col = c0 - 1; col <= c1; col++) {
      const from = middle(col, row);
      const rowShift = wrap(row, 2);
      for (const [i, to] of [middle(col + 1, row), middle(col + rowShift, row + 1), middle(col + rowShift - 1, row + 1)].entries()) {
        const [there, bend] = rolls(roadAt(col, row, i), 2);
        if (there > roads * 0.95 + 0.05) continue;
        const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
        const way = bend < 0.5 ? -1 : 1;
        const side = (0.14 + Math.abs(bend - 0.5) * 0.3) * way;
        road([from, [from[0] + dx * 0.34 - dy * side, from[1] + dy * 0.34 + dx * side], [from[0] + dx * 0.66 + dy * side, from[1] + dy * 0.66 - dx * side], to], Math.floor(there * 9e4) + i, true);
      }
    }
    eachCell((col, row, x, y) => {
      if (kindOf(col, row) !== 3) return;
      const [turn] = rolls(cellAt(col, row, 5), 1);
      for (let i = 0; i < 9; i++) {
        const a = ((i + turn) / 9) * TAU;
        const far = 0.86 + (i % 3) * 0.1;
        const end = polar(far, a + 0.4, x, y);
        road([end, polar(far * 0.72, a + 0.16, x, y), polar(far * 0.45, a - 0.06, x, y), polar(0.1, a, x, y)], i, false);
        if (i % 3) pen.ball(garden.brights[i % garden.brights.length], end[0], end[1], 0.05);
        else pen.poly(garden.red, [[end[0] - 0.06, end[1] + 0.05], [end[0], end[1] - 0.08], [end[0] + 0.06, end[1] + 0.05]]);
      }
    }, 1.5);

    // The ground of each place lies over the ends of the roads
    eachCell((col, row, x, y) => {
      const { land: [rx, ry, kind] } = PLACES[kindOf(col, row)];
      const [turn] = rolls(cellAt(col, row, 2), 1);
      const fill = kind === 'water' ? garden.water : kind === 'sand' ? garden.sand : kind === 'soil' ? garden.soil : lerpColor(lerpColor(ink, pale, night ? 0.36 : 0.74), garden.sand, 0.4);
      const g = gardenSize;
      pen.blob(fill, blobAt(x, y + 0.04, rx * g, ry * g, 0.06, turn * 6), 0.026);
      if (kind === 'stone') pen.clip((c) => traceSmooth(c, blobAt(x, y + 0.04, rx * g, ry * g, 0.06, turn * 6)), () => {
        const seam = lerpColor(fill, line, 0.28);
        for (let i = -5; i <= 5; i++) {
          pen.line(seam, 0.014, [x + i * 0.22 - 0.3, y - 0.7], [x + i * 0.22 + 0.3, y + 0.8]);
          pen.line(seam, 0.014, [x - 1, y + i * 0.2 + 0.1], [x + 1, y + i * 0.2 - 0.1]);
        }
      });
    });

    // Places and the ants that work there; then those on the road
    const antSize = Math.max(1, 46 / unit / 1.0 * 0.35);
    eachCell((col, row, x, y) => {
      const place = PLACES[kindOf(col, row)];
      const own = rolls(cellAt(col, row, 3), 8);
      const mirror = own[7] < 0.5;
      pen.at(x, y, gardenSize, (p) => {
        place.draw(p, garden, own);
        for (const [i, [ax, ay, size, job, back]] of place.crew.entries()) if (own[i] < ants * 0.75 + 0.3) ant(p, garden, ax, ay, (size / gardenSize) * antSize, i + col * 2 + row, own[i], back, JOBS[job]);
      }, 0, mirror);
    });
    for (const { path, key } of walks) {
      const [start, more, face, which] = rolls(roadAt(key, 7, 7), 4);
      const back = face < 0.5;
      const count = Math.round((1.4 + more * 2) * ants);
      for (let i = 0; i < count; i++) {
        const t = 0.36 + ((i + start * 0.6) / Math.max(1, count)) * 0.34;
        const [x, y] = placeOn(path, t);
        if (Math.abs(x) > halfX + 0.4 || Math.abs(y) > halfY + 0.5) continue;
        const near2 = path[0][0] < path[path.length - 1][0];
        ant(pen, garden, x, y + 0.03, 0.2 * antSize, Math.floor(which * 40) + i * 5 + key, start + i * 0.3, near2 === back);
      }
    }

    // Folds of the paper
    const fold = night ? withAlpha(pale, 0.07) : withAlpha(ink, 0.07);
    const [f0, f1] = span(halfX, offX * 0.7, 1.7);
    for (let i = f0; i <= f1; i++) {
      const x = offX * 0.7 + i * 1.7;
      if (wrap(i, 2)) pen.flat(fold, x, -halfY, 1.7, halfY * 2);
      pen.line(withAlpha(pale, 0.4), 0.012, [x, -halfY], [x, halfY]);
    }
    const [g0, g1] = span(halfY, offY * 0.7, 1.5);
    for (let j = g0; j <= g1; j++) pen.line(withAlpha(pale, 0.4), 0.012, [-halfX, offY * 0.7 + (j + 0.45) * 1.5], [halfX, offY * 0.7 + (j + 0.45) * 1.5]);
    ctx.restore();
  },
};
