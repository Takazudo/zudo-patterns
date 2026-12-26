import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'antSize', label: 'Ant Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loot', label: 'Loot', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'trails', label: 'Trails', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Things to steal. They stand on y = 0, in the middle. ─────────

interface Pantry {
  red: string;
  gold: string;
  green: string;
  blue: string;
  pink: string;
  crust: string;
  cream: string;
  steel: string;
  wood: string;
  line: string;
}

function pantryOf(look: Look): Pantry {
  const { ink, pale, single } = look;
  const at = (hue: number, level: number) => near(look, hue, level);
  return {
    red: at(4, 0.5),
    gold: at(46, 0.72),
    green: at(130, 0.46),
    blue: at(212, 0.44),
    pink: at(345, 0.7),
    crust: at(30, 0.6),
    cream: lerpColor(pale, at(46, 0.8), single ? 0.05 : 0.16),
    steel: lerpColor(ink, pale, 0.76),
    wood: at(26, 0.42),
    line: ink,
  };
}

interface Loot {
  wide: number;
  high: number;
  draw: (pen: Pen, box: Pantry) => void;
}

const LOOT: readonly Loot[] = [
  { // Slice of melon with a bite taken out
    wide: 1.1,
    high: 0.56,
    draw: (pen, { red, green, cream, line }) => {
      const half = (r: number) => (c: Ctx) => {
        c.moveTo(-r, -0.54);
        c.arc(0, -0.54, r, Math.PI, 0, true);
        for (const x of [0.32, 0.22, 0.12]) c.arc(x, -0.54, 0.052, 0, Math.PI);
        c.closePath();
      };
      pen.form(green, half(0.54));
      pen.form(cream, half(0.47), 0);
      pen.clip(half(0.425), () => {
        pen.flat(red, -0.6, -0.7, 1.2, 0.8);
        for (const [x, y] of [[-0.3, -0.45], [-0.17, -0.32], [-0.06, -0.46], [0.08, -0.3], [0.17, -0.39], [0.3, -0.38], [-0.02, -0.19]]) pen.disc(line, x, y, 0.017, 0.028, x);
      });
    },
  },
  { // Fork
    wide: 1.35,
    high: 0.17,
    draw: (pen, { steel }) => {
      pen.limb(steel, [[-0.68, -0.075], [-0.3, -0.07], [0.2, -0.09]], [0.055, 0.03, 0.022]);
      pen.form(steel, (c) => {
        c.moveTo(0.16, -0.09);
        c.quadraticCurveTo(0.26, -0.2, 0.36, -0.18);
        for (const y of [-0.18, -0.125, -0.07, -0.015]) {
          c.lineTo(0.66, y + 0.002);
          c.quadraticCurveTo(0.69, y + 0.016, 0.66, y + 0.03);
          c.lineTo(0.4, y + 0.034);
        }
        c.quadraticCurveTo(0.24, 0.02, 0.16, -0.06);
        c.closePath();
      }, 0.024);
      pen.line(light(pen.look, steel, 0.8), 0.016, [-0.62, -0.088], [-0.1, -0.09]);
    },
  },
  { // The whole cake with the stand
    wide: 1.0,
    high: 1.0,
    draw: (pen, { red, cream, crust, blue, pink, green }) => {
      pen.form(blue, (c) => {
        c.moveTo(-0.24, 0);
        c.quadraticCurveTo(-0.05, -0.06, -0.05, -0.2);
        c.lineTo(0.05, -0.2);
        c.quadraticCurveTo(0.05, -0.06, 0.24, 0);
        c.closePath();
      });
      pen.box(crust, -0.38, -0.62, 0.76, 0.4, 0.03);
      pen.flat(cream, -0.38, -0.45, 0.76, 0.05);
      pen.flat(red, -0.38, -0.4, 0.76, 0.03);
      pen.form(pink, (c) => {
        c.moveTo(-0.4, -0.63);
        c.quadraticCurveTo(-0.4, -0.72, -0.3, -0.72);
        c.lineTo(0.3, -0.72);
        c.quadraticCurveTo(0.4, -0.72, 0.4, -0.63);
        for (let i = 0; i < 5; i++) {
          const x = 0.4 - i * 0.16;
          c.quadraticCurveTo(x, -0.63 + [0.16, 0.08, 0.2, 0.1, 0.17][i], x - 0.08, -0.6 + [0.04, 0.02, 0.05, 0.02, 0.04][i]);
          c.quadraticCurveTo(x - 0.12, -0.58, x - 0.16, -0.63);
        }
        c.closePath();
      });
      for (const x of [-0.28, -0.09, 0.1, 0.29]) {
        pen.disc(cream, x, -0.73, 0.075, 0.045);
        pen.at(x, -0.76, 1, (berry) => {
          berry.blob(red, [[-0.06, -0.06], [0.06, -0.06], [0.05, 0.01], [0, 0.05], [-0.05, 0.01]], 0.018);
          berry.facet(green, [-0.05, -0.065], [0, -0.1], [0.05, -0.065], [0, -0.045]);
        });
      }
      pen.form(blue, (c) => {
        c.moveTo(-0.5, -0.24);
        c.lineTo(0.5, -0.24);
        for (let i = 0; i < 8; i++) c.quadraticCurveTo(0.5 - (i + 0.5) * 0.125, -0.12, 0.5 - (i + 1) * 0.125, -0.19);
        c.closePath();
      });
      for (let i = 0; i < 7; i++) pen.disc(cream, -0.375 + i * 0.125, -0.2, 0.016);
    },
  },
  { // Guitar
    wide: 1.6,
    high: 0.56,
    draw: (pen, { crust, wood, line, red, cream }) => {
      pen.at(0, -0.28, 1, (p) => {
        p.box(wood, 0.04, -0.05, 0.6, 0.09, 0.01);
        p.box(red, 0.62, -0.075, 0.18, 0.14, 0.03);
        for (const x of [0.67, 0.75]) for (const s of [-1, 1]) p.ball(cream, x, s * 0.095 - 0.005, 0.022, undefined, 0, 0.014);
        const body: Dot[] = [[-0.78, 0], [-0.72, -0.2], [-0.52, -0.27], [-0.34, -0.19], [-0.2, -0.16], [-0.04, -0.21], [0.09, -0.13], [0.12, 0], [0.09, 0.13], [-0.04, 0.21], [-0.2, 0.16], [-0.34, 0.19], [-0.52, 0.27], [-0.72, 0.2]];
        p.blob(crust, body);
        p.clip((c) => traceSmooth(c, body), () => p.stroke(light(p.look, crust, 0.5), 0.05, (c) => traceSmooth(c, body)));
        p.ball(line, -0.14, 0, 0.09, undefined, 0, 0);
        p.arc(red, 0.02, -0.14, 0, 0.115, 0, TAU);
        p.box(wood, -0.56, -0.09, 0.05, 0.18, 0.015, 0.016);
        for (const y of [-0.03, -0.01, 0.01, 0.03]) p.line(cream, 0.007, [-0.54, y], [0.72, y * 0.8]);
        for (let i = 0; i < 5; i++) p.line(cream, 0.009, [0.14 + i * 0.1, -0.045], [0.14 + i * 0.1, 0.035]);
      });
    },
  },
  { // The hat of the sleeper
    wide: 1.15,
    high: 0.5,
    draw: (pen, { gold, red }) => {
      pen.ball(gold, 0, -0.12, 0.57, 0.12);
      const dome = (c: Ctx) => {
        c.moveTo(-0.31, -0.14);
        c.bezierCurveTo(-0.32, -0.58, -0.16, -0.53, 0, -0.5);
        c.bezierCurveTo(0.16, -0.53, 0.32, -0.58, 0.31, -0.14);
        c.quadraticCurveTo(0, -0.05, -0.31, -0.14);
      };
      pen.form(gold, dome);
      pen.clip(dome, () => {
        for (let i = -4; i < 5; i++) pen.line(deep(pen.look, gold, 0.24), 0.01, [i * 0.08, -0.6], [i * 0.08, 0]);
        pen.stroke(red, 0.1, (c) => {
          c.moveTo(-0.33, -0.18);
          c.quadraticCurveTo(0, -0.09, 0.33, -0.18);
        });
      });
      for (const r of [0.38, 0.48]) pen.stroke(deep(pen.look, gold, 0.24), 0.01, (c) => c.ellipse(0, -0.12, r, r * 0.2, 0, 0.1, Math.PI - 0.1));
    },
  },
  { // Sandwich
    wide: 0.85,
    high: 0.52,
    draw: (pen, { crust, cream, green, red, gold }) => {
      pen.poly(crust, [[-0.42, -0.02], [0.42, -0.02], [0.42, -0.1], [-0.42, -0.1]]);
      pen.form(green, (c) => {
        c.moveTo(-0.44, -0.1);
        for (let i = 0; i < 8; i++) c.quadraticCurveTo(-0.44 + (i + 0.5) * 0.11, i % 2 ? -0.03 : -0.17, -0.44 + (i + 1) * 0.11, -0.1);
        c.lineTo(0.42, -0.17);
        c.lineTo(-0.42, -0.17);
        c.closePath();
      }, 0.018);
      pen.box(red, -0.4, -0.2, 0.8, 0.05, 0.02, 0.016);
      pen.poly(gold, [[-0.42, -0.2], [0.42, -0.2], [0.36, -0.25], [0.2, -0.25], [0.12, -0.12], [0.04, -0.25], [-0.38, -0.25]], 0.016);
      pen.form(crust, (c) => {
        c.moveTo(-0.42, -0.25);
        c.quadraticCurveTo(-0.46, -0.5, -0.2, -0.5);
        c.quadraticCurveTo(0, -0.55, 0.2, -0.5);
        c.quadraticCurveTo(0.46, -0.5, 0.42, -0.25);
        c.closePath();
      });
      for (const [x, y] of [[-0.2, -0.41], [-0.05, -0.45], [0.1, -0.4], [0.24, -0.43]]) pen.disc(cream, x, y, 0.024, 0.013, x * 2);
    },
  },
  { // Banana
    wide: 0.95,
    high: 0.4,
    draw: (pen, { gold, line }) => {
      pen.limb(gold, [[-0.44, -0.34], [-0.28, -0.14], [0.02, -0.08], [0.3, -0.16], [0.44, -0.34]], [0.03, 0.085, 0.095, 0.08, 0.03]);
      pen.curve(deep(pen.look, gold, 0.28), 0.016, [[-0.42, -0.33], [-0.24, -0.15], [0.02, -0.1], [0.28, -0.18], [0.43, -0.33]]);
      pen.limb(line, [[0.44, -0.34], [0.46, -0.41]], [0.028, 0.03], 0);
    },
  },
  { // Cheese
    wide: 0.85,
    high: 0.5,
    draw: (pen, { gold }) => {
      const { look } = pen;
      pen.poly(light(look, gold, 0.4), [[-0.42, -0.26], [0.16, -0.48], [0.42, -0.3]]);
      const side = (c: Ctx) => c.roundRect(-0.42, -0.29, 0.84, 0.28, 0.02);
      pen.form(gold, side);
      pen.clip(side, () => {
        for (const [x, y, r] of [[-0.24, -0.16, 0.06], [0.02, -0.08, 0.05], [0.12, -0.24, 0.07], [0.33, -0.12, 0.045], [-0.08, -0.29, 0.045]]) {
          pen.disc(deep(look, gold, 0.34), x, y, r);
          pen.disc(deep(look, gold, 0.18), x + 0.012, y + 0.014, r * 0.8);
        }
      });
    },
  },
  { // Grapes
    wide: 0.95,
    high: 0.5,
    draw: (pen, { green, wood }) => {
      const { look } = pen;
      const grape = look.single ? look.brights[1] : near(look, 285, 0.4);
      pen.limb(wood, [[0.36, -0.28], [0.5, -0.4]], [0.022, 0.028]);
      pen.blob(green, [[0.3, -0.36], [0.24, -0.52], [0.42, -0.54], [0.5, -0.46], [0.44, -0.34]]);
      const rows: readonly Dot[] = [[-0.38, -0.1], [-0.25, -0.2], [-0.23, -0.07], [-0.1, -0.29], [-0.1, -0.15], [0.05, -0.08], [0.06, -0.33], [0.05, -0.2], [0.2, -0.12], [0.22, -0.36], [0.21, -0.24], [0.33, -0.2], [0.34, -0.32]];
      rows.forEach(([x, y], i) => {
        pen.ball(i % 3 ? grape : light(look, grape, 0.16), x, y, 0.085);
        pen.disc(light(look, grape, 0.6), x - 0.026, y - 0.03, 0.018);
      });
    },
  },
  { // Cupcake
    wide: 0.55,
    high: 0.68,
    draw: (pen, { red, cream, pink, blue }) => {
      pen.poly(blue, [[-0.18, -0.01], [0.18, -0.01], [0.26, -0.27], [-0.26, -0.27]]);
      for (const x of [-0.14, -0.05, 0.05, 0.14]) pen.line(light(pen.look, blue, 0.5), 0.02, [x * 0.9, -0.03], [x * 1.3, -0.25]);
      for (const [y, w] of [[-0.31, 0.27], [-0.42, 0.21], [-0.52, 0.13]]) pen.limb(pink, [[-w + 0.06, y + 0.02], [w - 0.06, y - 0.02]], [0.075, 0.075]);
      for (const [x, y, k] of [[-0.12, -0.33, 0], [0.12, -0.36, 1], [0.02, -0.42, 1], [-0.07, -0.5, 0]]) pen.disc(k ? cream : blue, x, y, 0.017);
      pen.ball(red, 0, -0.62, 0.055);
    },
  },
  { // Teapot
    wide: 0.95,
    high: 0.62,
    draw: (pen, { green, cream, gold }) => {
      pen.stroke(pen.look.ink, 0.1, (c) => c.ellipse(-0.33, -0.27, 0.12, 0.14, 0, 0, TAU));
      pen.stroke(green, 0.06, (c) => c.ellipse(-0.33, -0.27, 0.12, 0.14, 0, 0, TAU));
      pen.limb(green, [[0.22, -0.2], [0.36, -0.26], [0.44, -0.44]], [0.08, 0.05, 0.035]);
      pen.ball(green, 0, -0.25, 0.31, 0.25);
      pen.stroke(cream, 0.03, (c) => c.ellipse(0, -0.25, 0.29, 0.08, 0, 0.12, Math.PI - 0.12));
      for (let i = 0; i < 5; i++) pen.disc(cream, -0.2 + i * 0.1, -0.27 + Math.abs(i - 2) * 0.012, 0.024);
      pen.form(green, (c) => c.ellipse(0, -0.46, 0.18, 0.07, 0, Math.PI, 0));
      pen.ball(gold, 0, -0.56, 0.045);
    },
  },
  { // Shoe, with its lace trailing
    wide: 0.95,
    high: 0.5,
    draw: (pen, { red, cream, blue }) => {
      pen.form(red, (c) => {
        c.moveTo(-0.44, -0.1);
        c.lineTo(-0.44, -0.44);
        c.quadraticCurveTo(-0.3, -0.38, -0.14, -0.45);
        c.quadraticCurveTo(-0.02, -0.3, 0.2, -0.27);
        c.quadraticCurveTo(0.46, -0.24, 0.45, -0.1);
        c.closePath();
      });
      pen.form(cream, (c) => {
        c.moveTo(0.22, -0.1);
        c.quadraticCurveTo(0.24, -0.26, 0.36, -0.22);
        c.quadraticCurveTo(0.46, -0.18, 0.45, -0.1);
        c.closePath();
      }, 0.016);
      pen.box(cream, -0.46, -0.12, 0.93, 0.11, 0.05);
      pen.line(blue, 0.022, [-0.42, -0.055], [0.42, -0.055]);
      for (let i = 0; i < 4; i++) pen.line(cream, 0.024, [-0.13 + i * 0.075, -0.4 + i * 0.045], [-0.19 + i * 0.08, -0.29 + i * 0.03]);
      pen.curve(cream, 0.018, [[-0.12, -0.42], [-0.02, -0.54], [0.06, -0.46], [0.16, -0.5]]);
    },
  },
  { // Croissant
    wide: 0.9,
    high: 0.4,
    draw: (pen, { crust }) => {
      const parts: readonly (readonly [number, number, number, number, number])[] = [[-0.38, -0.08, 0.08, 0.06, -0.7], [0.38, -0.08, 0.08, 0.06, 0.7], [-0.27, -0.16, 0.1, 0.13, -0.5], [0.27, -0.16, 0.1, 0.13, 0.5], [-0.14, -0.21, 0.11, 0.17, -0.25], [0.14, -0.21, 0.11, 0.17, 0.25], [0, -0.22, 0.12, 0.19, 0]];
      for (const [x, y, rx, ry, turn] of parts) {
        pen.ball(crust, x, y, rx, ry, turn);
        pen.disc(light(pen.look, crust, 0.35), x, y - ry * 0.35, rx * 0.5, ry * 0.3, turn);
      }
    },
  },
  { // Sunglasses
    wide: 1.0,
    high: 0.36,
    draw: (pen, { red, blue }) => {
      pen.curve(deep(pen.look, red, 0.3), 0.03, [[-0.4, -0.28], [-0.2, -0.36], [0.05, -0.34]]);
      for (const s of [-1, 1]) {
        pen.box(red, s * 0.24 - 0.21, -0.32, 0.42, 0.3, [0.06, 0.06, 0.14, 0.14]);
        pen.box(deep(pen.look, blue, 0.3), s * 0.24 - 0.155, -0.27, 0.31, 0.2, [0.03, 0.03, 0.1, 0.1], 0.014);
        pen.facet(light(pen.look, blue, 0.4), [s * 0.24 - 0.06, -0.26], [s * 0.24 + 0.01, -0.26], [s * 0.24 - 0.05, -0.09], [s * 0.24 - 0.1, -0.12]);
      }
      pen.arc(red, 0.045, 0, -0.22, 0.05, Math.PI, 0);
    },
  },
  { // Alarm clock; nobody may hear it
    wide: 0.6,
    high: 0.72,
    draw: (pen, { gold, cream, line, blue }) => {
      for (const s of [-1, 1]) {
        pen.limb(line, [[s * 0.16, -0.12], [s * 0.22, -0.01]], [0.025, 0.02], 0);
        pen.at(s * 0.17, -0.58, 1, (p) => p.form(gold, (c) => c.arc(0, 0, 0.11, Math.PI, 0)), s * 0.6);
      }
      pen.arc(line, 0.024, 0, -0.6, 0.08, Math.PI, 0);
      pen.ball(blue, 0, -0.33, 0.27);
      pen.ball(cream, 0, -0.33, 0.21, undefined, 0, 0.016);
      for (let i = 0; i < 12; i++) pen.line(line, i % 3 ? 0.01 : 0.02, polar(0.185, (i / 12) * TAU, 0, -0.33), polar(0.155, (i / 12) * TAU, 0, -0.33));
      pen.line(line, 0.024, [0, -0.33], [0.07, -0.42]);
      pen.line(line, 0.018, [0, -0.33], [-0.02, -0.19]);
    },
  },
  { // Radio that still plays
    wide: 0.9,
    high: 0.62,
    draw: (pen, { red, cream, line, gold, steel }) => {
      pen.line(steel, 0.018, [0.3, -0.42], [0.42, -0.72]);
      pen.disc(steel, 0.42, -0.72, 0.024);
      pen.stroke(line, 0.03, (c) => c.roundRect(-0.24, -0.52, 0.48, 0.16, 0.04));
      pen.box(red, -0.42, -0.44, 0.84, 0.43, 0.07);
      pen.ball(cream, -0.19, -0.21, 0.155, undefined, 0, 0.016);
      for (const r of [0.04, 0.08, 0.12]) pen.arc(line, 0.012, -0.19, -0.21, r, 0, TAU);
      pen.box(gold, 0.04, -0.37, 0.31, 0.12, 0.02, 0.014);
      for (let i = 0; i < 7; i++) pen.line(line, 0.008, [0.08 + i * 0.038, -0.35], [0.08 + i * 0.038, i % 2 ? -0.31 : -0.33]);
      pen.line(line, 0.012, [0.23, -0.36], [0.23, -0.26]);
      for (const x of [0.11, 0.27]) pen.ball(cream, x, -0.12, 0.05, undefined, 0, 0.014);
    },
  },
  { // Pretzel
    wide: 0.8,
    high: 0.56,
    draw: (pen, { crust, cream }) => {
      const loop: Dot[] = [[-0.12, -0.08], [0.06, -0.24], [0.26, -0.42], [0.36, -0.22], [0.22, -0.06], [0, -0.05], [-0.22, -0.06], [-0.36, -0.22], [-0.26, -0.42], [-0.06, -0.24], [0.12, -0.08]];
      pen.curve(deep(pen.look, crust, 0.72), 0.135, loop);
      pen.curve(crust, 0.1, loop);
      for (const [x, y] of [[-0.34, -0.26], [-0.26, -0.42], [0.28, -0.4], [0.35, -0.2], [0.14, -0.04], [-0.16, -0.05], [0, -0.17]]) pen.disc(cream, x, y, 0.017);
    },
  },
  { // Doughnut on its edge
    wide: 0.62,
    high: 0.62,
    draw: (pen, { crust, pink, blue, cream, gold }) => {
      const ring = (r: number, hole: number) => (c: Ctx) => {
        c.arc(0, -0.3, r, 0, TAU);
        c.moveTo(hole, -0.3);
        c.arc(0, -0.3, hole, 0, TAU, true);
      };
      pen.form(crust, ring(0.3, 0.09));
      const icing: Dot[] = Array.from({ length: 14 }, (_, i) => polar(i % 2 ? 0.235 : 0.27, (i / 14) * TAU, 0, -0.3));
      pen.form(pink, (c) => {
        traceSmooth(c, icing);
        c.moveTo(0.115, -0.3);
        c.arc(0, -0.3, 0.115, 0, TAU, true);
      }, 0.014);
      for (let i = 0; i < 13; i++) {
        const [x, y] = polar(i % 2 ? 0.16 : 0.205, i * 1.05, 0, -0.3);
        pen.line([blue, cream, gold][i % 3], 0.022, [x, y], polar(0.04, i * 2.1, x, y));
      }
    },
  },
  { // Jar of jam
    wide: 0.55,
    high: 0.66,
    draw: (pen, { red, cream, gold, green }) => {
      pen.box(light(pen.look, red, 0.3), -0.23, -0.48, 0.46, 0.47, 0.09);
      pen.flat(red, -0.2, -0.4, 0.4, 0.36, 0.07);
      pen.box(cream, -0.16, -0.32, 0.32, 0.2, 0.02, 0.014);
      pen.ball(red, 0, -0.21, 0.06, undefined, 0, 0.014);
      pen.facet(green, [0, -0.25], [0.06, -0.3], [0.03, -0.24]);
      pen.form(gold, (c) => {
        c.moveTo(-0.2, -0.62);
        c.quadraticCurveTo(0, -0.68, 0.2, -0.62);
        c.lineTo(0.3, -0.44);
        for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.25 - i * 0.1, -0.4, 0.2 - i * 0.1, -0.45);
        c.closePath();
      });
      for (const [x, y] of [[-0.13, -0.57], [0.02, -0.53], [0.15, -0.58], [-0.2, -0.49], [0.2, -0.49]]) pen.disc(red, x, y, 0.022);
      pen.line(cream, 0.024, [-0.21, -0.5], [0.21, -0.5]);
    },
  },
  { // Camera with proof of the crime
    wide: 0.8,
    high: 0.5,
    draw: (pen, { blue, steel, line, cream, red }) => {
      pen.curve(line, 0.022, [[-0.36, -0.34], [-0.56, -0.2], [-0.5, -0.02], [-0.6, 0.06]]);
      pen.box(steel, -0.13, -0.49, 0.26, 0.14, 0.03);
      pen.box(blue, -0.38, -0.4, 0.76, 0.39, 0.06);
      pen.flat(steel, -0.38, -0.36, 0.76, 0.07);
      pen.ball(steel, 0, -0.2, 0.16);
      pen.ball(line, 0, -0.2, 0.115, undefined, 0, 0);
      pen.arc(light(pen.look, blue, 0.5), 0.02, 0, -0.2, 0.075, 3.4, 4.8);
      pen.box(cream, 0.22, -0.37, 0.1, 0.07, 0.01, 0.012);
      pen.disc(red, -0.28, -0.43, 0.04, 0.03);
    },
  },
];

// ── Ants, one unit long. They stand on y = 0 and look to the right. ─────────

interface Ant {
  body: string;
  mask: string;
  /** 0 bare, 1 mask, 2 cap, 3 bobble hat, 4 headscarf */
  dress: number;
  step: number;
  /** Arms in the air */
  arms?: 'up' | 'glass' | 'point';
  rear?: boolean;
}

function drawAnt(pen: Pen, x: number, y: number, size: number, { body, mask, dress, step, arms, rear = false }: Ant, turn = 0, mirror = false) {
  pen.at(x, y, size, (p) => {
    const { look } = p;
    const far = deep(look, body, 0.3);
    const pace = (k: number) => Math.sin(step * TAU + k * 2.4) * 0.09;
    const lift = (k: number) => Math.max(0, Math.cos(step * TAU + k * 2.4)) * -0.06;
    const leg = (hip: number, foot: number, k: number, near: boolean) => {
      const end: Dot = [foot + pace(k), lift(k)];
      p.limb(near ? body : far, [[hip, -0.29], [mix(hip, end[0], 0.62), -0.42], end], [0.032, 0.024, 0.018], 0.03);
    };
    const [headX, headY] = arms || rear ? [0.31, -0.6] : [0.4, -0.45];
    const front = arms ? 0 : 1;
    leg(0.02, -0.3, 1, false);
    leg(0.1, 0.08, 2.2, false);
    if (front) leg(0.18, 0.44, 3.4, false);
    else {
      const reach: Dot = arms === 'up' ? [0.02, -0.92] : arms === 'glass' ? [0.6, -0.66] : [0.62, -0.78];
      p.limb(far, [[0.14, -0.42], [arms === 'up' ? -0.04 : 0.34, -0.5], reach], [0.032, 0.026, 0.022], 0.03);
    }
    // Waist, tail end, chest
    p.ball(body, -0.13, -0.32, 0.07, 0.06);
    p.at(-0.42, -0.35, 1, (tail) => {
      tail.ball(body, 0, 0, 0.29, 0.2);
      for (const k of [-0.07, 0.08]) tail.stroke(far, 0.03, (c) => c.ellipse(k, 0, 0.07, 0.18, 0, -Math.PI / 2, Math.PI / 2, true));
      tail.disc(light(look, body, 0.42), -0.06, -0.11, 0.09, 0.034, -0.2);
    }, arms || rear ? -0.12 : 0.08);
    p.ball(body, 0.08, -0.36, 0.17, 0.12, arms || rear ? -0.6 : -0.15);
    leg(-0.02, -0.18, 0, true);
    leg(0.08, 0.2, 4.2, true);
    if (front) leg(0.2, 0.32, 5.4, true);
    // Head
    p.at(headX, headY, 1, (head) => {
      for (const [dx, dy] of [[0.1, -0.3], [0.24, -0.24]]) {
        head.curve(body, 0.034, [[0.05, -0.12], [dx, dy], [dx + 0.15, dy + 0.03]]);
        head.disc(body, dx + 0.16, dy + 0.04, 0.032);
      }
      head.ball(body, 0, 0, 0.2, 0.18, 0.1);
      if (dress === 1) {
        head.limb(mask, [[-0.17, -0.02], [0, -0.06], [0.17, -0.04]], [0.045, 0.062, 0.05], 0.02);
        head.poly(mask, [[-0.16, -0.03], [-0.33, -0.12], [-0.32, 0.02]], 0.02);
      }
      for (const dx of [0.02, 0.13]) {
        head.disc(look.pale, dx, -0.045, 0.045, 0.052);
        head.disc(look.ink, dx + 0.015, -0.045, 0.024, 0.03);
      }
      head.arc(distinct(body, [look.ink, look.pale], 90), 0.02, 0.08, 0.04, 0.07, 0.3, 2.2);
      if (dress === 2) {
        head.form(mask, (c) => {
          c.moveTo(-0.17, -0.09);
          c.bezierCurveTo(-0.18, -0.29, 0.14, -0.3, 0.16, -0.11);
          c.quadraticCurveTo(0, -0.16, -0.17, -0.09);
        });
        head.limb(mask, [[0.12, -0.13], [0.29, -0.13]], [0.03, 0.02], 0.02);
      } else if (dress === 3) {
        head.form(mask, (c) => {
          c.moveTo(-0.18, -0.08);
          c.bezierCurveTo(-0.17, -0.34, 0.14, -0.34, 0.17, -0.1);
          c.quadraticCurveTo(0, -0.15, -0.18, -0.08);
        });
        head.limb(light(look, mask, 0.6), [[-0.17, -0.1], [0, -0.14], [0.16, -0.11]], [0.03, 0.03, 0.03], 0.02);
        head.ball(light(look, mask, 0.6), -0.02, -0.31, 0.06);
      } else if (dress === 4) {
        head.form(mask, (c) => {
          c.moveTo(0.14, -0.13);
          c.bezierCurveTo(0.05, -0.27, -0.2, -0.24, -0.2, 0.02);
          c.quadraticCurveTo(-0.12, -0.12, 0.14, -0.13);
        });
        head.poly(mask, [[-0.19, -0.02], [-0.34, -0.03], [-0.29, 0.1]], 0.02);
      }
    });
    if (arms) {
      const reach: Dot = arms === 'up' ? [0.24, -0.94] : arms === 'glass' ? [0.56, -0.62] : [0.3, -0.24];
      p.limb(body, [[0.12, -0.4], [arms === 'up' ? 0.12 : 0.36, arms === 'point' ? -0.24 : -0.52], reach], [0.034, 0.028, 0.024], 0.03);
      if (arms === 'glass') {
        p.limb(mask, [[0.5, -0.68], [0.78, -0.76]], [0.04, 0.055]);
        p.limb(mask, [[0.78, -0.76], [1.0, -0.82]], [0.065, 0.075]);
        p.disc(look.pale, 1.0, -0.82, 0.03, 0.07, -0.25);
      }
    }
  }, turn, mirror, 0.05);
}

// ── The scene of the crime ─────────

interface Heist {
  look: Look;
  box: Pantry;
  size: number;
  /** An ant of this row, with its own clothes */
  ant: (pen: Pen, x: number, y: number, k: number, more?: Partial<Ant> & { size?: number; mirror?: boolean; turn?: number }) => void;
  shade: (pen: Pen, x: number, y: number, rx: number) => void;
}

/** A line of ants under one thing. The outer ones walk, the ones below hold it up. */
function convoy(pen: Pen, heist: Heist, { wide, high, draw }: Loot, own: readonly number[]) {
  const { size, ant, shade, box } = heist;
  const top = -0.9 * size;
  const count = Math.max(2, Math.round((wide * 0.9) / (size * 0.98)));
  const gap = (wide * 0.86) / count;
  shade(pen, 0, 0.01, wide * 0.56);
  for (let i = 0; i < count; i++) ant(pen, (i + 0.5 - count / 2) * gap - size * 0.1, 0, i, { arms: 'up' });
  pen.at(0, top, 1, (p) => draw(p, box), (own[0] - 0.5) * 0.16);
  // Somebody up there gives orders, or enjoys the ride
  if (own[1] < 0.55 && high < 0.75) ant(pen, (own[2] - 0.6) * wide * 0.36, top - high * 0.93, 7, { rear: own[3] < 0.5, arms: own[3] < 0.5 ? undefined : 'point', size: size * 0.86, mirror: own[2] < 0.3 });
}

/** Small finds that one ant carries alone */
function crumb(pen: Pen, { red, gold, green, cream, crust, line }: Pantry, x: number, y: number, kind: number) {
  pen.at(x, y, 1, (p) => {
    if (kind === 0) {
      p.curve(green, 0.02, [[0, -0.1], [0.03, -0.19], [0.1, -0.23]]);
      p.ball(red, 0, -0.07, 0.072);
      p.disc(light(p.look, red, 0.6), -0.024, -0.096, 0.016);
    } else if (kind === 1) p.poly(cream, [[-0.1, 0], [-0.1, -0.13], [0.09, -0.15], [0.11, -0.01]]);
    else if (kind === 2) {
      p.poly(gold, [[-0.13, -0.01], [0.13, -0.01], [0.1, -0.14]]);
      p.disc(deep(p.look, gold, 0.3), 0.04, -0.05, 0.022);
    } else if (kind === 3) {
      p.blob(green, [[-0.15, -0.03], [-0.04, -0.14], [0.16, -0.12], [0.06, -0.01]]);
      p.curve(light(p.look, green, 0.5), 0.012, [[-0.13, -0.04], [0.02, -0.08], [0.14, -0.11]]);
    } else if (kind === 4) {
      p.ball(crust, 0, -0.085, 0.1, 0.085);
      for (const [dx, dy] of [[-0.04, -0.1], [0.03, -0.06], [0.04, -0.12]]) p.disc(line, dx, dy, 0.016);
    } else {
      p.ball(cream, 0, -0.09, 0.09);
      p.disc(gold, 0.01, -0.09, 0.045);
    }
  });
}

const cloth = (pen: Pen, color: string, other: string, x: number, y: number, w: number, h: number) => {
  pen.box(color, x, y, w, h, 0.03);
  for (let i = 1; i < 5; i += 2) pen.flat(other, x + (w * i) / 5, y + 0.01, w / 5, h - 0.02);
};

interface Act {
  wide: number;
  draw: (pen: Pen, heist: Heist, own: readonly number[]) => void;
}

const ACTS: readonly Act[] = [
  { // A lookout on the bottle, and one who climbs up to relieve him
    wide: 1.25,
    draw: (pen, { box, ant, shade, size }) => {
      const { look } = pen;
      const glass = box.green;
      const tall = 0.84;
      shade(pen, 0, 0, 0.42);
      const bottle = (c: Ctx) => {
        c.moveTo(-0.24, 0);
        c.lineTo(-0.24, -0.5);
        c.quadraticCurveTo(-0.23, -0.68, -0.09, -0.76);
        c.lineTo(-0.085, -0.96);
        c.lineTo(0.085, -0.96);
        c.lineTo(0.09, -0.76);
        c.quadraticCurveTo(0.23, -0.68, 0.24, -0.5);
        c.lineTo(0.24, 0);
        c.closePath();
      };
      pen.at(0, 0, tall, (p) => {
      p.form(glass, bottle);
      p.clip(bottle, () => {
        p.flat(deep(look, glass, 0.32), 0.1, -1, 0.2, 1);
        p.flat(light(look, glass, 0.55), -0.19, -0.6, 0.045, 0.52, 0.02);
      });
      p.box(box.cream, -0.24, -0.46, 0.48, 0.28, 0.01);
      p.blob(box.gold, [[-0.14, -0.3], [-0.06, -0.38], [0.08, -0.38], [0.14, -0.3], [0.05, -0.25], [-0.07, -0.25]], 0.016);
      p.box(box.wood, -0.1, -1.02, 0.2, 0.08, 0.02);
      });
      ant(pen, -0.03, -1.02 * tall, 5, { arms: 'glass', dress: 2 });
      // Thread from the sewing kit
      pen.curve(box.cream, 0.018, [[0.08, -0.82], [0.27, -0.6], [0.31, -0.26], [0.42, 0]]);
      ant(pen, 0.32, -0.2, 3, { turn: -1.45, size: size * 0.9 });
      ant(pen, -0.42, 0, 4, {});
    },
  },
  { // The boss explains the plan
    wide: 2.3,
    draw: (pen, { box, ant, shade, size, look }) => {
      shade(pen, -0.1, 0, 0.95);
      // A lump of sugar as a stage
      for (const [x, y, w] of [[-0.86, 0, 0.36], [-0.5, 0, 0.36], [-0.68, -0.27, 0.36]]) {
        pen.box(box.cream, x - w / 2, y - 0.27, w, 0.27, 0.03);
        for (const [dx, dy] of [[-0.09, -0.08], [0.06, -0.15], [0.1, -0.06], [-0.04, -0.2]]) pen.disc(deep(look, box.cream, 0.16), x + dx, y + dy, 0.012);
      }
      ant(pen, -0.7, -0.54, 8, { size: size * 1.35, arms: 'point', dress: 2 });
      const tip: Dot = [0.14, -0.72];
      pen.line(look.ink, 0.034, [-0.7 + size * 0.8, -0.54 - size * 1.0], tip);
      pen.line(box.gold, 0.016, [-0.7 + size * 0.8, -0.54 - size * 1.0], tip);
      // The map: a blanket, a tree, a way and a cross
      pen.at(0.42, -0.33, 1, (map) => {
        for (const s of [-1, 1]) map.limb(box.wood, [[s * 0.3, 0.33], [s * 0.24, -0.4]], [0.025, 0.02]);
        map.poly(box.cream, [[-0.42, 0.12], [-0.4, -0.56], [-0.14, -0.6], [0.14, -0.55], [0.42, -0.6], [0.43, 0.08], [0.14, 0.13], [-0.14, 0.08]]);
        map.facet(deep(look, box.cream, 0.1), [-0.14, -0.6], [0.14, -0.55], [0.14, 0.13], [-0.14, 0.08]);
        map.poly(box.gold, [[0.04, -0.5], [0.36, -0.53], [0.37, -0.26], [0.06, -0.23]], 0.016);
        for (const k of [0.2, 0.4, 0.6, 0.8]) map.line(box.cream, 0.014, [mix(0.04, 0.36, k), mix(-0.5, -0.53, k)], [mix(0.06, 0.37, k), mix(-0.23, -0.26, k)]);
        for (const k of [0.25, 0.5, 0.75]) map.line(box.cream, 0.014, [0.045, mix(-0.5, -0.23, k)], [0.365, mix(-0.53, -0.26, k)]);
        for (const [x, y] of [[-0.3, -0.42], [-0.2, -0.36]]) {
          map.line(box.wood, 0.02, [x, y], [x, y + 0.1]);
          map.ball(box.green, x, y - 0.02, 0.06, undefined, 0, 0.014);
        }
        const way: Dot[] = [[-0.3, -0.1], [-0.12, -0.02], [0.06, -0.12], [0.0, -0.24], [0.14, -0.34]];
        sampleLimb(way, [1], 4).forEach(([x, y], i) => i % 2 || map.disc(look.ink, x, y, 0.018));
        for (const s of [-1, 1]) map.line(box.red, 0.034, [0.15, -0.38 - s * 0.05], [0.25, -0.38 + s * 0.05]);
        map.blob(box.blue, [[-0.36, 0.02], [-0.26, -0.04], [-0.16, 0.0], [-0.24, 0.06]], 0.012);
      });
      ant(pen, 1.02, 0, 1, { mirror: true, rear: true });
      ant(pen, -0.15, 0, 2, { rear: true, size: size * 0.9 });
    },
  },
  { // A bridge of ants from cup to cup
    wide: 2.5,
    draw: (pen, { box, ant, shade, size, look }) => {
      pen.form(withAlpha(box.red, 0.75), (c) => traceSmooth(c, [[-0.55, 0], [-0.3, -0.07], [0.1, -0.05], [0.5, -0.08], [0.66, 0.02], [0.36, 0.09], [-0.1, 0.07], [-0.4, 0.1]]), 0);
      pen.curve(light(look, box.red, 0.6), 0.018, [[-0.36, 0], [-0.2, -0.03], [-0.04, -0.01]]);
      for (const [s, tone] of [[-1, box.blue], [1, box.gold]] as const) pen.at(s * 0.92, 0, 1, (cup) => {
        shade(cup, 0, 0, 0.34);
        cup.stroke(look.ink, 0.1, (c) => c.ellipse(0.29, -0.3, 0.1, 0.12, 0, 0, TAU));
        cup.stroke(tone, 0.055, (c) => c.ellipse(0.29, -0.3, 0.1, 0.12, 0, 0, TAU));
        const body = (c: Ctx) => {
          c.moveTo(-0.3, -0.52);
          c.quadraticCurveTo(-0.3, -0.04, -0.16, 0);
          c.lineTo(0.16, 0);
          c.quadraticCurveTo(0.3, -0.04, 0.3, -0.52);
          c.closePath();
        };
        cup.form(tone, body);
        cup.clip(body, () => {
          for (let i = -3; i < 4; i++) cup.ball(box.cream, i * 0.12, -0.26 + (i % 2 ? 0.05 : -0.05), 0.035, undefined, 0, 0);
          cup.line(box.cream, 0.03, [-0.4, -0.44], [0.4, -0.44]);
        });
        cup.ball(box.cream, 0, -0.52, 0.3, 0.05);
      }, 0, s < 0);
      // Head to tail, they hold each other
      const count = Math.max(4, Math.round(1.28 / (size * 0.72)));
      const at = (t: number): Dot => [mix(-0.66, 0.66, t), -0.5 + Math.sin(t * Math.PI) * 0.1];
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        ant(pen, at(t)[0] - size * 0.05, at(t)[1] + size * 0.34, i, { turn: Math.cos(t * Math.PI) * 0.22, step: 0.3, dress: 0 });
      }
      ant(pen, -0.36, -0.5 - size * 0.1, 11, { arms: 'up' });
      crumb(pen, box, -0.36 + size * 0.12, -0.5 - size, 0);
      ant(pen, 0.34, -0.5 - size * 0.1, 12, { arms: 'up' });
      crumb(pen, box, 0.34 + size * 0.12, -0.5 - size, 2);
    },
  },
  { // They walk over the hand of the sleeper and take the ring
    wide: 2.9,
    draw: (pen, { box, ant, shade, size, look }, own) => {
      const skin = pick(look.skins, own[4]);
      const sleeve = distinct(skin, [box.blue, box.green, look.ink], 110);
      shade(pen, 0.1, 0.03, 1.2);
      pen.limb(skin, [[-0.6, -0.17], [0.3, -0.16]], [0.17, 0.125]);
      // Fingers from above, a little bent
      const nail = light(look, skin, 0.45);
      for (const [x, y, x1, y1, w] of [[0.62, -0.05, 0.94, 0.05, 0.05], [0.66, -0.13, 1.08, -0.05, 0.056], [0.66, -0.21, 1.12, -0.17, 0.058], [0.62, -0.28, 1.04, -0.29, 0.055]]) {
        pen.limb(skin, [[x - 0.1, y], [mix(x, x1, 0.55), mix(y, y1, 0.5) - 0.02], [x1, y1]], [w, w, w * 0.86]);
        pen.disc(nail, x1 + 0.012, y1 - 0.006, 0.026, 0.02);
        pen.line(deep(look, skin, 0.3), 0.01, [mix(x, x1, 0.5), mix(y, y1, 0.5) - w * 0.7], [mix(x, x1, 0.52), mix(y, y1, 0.5) + w * 0.3]);
      }
      pen.limb(skin, [[0.34, -0.28], [0.52, -0.4], [0.72, -0.42]], [0.07, 0.06, 0.044]);
      pen.disc(nail, 0.73, -0.43, 0.024, 0.019);
      pen.blob(skin, [[0.2, -0.28], [0.42, -0.33], [0.62, -0.31], [0.66, -0.16], [0.6, -0.01], [0.4, 0.0], [0.2, -0.04]], 0);
      pen.curve(deep(look, skin, 0.3), 0.012, [[0.24, -0.29], [0.4, -0.27], [0.5, -0.32]]);
      const arm: Dot[] = [[-1.35, -0.4], [-0.8, -0.38], [-0.2, -0.35], [0.12, -0.33], [0.16, -0.16], [0.12, 0.02], [-0.3, 0.02], [-0.9, 0.03], [-1.35, 0.03]];
      pen.blob(sleeve, arm);
      pen.clip((c) => traceSmooth(c, arm), () => {
        for (let i = 0; i < 9; i++) pen.line(light(look, sleeve, 0.7), 0.035, [-1.28 + i * 0.17, -0.5], [-1.24 + i * 0.17, 0.1]);
      });
      pen.box(light(look, sleeve, 0.7), 0.06, -0.36, 0.12, 0.4, 0.04);
      ant(pen, 0.38, -0.3, 1, {});
      ant(pen, -0.24, -0.35, 2, { arms: 'up' });
      crumb(pen, box, -0.24 + size * 0.12, -0.35 - size * 0.9, 1);
      ant(pen, 1.22, 0.02, 3, { mirror: true, rear: true, dress: 1 });
      // The basket hides who sleeps there
      pen.at(-1.02, 0.06, 1, (basket) => {
        shade(basket, 0, 0, 0.52);
        basket.stroke(look.ink, 0.1, (c) => c.ellipse(0, -0.58, 0.36, 0.42, 0, Math.PI, 0));
        basket.stroke(box.crust, 0.055, (c) => c.ellipse(0, -0.58, 0.36, 0.42, 0, Math.PI, 0));
        basket.blob(box.red, [[-0.36, -0.56], [-0.2, -0.72], [0.04, -0.66], [0.26, -0.74], [0.38, -0.54], [0, -0.48]]);
        for (const [x, y] of [[-0.2, -0.62], [-0.02, -0.58], [0.22, -0.64]]) basket.disc(box.cream, x, y, 0.028);
        const side = (c: Ctx) => {
          c.moveTo(-0.46, -0.56);
          c.lineTo(0.46, -0.56);
          c.lineTo(0.38, -0.02);
          c.quadraticCurveTo(0, 0.05, -0.38, -0.02);
          c.closePath();
        };
        basket.form(box.crust, side);
        basket.clip(side, () => {
          for (let j = 0; j < 6; j++) for (let i = -5; i < 6; i++) basket.box((i + j) % 2 ? light(look, box.crust, 0.3) : deep(look, box.crust, 0.2), i * 0.1 - 0.045, -0.54 + j * 0.095, 0.09, 0.075, 0.03, 0.008);
        });
        basket.box(deep(look, box.crust, 0.14), -0.49, -0.61, 0.98, 0.09, 0.04);
      });
    },
  },
  { // A tower of ants up to the strawberry
    wide: 1.6,
    draw: (pen, { box, ant, shade, size, look }) => {
      shade(pen, 0.3, 0, 0.5);
      // Jug
      pen.at(0.46, 0, 1, (jug) => {
        jug.stroke(look.ink, 0.1, (c) => c.ellipse(0.27, -0.45, 0.12, 0.2, 0, 0, TAU));
        jug.stroke(box.pink, 0.055, (c) => c.ellipse(0.27, -0.45, 0.12, 0.2, 0, 0, TAU));
        const body = (c: Ctx) => {
          c.moveTo(-0.32, -0.82);
          c.quadraticCurveTo(-0.16, -0.74, -0.2, -0.6);
          c.quadraticCurveTo(-0.36, -0.36, -0.24, -0.02);
          c.lineTo(0.24, -0.02);
          c.quadraticCurveTo(0.36, -0.36, 0.2, -0.6);
          c.lineTo(0.22, -0.8);
          c.closePath();
        };
        jug.form(box.pink, body);
        jug.clip(body, () => {
          for (const y of [-0.52, -0.2]) jug.line(box.cream, 0.035, [-0.5, y], [0.5, y]);
          for (let i = -2; i < 3; i++) jug.ball(box.red, i * 0.14, -0.36, 0.04, undefined, 0, 0.012);
        });
        jug.at(-0.12, -0.86, 1.5, (berry) => {
          berry.blob(box.red, [[-0.09, -0.06], [0.08, -0.08], [0.09, 0.02], [0.0, 0.1], [-0.07, 0.04]], 0.016);
          berry.poly(box.green, [[-0.08, -0.07], [-0.03, -0.14], [0, -0.09], [0.05, -0.14], [0.08, -0.08], [0, -0.05]], 0.01);
          for (const [x, y] of [[-0.03, -0.01], [0.03, 0.0], [0, 0.05]]) berry.disc(box.cream, x, y, 0.009);
        });
      });
      const step = size * 0.48;
      const rows = Math.max(2, Math.min(4, Math.floor(0.62 / step)));
      for (let j = 0; j < rows; j++) for (let i = 0; i < rows - j; i++) ant(pen, -0.1 - (i + j * 0.5) * size * 0.98 + size * 0.1, -j * step, i + j * 3, { step: 0.2 + i * 0.3 });
      ant(pen, -0.1 - (rows - 1) * 0.5 * size * 0.98, -rows * step, 9, { arms: 'up', dress: 1 });
    },
  },
  { // The tea is out. Two row over on a biscuit.
    wide: 2.0,
    draw: (pen, { box, ant, shade, size, look }) => {
      const tea = near(look, 28, 0.44);
      const pool: Dot[] = [[-0.36, -0.08], [-0.1, -0.2], [0.3, -0.17], [0.7, -0.22], [0.94, -0.05], [0.72, 0.1], [0.3, 0.07], [-0.1, 0.12], [-0.4, 0.05]];
      pen.blob(tea, pool, 0.018);
      for (const [x, y] of [[0.02, -0.12], [0.6, -0.14], [0.72, 0.02]]) pen.curve(light(look, tea, 0.45), 0.016, [[x - 0.1, y], [x, y - 0.02], [x + 0.1, y]]);
      pen.at(-0.52, -0.02, 1, (cup) => {
        shade(cup, 0, 0.02, 0.3);
        cup.at(0, -0.24, 1, (p) => {
          p.stroke(look.ink, 0.1, (c) => c.ellipse(0.02, -0.32, 0.12, 0.09, 0, 0, TAU));
          p.stroke(box.gold, 0.055, (c) => c.ellipse(0.02, -0.32, 0.12, 0.09, 0, 0, TAU));
          p.form(box.gold, (c) => {
            c.moveTo(0.28, -0.29);
            c.quadraticCurveTo(-0.2, -0.29, -0.24, -0.14);
            c.lineTo(-0.24, 0.14);
            c.quadraticCurveTo(-0.2, 0.29, 0.28, 0.29);
            c.closePath();
          });
          for (const y of [-0.16, 0, 0.16]) p.disc(box.red, -0.02, y, 0.04);
          p.ball(deep(look, box.gold, 0.45), 0.28, 0, 0.07, 0.29);
          p.ball(tea, 0.29, 0.1, 0.05, 0.18, 0, 0);
        });
      });
      pen.at(0.36, -0.12, 1, (raft) => {
        raft.box(box.crust, -0.36, -0.06, 0.72, 0.1, 0.03);
        for (let i = 0; i < 6; i++) raft.disc(deep(look, box.crust, 0.35), -0.28 + i * 0.11, -0.01, 0.014);
        raft.line(look.ink, 0.03, [0.08, -0.05], [0.08, -0.7]);
        raft.poly(box.cream, [[0.11, -0.68], [0.11, -0.22], [0.42, -0.3]]);
        raft.disc(box.red, 0.2, -0.4, 0.05);
        ant(raft, -0.18, -0.06, 1, { arms: 'point', dress: 2 });
        raft.line(look.ink, 0.034, [-0.06, -0.24], [-0.28, 0.12]);
        ant(raft, 0.24, -0.06, 2, { rear: true, size: size * 0.86 });
      });
    },
  },
  { // Shh! The sleeper turns the head. Somebody already has the hat.
    wide: 3.5,
    draw: (pen, { box, ant, shade, size, look }, own) => {
      pen.at(-0.62, 0, 1, (pen) => {
      shade(pen, 0.7, 0.02, 1.7);
      const skin = pick(look.skins, own[5]);
      const hair = distinct(skin, [pick(look.hairs, own[6]), ...look.hairs, look.ink], 60);
      const coat = distinct(skin, [box.green, box.blue, look.ink], 110);
      // Cushion and shoulder
      const cushion: Dot[] = [[-1.0, -0.5], [-0.5, -0.44], [0.12, -0.5], [0.06, -0.24], [0.14, 0.04], [-0.44, -0.02], [-1.0, 0.04], [-0.93, -0.24]];
      pen.blob(box.gold, cushion);
      pen.clip((c) => traceSmooth(c, cushion), () => cloth(pen, box.gold, light(look, box.gold, 0.55), -1.05, -0.55, 1.25, 0.65));
      const legs = distinct(coat, [box.blue, box.crust, box.red, look.ink], 100);
      // One shoe is on its way to the nest, so there is a sock with a hole
      pen.limb(deep(look, legs, 0.2), [[1.1, -0.16], [1.6, -0.14], [2.12, -0.12]], [0.17, 0.13, 0.09]);
      pen.limb(box.gold, [[2.12, -0.12], [2.3, -0.12], [2.36, -0.26]], [0.08, 0.075, 0.05]);
      pen.disc(skin, 2.355, -0.29, 0.03);
      pen.limb(legs, [[1.05, -0.32], [1.56, -0.42], [2.02, -0.2]], [0.2, 0.15, 0.1]);
      pen.form(box.red, (c) => {
        c.moveTo(1.96, -0.27);
        c.quadraticCurveTo(2.08, -0.33, 2.1, -0.44);
        c.quadraticCurveTo(2.18, -0.5, 2.24, -0.42);
        c.quadraticCurveTo(2.28, -0.2, 2.18, -0.06);
        c.quadraticCurveTo(2.04, -0.04, 1.98, -0.12);
        c.closePath();
      });
      const back: Dot[] = [[0.0, -0.1], [0.06, -0.42], [0.34, -0.62], [0.84, -0.56], [1.2, -0.5], [1.24, -0.08], [1.0, 0.03], [0.14, 0.03]];
      pen.blob(coat, back);
      pen.clip((c) => traceSmooth(c, back), () => {
        for (let i = 0; i < 9; i++) pen.line(light(look, coat, 0.4), 0.02, [0.02 + i * 0.16, -0.75], [0.1 + i * 0.16, 0.1]);
        for (let i = 0; i < 5; i++) pen.line(light(look, coat, 0.4), 0.02, [-0.1, -0.5 + i * 0.13], [1.4, -0.54 + i * 0.13]);
      });
      pen.limb(light(look, coat, 0.7), [[0.06, -0.44], [-0.02, -0.12]], [0.05, 0.05]);
      pen.at(-0.33, -0.34, 0.33, (head) => drawHead(head, { skin, hair, style: own[7] < 0.5 ? 7 : 4, hat: 'none', hatColor: box.red }, 0, 'sleep'), -1.25, false, 0.07);
      pen.limb(skin, [[0.3, -0.05], [0.05, -0.06], [-0.1, -0.12]], [0.06, 0.055, 0.05]);
      pen.limb(coat, [[0.46, -0.44], [0.72, -0.16], [0.24, -0.06]], [0.12, 0.105, 0.085]);
      ant(pen, 0.42, -0.62, 3, { rear: true, dress: 1, mirror: true });
      ant(pen, 0.86, -0.6, 4, { arms: 'up' });
      crumb(pen, box, 0.86 + size * 0.12, -0.6 - size * 0.9, 0);
      // Breath
      for (const [x, y, r] of [[-0.62, -0.86, 0.035], [-0.72, -0.98, 0.05], [-0.88, -1.1, 0.07]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.016);
      });
    },
  },
];

const DOWN = 1.36;

// scheme-mode: semantic
export const antPicnicHeist: PatternGenerator = {
  name: 'ant-picnic-heist',
  displayName: 'Ant Picnic Heist',
  description:
    'Masked ants rob a picnic by plan: long lines carry off a melon, a fork, a cake with its stand, a guitar and the hat of the sleeper. There is a lookout on the bottle, a bridge of ants and a boss with a map.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const antSize = getParam(options, paramDefs, 'antSize');
    const loot = getParam(options, paramDefs, 'loot');
    const trails = getParam(options, paramDefs, 'trails');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 58);
    const scene = rolls(forkRand(rand), 8);
    const deck = forkRand(rand);
    const rowAt = forkPlaces(rand);
    const actAt = forkPlaces(rand);
    const lawnAt = forkPlaces(rand);
    const box = pantryOf(look);
    const size = 0.36 * antSize;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Lawn
    const green = single ? look.brights[0] : near(look, 125, 0.5);
    const lawn = night ? toned(look, lerpColor(bg, green, 0.5), 0.2) : lerpColor(lerpColor(bg, pale, 0.3), green, single ? 0.42 : 0.5);
    const blade = night ? lerpColor(lawn, green, 0.45) : deep(look, lawn, 0.22);
    pen.flat(lawn, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const tuft = 0.3;
    for (let j = Math.floor(-halfY / tuft) - 1; j * tuft < halfY + 0.3; j++) for (let i = Math.floor(-halfX / tuft) - 1; i * tuft < halfX + 0.3; i++) {
      const [dx, dy, kind, lean] = rolls(lawnAt(j, i), 4);
      const [x, y] = [(i + dx) * tuft, (j + dy) * tuft];
      if (kind < 0.8) for (const k of [-1, 0, 1]) pen.curve(blade, 0.026, [[x + k * 0.03, y], [x + k * 0.045 + (lean - 0.5) * 0.03, y - 0.08], [x + k * 0.085 + (lean - 0.5) * 0.1, y - 0.14]]);
      else {
        for (let k = 0; k < 6; k++) pen.disc(kind < 0.93 ? pale : box.pink, ...polar(0.045, (k / 6) * TAU + lean, x, y), 0.026);
        pen.disc(box.gold, x, y, 0.028);
      }
    }

    // Blankets, each with its own weave
    const [slideX, slideY] = [(scene[0] - 0.5) * 3, (scene[1] - 0.5) * 2];
    const [cellX, cellY] = [6.1, 3.7];
    const weaves = [box.red, box.blue, box.gold, near(look, 285, 0.44)].map((color) => {
      const base = night ? toned(look, lerpColor(bg, color, 0.4), 0.17) : lerpColor(pale, color, 0.1);
      return { color, base, stripe: night ? toned(look, color, 0.34) : toned(look, color, 0.62) };
    });
    for (let j = Math.floor((-halfY - slideY) / cellY) - 1; (j - 0.6) * cellY + slideY < halfY; j++) for (let i = Math.floor((-halfX - slideX) / cellX) - 2; (i - 1.2) * cellX + slideX < halfX; i++) {
      const turn = (wrapIndex(i * 3 + j * 2, 5) - 2) * 0.03 - 0.05;
      const [x, y] = [(i + wrapIndex(j, 2) * 0.5) * cellX + slideX, j * cellY + slideY];
      if (Math.abs(x) - 3.3 > halfX || Math.abs(y) - 2.2 > halfY) continue;
      const { base, stripe, color } = nth(weaves, i + j * 2 + scene[2] * 4);
      const [w, h] = [5.5, 3.1];
      const kind = wrapIndex(i * 2 + j + Math.floor(scene[3] * 3), 3);
      pen.at(x, y, 1, (rug) => {
        rug.flat(withAlpha(ink, night ? 0.45 : 0.22), -w / 2 + 0.05, -h / 2 + 0.07, w, h, 0.05);
        for (let k = 0; k < 40; k++) for (const s of [-1, 1]) {
          const fy = -h / 2 + 0.04 + (k / 39) * (h - 0.08);
          rug.line(k % 2 ? base : stripe, 0.024, [(s * w) / 2, fy], [s * (w / 2 + 0.13), fy + (k % 3 ? 0.015 : -0.015)]);
        }
        const area = (c: Ctx) => c.roundRect(-w / 2, -h / 2, w, h, 0.04);
        rug.form(base, area, 0.02);
        rug.clip(area, () => {
          const step = 0.31;
          const veil = withAlpha(stripe, night ? 0.55 : 0.5);
          if (kind < 2) {
            for (let k = 0; k * step * 2 < w; k++) rug.flat(veil, -w / 2 + k * step * 2 + 0.15, -h / 2, step, h);
            for (let k = 0; k * step * 2 < h; k++) rug.flat(veil, -w / 2, -h / 2 + k * step * 2 + 0.15, w, step);
          } else for (let k = 0; k * 0.62 < w; k++) {
            rug.flat(veil, -w / 2 + k * 0.62 + 0.1, -h / 2, 0.24, h);
            rug.flat(veil, -w / 2 + k * 0.62 + 0.4, -h / 2, 0.05, h);
          }
        });
        rug.stroke(night ? stripe : color, 0.035, (c) => c.roundRect(-w / 2 + 0.07, -h / 2 + 0.07, w - 0.14, h - 0.14, 0.03));
      }, turn);
    }

    // Ants must stand out from the lawn and from every blanket
    const bodies = night ? [near(look, 14, 0.66), near(look, 36, 0.74)] : [near(look, 8, 0.24), lerpColor(ink, near(look, 350, 0.3), 0.3)];
    const masks = [box.red, box.gold, box.blue, box.pink, box.green, pale].map((color) => (night ? toned(look, color, 0.5) : color));
    const shadow = withAlpha(ink, night ? 0.4 : 0.2);

    // Far trails: every ant is three dots
    const drop = (scene[4] - 0.5) * DOWN;
    const speck = Math.max(0.021 * antSize, 0.95 / unit);
    const many = 2;
    for (let row = Math.floor((-halfY - drop) / DOWN) - 1; row * DOWN + drop < halfY + 1.6; row++) for (let k = 0; k < many; k++) {
      const [phase, wave, high, twist, show] = rolls(rowAt(row, k), 5);
      if (show > trails * 1.15 - k * 0.25) continue;
      const curve = (t: number): Dot => [
        t + Math.sin(t * (1.1 + wave * 0.5) + phase * TAU) * (0.6 + twist * 0.55),
        row * DOWN + drop - 0.55 + Math.sin(t * 0.9 + phase * 9) * (0.3 + high * 0.3) + Math.cos(t * (1.1 + wave * 0.5) + phase * TAU) * 0.3,
      ];
      const line = k ? masks[wrapIndex(row, 2)] : bodies[wrapIndex(row, 2)];
      const spacing = speck * 8.6;
      ctx.fillStyle = k ? distinct(night ? lawn : pale, [line, ...bodies], 90) : line;
      ctx.beginPath();
      // From the middle to both sides, so a wider canvas shows the same ants
      for (const way of [-1, 1]) {
        let walked = spacing / 2;
        let last = curve(0);
        for (let t = 0.02; t < halfX + 2; t += 0.02) {
          const now = curve(t * way);
          walked += Math.hypot(now[0] - last[0], now[1] - last[1]);
          if (walked > spacing) {
            walked -= spacing;
            const a = Math.atan2((now[1] - last[1]) * way, (now[0] - last[0]) * way);
            if (Math.abs(now[0]) < halfX + 0.1 && Math.abs(now[1]) < halfY + 0.1) for (const [d, rx, ry] of [[-2.1, 1.7, 1.25], [0.2, 1.05, 0.85], [2.0, 1.15, 1.05]]) {
              const [x, y] = polar(d * speck, a, ...now);
              ctx.moveTo(x + Math.cos(a) * rx * speck, y + Math.sin(a) * rx * speck);
              ctx.ellipse(x, y, rx * speck, ry * speck, a, 0, TAU);
            }
          }
          last = now;
        }
      }
      ctx.fill();
    }

    // One long programme. Every row plays it from another place.
    const shuffle = <T,>(list: readonly T[]) => list.map((item) => ({ item, order: deck() })).sort((a, b) => a.order - b.order).map(({ item }) => item);
    const [stations, goods] = [shuffle(ACTS), shuffle(LOOT)];
    const programme: { wide: number; act?: Act; item?: Loot; line?: number }[] = [];
    goods.forEach((item, i) => {
      programme.push({ wide: Math.max(0.95, item.wide + 0.3), item });
      if (i % 3 === 1) programme.push({ wide: 1.1, line: i });
      if (i % 3 === 2 && stations[Math.floor(i / 3)]) programme.push({ wide: stations[Math.floor(i / 3)].wide + 0.1, act: stations[Math.floor(i / 3)] });
    });
    for (const act of stations.slice(Math.floor(goods.length / 3))) programme.push({ wide: act.wide + 0.1, act });
    const total = programme.reduce((sum, { wide }) => sum + wide, 0);

    for (let row = Math.floor((-halfY - drop) / DOWN); row * DOWN + drop < halfY + 1.7; row++) {
      const [phase, swing, dress] = rolls(rowAt(row, 9), 3);
      const path = (x: number) => row * DOWN + drop + Math.sin(x * 0.85 + phase * TAU) * (0.1 + swing * 0.07) + Math.sin(x * 0.31 + phase * 20) * 0.08;
      const slope = (x: number) => Math.atan((path(x + 0.1) - path(x - 0.1)) / 0.2);
      // Their scent marks the way
      const dots = Math.max(0.085, 4.5 / unit);
      ctx.fillStyle = night ? box.gold : lerpColor(box.red, ink, 0.25);
      ctx.beginPath();
      for (let x = Math.floor((-halfX - 0.2) / dots) * dots; x < halfX + 0.2; x += dots) {
        ctx.moveTo(x + dots * 0.2, path(x) + 0.05);
        ctx.arc(x, path(x) + 0.05, dots * 0.2, 0, TAU);
      }
      ctx.fill();
      const start = -((((row * 0.382 + scene[5]) % 1) + 1) % 1) * total;
      for (let lap = Math.floor((-halfX - 1.5 - start) / total); start + lap * total < halfX + 1.5; lap++) {
        let x = start + lap * total;
        programme.forEach(({ wide, act, item, line }, i) => {
          const middle = x + wide / 2;
          x += wide;
          if (Math.abs(middle) - wide * 0.7 > halfX) return;
          const own = rolls(actAt(row, lap, i), 12);
          const heist: Heist = {
            look,
            box,
            size,
            shade: (p, sx, sy, rx) => p.disc(shadow, sx, sy + 0.02, rx, 0.055),
            ant: (p, ax, ay, k, { size: own_ = size, mirror = false, turn = 0, ...more } = {}) => {
              const hash = wrapIndex(k * 7 + i * 5 + row * 3 + Math.floor(dress * 11), 11);
              drawAnt(p, ax, ay, own_, { body: bodies[wrapIndex(row + (i % 3 ? 0 : 1), 2)], mask: nth(masks, hash + k), dress: [1, 1, 2, 1, 3, 0, 4, 1, 0, 3, 1][hash], step: own[k % 12] + k * 0.31, ...more }, turn, mirror);
            },
          };
          const file = (count: number, wideness: number) => {
            for (let k = 0; k < count; k++) {
              const ax = (k + 0.5 - count / 2) * (wideness / count);
              const busy = k % 3 !== 2;
              heist.shade(pen, middle + ax, path(middle + ax), size * 0.5);
              pen.at(middle + ax, path(middle + ax), 1, (p) => {
                heist.ant(p, 0, 0, k, { arms: busy ? 'up' : undefined });
                if (busy) crumb(p, box, size * 0.12, -size * 0.9, Math.floor(own[(k * 3 + 1) % 12] * 6));
              }, slope(middle + ax));
            }
          };
          const small = Math.max(2, Math.round((wide - 0.1) / (size * 1.35)));
          if (line !== undefined || (item && own[11] > loot)) file(small, wide);
          else pen.at(middle, path(middle), 1, (p) => {
            if (item) convoy(p, heist, item, own);
            else act?.draw(p, heist, own);
          }, slope(middle) * (act ? 0.5 : 1));
        });
      }
    }
    ctx.restore();
  },
};
