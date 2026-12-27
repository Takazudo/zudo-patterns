import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothDesigns', label: 'Cloth Designs', min: 2, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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
  /** An animal's head instead of a person's, looking to the right or to us */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) {
      const { mask } = extra;
      if (face < 0) head.at(0, 0, 1, mask, 0, true);
      else mask(head);
    } else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Colours for many things ─────────

/** At least six clothes colours that differ from each other, whatever the palette holds */
function poolOf(look: Look): string[] {
  const levels = look.single ? [0.3, 0.52, 0.72, 0.4, 0.84, 0.62] : [0.5, 0.66, 0.4, 0.58, 0.74, 0.46];
  const count = Math.max(6, look.brights.length);
  return Array.from({ length: count }, (_, i) => toned(look, look.brights[i % look.brights.length], levels[(i + Math.floor(i / look.brights.length)) % levels.length]));
}

// ── Bold cloth designs ─────────

const DESIGNS = 12;
/** Fills a box with one of twelve designs. The caller clips. */
function design(pen: Pen, kind: number, x: number, y: number, w: number, h: number, [a, b, c]: readonly [string, string, string]) {
  const s = Math.min(w, h);
  const [cx, cy] = [x + w / 2, y + h / 2];
  pen.flat(a, x, y, w, h);
  const grid = (cell: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    const [nx, ny] = [Math.ceil(w / cell / 2), Math.ceil(h / cell / 2)];
    for (let j = -ny; j <= ny; j++) for (let i = -nx; i <= nx; i++) draw(cx + i * cell, cy + j * cell, i, j);
  };
  switch (wrap(kind, DESIGNS)) {
    case 0: {
      const d = s / 5;
      for (let i = 0; i * d < h; i += 2) pen.flat(b, x, y + i * d + d * 0.5, w, d);
      break;
    }
    case 1:
      grid(s / 4, (px, py, i, j) => wrap(i + j, 2) === 0 && pen.flat(b, px - s / 8, py - s / 8, s / 4, s / 4));
      break;
    case 2:
      grid(s / 3, (px, py, _, j) => pen.disc(b, px + (wrap(j, 2) * s) / 6, py, s * 0.1));
      break;
    case 3: {
      const d = s / 4;
      for (let j = -1; j * d < h + d; j += 1) {
        const points: Dot[] = Array.from({ length: Math.ceil(w / d) * 2 + 3 }, (_, i): Dot => [x + (i - 1) * d * 0.5, y + j * d + (i % 2) * d * 0.55]);
        pen.line(j % 2 ? b : c, d * 0.34, ...points);
      }
      break;
    }
    case 4:
      grid(s / 2, (px, py, i, j) => {
        pen.facet(b, [px, py - s / 4], [px + s / 4, py], [px, py + s / 4], [px - s / 4, py]);
        pen.facet(wrap(i + j, 2) ? a : c, [px, py - s / 9], [px + s / 9, py], [px, py + s / 9], [px - s / 9, py]);
      });
      break;
    case 5:
      for (const [r, tone] of [[0.62, b], [0.46, a], [0.3, c], [0.14, b]] as const) pen.disc(tone, cx, cy, s * r);
      break;
    case 6: {
      const far = Math.hypot(w, h);
      for (let i = 0; i < 12; i += 1) if (i % 2) pen.facet(b, [cx, cy], polar(far, (i * TAU) / 12, cx, cy), polar(far, ((i + 1) * TAU) / 12, cx, cy));
      pen.disc(c, cx, cy, s * 0.17);
      break;
    }
    case 7: {
      const d = s / 4;
      for (let j = 0; j * d < h + d; j++) pen.curve(b, d * 0.36, Array.from({ length: Math.ceil(w / d) + 3 }, (_, i): Dot => [x + (i - 1) * d, y + j * d + (i % 2 ? 0.16 : -0.16) * d * 1.4]));
      break;
    }
    case 8:
      grid(s / 3, (px, py, i, j) => pen.facet(wrap(i + j, 2) ? b : c, [px - s / 6, py + s / 6], [px, py - s / 6], [px + s / 6, py + s / 6]));
      break;
    case 9:
      grid(s / 2, (px, py, _, j) => {
        const [fx, fy] = [px + (wrap(j, 2) * s) / 4, py];
        for (let k = 0; k < 5; k++) pen.disc(b, ...polar(s * 0.09, (k * TAU) / 5 - 1.57, fx, fy), s * 0.07);
        pen.disc(c, fx, fy, s * 0.05);
      });
      break;
    case 10: {
      const d = s / 3;
      for (let i = -3; i <= 3; i++) pen.flat(withAlpha(b, 0.6), cx + i * d - d * 0.22, y, d * 0.44, h);
      for (let i = -3; i <= 3; i++) pen.flat(withAlpha(b, 0.6), x, cy + i * d - d * 0.22, w, d * 0.44);
      for (let i = -3; i <= 3; i++) pen.flat(c, cx + i * d + d * 0.42, y, d * 0.1, h);
      for (let i = -3; i <= 3; i++) pen.flat(c, x, cy + i * d + d * 0.42, w, d * 0.1);
      break;
    }
    default: {
      const d = s / 3.2;
      for (let i = -8; i < 9; i += 2) pen.facet(b, [cx + i * d - h / 2, y], [cx + (i + 1) * d - h / 2, y], [cx + (i + 1) * d + h / 2, y + h], [cx + i * d + h / 2, y + h]);
    }
  }
}

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.43], [0.1, -0.43]], feet: [[-0.06, 0], [0.06, 0]] };
const WALK: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.16, -0.5], [-0.12, -0.48]], feet: [[-0.17, -0.02], [0.15, 0]] };
const FRONT: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.47], [0.17, -0.47]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
const CHEER: Pose = { ...FRONT, hands: [[-0.25, -1], [0.25, -1]], mood: 'laugh', arms: [-1, 1] };
const PUSH: Pose = { hip: [-0.1, -0.42], neck: [0.06, -0.71], hands: [[0.22, -0.6], [0.3, -0.42]], feet: [[-0.3, 0], [0.05, 0]] };

interface Scene {
  look: Look;
  pen: Pen;
  /** Half the picture, in units */
  halfX: number;
  halfY: number;
  pool: string[];
}
/** Puts the origin into the middle of the picture and scales it. The caller restores the context. */
function openScene(ctx: Ctx, options: PatternOptions, bg: string, fgColors: readonly string[], unit: number, rim: number): Scene {
  const look = lookOf(bg, fgColors);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { look, pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, pool: poolOf(look) };
}

// ── Heads of animals that dress like people. A head has a radius of one. ─────────

function frogHead(pen: Pen, skin: string, front: boolean, mood: Mood = 'smile') {
  const { look } = pen;
  const pale = light(look, skin, 0.55);
  const dark = distinct(skin, [look.ink, look.pale], 90);
  const eyes = front ? [-0.62, 0.62] : [-0.1, 0.62];
  for (const x of eyes) pen.ball(skin, x, -0.72, 0.44, 0.42);
  pen.blob(skin, front ? [[0, -0.8], [0.9, -0.62], [1.32, 0.12], [0.96, 0.74], [0, 0.92], [-0.96, 0.74], [-1.32, 0.12], [-0.9, -0.62]] : [[0.1, -0.8], [0.9, -0.55], [1.42, 0.04], [1.2, 0.56], [0.3, 0.88], [-0.7, 0.78], [-1.08, 0.1], [-0.7, -0.6]]);
  pen.blob(pale, front ? [[-0.92, 0.36], [0, 0.42], [0.92, 0.36], [0.62, 0.76], [0, 0.86], [-0.62, 0.76]] : [[-0.4, 0.46], [0.5, 0.4], [1.24, 0.24], [1.06, 0.6], [0.3, 0.82], [-0.3, 0.74]], 0);
  for (const x of eyes) {
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep' || mood === 'puff') pen.arc(dark, 0.12, x, mood === 'sleep' ? -0.84 : -0.68, 0.2, mood === 'sleep' ? 0.15 : Math.PI + 0.15, mood === 'sleep' ? Math.PI - 0.15 : TAU - 0.15);
    else {
      pen.disc(single(look) ? look.pale : near(look, 48, 0.8), x, -0.76, 0.27, 0.25);
      pen.disc(look.ink, x + (front ? 0 : 0.05), -0.76, 0.17, 0.1);
    }
  }
  const [cx, wide] = front ? [0, 0.86] : [0.56, 0.72];
  if (mood === 'open' || mood === 'laugh') pen.blob(deep(look, near(look, 355, 0.4), 0.25), [[cx - wide * 0.8, 0.22], [cx, 0.3], [cx + wide * 0.8, 0.18], [cx + wide * 0.3, 0.62], [cx - wide * 0.4, 0.62]], 0.05);
  else if (mood === 'puff') {
    pen.disc(pale, cx + 0.3, 0.62, 0.52, 0.4);
    pen.line(dark, 0.1, [cx + wide * 0.6, 0.24], [cx + wide, 0.2]);
  } else pen.curve(dark, 0.1, [[cx - wide, 0.12], [cx - wide * 0.3, 0.34], [cx + wide * 0.4, 0.32], [cx + wide, 0.08]]);
  for (const s of front ? [-1, 1] : [1]) pen.disc(lerpColor(skin, near(look, 350, 0.62), 0.6), front ? s * 0.94 : -0.2, 0.18, 0.18, 0.12);
}
const single = (look: Look) => look.single;

// ── The guests, about one unit tall ─────────

interface Feast {
  look: Look;
  greens: readonly string[];
  pinks: readonly string[];
  gold: string;
  leaf: string;
  water: string;
  sky: string;
  kinds: number;
  leafSize: number;
  rand: Rand;
}

type Head = 'turban' | 'veil' | 'none' | 'crown';
interface Guest {
  skin: string;
  wear: Wear;
  cloth: readonly [string, string, string];
  print: number;
  head: Head;
  mood: Mood;
}

function invite({ look, greens, pinks, gold, kinds, rand }: Feast, head?: Head, mood?: Mood): Guest {
  const [a, b, c, d, e, f] = rolls(rand, 6);
  const skin = greens[Math.floor(a * greens.length)];
  const first = pinks[Math.floor(b * pinks.length)];
  const second = distinct(first, [c < 0.5 ? gold : look.pale, pinks[wrap(Math.floor(b * pinks.length) + 2, pinks.length)], look.pale, look.ink], 80);
  return {
    skin,
    cloth: [first, second, distinct(second, [pinks[Math.floor(c * pinks.length)], look.ink, look.pale], 80)],
    print: Math.floor(d * kinds),
    wear: { skin, hair: skin, top: second, low: distinct(skin, [pinks[wrap(Math.floor(e * 9) + 1, pinks.length)], look.pale], 70), trim: gold, shoe: deep(look, skin, 0.25), hat: 'none', hatColor: gold, style: 0, cloth: 0, legs: 'trousers', sleeve: 0.95, build: 1.05 + f * 0.3, child: false },
    head: head ?? (e < 0.5 ? 'turban' : e < 0.78 ? 'veil' : 'none'),
    mood: mood ?? (f < 0.4 ? 'smile' : f < 0.7 ? 'laugh' : 'shut'),
  };
}

function hatOf(pen: Pen, { head, cloth, skin }: Guest, gold: string, front: boolean) {
  const { look } = pen;
  const tone = distinct(skin, [cloth[0], cloth[1], look.pale], 70);
  if (head === 'turban') pen.at(front ? 0 : 0.18, -0.5, 1, (p) => {
    p.blob(tone, [[-0.92, -0.3], [-1.04, -0.86], [-0.4, -1.3], [0.4, -1.3], [1.04, -0.86], [0.92, -0.3], [0, -0.48]]);
    for (const k of [0, 1]) p.curve(deep(look, tone, 0.35), 0.07, [[-0.92 + k * 0.2, -0.46 - k * 0.34], [0, -0.66 - k * 0.3], [0.92 - k * 0.1, -0.56 - k * 0.3]]);
    p.ball(gold, 0, -0.62, 0.17);
    p.poly(cloth[2], [[-0.05, -0.9], [-0.2, -1.65], [0.05, -1.9], [0.26, -1.6], [0.07, -0.9]]);
  });
  else if (head === 'veil') {
    pen.blob(tone, [[0.3, -1.22], [-0.7, -1.16], [-1.24, -0.4], [-1.42, 0.9], [-1.1, 1.9], [-0.5, 1.5], [-0.72, 0.3], [-0.5, -0.66]]);
    pen.curve(gold, 0.1, [[0.28, -1.12], [-0.44, -0.72], [-0.66, 0.3], [-0.5, 1.4]]);
    pen.ball(gold, front ? 0 : 0.42, -0.66, 0.12);
  } else if (head === 'crown') {
    pen.poly(gold, [[-0.6, -1], [-0.72, -1.7], [-0.3, -1.35], [0.1, -1.95], [0.5, -1.35], [0.92, -1.7], [0.8, -1]]);
    for (const x of [-0.3, 0.1, 0.5]) pen.disc(cloth[0], x, -1.16, 0.09);
  }
}

/** A long coat in one of the designs, over the clothes of the kit */
const coat = ({ cloth, print }: Guest, gold: string) => (pen: Pen) => {
  const shape = (c: Ctx) => {
    c.moveTo(-0.055, 0);
    c.quadraticCurveTo(-0.13, 0.05, -0.13, 0.18);
    c.quadraticCurveTo(-0.13, 0.32, -0.19, 0.52);
    c.quadraticCurveTo(0, 0.58, 0.19, 0.52);
    c.quadraticCurveTo(0.13, 0.32, 0.13, 0.18);
    c.quadraticCurveTo(0.13, 0.05, 0.055, 0);
    c.closePath();
  };
  pen.form(cloth[0], shape);
  pen.clip(shape, () => {
    design(pen, print, -0.19, 0, 0.38, 0.4, cloth);
    pen.flat(cloth[0], -0.2, 0.4, 0.4, 0.2);
    pen.curve(gold, 0.04, [[-0.2, 0.49], [0, 0.55], [0.2, 0.49]]);
  });
};

/** Marigolds on a string */
function garland(pen: Pen, a: Dot, b: Dot, sag: number, r: number, tones: readonly string[]) {
  const n = Math.max(3, Math.round((Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.abs(sag)) / (r * 1.9)));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pen.ball(tones[i % tones.length], mix(a[0], b[0], t), mix(a[1], b[1], t) + sag * 4 * t * (1 - t), r);
  }
}

function frog(pen: Pen, feast: Feast, guest: Guest, pose: Pose, held?: Extras['held'], wreath = false) {
  const front = pose.face === 0;
  drawPerson(pen, guest.wear, { ...pose, mood: guest.mood }, {
    mask: (h) => h.at(0, 0, 1.18, (p) => {
      if (guest.head === 'veil' && front) hatOf(p, guest, feast.gold, front);
      frogHead(p, guest.skin, front, guest.mood);
      if (guest.head !== 'veil' || !front) hatOf(p, guest, feast.gold, front);
    }),
    chest: (c) => {
      coat(guest, feast.gold)(c);
      if (wreath) garland(c, [-0.08, 0.03], [0.09, 0.03], 0.2, 0.026, [feast.gold, feast.pinks[0]]);
    },
    held,
  });
}

/** A leaf like a parasol, with its middle at (0, 0) */
function leafRoof(pen: Pen, { look, leaf, gold, pinks }: Feast, wide: number, high: number) {
  const n = 8;
  pen.form(leaf, (c) => {
    c.moveTo(-wide, 0.06);
    c.bezierCurveTo(-wide * 0.8, -high * 1.25, wide * 0.8, -high * 1.25, wide, 0.06);
    for (let i = n - 1; i >= 0; i--) c.quadraticCurveTo(((i + 0.5) / n) * 2 * wide - wide, 0.06 + 0.12, (i / n) * 2 * wide - wide, 0.06);
  });
  for (let i = 1; i < n; i++) {
    const x = (i / n) * 2 - 1;
    pen.curve(light(look, leaf, 0.35), 0.022, [[0, -high * 0.9], [x * wide * 0.6, -high * (0.86 - x * x * 0.34)], [x * wide, 0.05]]);
  }
  for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n) * 2 * wide - wide;
    pen.line(gold, 0.018, [x, 0.12], [x, 0.21]);
    pen.ball(pinks[i % 2], x, 0.24, 0.036);
  }
}

function lilypad(pen: Pen, { look, leaf }: Feast, wide: number) {
  pen.form(deep(look, leaf, 0.16), (c) => {
    c.ellipse(0, 0, wide, wide * 0.15, 0, 0.16, TAU - 0.1);
    c.lineTo(wide * 0.3, 0);
    c.closePath();
  });
}

function lamp(pen: Pen, { look, gold }: Feast) {
  pen.disc(withAlpha(gold, 0.3), 0, -0.13, 0.17);
  pen.blob(gold, [[-0.12, -0.05], [0.12, -0.05], [0.05, 0.04], [-0.05, 0.04]]);
  pen.form(near(look, 24, 0.62), (c) => {
    c.moveTo(0, -0.21);
    c.bezierCurveTo(0.07, -0.12, 0.04, -0.05, 0, -0.05);
    c.bezierCurveTo(-0.04, -0.05, -0.07, -0.12, 0, -0.21);
  }, 0.01);
}

const GROUPS: readonly { wide: number; draw: (pen: Pen, feast: Feast) => void; float?: (pen: Pen, feast: Feast) => void }[] = [
  {
    // The bridal couple swims
    wide: 2.1,
    draw() {},
    float(pen, feast) {
      const { look, pinks, gold } = feast;
      const [bride, groom] = [invite(feast, 'veil', 'laugh'), invite(feast, 'turban', 'shut')];
      for (const [who, s, x] of [[groom, 1, -0.44], [bride, -1, 0.44]] as const) pen.at(x, -0.12, 1.24, (p) => {
        // On their backs, with the feet out of the water
        p.limb(who.skin, [[-0.42, 0.02], [-0.58, -0.12]], [0.034, 0.03]);
        for (const k of [-0.3, 0, 0.3]) p.limb(who.skin, [[-0.58, -0.12], polar(0.1, -1.7 + k * 1.6, -0.58, -0.12)], [0.02, 0.016]);
        const body: Dot[] = [[-0.46, 0.08], [-0.36, -0.05], [-0.12, -0.13], [0.12, -0.12], [0.2, 0.06], [-0.1, 0.12]];
        p.blob(who.cloth[0], body);
        p.clip((c) => traceSmooth(c, body), () => design(p, who.print, -0.5, -0.16, 0.7, 0.32, who.cloth));
        p.at(0.16, -0.17, 0.142, (h) => {
          if (who.head === 'veil') hatOf(h, who, gold, true);
          frogHead(h, who.skin, true, who.mood);
          if (who.head !== 'veil') hatOf(h, who, gold, true);
        }, -0.16 * s, s < 0, 0.12);
        garland(p, [-0.0, -0.09], [0.12, 0.03], 0.05, 0.024, [gold, pinks[0]]);
      }, 0, s < 0);
      // Holding hands
      pen.limb(groom.skin, [[-0.22, 0.0], [-0.02, -0.14]], [0.045, 0.036]);
      pen.limb(bride.skin, [[0.22, 0.0], [0.02, -0.14]], [0.045, 0.036]);
      pen.ball(groom.skin, 0, -0.15, 0.05);
      pen.at(0, -0.98, 0.17, (p) => p.form(near(look, 350, 0.56), (c) => {
        c.moveTo(0, 0.8);
        c.bezierCurveTo(-1.6, -0.2, -0.7, -1.2, 0, -0.45);
        c.bezierCurveTo(0.7, -1.2, 1.6, -0.2, 0, 0.8);
      }));
    },
  },
  {
    // The band plays under its leaf
    wide: 2.5,
    draw(pen, feast) {
      const { look, leaf, gold, leafSize, pinks } = feast;
      const stalk = deep(look, leaf, 0.2);
      pen.limb(stalk, [[0.02, 0.1], [0.08, -0.7], [0, -1.44]], [0.05, 0.04, 0.04]);
      const [a, b, c] = [invite(feast, 'turban', 'puff'), invite(feast, 'turban', 'laugh'), invite(feast, 'turban', 'open')];
      pen.at(-0.72, 0.02, 1, (p) => frog(p, feast, a, { ...STAND, hands: [[0.24, -0.76], [0.36, -0.7]] }, [null, (h) => {
        h.at(-0.06, -0.03, 1, (q) => {
          q.poly(near(look, 26, 0.4), [[-0.14, -0.02], [0.3, -0.05], [0.3, 0.05], [-0.14, 0.02]]);
          q.poly(gold, [[0.28, -0.05], [0.44, -0.13], [0.44, 0.13], [0.28, 0.05]]);
        }, 0.3);
      }]));
      pen.at(0.02, 0.02, 1, (p) => frog(p, feast, b, { ...FRONT, hands: [[-0.26, -0.5], [0.26, -0.5]], arms: [1, -1] }));
      pen.at(0.02, -0.38, 1, (p) => {
        p.box(pinks[0], -0.2, -0.12, 0.4, 0.24, 0.05);
        p.line(gold, 0.018, [-0.18, -0.09], [-0.06, 0.09], [0.06, -0.09], [0.18, 0.09]);
        for (const s of [-1, 1]) p.ball(look.pale, s * 0.21, 0, 0.055, 0.14);
      });
      pen.at(0.74, 0.02, 1, (p) => frog(p, feast, c, { ...STAND, face: -1, hands: [[-0.26, -0.62], [-0.12, -0.66]], arms: [-1, -1] }, [(h) => h.ball(gold, 0, 0, 0.09, 0.1), (h) => h.ball(gold, -0.05, 0.02, 0.09, 0.1)]));
      pen.at(0, -1.36, leafSize, (p) => leafRoof(p, feast, 1.2, 0.46));
      for (const [x, y] of [[-1.16, -0.92], [1.14, -1.0]]) {
        const note = distinct(feast.sky, [pinks[1], look.ink, look.pale], 90);
        pen.disc(note, x, y, 0.06, 0.047, -0.3);
        pen.line(note, 0.03, [x + 0.05, y], [x + 0.05, y - 0.24], [x + 0.15, y - 0.17]);
      }
    },
  },
  {
    // An uncle has come in the teapot
    wide: 1.5,
    draw() {},
    float(pen, feast) {
      const { look, gold } = feast;
      const uncle = invite(feast, 'turban', 'smile');
      const china = distinct(feast.water, [feast.pinks[2], look.pale], 80);
      const pot: Dot[] = [[-0.42, -0.42], [0.42, -0.42], [0.62, -0.14], [0.46, 0.2], [-0.46, 0.2], [-0.62, -0.14]];
      pen.at(0, -0.02, 1, (p) => frog(p, feast, uncle, { ...STAND, hands: [[0.2, -0.5], [0.33, -0.98]], arms: [1, 1] }, [null, (h) => {
        // The lid is his umbrella
        h.line(look.ink, 0.03, [0, 0.03], [-0.14, -0.26]);
        h.form(china, (c) => {
          c.moveTo(-0.62, -0.2);
          c.quadraticCurveTo(-0.2, -0.62, 0.26, -0.24);
          c.closePath();
        });
        h.ball(gold, -0.19, -0.46, 0.055);
      }]));
      pen.stroke(deep(look, china, 0.7), 0.13, (c) => c.ellipse(-0.6, -0.12, 0.2, 0.2, 0, 1, 5.2));
      pen.stroke(china, 0.08, (c) => c.ellipse(-0.6, -0.12, 0.2, 0.2, 0, 1, 5.2));
      pen.limb(china, [[0.46, 0.02], [0.72, -0.12], [0.88, -0.44]], [0.12, 0.08, 0.055]);
      pen.blob(china, pot);
      pen.clip((c) => traceSmooth(c, pot), () => design(pen, 9, -0.6, -0.36, 1.2, 0.6, [china, look.pale === china ? feast.pinks[0] : look.pale, gold]));
      pen.box(gold, -0.4, -0.48, 0.8, 0.09, 0.04);
    },
  },
  {
    // Lamps, and a leaf for two
    wide: 1.75,
    draw(pen, feast) {
      const { look, leaf, leafSize } = feast;
      const [a, b] = [invite(feast), invite(feast, 'veil')];
      const small = invite(feast, 'none', 'laugh');
      pen.at(-0.36, 0.02, 1, (p) => frog(p, feast, a, { ...WALK, hands: [[0.16, -0.66], [0.2, -0.78]] }, [null, (h) => h.limb(deep(look, leaf, 0.2), [[-0.01, 0.12], [0.02, -0.3], [0.06, -0.6]], [0.024, 0.022, 0.022])], true));
      pen.at(0.28, 0.02, 1, (p) => frog(p, feast, b, { ...WALK, hands: [[0.14, -0.5], [0.3, -0.66]] }, [null, (h) => h.at(0.02, -0.05, 1, (q) => lamp(q, feast))]));
      pen.at(-0.02, -1.26, leafSize * 0.72, (p) => leafRoof(p, feast, 1.02, 0.42), 0.06);
      pen.at(0.7, 0.04, 0.62, (p) => frog(p, feast, small, { ...CHEER, mood: 'laugh' }));
    },
  },
  {
    // The sweets have begun to float
    wide: 1.5,
    draw(pen, feast) {
      const cook = invite(feast, 'turban', 'open');
      pen.at(-0.5, 0.02, 1, (p) => frog(p, feast, cook, { ...PUSH, feet: [[-0.14, 0], [0.06, 0]], hands: [[0.26, -0.62], [0.32, -0.5]] }));
    },
    float(pen, feast) {
      const { look, gold, pinks } = feast;
      for (const [x, y, s] of [[0.14, 0.02, 1], [0.66, -0.06, 0.76]]) pen.at(x, y, s, (p) => {
        const sweets = [gold, pinks[0], look.pale, gold, pinks[1], gold];
        for (const [i, [bx, by]] of ([[-0.16, -0.1], [0, -0.1], [0.16, -0.1], [-0.08, -0.23], [0.08, -0.23], [0, -0.36]] as Dot[]).entries()) p.ball(sweets[i], bx, by, 0.085);
        p.blob(near(look, 30, 0.5), [[-0.34, -0.06], [0.34, -0.06], [0.24, 0.06], [-0.24, 0.06]]);
      }, (s - 0.9) * 0.6);
      // One swims behind with open mouth
      const small = invite(feast, 'none', 'open');
      pen.at(0.42, 0.08, 0.13, (p) => frogHead(p, small.skin, true, 'open'), 0, false, 0.13);
    },
  },
  {
    // Four guests carry the swing with the aunt
    wide: 1.9,
    draw(pen, feast) {
      const { look, gold } = feast;
      const [a, b, aunt] = [invite(feast), invite(feast), invite(feast, 'crown', 'shut')];
      const pole = near(look, 30, 0.42);
      pen.at(-0.68, 0.02, 1, (p) => frog(p, feast, a, { ...WALK, hands: [[0.1, -0.74], [-0.1, -0.5]] }));
      pen.at(0.72, 0.02, 1, (p) => frog(p, feast, b, { ...WALK, hands: [[0.1, -0.74], [-0.1, -0.5]] }));
      const drape = feast.pinks[1];
      for (const s of [-1, 1]) pen.line(gold, 0.03, [s * 0.36, -0.84], [s * 0.3, -0.16]);
      pen.at(0, -0.14, 0.86, (p) => frog(p, feast, aunt, { ...FRONT, hip: [0, -0.14], neck: [0, -0.44], hands: [[-0.16, -0.12], [0.16, -0.12]], feet: [[-0.2, 0.02], [0.2, 0.02]] }, undefined, true));
      pen.box(drape, -0.42, -0.22, 0.84, 0.16, 0.05);
      pen.line(gold, 0.03, [-0.4, -0.14], [0.4, -0.14]);
      pen.line(deep(look, pole, 0.6), 0.075, [-1, -0.84], [1, -0.84]);
      pen.line(pole, 0.045, [-1, -0.84], [1, -0.84]);
      garland(pen, [-0.4, -0.8], [0.4, -0.8], 0.07, 0.036, [gold, feast.pinks[0]]);
    },
  },
];

// scheme-mode: semantic — bg tints the rain, greens for frogs and leaves, foregrounds for cloth
export const monsoonFrogWedding: PatternGenerator = {
  name: 'monsoon-frog-wedding',
  displayName: 'Monsoon Frog Wedding',
  description:
    'The frogs marry so that it rains, and it works too well: the bridal couple swims, the band plays under a leaf, an uncle has come in a teapot with the lid as umbrella, the aunt is carried, and the sweets have begun to float.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const kinds = getParam(options, paramDefs, 'clothDesigns');
    const guests = getParam(options, paramDefs, 'guests');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 46);
    const [slideX, slideY, first, lean] = rolls(forkRand(rand), 4);
    const groupAt = forkPlaces(rand);
    const rainAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.02);
    const { ink, pale, single: mono, night } = look;

    const by = (k: number) => lerpColor(ink, pale, k);
    const sky = mono ? by(night ? 0.1 : 0.94) : night ? lerpColor(near(look, 200, 0.24), bg, 0.4) : lerpColor(near(look, 160, 0.84), pale, 0.4);
    const jungle = mono ? by(night ? 0.2 : 0.8) : lerpColor(near(look, 150, night ? 0.3 : 0.66), sky, 0.35);
    const waters = mono ? [by(night ? 0.3 : 0.62), by(night ? 0.42 : 0.5)] : [near(look, 195, night ? 0.4 : 0.6), near(look, 205, night ? 0.32 : 0.48)];
    const foam = lerpColor(waters[0], pale, 0.6);
    const greens = mono ? [by(0.72), by(0.4), by(0.86)] : [near(look, 110, 0.58), near(look, 90, 0.68), lerpColor(near(look, 150, 0.5), near(look, 60, 0.6), 0.25)];
    const pinks = mono ? [by(0.14), by(0.94), by(0.3), by(0.8), by(0.05)] : [near(look, 345, 0.5), near(look, 20, 0.6), near(look, 300, 0.42), near(look, 355, 0.72), near(look, 225, 0.4)];
    const gold = mono ? by(0.78) : near(look, 46, 0.74);
    const leaf = mono ? by(0.36) : near(look, 140, 0.4);
    const feast: Omit<Feast, 'rand'> = { look, greens, pinks: pinks.map((c, i) => (mono ? c : i === 4 ? pool[wrap(Math.floor(first * 20), pool.length)] : c)), gold, leaf, water: waters[0], sky, kinds, leafSize };

    const pitch = 2.28;
    const offY = halfY / getOversampleScale(options) - 0.42 - slideY * 0.2;
    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const wave = (x: number, y: number, k: number) => y + Math.sin(x * 1.5 + k * 2.1 + slideX * 8) * 0.045 + Math.sin(x * 3.4 - k) * 0.018;
    const sea = (y: number, to: number, tone: string, k: number, crest: boolean) => {
      const n = Math.ceil(halfX * 2 * 4) + 1;
      const top = Array.from({ length: n + 1 }, (_, i): Dot => {
        const x = mix(-halfX - 0.2, halfX + 0.2, i / n);
        return [x, wave(x, y, k)];
      });
      pen.form(tone, (c) => {
        for (const p of top) c.lineTo(...p);
        c.lineTo(halfX + 0.2, to);
        c.lineTo(-halfX - 0.2, to);
        c.closePath();
      }, 0);
      if (crest) pen.stroke(foam, 0.035, (c) => {
        for (const p of top) c.lineTo(...p);
      });
    };
    const slant = 0.16 + lean * 0.22;
    for (let row = Math.floor((-halfY - offY) / pitch) - 1; row * pitch + offY - pitch < halfY; row++) {
      const y = row * pitch + offY;
      if (y < -halfY - 0.8) continue;
      pen.flat(sky, -halfX - 0.2, y - pitch + 0.56, halfX * 2 + 0.4, pitch);
      // Large leaves stand in the haze
      for (let i = Math.floor(-halfX / 0.86) - 1; i * 0.86 < halfX + 1; i++) {
        const [a, b, c] = rolls(rainAt(row, i, 9), 3);
        const [x, h] = [(i + a * 0.6) * 0.86, 0.5 + b * 0.5];
        pen.at(x, y - 0.1, h, (p) => {
          p.line(jungle, 0.05, [0, 0.2], [0, -0.8]);
          p.facet(jungle, [0, -0.66], [0.4, -0.94], [0.34, -1.24], [0, -1.7], [-0.34, -1.24], [-0.4, -0.94]);
          p.line(lerpColor(jungle, sky, 0.5), 0.03, [0, -0.66], [0, -1.5]);
        }, (c - 0.5) * 0.7);
      }
      // Few thick lines of rain
      const cell = 0.5;
      const rain = mono ? by(night ? 0.5 : 0.6) : lerpColor(waters[0], pale, night ? 0.3 : 0.15);
      for (let i = Math.floor(-halfX / cell) - 2; i * cell < halfX + cell; i++) for (let j = 0; j < 3; j++) {
        const [a, b, c] = rolls(rainAt(row, i, j), 3);
        if (c < 0.24) continue;
        const [x, top] = [(i + a) * cell, y - 1.66 + (j + b * 0.7) * 0.5];
        pen.line(rain, 0.034, [x, top], [x - slant * 0.36, top + 0.36]);
      }
      sea(y - 0.16, y + 0.8, waters[0], row * 3, true);

      const cycle = GROUPS.reduce((sum, group) => sum + group.wide, 0);
      const shift = (slideX - 0.5) * cycle;
      const floats: (() => void)[] = [];
      for (let n = Math.floor((-halfX - shift) / cycle) - 1; n * cycle + shift < halfX + 1; n++) {
        let x = n * cycle + shift;
        for (let g = 0; g < GROUPS.length; g++) {
          const kind = wrap(g + (row % 2 ? 2 : 0) + row * 1 + Math.floor(first * 6), 6);
          const group = GROUPS[kind];
          const at = x + group.wide / 2;
          x += group.wide;
          const own = groupAt(row, n, g);
          const [here, flip, bob] = rolls(own, 3);
          if (Math.abs(at) > halfX + group.wide) continue;
          if (here > guests && kind !== 0) {
            floats.push(() => pen.at(at, y + 0.16, 1, (p) => {
              lilypad(p, { ...feast, rand: own }, 0.5);
              for (const a of [-0.9, -0.45, 0, 0.45, 0.9]) p.at(0, -0.02, 1, (q) => q.blob(a ? pinks[3] : pinks[0], [[0, 0], [0.09, -0.14], [0, -0.34], [-0.09, -0.14]]), a);
            }));
            continue;
          }
          const mine: Feast = { ...feast, rand: own };
          const mirror = flip < 0.5;
          // Those who stand, stand on lily pads that are nearly under water
          if (kind !== 0 && kind !== 2) pen.at(at, y + 0.04, 1, (p) => lilypad(p, mine, group.wide * 0.47));
          pen.at(at, y, 1, (p) => group.draw(p, mine), 0, mirror);
          if (group.float) floats.push(() => pen.at(at, wave(at, y + 0.06, row * 3 + 1) + 0.03, 1, (p) => group.float!(p, mine), (bob - 0.5) * 0.12, mirror));
        }
      }
      for (const draw of floats) draw();
      sea(y + 0.14, y + 0.8, waters[1], row * 3 + 1, true);
      // Rings where the drops fall
      for (let i = Math.floor(-halfX / 0.8) - 1; i * 0.8 < halfX + 0.8; i++) {
        const [a, b, c] = rolls(rainAt(row, i, 5), 3);
        for (const r of c < 0.5 ? [0.2, 0.1] : [0.13]) pen.stroke(foam, 0.022, (k) => k.ellipse((i + a) * 0.8, y + 0.32 + b * 0.12, r, r * 0.26, 0, 0, TAU));
      }
    }
    ctx.restore();
  },
};
