import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'liftSize', label: 'Lift Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pets', label: 'Pets', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'floors', label: 'Floors', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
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
  if (pen.pixel < 26) return drawTinyPerson(pen, wear, pose);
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
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = wear.legs === 'robe' ? Math.max(feet[0][1], feet[1][1]) - 0.055 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const spread = wear.legs === 'robe' ? [a[0], b[0], feet[0][0], feet[1][0]] : [a[0], b[0]];
    const [x0, x1] = [Math.min(...spread) - 0.05 - (build - 1) * 0.06, Math.max(...spread) + 0.05 + (build - 1) * 0.06].map((x, i) => (i ? Math.max(x, hip[0] + 0.13 * build) : Math.min(x, hip[0] - 0.13 * build)));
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

type Area = readonly [number, number, number, number];

/** A person only some pixels tall */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const under = wear.legs === 'bare' ? wear.skin : wear.low;
  for (const i of [0, 1]) pen.line(under, 0.09, hip, feet[i]);
  if (wear.legs === 'robe' || wear.legs === 'skirt') pen.facet(wear.low, [hip[0] - 0.06, hip[1] - 0.05], [hip[0] + 0.06, hip[1] - 0.05], [Math.max(feet[0][0], feet[1][0]) + 0.06, feet[1][1] - 0.08], [Math.min(feet[0][0], feet[1][0]) - 0.06, feet[0][1] - 0.08]);
  pen.line(wear.top, 0.19, between(neck, hip, 0.2), between(neck, hip, 0.9));
  for (const i of [0, 1]) pen.line(wear.top, 0.075, between(neck, hip, 0.15), hands[i]);
  const size = wear.child ? 0.13 : 0.11;
  const far = Math.hypot(neck[0] - hip[0], neck[1] - hip[1]) || 1;
  const [x, y] = [neck[0] + ((neck[0] - hip[0]) / far) * size, neck[1] + ((neck[1] - hip[1]) / far) * size];
  pen.disc(wear.hat === 'none' ? wear.hair : wear.hatColor, x, y - size * 0.3, size * 1.1);
  pen.disc(wear.skin, x, y + size * 0.15, size * 0.85, size * 0.8);
}

const STANCES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.54], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.15, 0]] },
  carry: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.25, -0.62], [0.27, -0.58]], feet: [[-0.13, 0], [0.12, 0]] },
  lift: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -1.1], [0.12, -1.1]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  reach: { hip: [-0.02, -0.46], neck: [0.03, -0.78], hands: [[0.16, -1.05], [0.24, -1]], feet: [[-0.11, 0], [0.08, 0]], arms: [-1, -1] },
  sit: { hip: [-0.08, -0.3], neck: [-0.08, -0.62], hands: [[0.16, -0.42], [0.18, -0.4]], feet: [[0.17, 0], [0.22, 0]], legs: [-1, -1] },
  squat: { hip: [-0.06, -0.16], neck: [0.02, -0.46], hands: [[0.26, -0.24], [0.28, -0.2]], feet: [[0, 0], [0.08, 0]] },
  kneel: { hip: [-0.1, -0.18], neck: [-0.05, -0.5], hands: [[0.17, -0.3], [0.2, -0.27]], feet: [[-0.2, -0.03], [-0.17, 0]], legs: [-1, -1] },
  floor: { hip: [-0.08, -0.08], neck: [-0.1, -0.4], hands: [[0.12, -0.24], [0.16, -0.2]], feet: [[0.2, 0], [0.32, 0]], legs: [-1, -1] },
  bow: { hip: [-0.08, -0.46], neck: [0.17, -0.62], hands: [[0.32, -0.32], [0.34, -0.28]], feet: [[-0.1, 0], [0.08, 0]] },
  leap: { hip: [0, -0.46], neck: [0.12, -0.74], hands: [[-0.18, -0.86], [0.42, -0.86]], feet: [[-0.36, -0.36], [0.34, -0.2]], arms: [-1, -1], mood: 'open' },
  dance: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.26, -0.9], [0.24, -1.02]], feet: [[-0.04, 0], [0.24, -0.2]], face: 0, mood: 'laugh', legs: [1, -1] },
  akimbo: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.1, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'puff' },
  balance: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.33, -0.8], [0.33, -0.8]], feet: [[-0.05, 0], [0.12, 0]], face: 1 },
  climb: { hip: [-0.06, -0.42], neck: [0, -0.74], hands: [[0.14, -1], [0.16, -0.78]], feet: [[0.1, -0.16], [0.08, 0]] },
  lie: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.12, -0.6]], feet: [[-0.05, 0], [0.06, -0.02]], face: 0, mood: 'sleep' },
  curl: { hip: [-0.05, -0.42], neck: [-0.02, -0.74], hands: [[0.14, -0.72], [0.17, -0.66]], feet: [[0.02, -0.1], [0.08, -0.06]], face: 1, mood: 'sleep' },
  sprawl: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.28, -0.94], [0.3, -0.72]], feet: [[-0.2, -0.02], [0.2, -0.08]], face: 0, mood: 'sleep' },
} satisfies Record<string, Pose>;

type Stance = keyof typeof STANCES;

interface Role extends Partial<Wear> {
  /** What lies behind, so that the clothes stand out */
  behind?: string;
  colors?: readonly string[];
  turn?: number;
  mirror?: boolean;
  mood?: Mood;
  face?: -1 | 0 | 1;
  extra?: Extras;
}

/** One person with clothes of their own; what the role names wins */
function who(pen: Pen, rand: Rand, x: number, y: number, size: number, stance: Stance | Pose, role: Role = {}): Wear {
  const { behind = pen.look.bg, colors, turn = 0, mirror, mood, face, extra, ...own } = role;
  const wear = wearOf(pen.look, rand, behind, colors);
  Object.assign(wear, own);
  const pose: Pose = typeof stance === 'string' ? STANCES[stance] : stance;
  pen.at(x, y, wear.child ? size * 0.72 : size, (p) => drawPerson(p, wear, { ...pose, ...(mood && { mood }), ...(face !== undefined && { face }) }, extra), turn, mirror, 0.036);
  return wear;
}

type Weave = 'stripes' | 'bands' | 'checks' | 'dots' | 'diamonds' | 'zigzag' | 'scales' | 'triangles' | 'stars' | 'squares' | 'waves' | 'tartan' | 'flowers' | 'bricks' | 'steps' | 'eyes';
const WEAVES: readonly Weave[] = ['zigzag', 'diamonds', 'stripes', 'checks', 'scales', 'stars', 'triangles', 'dots', 'squares', 'waves', 'flowers', 'tartan', 'steps', 'eyes', 'bricks', 'bands'];

/** Fills an area with a woven or printed pattern. Clip it to the shape of the cloth. */
function weave(pen: Pen, kind: Weave, [x0, y0, x1, y1]: Area, base: string, second: string, third: string, step: number) {
  const { ctx } = pen;
  const s = Math.max(step, 5 / pen.pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [cols, rows] = [Math.ceil((x1 - x0) / s), Math.ceil((y1 - y0) / s)];
  const cells = (color: string, draw: (x: number, y: number, i: number, j: number) => void, test: (i: number, j: number) => boolean = () => true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = -1; i <= cols; i++) if (test(i, j)) draw(x0 + (i + 0.5) * s, y0 + (j + 0.5) * s, i, j);
    ctx.fill();
  };
  const odd = (i: number, j: number) => (i + j) % 2 === 0;
  const shape = (x: number, y: number, ...points: Dot[]) => {
    points.forEach(([dx, dy], i) => (i ? ctx.lineTo(x + dx * s, y + dy * s) : ctx.moveTo(x + dx * s, y + dy * s)));
    ctx.closePath();
  };
  const round = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r * s, y);
    ctx.arc(x, y, r * s, 0, TAU);
  };
  if (kind === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 3 ? second : third, x0 + (i + 0.25) * s, y0, s * (i % 3 ? 0.5 : 0.22), y1 - y0);
  else if (kind === 'bands') for (let j = 0; j < rows; j++) pen.flat(j % 3 ? second : third, x0, y0 + (j + 0.25) * s, x1 - x0, s * (j % 3 ? 0.5 : 0.22));
  else if (kind === 'checks') {
    cells(second, (x, y) => ctx.rect(x - s / 2, y - s / 2, s, s), odd);
    cells(third, (x, y) => round(x, y, 0.17), odd);
  } else if (kind === 'dots') cells(second, (x, y, i) => round(x, y, i % 2 ? 0.3 : 0.17));
  else if (kind === 'diamonds') {
    cells(second, (x, y) => shape(x, y, [0, -0.95], [0.95, 0], [0, 0.95], [-0.95, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.45], [0.45, 0], [0, 0.45], [-0.45, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.3], [0.3, 0], [0, 0.3], [-0.3, 0]), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'zigzag' || kind === 'waves') for (let j = -1; j <= rows; j++) pen.stroke(j % 2 ? second : third, s * (j % 2 ? 0.4 : 0.22), (c) => {
    for (let i = -1; i <= cols + 1; i++) {
      const [x, y] = [x0 + i * s, y0 + (j + (i % 2 ? 0.25 : 0.8)) * s];
      if (i < 0) c.moveTo(x, y);
      else if (kind === 'zigzag') c.lineTo(x, y);
      else c.bezierCurveTo(x - s / 2, y0 + (j + (i % 2 ? 0.8 : 0.25)) * s, x - s / 2, y, x, y);
    }
  });
  else if (kind === 'scales') for (let j = 0; j <= rows * 2 + 1; j++) for (let i = -1; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * s, y0 + j * s * 0.5];
    pen.disc(third, x, y, s * 0.52);
    pen.disc(j % 4 < 2 ? second : base, x, y, s * 0.4);
    if (pen.pixel * s > 12) pen.disc(third, x, y, s * 0.18);
  }
  else if (kind === 'triangles') {
    cells(second, (x, y) => shape(x, y, [-0.5, 0.5], [0, -0.5], [0.5, 0.5]));
    cells(third, (x, y) => shape(x, y, [-0.18, 0.5], [0, 0.12], [0.18, 0.5]));
  } else if (kind === 'stars') {
    const star = (r: number, inner: number): Dot[] => Array.from({ length: 16 }, (_, k) => polar(k % 2 ? inner : r, (k / 16) * TAU));
    cells(second, (x, y) => shape(x, y, ...star(0.98, 0.7)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, ...star(0.52, 0.32)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(second, (x, y) => shape(x, y, [0, -0.4], [0.4, 0], [0, 0.4], [-0.4, 0]), (i, j) => i % 2 !== 0 && j % 2 !== 0);
  } else if (kind === 'squares') {
    cells(second, (x, y) => ctx.rect(x - s * 0.8, y - s * 0.8, s * 1.6, s * 1.6), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(base, (x, y) => ctx.rect(x - s * 0.5, y - s * 0.5, s, s), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.26, y - s * 0.26, s * 0.52, s * 0.52), (i, j) => i % 2 === 0 && j % 2 === 0);
  } else if (kind === 'tartan') {
    for (let i = 0; i < cols; i += 2) pen.flat(withAlpha(second, 0.6), x0 + i * s, y0, s, y1 - y0);
    for (let j = 0; j < rows; j += 2) pen.flat(withAlpha(second, 0.6), x0, y0 + j * s, x1 - x0, s);
    for (let i = 1; i < cols; i += 2) pen.flat(third, x0 + (i + 0.42) * s, y0, s * 0.16, y1 - y0);
    for (let j = 1; j < rows; j += 2) pen.flat(third, x0, y0 + (j + 0.42) * s, x1 - x0, s * 0.16);
  } else if (kind === 'flowers') {
    cells(second, (x, y) => {
      for (let k = 0; k < 5; k++) round(x + Math.cos(k * 1.257) * s * 0.42, y + Math.sin(k * 1.257) * s * 0.42, 0.32);
    }, (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.26), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.15), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'bricks') cells(second, (x, y, _, j) => ctx.roundRect(x - s * 0.9 + (j % 2) * s, y - s * 0.38, s * 1.8, s * 0.76, s * 0.12), (i) => i % 2 === 0);
  else if (kind === 'steps') {
    cells(second, (x, y) => {
      ctx.rect(x - s, y - s * 0.34, s * 2, s * 0.68);
      ctx.rect(x - s * 0.34, y - s, s * 0.68, s * 2);
    }, (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.3, y - s * 0.3, s * 0.6, s * 0.6), (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.4, y - s * 0.4, s * 0.8, s * 0.8), (i, j) => Math.abs(i + j) % 4 === 2 && j % 2 === 0);
  } else if (kind === 'eyes') {
    cells(second, (x, y) => {
      ctx.moveTo(x + s * 0.95, y);
      ctx.ellipse(x, y, s * 0.95, s * 0.46, 0, 0, TAU);
    }, (i, j) => odd(i, j));
    cells(third, (x, y) => round(x, y, 0.27), (i, j) => odd(i, j));
  }
}

/** Three colours for one cloth that can be told apart: base, figure and small figure */
function clothColors(look: Look, colors: readonly string[], roll: number, behind?: string): [string, string, string] {
  const from = Math.floor(roll * colors.length);
  const turned = [...colors.slice(from), ...colors.slice(0, from)];
  const base = behind ? distinct(behind, [...turned, look.pale, look.ink], 70) : turned[0];
  const second = distinct(base, [...(roll * 7.3 % 1 < 0.4 ? [look.pale] : []), ...turned.slice(1), look.pale, look.ink], 110);
  const third = distinct(second, [...turned.slice(2), look.pale, look.ink].filter((color) => color !== base), 90);
  return [base, second, third];
}

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

/** A cat that sits, one unit tall, from the front */
function sittingCat(pen: Pen, color: string, mark: string, mood: 'calm' | 'sleep' = 'calm') {
  const { look } = pen;
  const dark = distinct(color, [look.ink, look.pale], 110);
  pen.limb(color, [[0.2, -0.06], [0.46, -0.06], [0.44, -0.36]], [0.055, 0.055, 0.04]);
  pen.blob(color, [[-0.26, 0], [-0.27, -0.26], [-0.15, -0.55], [0.15, -0.55], [0.27, -0.26], [0.26, 0]]);
  pen.disc(mark, 0, -0.22, 0.1, 0.17);
  for (const s of [-1, 1]) pen.poly(color, [[s * 0.23, -0.68], [s * 0.24, -1], [s * 0.05, -0.86]]);
  pen.ball(color, 0, -0.68, 0.26, 0.215);
  for (const s of [-1, 1]) {
    if (mood === 'sleep') pen.arc(dark, 0.025, s * 0.1, -0.71, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(dark, s * 0.1, -0.7, 0.03, 0.04);
    pen.line(dark, 0.012, [s * 0.12, -0.61], [s * 0.3, -0.63]);
    pen.disc(color, s * 0.09, -0.03, 0.07, 0.04);
  }
  pen.poly(mark, [[-0.03, -0.64], [0.03, -0.64], [0, -0.6]], 0.01);
}

/** A mouse, one unit long, on y = 0 */
function mouse(pen: Pen, look: Look, color: string) {
  pen.curve(deep(look, color, 0.2), 0.05, [[-0.4, -0.08], [-0.66, -0.06], [-0.8, -0.24], [-0.68, -0.36]]);
  pen.blob(color, [[-0.44, -0.02], [-0.42, -0.34], [-0.1, -0.52], [0.24, -0.4], [0.54, -0.16], [0.3, 0]]);
  for (const [x, r] of [[0.02, 0.15], [0.2, 0.17]]) {
    pen.ball(color, x, -0.52, r);
    pen.disc(near(look, 8, 0.6), x, -0.52, r * 0.55);
  }
  const dark = distinct(color, [look.ink, look.pale], 100);
  pen.disc(dark, 0.32, -0.27, 0.035);
  pen.disc(dark, 0.54, -0.16, 0.045);
}

interface House {
  look: Look;
  shaft: string;
  hall: string;
  floor: string;
  brass: string;
  steel: string;
  cloths: string[];
  /** Half the width of a cabin, and its height */
  half: number;
  high: number;
}

// ── Pets. They look to the right and stand on y = 0. ─────────

const eyeOn = (pen: Pen, x: number, y: number, r: number) => {
  const { look } = pen;
  pen.disc(look.pale, x, y, r * 1.7);
  pen.disc(look.ink, x + r * 0.3, y, r);
};

/** One unit tall; `up` makes it look at the ceiling */
function greatDane(pen: Pen, color: string, collar: string, up = 0) {
  const { look } = pen;
  const shade = deep(look, color, 0.22);
  pen.limb(color, [[-0.32, -0.42], [-0.5, -0.5], [-0.6, -0.72]], [0.04, 0.032, 0.02]);
  for (const x of [-0.22, 0.2]) pen.limb(shade, [[x, -0.42], [x + 0.02, -0.2], [x + 0.03, -0.03]], [0.07, 0.04, 0.036]);
  pen.blob(color, [[-0.36, -0.46], [-0.14, -0.56], [0.16, -0.6], [0.32, -0.54], [0.28, -0.34], [0, -0.32], [-0.3, -0.3]]);
  for (const x of [-0.3, 0.24]) {
    pen.limb(color, [[x, -0.42], [x + 0.01, -0.2], [x, -0.03]], [0.085, 0.045, 0.036]);
    pen.ball(color, x + 0.03, -0.025, 0.055, 0.03);
  }
  pen.limb(color, [[0.24, -0.5], [0.32, -0.76]], [0.1, 0.075]);
  pen.line(collar, 0.045, [0.21, -0.66], [0.38, -0.62]);
  pen.at(0.33, -0.84, 1, (p) => {
    p.blob(color, [[-0.11, -0.06], [0.02, -0.12], [0.16, -0.06], [0.3, -0.04], [0.32, 0.05], [0.14, 0.1], [-0.08, 0.09]]);
    p.disc(look.ink, 0.3, -0.03, 0.035, 0.03);
    p.curve(look.ink, 0.014, [[0.28, 0.055], [0.2, 0.06], [0.13, 0.04]]);
    p.blob(shade, [[-0.07, -0.08], [-0.13, -0.02], [-0.12, 0.14], [-0.04, 0.12], [0, -0.04]]);
    eyeOn(p, 0.09, -0.045, 0.022);
  }, -0.55 * up);
}

/** Long and low, one unit long */
function dachshund(pen: Pen, color: string, collar: string) {
  const { look } = pen;
  pen.limb(color, [[-0.44, -0.22], [-0.56, -0.34], [-0.6, -0.42]], [0.03, 0.02, 0.014]);
  for (const x of [-0.36, -0.28, 0.22, 0.3]) pen.limb(deep(look, color, x === -0.28 || x === 0.3 ? 0 : 0.22), [[x, -0.14], [x + 0.01, -0.03]], [0.045, 0.036]);
  pen.limb(color, [[-0.36, -0.2], [0, -0.21], [0.3, -0.22]], [0.1, 0.095, 0.105]);
  pen.limb(color, [[0.32, -0.26], [0.4, -0.38]], [0.08, 0.065]);
  pen.line(collar, 0.035, [0.3, -0.33], [0.41, -0.27]);
  pen.blob(color, [[0.32, -0.42], [0.4, -0.5], [0.52, -0.45], [0.7, -0.4], [0.7, -0.33], [0.48, -0.33], [0.34, -0.35]]);
  pen.disc(look.ink, 0.7, -0.38, 0.03);
  pen.blob(deep(look, color, 0.3), [[0.36, -0.46], [0.29, -0.4], [0.28, -0.24], [0.36, -0.22], [0.41, -0.38]]);
  eyeOn(pen, 0.5, -0.42, 0.02);
}

/** All curls, one unit tall */
function poodle(pen: Pen, color: string, collar: string) {
  const { look } = pen;
  const shade = deep(look, color, 0.14);
  pen.line(color, 0.05, [-0.3, -0.5], [-0.42, -0.68]);
  pen.ball(color, -0.44, -0.74, 0.1);
  for (const x of [-0.2, 0.2]) {
    pen.line(shade, 0.06, [x, -0.4], [x, -0.08]);
    pen.ball(color, x, -0.09, 0.09, 0.08);
  }
  for (const [x, y, r] of [[-0.18, -0.46, 0.17], [0.02, -0.5, 0.16], [0.2, -0.52, 0.2]]) pen.ball(color, x, y, r);
  pen.limb(color, [[0.24, -0.62], [0.28, -0.8]], [0.08, 0.07]);
  pen.line(collar, 0.045, [0.19, -0.72], [0.35, -0.7]);
  pen.blob(color, [[0.24, -0.94], [0.4, -0.94], [0.6, -0.86], [0.58, -0.79], [0.4, -0.78], [0.24, -0.82]]);
  pen.disc(look.ink, 0.59, -0.84, 0.03);
  for (const [x, y, r] of [[0.2, -0.98, 0.1], [0.32, -1.02, 0.12], [0.16, -0.84, 0.095]]) pen.ball(shade, x, y, r);
  eyeOn(pen, 0.4, -0.88, 0.02);
}

function tortoise(pen: Pen, color: string, cloth: readonly [string, string, string]) {
  const { look } = pen;
  for (const x of [-0.24, 0.2]) pen.limb(color, [[x, -0.12], [x + 0.03, -0.03]], [0.07, 0.06]);
  pen.limb(color, [[0.3, -0.16], [0.44, -0.3]], [0.07, 0.06]);
  pen.ball(color, 0.48, -0.34, 0.1, 0.085);
  const shell = (c: Ctx) => {
    c.moveTo(-0.4, -0.12);
    c.bezierCurveTo(-0.34, -0.62, 0.3, -0.62, 0.36, -0.12);
    c.closePath();
  };
  pen.form(cloth[0], shell);
  pen.clip(shell, () => weave(pen, 'diamonds', [-0.42, -0.52, 0.38, -0.1], ...cloth, 0.13));
  pen.box(deep(look, cloth[0], 0.3), -0.42, -0.15, 0.8, 0.06, 0.03);
  eyeOn(pen, 0.52, -0.36, 0.02);
}

function rabbit(pen: Pen, color: string) {
  const { look } = pen;
  const rose = near(look, 350, 0.62);
  pen.ball(light(look, color, 0.4), -0.3, -0.16, 0.09);
  pen.blob(color, [[-0.28, 0], [-0.3, -0.24], [-0.08, -0.4], [0.14, -0.36], [0.2, -0.14], [0.2, 0]]);
  for (const [x, turn] of [[0.06, -0.24], [0.18, 0.06]]) pen.at(x, -0.62, 1, (p) => {
    p.blob(color, [[-0.05, 0.04], [-0.07, -0.2], [0, -0.38], [0.07, -0.2], [0.05, 0.04]]);
    p.disc(rose, 0, -0.16, 0.026, 0.12);
  }, turn);
  pen.ball(color, 0.14, -0.52, 0.2, 0.17);
  pen.disc(rose, 0.32, -0.52, 0.026, 0.02);
  pen.ball(color, 0.14, -0.03, 0.1, 0.04);
  eyeOn(pen, 0.2, -0.56, 0.026);
}

function hedgehog(pen: Pen, color: string, skin: string) {
  const { look } = pen;
  pen.poly(color, Array.from({ length: 27 }, (_, i): Dot => polar(i % 2 ? 0.31 : 0.42, Math.PI * (0.96 + i * 0.031), 0, -0.04)));
  pen.blob(skin, [[0.08, -0.04], [0.12, -0.26], [0.3, -0.24], [0.5, -0.1], [0.36, -0.02]]);
  pen.disc(look.ink, 0.5, -0.11, 0.035);
  for (const x of [-0.16, 0.2]) pen.ball(skin, x, -0.02, 0.06, 0.03);
  for (const [x, y] of [[-0.2, -0.16], [-0.08, -0.26], [-0.04, -0.12]]) pen.line(light(look, color, 0.5), 0.02, [x, y], [x - 0.05, y - 0.06]);
  eyeOn(pen, 0.27, -0.17, 0.022);
}

function duck(pen: Pen, color: string, wing: string) {
  const beak = near(pen.look, 36, 0.62);
  for (const x of [-0.06, 0.08]) pen.line(beak, 0.05, [x, -0.14], [x, 0], [x + 0.08, 0]);
  pen.blob(color, [[-0.44, -0.44], [-0.2, -0.36], [0.06, -0.42], [0.24, -0.3], [0.12, -0.12], [-0.18, -0.12]]);
  pen.blob(wing, [[-0.28, -0.34], [0.04, -0.34], [0.02, -0.2], [-0.2, -0.2]]);
  pen.limb(color, [[0.14, -0.3], [0.2, -0.52]], [0.085, 0.075]);
  pen.ball(color, 0.21, -0.6, 0.12);
  pen.blob(beak, [[0.3, -0.65], [0.46, -0.6], [0.45, -0.54], [0.3, -0.55]]);
  eyeOn(pen, 0.24, -0.63, 0.02);
}

function frog(pen: Pen, color: string) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.limb(deep(look, color, 0.2), [[s * 0.2, -0.16], [s * 0.38, -0.2], [s * 0.3, -0.03], [s * 0.42, -0.02]], [0.07, 0.06, 0.04, 0.03]);
    pen.ball(color, s * 0.13, -0.42, 0.085);
  }
  pen.ball(color, 0, -0.22, 0.27, 0.2);
  pen.disc(light(look, color, 0.5), 0, -0.13, 0.17, 0.1);
  for (const s of [-1, 1]) eyeOn(pen, s * 0.13, -0.43, 0.03);
  pen.arc(look.ink, 0.022, 0, -0.32, 0.17, 0.15 * Math.PI, 0.85 * Math.PI);
}

function pig(pen: Pen, color: string) {
  const { look } = pen;
  pen.arc(color, 0.035, -0.45, -0.38, 0.06, 0, 1.6 * Math.PI);
  for (const x of [-0.26, -0.1, 0.12, 0.26]) pen.limb(deep(look, color, x === -0.1 || x === 0.26 ? 0 : 0.18), [[x, -0.18], [x, -0.03]], [0.06, 0.05]);
  pen.ball(color, -0.02, -0.34, 0.38, 0.24);
  pen.ball(color, 0.34, -0.44, 0.2, 0.19);
  for (const x of [0.24, 0.42]) pen.poly(deep(look, color, 0.2), [[x - 0.07, -0.58], [x + 0.03, -0.74], [x + 0.07, -0.58]]);
  pen.ball(light(look, color, 0.3), 0.5, -0.4, 0.085, 0.07);
  for (const x of [0.475, 0.525]) pen.disc(look.ink, x, -0.4, 0.014, 0.022);
  eyeOn(pen, 0.38, -0.5, 0.024);
}

/** It stands up as high as `reach` to press a button at (0, -reach) */
function snake(pen: Pen, color: string, spots: string, reach: number) {
  const { look } = pen;
  for (const [y, r] of [[-0.05, 0.2], [-0.13, 0.16]]) pen.limb(color, [[-0.26 - r, y], [-0.26, y + 0.03], [-0.26 + r, y]], [0.045, 0.05, 0.045]);
  const line: Dot[] = [[-0.36, -0.16], [-0.16, -0.22], [-0.3, -0.42], [-0.2, -reach + 0.03], [-0.08, -reach]];
  pen.limb(color, line, [0.045, 0.047, 0.045, 0.04, 0.045]);
  for (const [x, y] of sampleLimb(line, [0], 3).slice(2, -2)) pen.disc(spots, x, y, 0.02);
  pen.ball(color, -0.08, -reach, 0.075, 0.055);
  eyeOn(pen, -0.09, -reach - 0.02, 0.018);
  pen.line(near(look, 4, 0.5), 0.014, [0, -reach], [0.05, -reach + 0.01]);
}

function goldfish(pen: Pen, color: string) {
  const { look } = pen;
  const glass = lerpColor(look.pale, near(look, 200, 0.7), 0.3);
  pen.ball(glass, 0, -0.26, 0.29, 0.26);
  pen.clip((c) => c.ellipse(0, -0.26, 0.28, 0.25, 0, 0, TAU), () => {
    pen.flat(near(look, 200, 0.66), -0.3, -0.36, 0.6, 0.4);
    for (const x of [-0.16, 0.18]) pen.curve(near(look, 135, 0.42), 0.03, [[x, 0], [x + 0.03, -0.09], [x - 0.02, -0.18]]);
  });
  pen.poly(color, [[-0.06, -0.24], [-0.19, -0.34], [-0.17, -0.14]]);
  pen.ball(color, 0.03, -0.24, 0.115, 0.08);
  eyeOn(pen, 0.08, -0.26, 0.017);
  pen.ball(light(look, glass, 0.6), 0, -0.48, 0.18, 0.035);
}

function parrot(pen: Pen, color: string, wing: string) {
  const { look } = pen;
  pen.poly(wing, [[-0.12, -0.2], [-0.28, 0.24], [-0.14, 0.22], [0.02, -0.1]]);
  pen.blob(color, [[-0.14, -0.14], [-0.12, -0.44], [0.02, -0.62], [0.16, -0.52], [0.14, -0.18], [0, 0]]);
  pen.blob(wing, [[-0.14, -0.4], [0.04, -0.34], [0, -0.08], [-0.16, 0.02]]);
  pen.disc(look.pale, 0.1, -0.5, 0.075);
  pen.disc(look.ink, 0.11, -0.5, 0.028);
  pen.blob(look.ink, [[0.15, -0.56], [0.27, -0.5], [0.24, -0.38], [0.16, -0.42]]);
}

// ── What they talk about ─────────

function bubble(pen: Pen, house: House, x: number, y: number, to: number, topic: number) {
  const { look } = house;
  pen.at(x, y, 1, (p) => {
    p.form(look.pale, (c) => {
      c.moveTo(to * 0.02 - 0.03, 0.07);
      c.lineTo(to * 0.12, 0.17);
      c.lineTo(to * 0.02 + 0.05, 0.07);
      c.closePath();
    });
    p.box(look.pale, -0.15, -0.11, 0.3, 0.2, 0.08);
    p.flat(look.pale, to * 0.02 - 0.024, 0.04, 0.07, 0.044);
    const blue = near(look, 205, 0.5);
    if (topic === 0) {
      for (let i = 0; i < 8; i++) p.line(near(look, 44, 0.6), 0.016, polar(0.06, i * 0.785, 0, -0.01), polar(0.082, i * 0.785, 0, -0.01));
      p.ball(near(look, 44, 0.66), 0, -0.01, 0.042);
    } else if (topic === 1) {
      for (const [dx, r] of [[-0.05, 0.036], [0, 0.05], [0.05, 0.036]]) p.disc(blue, dx, -0.03, r);
      for (const dx of [-0.05, 0, 0.05]) p.line(blue, 0.014, [dx, 0.026], [dx - 0.012, 0.056]);
    } else if (topic === 2) {
      p.form(near(look, 4, 0.48), (c) => {
        c.arc(0, 0, 0.075, Math.PI, TAU);
        c.closePath();
      }, 0.01);
      p.curve(look.ink, 0.014, [[0, 0], [0, 0.05], [0.03, 0.055]]);
    } else p.at(0, -0.01, 0.055, (q) => q.form(near(look, 4, 0.5), (c) => {
      c.moveTo(0, 0.9);
      c.bezierCurveTo(-1.5, -0.1, -0.8, -1.1, 0, -0.4);
      c.bezierCurveTo(0.8, -1.1, 1.5, -0.1, 0, 0.9);
    }, 0));
  });
}

interface Ride {
  wall: string;
  cloth: readonly [string, string, string];
  rand: Rand;
  furs: string[];
  /** Everyone has come */
  full: boolean;
}
type Scene = (pen: Pen, house: House, ride: Ride) => void;

const owner = (pen: Pen, house: House, ride: Ride, x: number, stance: Stance | Pose, role: Role = {}, size = 0.68) => who(pen, ride.rand, x, -0.04, size, stance, { behind: ride.wall, colors: house.cloths, ...role });
const CEILING: Pose = { ...STANCES.stand, nod: -0.16, mood: 'puff' };
const LEASH: Pose = { ...STANCES.stand, hands: [[-0.12, -0.48], [0.18, -0.5]] };

const SCENES: readonly Scene[] = [
  // The great dane and the mouse look at the ceiling
  (pen, house, ride) => {
    const { half, look } = house;
    owner(pen, house, ride, -half * 0.5, { ...CEILING, nod: 0.18 }, { hat: 'top' });
    if (ride.full) owner(pen, house, ride, half * 0.62, CEILING, { hat: 'scarf', legs: 'skirt' });
    pen.at(-0.06, 0, 0.66, (p) => greatDane(p, ride.furs[0], house.cloths[0], 1));
    pen.at(half * 0.72, 0, 0.22, (p) => mouse(p, look, distinct(ride.wall, [lerpColor(look.ink, look.pale, 0.6), look.pale], 50)), -0.3, true);
  },
  // The parrot repeats what it has heard
  (pen, house, ride) => {
    const { half } = house;
    const green = near(house.look, 130, 0.46);
    owner(pen, house, ride, half * 0.34, { ...LEASH, mood: 'open' }, { hat: 'none' });
    owner(pen, house, ride, -half * 0.5, STANCES.akimbo, { mood: 'open', legs: 'skirt', hat: 'none' });
    pen.at(half * 0.2, -0.52, 0.34, (p) => parrot(p, distinct(ride.wall, [near(house.look, 4, 0.48), green], 60), green), 0, true);
    bubble(pen, house, -half * 0.12, -house.high * 0.86, 1, 3);
    if (ride.full) pen.at(-0.06, 0, 0.36, (p) => rabbit(p, ride.furs[1]));
  },
  // The goldfish travels alone
  (pen, house, ride) => {
    const { look, half } = house;
    pen.box(house.brass, -0.2, -0.2, 0.4, 0.035, 0.01);
    for (const s of [-1, 1]) pen.line(house.brass, 0.03, [s * 0.13, -0.18], [s * 0.17, 0]);
    pen.at(0, -0.2, 0.86, (p) => goldfish(p, near(look, 22, 0.56)));
    pen.box(ride.cloth[1], half * 0.44, -0.2, 0.16, 0.2, 0.02);
    pen.arc(ride.cloth[1], 0.022, half * 0.44 + 0.08, -0.2, 0.045, Math.PI, TAU);
  },
  // The snake presses the button
  (pen, house, ride) => {
    const { half, look, brass } = house;
    owner(pen, house, ride, -half * 0.56, { ...STANCES.point, mood: 'open' }, { hat: 'cap' });
    if (ride.full) owner(pen, house, ride, half * 0.04, { ...LEASH, mood: 'puff' }, { hat: 'straw', legs: 'skirt', mirror: true });
    pen.box(brass, half * 0.72, -0.62, 0.12, 0.3, 0.02);
    for (let i = 0; i < 4; i++) pen.disc(i === 1 ? near(look, 46, 0.8) : look.ink, half * 0.72 + 0.06, -0.57 + i * 0.066, 0.022);
    const green = near(look, 110, 0.5);
    pen.at(half * 0.72, 0, 1, (p) => snake(p, distinct(ride.wall, [green, look.pale], 50), distinct(green, [near(look, 46, 0.76), look.ink], 60), 0.5));
  },
  // Only the owners speak, and only of the weather
  (pen, house, ride) => {
    const { half } = house;
    owner(pen, house, ride, -half * 0.52, { ...LEASH, mood: 'laugh' }, { mirror: false, hat: 'straw' });
    owner(pen, house, ride, half * 0.52, { ...LEASH, mood: 'smile' }, { mirror: true, hat: 'none', legs: 'skirt' });
    bubble(pen, house, -half * 0.28, -house.high * 0.88, -1, 0);
    bubble(pen, house, half * 0.3, -house.high * 0.9, 1, 1);
    pen.at(-half * 0.2, 0, 0.52, (p) => dachshund(p, ride.furs[0], house.cloths[0]));
    if (ride.full) pen.at(half * 0.6, 0, 0.36, (p) => sittingCat(p, ride.furs[1], ride.furs[2]), 0, true);
  },
  // Full
  (pen, house, ride) => {
    const { half } = house;
    owner(pen, house, ride, 0, { ...CEILING, nod: 0 }, { hat: 'bobble' }, 0.72);
    owner(pen, house, ride, -half * 0.62, LEASH, { hat: 'none', mood: 'shut' });
    if (ride.full) owner(pen, house, ride, half * 0.62, LEASH, { hat: 'cap', mood: 'open', mirror: true });
    pen.at(-half * 0.42, 0, 0.42, (p) => poodle(p, ride.furs[1], house.cloths[0]));
    pen.at(half * 0.12, 0, 0.36, (p) => duck(p, house.look.pale, ride.cloth[1]), 0, true);
    if (ride.full) pen.at(half * 0.62, 0, 0.38, (p) => pig(p, near(house.look, 350, 0.62)), 0, true);
  },
  // The tortoise is nearly in
  (pen, house, ride) => {
    const { half, look } = house;
    owner(pen, house, ride, half * 0.5, { ...STANCES.reach, mood: 'laugh' }, { mirror: false, hat: 'scarf', legs: 'skirt' });
    if (ride.full) owner(pen, house, ride, half * 0.02, { ...STANCES.akimbo, mood: 'shut' }, { hat: 'top' });
    pen.at(-half * 0.6, 0.015, 0.62, (p) => tortoise(p, distinct(ride.wall, [near(look, 90, 0.52), look.pale], 40), ride.cloth));
    pen.at(half * 0.12, 0, 0.3, (p) => frog(p, near(look, 125, 0.5)));
  },
  // The boy has brought his friends
  (pen, house, ride) => {
    const { half, look } = house;
    owner(pen, house, ride, 0.03, { ...STANCES.wave }, { child: true, hat: 'cap' }, 0.84);
    if (ride.full) owner(pen, house, ride, -half * 0.62, CEILING, { hat: 'straw' });
    pen.at(-half * 0.42, 0, 0.4, (p) => hedgehog(p, deep(look, ride.furs[2], 0.4), lerpColor(look.pale, near(look, 30, 0.7), 0.4)));
    pen.at(half * 0.56, 0, 0.46, (p) => pig(p, near(look, 350, 0.62)), 0, true);
    if (ride.full) pen.at(half * 0.6, -0.27, 0.3, (p) => duck(p, look.pale, house.cloths[0]), 0, true);
  },
  // Very small person, very large dog
  (pen, house, ride) => {
    const { half } = house;
    pen.at(0.02, 0, 0.84, (p) => greatDane(p, ride.furs[2], house.cloths[1 % house.cloths.length]), 0, true);
    owner(pen, house, ride, half * 0.6, { ...LEASH, hands: [[-0.2, -0.64], [0.14, -0.5]], mood: 'smile' }, { child: true, hat: 'bow', legs: 'skirt' }, 0.76);
    if (ride.full) pen.at(-half * 0.56, 0, 0.32, (p) => sittingCat(p, ride.furs[0], ride.furs[1]));
    bubble(pen, house, half * 0.42, -house.high * 0.84, 1, 2);
  },
];

// scheme-mode: semantic — bg for the halls, foregrounds for cabins and clothes
export const elevatorPetMeeting: PatternGenerator = {
  name: 'elevator-pet-meeting',
  displayName: 'Elevator Pet Meeting',
  description:
    'In the lift the pets of the house meet: a great dane and a mouse look at the ceiling, a parrot repeats what it has heard, a goldfish travels alone, a snake presses the button, and all owners speak of the weather.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const liftSize = getParam(options, paramDefs, 'liftSize');
    const pets = getParam(options, paramDefs, 'pets');
    const floors = getParam(options, paramDefs, 'floors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 88);
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const sceneOf = dealer(forkRand(rand), SCENES.length);
    const weaveOf = dealer(forkRand(rand), WEAVES.length);
    const [liftAt, hallAt] = [forkPlaces(rand), forkPlaces(rand)];

    const grown = 0.5 + liftSize * 0.5;
    const house: House = {
      look,
      shaft: lerpColor(lerpColor(ink, '#000000', 0.25), pale, 0.05),
      hall: night ? lerpColor(bg, look.brights[Math.floor(hueRoll * look.brights.length)], 0.32) : lerpColor(bg, look.brights[Math.floor(hueRoll * look.brights.length)], 0.26),
      floor: near(look, 28, night ? 0.4 : 0.46),
      brass: single ? lerpColor(ink, pale, 0.7) : near(look, 44, 0.66),
      steel: lerpColor(ink, pale, night ? 0.42 : 0.6),
      cloths: look.brights.map((color) => toned(look, color, night ? 0.54 : 0.46)),
      half: 0.52 * grown,
      high: 0.92 * (0.8 + grown * 0.2),
    };
    const { half, high, shaft, brass, steel, cloths, hall } = house;
    const furs = [near(look, 28, 0.5), pale, lerpColor(ink, pale, 0.42), near(look, 24, 0.3), lerpColor(pale, near(look, 40, 0.7), 0.5)];
    const stepX = half * 2 + 0.62;
    const stepY = high + 0.36 * floors ** 2;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY + 0.4];
    pen.flat(hall, -halfW, -halfH, halfW * 2, halfH * 2);

    for (const col of span(-halfW, halfW, stepX, offX)) {
      const x = offX + col * stepX;
      if (Math.abs(x) > halfW + stepX) continue;
      const lifts = span(-halfH, halfH, stepY, offY);
      // Between the shafts: the halls
      for (const row of lifts) {
        const own = hallAt(col, row);
        const [what, tint, side] = rolls(own, 3);
        pen.at(x + stepX / 2, offY + row * stepY, 1, (p) => {
          const w = stepX - half * 2;
          for (const i of [-1.5, -0.5, 0.5, 1.5]) p.flat(light(look, hall, 0.22), i * w * 0.25 - 0.035, -stepY + 0.12, 0.07, stepY);
          p.box(house.floor, -w / 2, 0, w, 0.1, 0);
          p.flat(light(look, house.floor, 0.35), -w / 2, 0.006, w, 0.025);
          // A lamp for every floor, and no number
          p.line(brass, 0.016, [0, -stepY + 0.1], [0, -stepY + 0.2]);
          p.form(brass, (c) => {
            c.arc(0, -stepY + 0.28, 0.1, Math.PI, TAU);
            c.closePath();
          });
          p.disc(near(look, 48, 0.86), 0, -stepY + 0.29, 0.05, 0.035);
          p.box(brass, -w / 2 + 0.1, -0.56, 0.07, 0.13, 0.015);
          for (const s of [0, 1]) p.disc(s === row % 2 ? near(look, 46, 0.86) : ink, -w / 2 + 0.135, -0.525 + s * 0.055, 0.018);
          const fur = distinct(hall, [furs[Math.floor(tint * 5)], pale, ink], 50);
          const role: Role = { behind: hall, colors: cloths };
          if (what < pets * 0.32) {
            who(p, own, 0.06, 0.02, 0.62, { ...STANCES.akimbo, mood: 'open' }, { ...role, hat: tint < 0.5 ? 'straw' : 'bobble' });
            p.at(0.0, 0.03, 0.34, (q) => dachshund(q, fur, cloths[0]), 0, side < 0.5);
          } else if (what < pets * 0.55) {
            who(p, own, 0.05, 0.02, 0.7, { ...STANCES.wave }, { ...role, child: true });
            p.at(-0.12, 0.03, 0.26, (q) => rabbit(q, fur));
          } else if (what < pets * 0.75) p.at(0.04, 0.03, 0.4, (q) => poodle(q, fur, cloths[0]), 0, side < 0.5);
          else {
            const green = near(look, 130, night ? 0.5 : 0.42);
            for (const [t, l] of [[-0.9, 0.24], [0.9, 0.24], [-0.4, 0.34], [0.4, 0.34], [0, 0.4]]) p.limb(green, [[0.05, -0.16], [0.05 + Math.sin(t) * l * 0.5, -0.16 - Math.cos(t) * l * 0.7], [0.05 + Math.sin(t) * l, -0.16 - Math.cos(t) * l * 0.8]], [0.02, 0.045, 0.01]);
            p.poly(cloths[Math.floor(tint * cloths.length)], [[-0.06, -0.19], [0.16, -0.19], [0.13, 0.02], [-0.03, 0.02]]);
          }
        });
      }
      // The shaft with its ropes runs through all floors
      pen.flat(shaft, x - half - 0.05, -halfH, half * 2 + 0.1, halfH * 2);
      for (const dx of [-0.05, 0.05]) pen.flat(steel, x + dx - 0.011, -halfH, 0.022, halfH * 2);
      for (const s of [-1, 1]) pen.flat(lerpColor(shaft, steel, 0.6), x + s * (half - 0.05) - 0.015, -halfH, 0.03, halfH * 2);

      for (const row of lifts) {
        const y = offY + row * stepY;
        const own = liftAt(col, row);
        const [full, tint, late, dial] = rolls(own, 4);
        const hue = cloths[wrap(col + row * 2, cloths.length)];
        const wall = toned(look, hue, single ? [0.5, 0.64, 0.4][wrap(col + row, 3)] : night ? 0.4 : 0.68);
        const cloth = clothColors(look, cloths, wrap(hueRoll + tint * 0.3 + col * 0.31 + row * 0.2, 1), wall);
        const from = Math.floor(tint * 5);
        const fur = (i: number) => distinct(wall, [furs[wrap(from + i, 5)], furs[wrap(from + i + 1, 5)], pale, ink], 60);
        const ride: Ride = { wall, cloth, rand: own, furs: [fur(0), fur(1), fur(2)], full: full < pets };
        pen.at(x, y + (late < 0.2 ? -0.05 : 0), 1, (p) => {
          // Pulley, roof, floor
          p.box(steel, -half * 0.5, -high - 0.08, half, 0.08, 0.02);
          p.ball(brass, 0, -high - 0.1, 0.05);
          p.box(deep(look, wall, 0.4), -half - 0.02, -high - 0.02, half * 2 + 0.04, high + 0.09, 0.03);
          const inside = (c: Ctx) => c.rect(-half + 0.03, -high + 0.03, half * 2 - 0.06, high - 0.03);
          p.form(wall, inside);
          p.clip(inside, () => {
            const kind = WEAVES[weaveOf(col * 3 + row * 5)];
            weave(p, kind, [-half, -high, half, -0.3], wall, lerpColor(wall, pale, 0.24), lerpColor(wall, ink, 0.2), 0.12);
            p.flat(deep(look, wall, 0.32), -half, -0.3, half * 2, 0.3);
            for (const i of [-2, -1, 0, 1, 2]) p.flat(deep(look, wall, 0.2), i * half * 0.42 - half * 0.17, -0.27, half * 0.34, 0.19, 0.015);
            p.flat(near(look, 48, 0.88), -half * 0.3, -high + 0.03, half * 0.6, 0.035);
            p.flat(deep(look, house.floor, 0.1), -half, -0.055, half * 2, 0.06);
          });
          p.line(brass, 0.025, [-half + 0.08, -0.32], [half - 0.08, -0.32]);
          SCENES[sceneOf(col * 2 + row * 3)](p, house, ride);
          // The doors have slid to both sides
          const open = late > 0.86 ? 0.24 : 0.13;
          for (const s of [-1, 1]) {
            const dx = s < 0 ? -half : half - open;
            p.box(steel, dx, -high + 0.02, open, high - 0.02, 0.006);
            p.flat(light(look, steel, 0.4), dx + open * 0.2, -high + 0.07, open * 0.24, high - 0.13, 0.01);
            p.line(deep(look, steel, 0.4), 0.014, [dx + open * 0.72, -high + 0.06], [dx + open * 0.72, -0.04]);
          }
          p.box(brass, -half - 0.05, 0.0, half * 2 + 0.1, 0.05, 0.01);
        });
        // The lamps above the door show where the lift is
        pen.at(x, y - high - 0.17, 1, (p) => {
          p.box(brass, -0.28, -0.05, 0.56, 0.1, 0.05);
          for (let i = 0; i < 5; i++) p.ball(i === Math.floor(dial * 5) ? near(look, 46, 0.88) : deep(look, brass, 0.6), (i - 2) * 0.1, 0, 0.03, 0.03, 0, 0.006);
        });
      }
    }
    ctx.restore();
  },
};
