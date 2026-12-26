import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'portraitSize', label: 'Portrait Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'headlines', label: 'Headlines', min: 0.15, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.75 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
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

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** The far half of a figure that is only a few pixels tall needs no fingers. */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const { skin, top, low, hair, hat, hatColor, shoe } = wear;
  for (const foot of feet) pen.line(wear.legs === 'bare' ? skin : low, 0.1, hip, foot);
  for (const foot of feet) pen.disc(shoe, foot[0], foot[1], 0.06, 0.04);
  for (const hand of hands) pen.line(top, 0.075, [neck[0], neck[1] + 0.06], hand);
  pen.line(top, 0.17, [neck[0], neck[1] + 0.08], hip);
  const [x, y] = [neck[0] + (neck[0] - hip[0]) * 0.3, neck[1] - 0.12];
  pen.disc(hair, x, y - 0.02, 0.125);
  pen.disc(skin, x, y + 0.02, 0.1);
  if (hat !== 'none') pen.flat(hatColor, x - 0.13, y - 0.13, 0.26, 0.09, 0.04);
}

const person = (pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, mirror = false, extra?: Extras, turn = 0) =>
  pen.at(x, y, size, (p) => (p.pixel < 17 ? drawTinyPerson(p, wear, pose) : drawPerson(p, wear, pose, extra)), turn, mirror, 0.045);

/** The drawing plane of a pattern: the middle of the canvas is its origin. */
function stage(ctx: Ctx, options: PatternOptions, look: Look, share: number, smallest: number, granularity: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Printing in coarse dots ─────────

type Trace = (ctx: Ctx) => void;
type Box = readonly [x0: number, y0: number, x1: number, y1: number];

/** A photo is printed with one ink, so every grey is a size of dots on the same slanting grid. */
class Print {
  constructor(
    readonly pen: Pen,
    readonly paper: string,
    readonly ink: string,
    readonly accent: string,
    /** Distance between two dots */
    readonly step: number,
  ) {}
  /** One area in one grey from 0 to 1. `lean` makes its right side darker. */
  tone(trace: Trace, [x0, y0, x1, y1]: Box, level: number, { lean = 0.22, accent = false, rim = 0.016 }: { lean?: number; accent?: boolean; rim?: number } = {}) {
    const { pen, step, ink } = this;
    const base = accent ? this.accent : this.paper;
    if (level > 0.95) {
      pen.form(lerpColor(base, ink, Math.min(1, level * 1.05)), trace, rim, ink);
      return;
    }
    pen.form(base, trace, rim, ink);
    if (level < 0.03) return;
    pen.clip(trace, () => {
      const { ctx } = pen;
      ctx.fillStyle = ink;
      ctx.beginPath();
      const half = step / 2;
      for (let j = Math.floor(y0 / half); j * half <= y1 + half; j++) for (let i = Math.floor(x0 / step); i * step <= x1 + step; i++) {
        const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * step, j * half];
        const grey = level + ((x - x0) / Math.max(0.01, x1 - x0) - 0.5) * lean + ((y - y0) / Math.max(0.01, y1 - y0) - 0.5) * lean * 0.4;
        if (grey < 0.03) continue;
        // Two dots share one square of the grid
        const r = step * Math.sqrt(Math.min(1.15, grey) / TAU) * (grey > 0.7 ? 1.08 : 1);
        // A circle of two pixels looks like a square, which is faster
        if (r * pen.pixel < 1.3) ctx.rect(x - r * 0.88, y - r * 0.88, r * 1.76, r * 1.76);
        else {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      }
      ctx.fill();
    });
  }
  oval(x: number, y: number, rx: number, ry: number, level: number, more = {}) {
    this.tone((c) => c.ellipse(x, y, rx, ry, 0, 0, TAU), [x - rx, y - ry, x + rx, y + ry], level, more);
  }
  soft(points: readonly Dot[], level: number, more = {}) {
    this.tone((c) => traceSmooth(c, points), boxOf(points), level, more);
  }
  edge(points: readonly Dot[], level: number, more = {}) {
    this.tone((c) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    }, boxOf(points), level, more);
  }
  rect(x: number, y: number, w: number, h: number, level: number, more = {}, r = 0) {
    this.tone((c) => c.roundRect(x, y, w, h, r), [x, y, x + w, y + h], level, more);
  }
}

const boxOf = (points: readonly Dot[]): Box => {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

type Air = 'proud' | 'glad' | 'stern' | 'gap' | 'shy' | 'startled';

interface Sitter {
  x?: number;
  y?: number;
  /** Size, one for a portrait that fills the photo */
  s?: number;
  skin: number;
  coat: number;
  accentCoat?: boolean;
  air: Air;
  /** Where the eyes look, -1 to 1 */
  glance?: number;
}

/** Head and shoulders. Hair and hats come from the hero. */
function sitter(print: Print, { x = 0, y = 0, s = 1, skin, coat, accentCoat = false, air, glance = 0 }: Sitter, behind?: () => void) {
  const { pen, ink, paper } = print;
  const at = (points: readonly Dot[]) => points.map(([a, b]): Dot => [x + a * s, y + b * s]);
  behind?.();
  print.soft(at([[-0.1, 0.27], [0.1, 0.27], [0.36, 0.38], [0.46, 0.66], [0.44, 0.95], [-0.44, 0.95], [-0.46, 0.66], [-0.36, 0.38]]), coat, { accent: accentCoat });
  print.edge(at([[-0.075, 0.12], [0.075, 0.12], [0.09, 0.31], [0, 0.41], [-0.09, 0.31]]), skin + 0.14);
  for (const side of [-1, 1]) print.oval(x + side * 0.215 * s, y + 0.02 * s, 0.04 * s, 0.06 * s, skin + 0.08);
  print.soft(at([[0, -0.27], [0.17, -0.2], [0.215, 0], [0.165, 0.17], [0, 0.26], [-0.165, 0.17], [-0.215, 0], [-0.17, -0.2]]), skin, { lean: 0.26 });
  const mark = (width: number, ...points: Dot[]) => pen.curve(ink, width * s, at(points));
  for (const side of [-1, 1]) {
    const ex = x + (side * 0.088 + glance * 0.012) * s;
    if (air === 'glad' || air === 'gap') mark(0.022, [side * 0.088 - 0.038, 0.0], [side * 0.088, -0.034], [side * 0.088 + 0.038, 0.0]);
    else {
      pen.disc(paper, x + side * 0.088 * s, y - 0.01 * s, 0.044 * s, (air === 'startled' ? 0.046 : 0.032) * s);
      pen.disc(ink, ex, y - 0.008 * s, 0.024 * s, 0.029 * s);
      mark(0.014, [side * 0.088 - 0.05, -0.022], [side * 0.088, -0.052], [side * 0.088 + 0.05, -0.022]);
    }
    const lift = air === 'startled' ? -0.115 : -0.09;
    mark(0.022, [side * 0.045, lift + (air === 'stern' ? 0.02 : 0)], [side * 0.095, lift - 0.022], [side * 0.145, lift + (air === 'stern' ? -0.02 : 0.012)]);
  }
  mark(0.016, [0.004, -0.01], [0.03, 0.062], [-0.008, 0.074]);
  if (air === 'glad' || air === 'gap') {
    pen.form(paper, (c) => {
      c.moveTo(x - 0.085 * s, y + 0.118 * s);
      c.quadraticCurveTo(x, y + 0.14 * s, x + 0.085 * s, y + 0.118 * s);
      c.quadraticCurveTo(x + 0.05 * s, y + 0.2 * s, x, y + 0.2 * s);
      c.quadraticCurveTo(x - 0.05 * s, y + 0.2 * s, x - 0.085 * s, y + 0.118 * s);
    }, 0.016 * s, ink);
    if (air === 'gap') pen.flat(ink, x - 0.002 * s, y + 0.13 * s, 0.026 * s, 0.03 * s);
  } else if (air === 'startled') pen.disc(ink, x, y + 0.15 * s, 0.024 * s, 0.032 * s);
  else if (air === 'stern') mark(0.02, [-0.055, 0.152], [0, 0.142], [0.055, 0.152]);
  else if (air === 'shy') mark(0.018, [-0.03, 0.14], [0, 0.152], [0.034, 0.138]);
  else mark(0.02, [-0.07, 0.125], [0, 0.157], [0.076, 0.115]);
}

/** A hand that holds something, from below */
function hand(print: Print, x: number, y: number, skin: number, coat: number, from: Dot) {
  const [dx, dy] = [x - from[0], y - from[1]];
  const far = Math.hypot(dx, dy);
  const [nx, ny] = [(-dy / far) * 0.075, (dx / far) * 0.075];
  print.edge([[from[0] + nx * 1.3, from[1] + ny * 1.3], [x + nx * 0.8, y + ny * 0.8], [x - nx * 0.8, y - ny * 0.8], [from[0] - nx * 1.3, from[1] - ny * 1.3]], coat);
  print.oval(x, y, 0.066, 0.07, skin);
  for (const k of [-1, 0, 1]) print.pen.line(print.ink, 0.011, [x + k * 0.028, y - 0.055], [x + k * 0.028, y - 0.012]);
}

const HEROES: readonly ((print: Print) => void)[] = [
  (print) => { // She has saved a hat
    const { pen, ink } = print;
    sitter(print, { skin: 0.08, coat: 0.55, air: 'glad', y: 0.08 }, () => print.soft([[-0.1, -0.24], [0.14, -0.25], [0.26, 0], [0.24, 0.34], [-0.24, 0.34], [-0.3, 0.02]], 0.82));
    print.soft([[-0.2, 0.02], [-0.2, -0.17], [0, -0.24], [0.2, -0.17], [0.2, 0.0], [0.1, -0.1], [-0.06, -0.12]], 0.82);
    hand(print, 0.33, -0.18, 0.08, 0.55, [0.42, 0.42]);
    print.oval(0.3, -0.27, 0.2, 0.05, 0.2, { accent: true });
    print.soft([[0.18, -0.29], [0.19, -0.45], [0.3, -0.48], [0.42, -0.45], [0.42, -0.29], [0.3, -0.26]], 0.1, { accent: true });
    pen.curve(ink, 0.035, [[0.185, -0.32], [0.3, -0.29], [0.42, -0.32]]);
    for (const [a, b] of [[-0.4, -0.42], [-0.34, -0.34], [-0.42, -0.24]]) pen.curve(ink, 0.014, [[a, b], [a + 0.08, b - 0.02], [a + 0.18, b + 0.01]]);
  },
  (print) => { // The oldest carp
    const { pen, ink, paper } = print;
    for (const [a, b, r] of [[-0.36, -0.4, 0.03], [-0.3, -0.3, 0.02], [-0.4, -0.22, 0.024]]) pen.arc(ink, 0.013, a, b, r, 0, TAU);
    print.soft([[0.3, 0.05], [0.5, -0.14], [0.46, 0.08], [0.5, 0.32], [0.3, 0.18]], 0.6, { accent: true });
    print.soft([[-0.1, -0.16], [0.02, -0.36], [0.22, -0.26], [0.26, -0.06]], 0.6, { accent: true });
    const body: Dot[] = [[-0.42, 0.1], [-0.28, -0.12], [0, -0.2], [0.24, -0.06], [0.38, 0.08], [0.22, 0.24], [-0.04, 0.34], [-0.3, 0.27]];
    print.soft(body, 0.3, { lean: 0.35, accent: true });
    pen.clip((c) => traceSmooth(c, body), () => {
      for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) pen.arc(ink, 0.013, -0.06 + i * 0.1 + (j % 2) * 0.05, -0.12 + j * 0.095, 0.06, -1.3, 1.3);
    });
    pen.curve(ink, 0.02, [[-0.16, -0.14], [-0.1, 0.06], [-0.17, 0.28]]);
    print.soft([[-0.08, 0.2], [0.1, 0.24], [0.02, 0.42], [-0.1, 0.36]], 0.6, { accent: true });
    pen.disc(paper, -0.26, 0.03, 0.055);
    pen.disc(ink, -0.27, 0.035, 0.028);
    pen.curve(ink, 0.02, [[-0.33, -0.04], [-0.26, -0.055], [-0.19, -0.02]]);
    pen.curve(ink, 0.02, [[-0.42, 0.15], [-0.34, 0.17], [-0.29, 0.13]]);
    for (const [a, b] of [[-0.36, 0.42], [-0.28, 0.46]]) pen.curve(ink, 0.016, [[a + 0.02, 0.2], [a - 0.02, 0.3], [a, b]]);
    for (const k of [0, 1, 2]) pen.curve(ink, 0.012, [[-0.2, 0.08 + k * 0.03], [-0.25, 0.1 + k * 0.03], [-0.3, 0.085 + k * 0.03]]);
  },
  (print) => { // A very straight parting
    const { pen, ink, paper } = print;
    sitter(print, { skin: 0.3, coat: 0.12, air: 'proud', y: 0.12, s: 1.06 });
    const [x, y, s] = [0, 0.12, 1.06];
    const at = (points: readonly Dot[]) => points.map(([a, b]): Dot => [x + a * s, y + b * s]);
    print.soft(at([[0.055, -0.29], [0.2, -0.24], [0.235, -0.05], [0.2, -0.04], [0.16, -0.14], [0.06, -0.17]]), 0.92);
    print.soft(at([[0.04, -0.29], [-0.18, -0.26], [-0.24, -0.05], [-0.2, -0.04], [-0.15, -0.15], [0.03, -0.17]]), 0.92);
    pen.line(paper, 0.022, ...at([[0.047, -0.31], [0.047, -0.165]]));
    for (const k of [0, 1, 2]) pen.curve(paper, 0.008, at([[0.0, -0.26 + k * 0.025], [-0.1, -0.24 + k * 0.03], [-0.18, -0.16 + k * 0.04]]));
    print.edge(at([[-0.12, 0.31], [0, 0.38], [-0.12, 0.44]]), 0.1, { accent: true });
    print.edge(at([[0.12, 0.31], [0, 0.38], [0.12, 0.44]]), 0.1, { accent: true });
    pen.box(ink, 0.25, -0.44, 0.2, 0.035, 0.01, 0);
    for (let i = 0; i < 9; i++) pen.line(ink, 0.01, [0.26 + i * 0.0225, -0.41], [0.26 + i * 0.0225, -0.34]);
  },
  (print) => { // The firefighter, and the cat that did not want down
    const { pen, ink, paper } = print;
    sitter(print, { skin: 0.18, coat: 0.72, air: 'startled', y: 0.2, glance: 0.4 });
    for (const y of [0.72, 0.8]) pen.line(paper, 0.03, [-0.4, y], [0.4, y]);
    print.soft([[-0.32, 0.07], [-0.23, -0.02], [-0.18, -0.16], [0, -0.2], [0.18, -0.16], [0.23, -0.02], [0.32, 0.07], [0, 0.03]], 0.12, { accent: true });
    // It holds on to the helmet with everything it has
    print.soft([[-0.2, -0.13], [-0.17, -0.3], [0, -0.36], [0.17, -0.3], [0.22, -0.12], [0, -0.09]], 0.8);
    print.edge([[-0.15, -0.36], [-0.16, -0.51], [-0.06, -0.44]], 0.8);
    print.edge([[0.03, -0.44], [0.12, -0.51], [0.12, -0.36]], 0.8);
    print.oval(-0.02, -0.34, 0.14, 0.115, 0.8);
    for (const side of [-1, 1]) {
      pen.disc(paper, -0.02 + side * 0.055, -0.355, 0.034, 0.03);
      pen.disc(ink, -0.02 + side * 0.055, -0.352, 0.011, 0.024);
      print.soft([[side * 0.12, -0.17], [side * 0.2, -0.16], [side * 0.22, 0.0], [side * 0.15, 0.03]], 0.8);
      for (const k of [0, 1]) pen.line(paper, 0.012, [side * (0.165 + k * 0.03), -0.0], [side * (0.165 + k * 0.03), 0.035]);
      pen.line(paper, 0.01, [side * 0.05 - 0.02, -0.3], [side * 0.17 - 0.02, -0.29]);
    }
    pen.curve(paper, 0.016, [[-0.06, -0.275], [-0.02, -0.295], [0.02, -0.275]]);
    pen.curve(ink, 0.045, [[0.18, -0.2], [0.34, -0.2], [0.33, -0.38], [0.4, -0.44]]);
  },
  (print) => { // The cake that won
    const { pen, ink, paper } = print;
    print.oval(0, 0.44, 0.42, 0.055, 0.25);
    [[0.34, 0.17, 0.27], [0.25, -0.05, 0.22], [0.15, -0.24, 0.19]].forEach(([w, y, h], i) => {
      print.rect(-w, y, w * 2, h, i === 1 ? 0.12 : 0.5, { accent: i === 1 }, 0.03);
      const count = 3 + (2 - i) * 2;
      print.tone((c) => {
        c.moveTo(-w - 0.01, y - 0.01);
        c.lineTo(w + 0.01, y - 0.01);
        for (let k = count; k > 0; k--) c.quadraticCurveTo(((k - 0.5) / count) * w * 2 - w, y + 0.17 - (i % 2) * 0.03, ((k - 1) / count) * w * 2 - w, y + 0.05);
        c.closePath();
      }, [-w, y, w, y + 0.12], 0.03, { lean: 0.1 });
    });
    print.oval(0, -0.28, 0.055, 0.055, 0.3, { accent: true });
    pen.curve(ink, 0.014, [[0, -0.33], [0.02, -0.39], [0.07, -0.41]]);
    // First prize
    for (const s of [-1, 1]) print.edge([[0.24, 0.12], [0.24 + s * 0.09, 0.36], [0.24 + s * 0.03, 0.33], [0.24 - s * 0.01, 0.37]], 0.2, { accent: true });
    const star: Dot[] = Array.from({ length: 24 }, (_, i) => polar(i % 2 ? 0.115 : 0.145, (i / 24) * TAU, 0.24, 0.1));
    print.edge(star, 0.2, { accent: true });
    pen.ball(paper, 0.24, 0.1, 0.078, 0.078, 0, 0.012);
    for (const s of [-1, 1]) pen.disc(ink, 0.24 + s * 0.028, 0.09, 0.011, 0.015);
    pen.arc(ink, 0.012, 0.24, 0.1, 0.035, 0.4, Math.PI - 0.4);
    for (const [a, b] of [[-0.34, -0.38], [-0.42, -0.22], [0.36, -0.36]]) for (let k = 0; k < 4; k++) pen.line(ink, 0.012, polar(0.018, (k / 4) * TAU, a, b), polar(0.05, (k / 4) * TAU, a, b));
  },
  (print) => { // He only stood behind them
    print.soft([[-0.08, -0.12], [0.08, -0.12], [0.24, 0.0], [0.28, 0.5], [-0.28, 0.5], [-0.24, 0.0]], 0.3);
    sitter(print, { skin: 0.1, coat: 0.3, air: 'glad', y: -0.12, s: 0.72 });
    print.soft([[-0.16, -0.16], [-0.15, -0.3], [0, -0.35], [0.15, -0.3], [0.16, -0.16], [0.08, -0.25], [-0.08, -0.25]], 0.6);
    // Two important backs
    for (const s of [-1, 1]) {
      print.soft([[s * 0.2, 0.1], [s * 0.42, 0.1], [s * 0.72, 0.3], [s * 0.72, 0.9], [s * 0.04, 0.9], [s * 0.05, 0.3]], s < 0 ? 0.72 : 0.12, { accent: s > 0 });
      print.oval(s * 0.33, -0.08, 0.155, 0.19, s < 0 ? 0.2 : 0.4);
      print.soft([[s * 0.33 - 0.17, 0.02], [s * 0.33 - 0.16, -0.2], [s * 0.33, -0.29], [s * 0.33 + 0.16, -0.2], [s * 0.33 + 0.17, 0.02], [s * 0.33, 0.08]], s < 0 ? 0.55 : 0.9);
    }
    print.rect(-0.46, -0.46, 0.26, 0.21, 0.92, {}, 0.04);
    print.rect(-0.54, -0.27, 0.42, 0.05, 0.92, {}, 0.02);
    hand(print, 0.0, 0.2, 0.1, 0.3, [0.02, 0.5]);
  },
  (print) => { // Grew it alone
    const { pen, ink } = print;
    sitter(print, { skin: 0.12, coat: 0.4, air: 'glad', y: -0.08, s: 0.86 }, () => print.oval(0, -0.38, 0.09, 0.08, 0.1));
    print.soft([[-0.19, -0.1], [-0.17, -0.27], [0, -0.34], [0.17, -0.27], [0.19, -0.1], [0.08, -0.22], [-0.08, -0.22]], 0.1);
    for (const s of [-1, 1]) pen.arc(ink, 0.016, s * 0.076, -0.088, 0.058, 0, TAU);
    pen.line(ink, 0.014, [-0.018, -0.088], [0.018, -0.088]);
    for (const a of [-0.24, 0.24, -0.1, 0.1]) print.oval(a, 0.32, 0.18, 0.2, 0.18 + Math.abs(a) * 0.4, { accent: true });
    print.oval(0, 0.33, 0.12, 0.22, 0.1, { accent: true });
    print.soft([[-0.03, 0.14], [-0.05, 0.02], [0.05, 0.0], [0.04, 0.14]], 0.75);
    hand(print, -0.4, 0.3, 0.12, 0.4, [-0.52, 0.5]);
    hand(print, 0.4, 0.3, 0.12, 0.4, [0.52, 0.5]);
  },
  (print) => { // Found the keys, and wants something for it
    const { pen, ink, paper } = print;
    print.soft([[-0.2, 0.24], [0.2, 0.24], [0.34, 0.62], [-0.34, 0.62]], 0.25);
    print.soft([[-0.17, -0.3], [-0.36, -0.2], [-0.4, 0.12], [-0.26, 0.18], [-0.17, -0.06]], 0.8);
    print.soft([[0.17, -0.3], [0.36, -0.2], [0.4, 0.12], [0.26, 0.18], [0.17, -0.06]], 0.8);
    print.soft([[0, -0.36], [0.2, -0.28], [0.22, 0], [0.12, 0.24], [-0.12, 0.24], [-0.22, 0], [-0.2, -0.28]], 0.18, { lean: 0.34 });
    print.oval(0.09, -0.1, 0.09, 0.1, 0.6);
    for (const s of [-1, 1]) {
      pen.disc(paper, s * 0.09, -0.1, 0.046);
      pen.disc(ink, s * 0.09, -0.108, 0.031);
      pen.disc(paper, s * 0.09 + 0.01, -0.12, 0.009);
      pen.curve(ink, 0.018, [[s * 0.05, -0.19], [s * 0.1, -0.205], [s * 0.145, -0.18]]);
    }
    print.oval(0, 0.1, 0.13, 0.1, 0.04, { rim: 0 });
    pen.disc(ink, 0, 0.045, 0.055, 0.038);
    pen.curve(ink, 0.018, [[-0.09, 0.14], [-0.04, 0.17], [0, 0.13], [0.04, 0.17], [0.09, 0.14]]);
    print.rect(-0.22, 0.27, 0.44, 0.07, 0.15, { accent: true }, 0.03);
    pen.stroke(ink, 0.022, (c) => c.ellipse(0.02, 0.23, 0.05, 0.06, 0, 0, TAU));
    for (const [a, b] of [[-0.05, 0.42], [0.06, 0.44]]) {
      pen.line(paper, 0.05, [0.02, 0.29], [a, b]);
      pen.line(ink, 0.024, [0.02, 0.29], [a, b]);
      pen.line(ink, 0.02, [a, b], [a + 0.04, b - 0.01]);
    }
  },
  (print) => { // A bird has moved in
    const { pen, ink, paper } = print;
    sitter(print, { skin: 0.38, coat: 0.15, air: 'proud', y: -0.1, glance: -0.5 });
    print.soft([[-0.21, -0.14], [-0.18, -0.32], [0, -0.39], [0.18, -0.32], [0.21, -0.14], [0.1, -0.27], [-0.1, -0.27]], 0.88);
    print.soft([[-0.215, -0.08], [-0.13, 0.02], [0, -0.01], [0.13, 0.02], [0.215, -0.08], [0.27, 0.2], [0.16, 0.44], [0, 0.56], [-0.16, 0.44], [-0.27, 0.2]], 0.86);
    pen.curve(paper, 0.02, [[-0.06, 0.045], [0, 0.065], [0.07, 0.04]]);
    print.oval(0.04, 0.26, 0.15, 0.08, 0.4);
    print.soft([[-0.06, 0.24], [-0.02, 0.12], [0.08, 0.12], [0.14, 0.2], [0.1, 0.27]], 0.08, { accent: true });
    pen.facet(ink, [-0.05, 0.15], [-0.12, 0.175], [-0.045, 0.19]);
    pen.disc(ink, 0.0, 0.155, 0.014);
    for (let i = 0; i < 6; i++) pen.line(ink, 0.013, [-0.1 + i * 0.05, 0.3], [-0.06 + i * 0.05, 0.24]);
  },
  (print) => { // The first one is out
    const { pen, ink, paper } = print;
    sitter(print, { skin: 0.22, coat: 0.1, accentCoat: true, air: 'gap', y: 0.12, s: 1.02 }, () => {
      for (const s of [-1, 1]) print.soft([[s * 0.2, 0.0], [s * 0.36, -0.06], [s * 0.42, 0.16], [s * 0.3, 0.26], [s * 0.24, 0.12]], 0.85);
    });
    print.soft([[-0.21, 0.08], [-0.2, -0.12], [0, -0.19], [0.2, -0.12], [0.21, 0.08], [0.17, -0.02], [-0.17, -0.02]], 0.85);
    for (const s of [-1, 1]) pen.disc(paper, s * 0.25, 0.04, 0.026);
    hand(print, 0.33, -0.12, 0.22, 0.3, [0.42, 0.5]);
    pen.form(paper, (c) => {
      c.moveTo(0.26, -0.32);
      c.quadraticCurveTo(0.33, -0.37, 0.4, -0.32);
      c.quadraticCurveTo(0.41, -0.24, 0.38, -0.17);
      c.lineTo(0.345, -0.23);
      c.lineTo(0.31, -0.17);
      c.quadraticCurveTo(0.25, -0.24, 0.26, -0.32);
    }, 0.018, ink);
    for (const a of [-2.6, -2.1, -1.57, -1.05, -0.5]) pen.line(ink, 0.014, polar(0.14, a, 0.33, -0.27), polar(0.19, a, 0.33, -0.27));
  },
  (print) => { // One loaf, very long
    const { pen, ink } = print;
    sitter(print, { skin: 0.45, coat: 0.04, air: 'proud', y: 0.12 });
    for (const [a, b, r] of [[-0.14, -0.28, 0.12], [0.14, -0.28, 0.12], [0, -0.34, 0.14]]) print.oval(a, b, r, r, 0.05);
    print.rect(-0.19, -0.27, 0.38, 0.17, 0.05, {}, 0.02);
    print.rect(-0.175, -0.36, 0.35, 0.14, 0.05, { rim: 0 });
    pen.curve(ink, 0.05, [[-0.09, 0.225], [-0.03, 0.2], [0, 0.215], [0.03, 0.2], [0.09, 0.225]]);
    print.soft([[-0.7, 0.36], [-0.66, 0.26], [0, 0.4], [0.66, 0.28], [0.72, 0.38], [0.02, 0.56]], 0.22, { accent: true });
    for (const a of [-0.4, -0.2, 0, 0.2, 0.4]) pen.curve(ink, 0.018, [[a - 0.03, 0.51 - Math.abs(a) * 0.2], [a, 0.45 - Math.abs(a) * 0.2], [a + 0.05, 0.42 - Math.abs(a) * 0.18]]);
    hand(print, -0.3, 0.47, 0.45, 0.04, [-0.34, 0.7]);
    hand(print, 0.3, 0.47, 0.45, 0.04, [0.34, 0.7]);
  },
  (print) => { // The goose has stopped the traffic
    const { pen, ink, paper } = print;
    print.soft([[-0.3, 0.7], [-0.22, 0.3], [0.1, 0.18], [0.44, 0.3], [0.52, 0.7]], 0.08);
    print.soft([[-0.1, 0.4], [-0.12, 0.1], [-0.14, -0.2], [0.04, -0.34], [0.17, -0.2], [0.13, 0.1], [0.2, 0.4]], 0.05, { lean: 0.35 });
    print.soft([[-0.08, -0.24], [-0.24, -0.23], [-0.42, -0.14], [-0.38, -0.08], [-0.2, -0.09], [-0.09, -0.1]], 0.15, { accent: true });
    pen.curve(ink, 0.015, [[-0.41, -0.12], [-0.26, -0.155], [-0.12, -0.155]]);
    pen.disc(ink, 0.0, -0.21, 0.028, 0.034);
    pen.disc(paper, -0.008, -0.222, 0.009);
    pen.curve(ink, 0.024, [[-0.06, -0.285], [0.01, -0.28], [0.07, -0.25]]);
    print.soft([[-0.17, -0.27], [0.03, -0.4], [0.2, -0.34], [0.21, -0.22], [0.06, -0.29]], 0.75);
    pen.disc(paper, 0.05, -0.33, 0.028);
    pen.curve(ink, 0.014, [[-0.11, 0.0], [0.0, 0.12], [0.12, 0.02]]);
    print.rect(-0.045, 0.1, 0.09, 0.06, 0.15, { accent: true }, 0.02);
    print.soft([[0.16, 0.42], [0.3, 0.2], [0.42, -0.06], [0.52, 0.0], [0.52, 0.3], [0.36, 0.5]], 0.2);
    for (const k of [0, 1, 2]) pen.curve(ink, 0.014, [[0.3 + k * 0.05, 0.36 - k * 0.05], [0.38 + k * 0.045, 0.2 - k * 0.05], [0.43 + k * 0.03, 0.04]]);
  },
  (print) => { // Has waited for the bus since spring, with a plant
    const { pen, ink } = print;
    sitter(print, { skin: 0.06, coat: 0.6, air: 'stern', y: 0.04 });
    print.soft([[-0.225, 0.08], [-0.2, -0.16], [0, -0.24], [0.2, -0.16], [0.225, 0.08], [0.18, -0.06], [-0.18, -0.06]], 0.45);
    print.soft([[-0.3, -0.1], [-0.2, -0.17], [0, -0.13], [0.2, -0.17], [0.3, -0.1], [0, -0.05]], 0.1, { accent: true });
    print.soft([[-0.19, -0.13], [-0.16, -0.32], [0.0, -0.27], [0.16, -0.32], [0.19, -0.13], [0, -0.1]], 0.1, { accent: true });
    pen.curve(ink, 0.03, [[-0.19, -0.15], [0, -0.115], [0.19, -0.15]]);
    pen.curve(ink, 0.045, [[-0.12, 0.17], [-0.06, 0.145], [0, 0.16], [0.06, 0.145], [0.12, 0.17]]);
    print.edge([[-0.42, 0.3], [-0.18, 0.3], [-0.22, 0.52], [-0.38, 0.52]], 0.3, { accent: true });
    for (const [a, b] of [[-0.42, 0.06], [-0.3, 0.0], [-0.2, 0.09]]) print.soft([[-0.3, 0.3], [(a - 0.3) / 2 - 0.045, (b + 0.3) / 2], [a, b], [(a - 0.3) / 2 + 0.045, (b + 0.3) / 2]], 0.7);
  },
];

// scheme-mode: semantic — bg for the page, one ink for the photos, foregrounds for the second colour
export const newspaperPhotoHeroes: PatternGenerator = {
  name: 'newspaper-photo-heroes',
  displayName: 'Newspaper Photo Heroes',
  description:
    'The heroes of the small news, printed in coarse dots: a woman who has saved a hat, the oldest carp, a boy with a very straight parting, a firefighter and the cat who did not want down, a cake that won, and one who only stood behind them.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const portraitSize = getParam(options, paramDefs, 'portraitSize');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const headlines = getParam(options, paramDefs, 'headlines');
    const look = lookOf(bg, fgColors);
    const { brights, ink, pale, night, single } = look;
    const [slideX, slideY, firstHero] = rolls(forkRand(rand), 3);
    const placeAt = forkPlaces(rand);
    const columnAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.36 * portraitSize, 82 * portraitSize, getParam(options, paramDefs, 'granularity'), 0.012);
    // The dots stay coarse enough to be seen on small pictures
    const step = Math.max(0.034, 3.2 / pen.pixel) * dotSize;
    // On a dark page the photos are still light prints with dark ink
    const page = night ? bg : lerpColor(bg, pale, 0.25);
    const letters = lerpColor(page, night ? pale : ink, night ? 0.42 : 0.34);
    const loud = night ? pale : ink;
    const paper = night ? lerpColor(pale, ink, 0.05) : pale;
    pen.flat(page, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    const [across, wide, tall] = [1.22, 1.06, 1.14];
    const down = tall + 0.26 + headlines * 0.62;
    const ox = (slideX - 0.5) * across;
    for (let col = Math.floor((-halfX - ox) / across) - 1; col * across + ox < halfX + across; col++) {
      const x = ox + col * across;
      if (Math.abs(x) > halfX + across / 2 + 0.02) continue;
      const [shift] = rolls(columnAt(col, 0), 1);
      const oy = (slideY - 0.5) * down + (wrap(col, 2) ? 0.5 : 0) * down + (shift - 0.5) * 0.2 - down / 2;
      pen.line(letters, 0.012, [x + across / 2, -halfY - 1], [x + across / 2, halfY + 1]);
      for (let row = Math.floor((-halfY - oy) / down) - 1; row * down + oy < halfY + 0.2; row++) {
        const y = oy + row * down;
        if (y + down < -halfY - 0.1) continue;
        const [tint, scene, ends, second, dx] = rolls(placeAt(row, col), 5);
        const hero = HEROES[wrap(col * 5 + row * 3 + Math.floor(firstHero * HEROES.length), HEROES.length)];
        const accent = toned(look, brights[Math.floor(tint * brights.length)], single ? 0.76 : 0.7);
        const left = x - wide / 2;
        // The photo
        if (y < halfY + 0.1 && y + tall > -halfY - 0.1) pen.at(x, y + tall / 2, 1, (p) => {
          const print = new Print(p, paper, ink, accent, step);
          p.box(paper, -wide / 2, -tall / 2, wide, tall, 0, 0);
          p.clip((c) => c.rect(-wide / 2, -tall / 2, wide, tall), () => {
            print.rect(-wide / 2, -tall / 2, wide, tall, 0.1 + Math.floor(scene * 3) * 0.045, { lean: scene < 0.5 ? 0.16 : -0.16, rim: 0 });
            hero(print);
          });
          p.stroke(ink, 0.02, (c) => c.rect(-wide / 2, -tall / 2, wide, tall));
        });
        // Bars for what is written about it
        const top = y + tall + 0.07;
        pen.flat(loud, left, top, wide * (0.7 + ends * 0.3), 0.085, 0.012);
        const lines = Math.max(0, Math.floor((down - tall - 0.26) / 0.075));
        const two = second < 0.6;
        const width = two ? wide / 2 - 0.035 : wide;
        for (let i = 0; i < lines; i++) for (const k of two ? [0, 1] : [0]) {
          const last = i === lines - 1 && (k === 1 || !two);
          pen.flat(letters, left + k * (width + 0.07), top + 0.135 + i * 0.075, width * (last ? 0.35 + dx * 0.4 : 1), 0.032, 0.008);
        }
      }
    }
    ctx.restore();
  },
};
